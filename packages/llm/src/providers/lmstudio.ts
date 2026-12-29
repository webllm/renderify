import { LLM_PROVIDER_DEFAULTS } from "@renderify/core/llm-defaults";
import {
  OpenAILLMInterpreter,
  type OpenAILLMInterpreterOptions,
} from "./openai";
import { providerConfigFilter } from "./shared";

export interface LMStudioLLMInterpreterOptions
  extends OpenAILLMInterpreterOptions {
  apiKey?: string;
  baseUrl?: string;
  model?: string;
}

const DEFAULT_API_KEY = "lm-studio";

export class LMStudioLLMInterpreter extends OpenAILLMInterpreter {
  override readonly filterAppConfig: ReturnType<typeof providerConfigFilter>;

  constructor(options: LMStudioLLMInterpreterOptions = {}) {
    super({
      ...options,
      apiKey: resolveValue(options.apiKey, DEFAULT_API_KEY),
      baseUrl: resolveValue(
        options.baseUrl,
        LLM_PROVIDER_DEFAULTS.lmstudio.baseUrl,
      ),
      model: resolveValue(options.model, LLM_PROVIDER_DEFAULTS.lmstudio.model),
    });
    this.filterAppConfig = providerConfigFilter("lmstudio", { ...options });
  }

  configure(options: Record<string, unknown>): void {
    const apiKey = pickConfiguredValue(options, "apiKey", "llmApiKey");
    const baseUrl = pickConfiguredValue(options, "baseUrl", "llmBaseUrl");
    const model = pickConfiguredValue(options, "model", "llmModel");

    super.configure({
      ...options,
      ...(apiKey !== undefined ? { apiKey } : {}),
      ...(baseUrl !== undefined ? { baseUrl } : {}),
      ...(model !== undefined ? { model } : {}),
    });
  }
}

function pickConfiguredValue(
  options: Record<string, unknown>,
  directKey: string,
  genericKey: string,
): string | undefined {
  const direct = options[directKey];
  if (typeof direct === "string" && direct.trim().length > 0) {
    return direct.trim();
  }

  const generic = options[genericKey];
  return typeof generic === "string" && generic.trim().length > 0
    ? generic.trim()
    : undefined;
}

function resolveValue(value: string | undefined, fallback: string): string {
  if (typeof value !== "string") {
    return fallback;
  }

  const normalized = value.trim();
  return normalized.length > 0 ? normalized : fallback;
}
