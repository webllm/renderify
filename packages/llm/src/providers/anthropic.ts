import type {
  LLMInterpreter,
  LLMRequest,
  LLMResponse,
  LLMResponseStreamChunk,
  LLMStructuredRequest,
  LLMStructuredResponse,
} from "@renderify/core";
import { LLM_PROVIDER_DEFAULTS } from "@renderify/core/llm-defaults";
import {
  acceptRuntimePlanCandidate,
  RUNTIME_PLAN_JSON_SCHEMA,
} from "@renderify/ir";
import {
  consumeSseEvents,
  createLLMReliabilityState,
  createTimeoutAbortScope,
  fetchWithReliability,
  finalizeResponseBodyReader,
  formatContext,
  type LLMReliabilityOptions,
  pickFetch,
  pickLLMReliabilityOptions,
  pickPositiveInt,
  pickString,
  providerConfigFilter,
  readErrorResponse,
  resolveFetch,
  resolveLLMReliabilityOptions,
  tryParseJson,
  withTimeoutAbortScope,
} from "./shared";

export interface AnthropicLLMInterpreterOptions {
  apiKey?: string;
  model?: string;
  baseUrl?: string;
  timeoutMs?: number;
  maxTokens?: number;
  version?: string;
  systemPrompt?: string;
  reliability?: LLMReliabilityOptions;
  fetchImpl?: typeof fetch;
}

interface AnthropicContentPart {
  type?: string;
  text?: string;
  id?: string;
  name?: string;
  input?: unknown;
}

interface AnthropicMessagesPayload {
  id?: string;
  model?: string;
  stop_reason?: string | null;
  content?: AnthropicContentPart[];
  usage?: {
    input_tokens?: number;
    output_tokens?: number;
  };
  error?: {
    message?: string;
  };
}

interface AnthropicStreamPayload {
  type?: string;
  error?: {
    message?: string;
  };
  message?: {
    id?: string;
    model?: string;
    usage?: {
      input_tokens?: number;
      output_tokens?: number;
    };
  };
  delta?: {
    text?: string;
    stop_reason?: string | null;
  };
  usage?: {
    input_tokens?: number;
    output_tokens?: number;
  };
}

const DEFAULT_MAX_TOKENS = 2048;
const TOKEN_LIMIT_ERROR =
  "Anthropic reached max_tokens before finishing. Use a smaller plan or increase maxTokens.";
const DEFAULT_ANTHROPIC_VERSION = "2023-06-01";
const STRUCTURED_TOOL_NAME = "runtime_plan";
export class AnthropicLLMInterpreter implements LLMInterpreter {
  private readonly templates = new Map<string, string>();
  private options: Required<
    Pick<
      AnthropicLLMInterpreterOptions,
      "baseUrl" | "model" | "timeoutMs" | "version"
    >
  > &
    Omit<
      AnthropicLLMInterpreterOptions,
      "baseUrl" | "model" | "timeoutMs" | "version" | "fetchImpl"
    > = {
    ...LLM_PROVIDER_DEFAULTS.anthropic,
    version: DEFAULT_ANTHROPIC_VERSION,
    apiKey: undefined,
    systemPrompt: undefined,
  };
  private fetchImpl: typeof fetch | undefined;
  private reliability = resolveLLMReliabilityOptions();
  private readonly reliabilityState = createLLMReliabilityState();

  readonly filterAppConfig: ReturnType<typeof providerConfigFilter>;

  constructor(options: AnthropicLLMInterpreterOptions = {}) {
    this.filterAppConfig = providerConfigFilter("anthropic", { ...options });
    this.configure({ ...options });
    if (options.fetchImpl) {
      this.fetchImpl = options.fetchImpl;
    }
  }

  configure(options: Record<string, unknown>): void {
    const apiKey = pickString(options, "apiKey", "llmApiKey");
    const model = pickString(options, "model", "llmModel");
    const baseUrl = pickString(options, "baseUrl", "llmBaseUrl");
    const systemPrompt = pickString(options, "systemPrompt");
    const version = pickString(options, "version", "anthropicVersion");
    const timeoutMs = pickPositiveInt(
      options,
      "timeoutMs",
      "llmRequestTimeoutMs",
    );
    const maxTokens = pickPositiveInt(options, "maxTokens");
    const fetchImpl = pickFetch(options, "fetchImpl");
    const reliability = pickLLMReliabilityOptions(options);

    this.options = {
      ...this.options,
      ...(apiKey !== undefined ? { apiKey } : {}),
      ...(model !== undefined ? { model } : {}),
      ...(baseUrl !== undefined ? { baseUrl } : {}),
      ...(systemPrompt !== undefined ? { systemPrompt } : {}),
      ...(version !== undefined ? { version } : {}),
      ...(timeoutMs !== undefined ? { timeoutMs } : {}),
      ...(maxTokens !== undefined ? { maxTokens } : {}),
    };

    if (fetchImpl) {
      this.fetchImpl = fetchImpl;
    }

    if (reliability) {
      this.reliability = resolveLLMReliabilityOptions(
        reliability,
        this.reliability,
      );
    }
  }

  private generationOptions() {
    const { model, maxTokens } = this.options;
    // Sonnet 5.6 counts adaptive thinking against the output limit. Keep the
    // legacy budget for other models and respect explicit limits in all modes.
    if (model === "claude-sonnet-5-6") {
      return {
        model,
        max_tokens: maxTokens ?? DEFAULT_MAX_TOKENS + 16_384,
        output_config: { effort: "low" },
      };
    }
    return { model, max_tokens: maxTokens ?? DEFAULT_MAX_TOKENS };
  }

  async generateResponse(req: LLMRequest): Promise<LLMResponse> {
    const payload = await this.requestMessages(
      {
        ...this.generationOptions(),
        system: this.resolveSystemPrompt(req),
        messages: [
          {
            role: "user",
            content: this.buildUserPrompt(req),
          },
        ],
      },
      req.signal,
    );

    if (payload.stop_reason === "max_tokens") {
      throw new Error(TOKEN_LIMIT_ERROR);
    }
    const text = this.extractText(payload);

    return {
      text,
      tokensUsed: this.extractTotalTokens(payload),
      model: payload.model ?? this.options.model,
      raw: {
        mode: "text",
        responseId: payload.id,
      },
    };
  }

  async *generateResponseStream(
    req: LLMRequest,
  ): AsyncIterable<LLMResponseStreamChunk> {
    const fetchImpl = resolveFetch(
      this.fetchImpl,
      "Global fetch is unavailable. Provide fetchImpl in AnthropicLLMInterpreter options.",
    );
    const apiKey = this.options.apiKey;
    if (!apiKey || apiKey.trim().length === 0) {
      throw new Error(
        "Anthropic apiKey is missing. Set RENDERIFY_LLM_API_KEY or configure apiKey.",
      );
    }

    const abortScope = createTimeoutAbortScope(
      this.options.timeoutMs,
      req.signal,
    );

    let aggregatedText = "";
    let chunkIndex = 0;
    let tokensUsed: number | undefined;
    let inputTokens: number | undefined;
    let outputTokens: number | undefined;
    let model = this.options.model;
    let responseId: string | undefined;
    let doneEmitted = false;

    const processEvents = (
      events: Array<{ event?: string; data: string }>,
    ): Array<LLMResponseStreamChunk> => {
      const chunks: LLMResponseStreamChunk[] = [];

      for (const event of events) {
        if (event.data === "[DONE]" || event.event === "message_stop") {
          if (!doneEmitted) {
            chunkIndex += 1;
            doneEmitted = true;
            chunks.push({
              delta: "",
              text: aggregatedText,
              done: true,
              index: chunkIndex,
              tokensUsed,
              model,
              raw: {
                mode: "stream",
                responseId,
                done: true,
                event: event.event ?? "done",
              },
            });
          }
          continue;
        }

        let payload: AnthropicStreamPayload;
        try {
          payload = JSON.parse(event.data) as AnthropicStreamPayload;
        } catch (error) {
          throw new Error(
            `Anthropic stream chunk parse failed: ${
              error instanceof Error ? error.message : String(error)
            }`,
          );
        }

        if (payload.error?.message) {
          throw new Error(`Anthropic error: ${payload.error.message}`);
        }
        if (payload.delta?.stop_reason === "max_tokens") {
          throw new Error(TOKEN_LIMIT_ERROR);
        }

        if (typeof payload.message?.id === "string") {
          responseId = payload.message.id;
        }

        if (
          typeof payload.message?.model === "string" &&
          payload.message.model.trim().length > 0
        ) {
          model = payload.message.model;
        }

        const usageInput = payload.message?.usage?.input_tokens;
        const usageOutput =
          payload.message?.usage?.output_tokens ?? payload.usage?.output_tokens;
        if (typeof usageInput === "number") {
          inputTokens = usageInput;
        }
        if (typeof usageOutput === "number") {
          outputTokens = usageOutput;
        }
        if (
          typeof inputTokens === "number" ||
          typeof outputTokens === "number"
        ) {
          tokensUsed = (inputTokens ?? 0) + (outputTokens ?? 0);
        }

        const deltaText =
          payload.type === "content_block_delta" &&
          typeof payload.delta?.text === "string"
            ? payload.delta.text
            : "";

        if (deltaText.length === 0) {
          continue;
        }

        aggregatedText += deltaText;
        chunkIndex += 1;
        chunks.push({
          delta: deltaText,
          text: aggregatedText,
          done: false,
          index: chunkIndex,
          tokensUsed,
          model,
          raw: {
            mode: "stream",
            responseId,
            event: event.event ?? payload.type,
            chunk: payload,
          },
        });
      }

      return chunks;
    };

    try {
      const response = await fetchWithReliability({
        fetchImpl,
        input: `${this.options.baseUrl.replace(/\/$/, "")}/messages`,
        init: {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-api-key": apiKey,
            "anthropic-version": this.options.version,
          },
          body: JSON.stringify({
            ...this.generationOptions(),
            system: this.resolveSystemPrompt(req),
            stream: true,
            messages: [
              {
                role: "user",
                content: this.buildUserPrompt(req),
              },
            ],
          }),
          signal: abortScope.signal,
        },
        reliability: this.reliability,
        state: this.reliabilityState,
        operationName: "Anthropic request",
      });

      if (!response.ok) {
        const details = await readErrorResponse(response);
        throw new Error(
          `Anthropic request failed (${response.status}): ${details}`,
        );
      }

      if (!response.body) {
        throw new Error("Anthropic streaming response body is empty");
      }

      const decoder = new TextDecoder();
      const reader = response.body.getReader();
      let buffer = "";
      let reachedEndOfStream = false;

      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) {
            reachedEndOfStream = true;
            break;
          }

          if (value) {
            buffer += decoder.decode(value, { stream: true });
          }

          const parsedEvents = consumeSseEvents(buffer);
          buffer = parsedEvents.remaining;

          for (const chunk of processEvents(parsedEvents.events)) {
            yield chunk;
          }
        }

        buffer += decoder.decode();
        const finalEvents = consumeSseEvents(buffer, true);
        for (const chunk of processEvents(finalEvents.events)) {
          yield chunk;
        }
      } finally {
        await finalizeResponseBodyReader(reader, reachedEndOfStream);
      }

      if (!doneEmitted) {
        chunkIndex += 1;
        doneEmitted = true;
        yield {
          delta: "",
          text: aggregatedText,
          done: true,
          index: chunkIndex,
          tokensUsed,
          model,
          raw: {
            mode: "stream",
            responseId,
            done: true,
            reason: "eof",
          },
        };
      }
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") {
        if (req.signal?.aborted) {
          throw new Error("Anthropic request aborted by caller");
        }
        throw new Error(
          `Anthropic request timed out after ${this.options.timeoutMs}ms`,
        );
      }
      throw error;
    } finally {
      abortScope.release();
    }
  }

  async generateStructuredResponse<T = unknown>(
    req: LLMStructuredRequest,
  ): Promise<LLMStructuredResponse<T>> {
    if (req.format !== "runtime-plan") {
      return {
        text: "",
        valid: false,
        errors: [`Unsupported structured format: ${String(req.format)}`],
        model: this.options.model,
      };
    }

    const payload = await this.requestMessages(
      {
        ...this.generationOptions(),
        system: this.resolveStructuredSystemPrompt(req),
        tools: [
          {
            name: STRUCTURED_TOOL_NAME,
            description:
              "Return one valid Renderify RuntimePlan object as tool input.",
            input_schema: RUNTIME_PLAN_JSON_SCHEMA,
          },
        ],
        tool_choice: { type: "auto" },
        messages: [
          {
            role: "user",
            content: this.buildUserPrompt(req),
          },
        ],
      },
      req.signal,
    );

    const toolInput = this.extractStructuredToolInput(
      payload,
      STRUCTURED_TOOL_NAME,
    );
    const text =
      toolInput !== undefined
        ? JSON.stringify(toolInput)
        : this.extractText(payload);

    const truncated = payload.stop_reason === "max_tokens";
    if (truncated || text.trim().length === 0) {
      return {
        text,
        valid: false,
        errors: [
          truncated
            ? TOKEN_LIMIT_ERROR
            : "Structured response content is empty",
        ],
        tokensUsed: this.extractTotalTokens(payload),
        model: payload.model ?? this.options.model,
        raw: {
          mode: "structured",
          responseId: payload.id,
        },
      };
    }

    const parsed =
      toolInput !== undefined
        ? ({ ok: true, value: toolInput } as const)
        : tryParseJson(text);
    if (!parsed.ok) {
      return {
        text,
        valid: false,
        errors: [`Structured JSON parse failed: ${parsed.error}`],
        tokensUsed: this.extractTotalTokens(payload),
        model: payload.model ?? this.options.model,
        raw: {
          mode: "structured",
          responseId: payload.id,
        },
      };
    }

    const accepted = acceptRuntimePlanCandidate(parsed.value, {
      fallbackIdSeed: `${payload.id ?? ""}\0${req.prompt}`,
    });
    if (!accepted.valid) {
      return {
        text,
        value: parsed.value as T,
        valid: false,
        errors: accepted.errors,
        tokensUsed: this.extractTotalTokens(payload),
        model: payload.model ?? this.options.model,
        raw: {
          mode: "structured",
          responseId: payload.id,
        },
      };
    }

    return {
      text: accepted.normalized ? JSON.stringify(accepted.plan) : text,
      value: accepted.plan as T,
      valid: true,
      tokensUsed: this.extractTotalTokens(payload),
      model: payload.model ?? this.options.model,
      raw: {
        mode: "structured",
        responseId: payload.id,
        ...(accepted.normalized ? { normalized: true } : {}),
      },
    };
  }

  setPromptTemplate(templateName: string, templateContent: string): void {
    this.templates.set(templateName, templateContent);
  }

  getPromptTemplate(templateName: string): string | undefined {
    return this.templates.get(templateName);
  }

  private resolveSystemPrompt(req: LLMRequest): string | undefined {
    const templateSystem = this.templates.get("default");
    const configuredSystem = this.options.systemPrompt;
    const requestSystem = req.systemPrompt;

    const candidates = [configuredSystem, templateSystem, requestSystem]
      .filter((entry): entry is string => typeof entry === "string")
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0);

    if (candidates.length === 0) {
      return undefined;
    }

    return candidates.join("\n\n");
  }

  private resolveStructuredSystemPrompt(req: LLMStructuredRequest): string {
    const template = this.templates.get("runtime-plan");
    const strictHint = req.strict === false ? "false" : "true";
    const defaultPrompt = [
      "You generate RuntimePlan JSON for Renderify.",
      `Call the ${STRUCTURED_TOOL_NAME} tool once with the complete plan as its input.`,
      "If you cannot call the tool, return only the plan JSON without markdown or explanations.",
      'Use specVersion exactly as "runtime-plan/v1".',
      "Schema priority: id/version/root/capabilities must be valid.",
      "Do not reference local component modules such as main/app/root in root.module.",
      "If source is provided, keep root as text/element instead of a component module alias.",
      "Do not set root.type to component unless source.code is present with a matching export.",
      'Do not include synthetic source module aliases such as "this-plan-source" in imports, capabilities.allowedModules, or moduleManifest.',
      'Do not use local path aliases such as "@/..." in any import or module URL.',
      'Do not emit wildcard module specifiers such as "https://esm.sh/*".',
      "When using third-party UI libraries, prefer bare npm specifiers (for example @mui/material) over direct CDN URLs.",
      "When third-party UI libraries are unavailable, use plain JSX/HTML components instead of fake CDN paths.",
      'If source.language is jsx/tsx and code uses React-like hooks/imports, set source.runtime to "preact".',
      'If source.runtime is "preact", the plan must be rendered through the trusted browser source lane (for example renderTrustedPlanInBrowser or the "trusted" security profile).',
      "For preact source modules, import hooks from preact/compat or preact/hooks (not renderify).",
      `Strict mode: ${strictHint}.`,
    ].join(" ");

    const combined = [this.resolveSystemPrompt(req), template, defaultPrompt]
      .filter((entry): entry is string => typeof entry === "string")
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0)
      .join("\n\n");

    return combined;
  }

  private buildUserPrompt(req: LLMRequest): string {
    const contextSnippet = formatContext(req.context);
    if (!contextSnippet) {
      return req.prompt;
    }

    return `${req.prompt}\n\nContext:\n${contextSnippet}`;
  }

  private async requestMessages(
    body: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<AnthropicMessagesPayload> {
    const fetchImpl = resolveFetch(
      this.fetchImpl,
      "Global fetch is unavailable. Provide fetchImpl in AnthropicLLMInterpreter options.",
    );
    const apiKey = this.options.apiKey;
    if (!apiKey || apiKey.trim().length === 0) {
      throw new Error(
        "Anthropic apiKey is missing. Set RENDERIFY_LLM_API_KEY or configure apiKey.",
      );
    }

    try {
      return await withTimeoutAbortScope(
        this.options.timeoutMs,
        signal,
        async (timeoutSignal) => {
          const response = await fetchWithReliability({
            fetchImpl,
            input: `${this.options.baseUrl.replace(/\/$/, "")}/messages`,
            init: {
              method: "POST",
              headers: {
                "content-type": "application/json",
                "x-api-key": apiKey,
                "anthropic-version": this.options.version,
              },
              body: JSON.stringify(body),
              signal: timeoutSignal,
            },
            reliability: this.reliability,
            state: this.reliabilityState,
            operationName: "Anthropic request",
          });

          if (!response.ok) {
            const details = await readErrorResponse(response);
            throw new Error(
              `Anthropic request failed (${response.status}): ${details}`,
            );
          }

          const parsed = (await response.json()) as AnthropicMessagesPayload;
          if (parsed.error?.message) {
            throw new Error(`Anthropic error: ${parsed.error.message}`);
          }

          return parsed;
        },
      );
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") {
        if (signal?.aborted) {
          throw new Error("Anthropic request aborted by caller");
        }
        throw new Error(
          `Anthropic request timed out after ${this.options.timeoutMs}ms`,
        );
      }
      throw error;
    }
  }

  private extractText(payload: AnthropicMessagesPayload): string {
    const content = payload.content;
    if (!Array.isArray(content) || content.length === 0) {
      return "";
    }

    return content
      .map((part) =>
        part.type === "text" && typeof part.text === "string" ? part.text : "",
      )
      .join("")
      .trim();
  }

  private extractStructuredToolInput(
    payload: AnthropicMessagesPayload,
    toolName: string,
  ): unknown {
    const content = payload.content;
    if (!Array.isArray(content) || content.length === 0) {
      return undefined;
    }

    for (const part of content) {
      if (
        part.type === "tool_use" &&
        part.name === toolName &&
        part.input !== undefined
      ) {
        return part.input;
      }
    }

    return undefined;
  }

  private extractTotalTokens(
    payload: AnthropicMessagesPayload,
  ): number | undefined {
    const input = payload.usage?.input_tokens;
    const output = payload.usage?.output_tokens;

    if (typeof input !== "number" && typeof output !== "number") {
      return undefined;
    }

    return (input ?? 0) + (output ?? 0);
  }
}
