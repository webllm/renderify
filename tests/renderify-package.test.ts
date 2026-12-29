import assert from "node:assert/strict";
import test from "node:test";
import {
  DefaultRenderifyConfig,
  type RenderifyConfigValues,
} from "../packages/core/src/config";
import type {
  LLMInterpreter,
  LLMRequest,
  LLMResponse,
} from "../packages/core/src/index";
import type { RuntimePlan } from "../packages/ir/src/index";
import {
  AnthropicLLMInterpreter,
  createLLMInterpreter,
  createRenderify,
  createTrustedInteractiveSession,
  LMStudioLLMInterpreter,
  lmstudioLLMProvider,
  OllamaLLMInterpreter,
  type OpenAICodexReasoningEffort,
  OpenAILLMInterpreter,
  ollamaLLMProvider,
  renderPlanOnce,
  renderPromptOnce,
  renderTrustedPlanInBrowser,
} from "../packages/renderify/src/index";

test("renderify facade exports the Codex reasoning effort type", () => {
  const reasoningEffort: OpenAICodexReasoningEffort = "xhigh";

  assert.equal(reasoningEffort, "xhigh");
});

class StaticPlanLLM implements LLMInterpreter {
  private readonly templates = new Map<string, string>();

  configure(): void {}

  async generateResponse(_req: LLMRequest): Promise<LLMResponse> {
    return {
      text: JSON.stringify({
        specVersion: "runtime-plan/v1",
        id: "llm-plan",
        version: 1,
        capabilities: { domWrite: true },
        root: {
          type: "element",
          tag: "div",
          children: [{ type: "text", value: "Hello from LLM" }],
        },
      }),
    };
  }

  setPromptTemplate(name: string, templateContent: string): void {
    this.templates.set(name, templateContent);
  }

  getPromptTemplate(name: string): string | undefined {
    return this.templates.get(name);
  }
}

class RuntimeBoundConfig extends DefaultRenderifyConfig {
  override async load(
    overrides?: Partial<RenderifyConfigValues>,
  ): Promise<void> {
    await super.load(overrides);
    this.set("securityProfile", "strict");
    this.set("runtimeRemoteFetchTimeoutMs", 4321);
    this.set("runtimeBrowserSourceSandboxMode", "none");
    this.set("securityPolicy", {
      allowArbitraryNetwork: false,
      allowedNetworkHosts: ["ga.jspm.io"],
    });
  }
}

test("renderify facade createRenderify composes default app dependencies", async () => {
  const { app, dependencies } = createRenderify({
    llm: new StaticPlanLLM(),
  });

  assert.ok(app);
  assert.equal(typeof app.start, "function");
  assert.ok(dependencies.runtime);
  assert.ok(dependencies.security);

  await app.start();
  try {
    const result = await app.renderPrompt("hello");
    assert.equal(result.plan.id, "llm-plan");
    assert.match(result.html, /Hello from LLM/);
  } finally {
    await app.stop();
  }
});

test("renderify facade preserves llmProvider options during app startup", async () => {
  const { app, dependencies } = createRenderify({
    llmProvider: "google",
    llmProviderOptions: {
      apiKey: "test-google-key",
      baseUrl: "https://google.example.test/v1beta",
      model: "gemini-test-model",
      timeoutMs: 1234,
    },
  });

  await app.start();
  try {
    const snapshot = dependencies.config.snapshot();
    const llm = dependencies.llm as unknown as {
      options: Record<string, unknown>;
    };

    assert.equal(snapshot.llmProvider, "google");
    assert.equal(snapshot.llmApiKey, "test-google-key");
    assert.equal(snapshot.llmBaseUrl, "https://google.example.test/v1beta");
    assert.equal(snapshot.llmModel, "gemini-test-model");
    assert.equal(snapshot.llmRequestTimeoutMs, 1234);
    assert.equal(llm.options.baseUrl, "https://google.example.test/v1beta");
    assert.equal(llm.options.model, "gemini-test-model");
    assert.equal(llm.options.timeoutMs, 1234);
  } finally {
    await app.stop();
  }
});

test("renderify facade one-shot helpers renderPromptOnce and renderPlanOnce", async () => {
  const promptResult = await renderPromptOnce("hello", {
    llm: new StaticPlanLLM(),
  });
  assert.equal(promptResult.plan.id, "llm-plan");
  assert.match(promptResult.html, /Hello from LLM/);

  const plan: RuntimePlan = {
    specVersion: "runtime-plan/v1",
    id: "manual-plan",
    version: 1,
    capabilities: { domWrite: true },
    root: {
      type: "element",
      tag: "section",
      children: [{ type: "text", value: "Manual plan" }],
    },
  };

  const planResult = await renderPlanOnce(plan, {
    llm: new StaticPlanLLM(),
  });

  assert.equal(planResult.plan.id, "manual-plan");
  assert.match(planResult.html, /Manual plan/);
});

test("renderify facade re-exports trusted browser helpers", () => {
  assert.equal(typeof renderTrustedPlanInBrowser, "function");
  assert.equal(typeof createTrustedInteractiveSession, "function");
});

test("renderify facade re-exports local llm providers", () => {
  assert.equal(typeof OllamaLLMInterpreter, "function");
  assert.equal(typeof ollamaLLMProvider.create, "function");
  assert.equal(typeof LMStudioLLMInterpreter, "function");
  assert.equal(typeof lmstudioLLMProvider.create, "function");
});

test("renderify facade binds app runtime options from config and security policy", async () => {
  const { app, dependencies } = createRenderify({
    llm: new StaticPlanLLM(),
    config: new RuntimeBoundConfig(),
  });

  await app.start();
  try {
    const runtime = dependencies.runtime as unknown as {
      allowArbitraryNetwork?: boolean;
      allowedNetworkHosts?: Set<string>;
      remoteFetchTimeoutMs?: number;
      browserSourceSandboxMode?: string;
    };

    assert.equal(runtime.allowArbitraryNetwork, false);
    assert.deepEqual(
      [...(runtime.allowedNetworkHosts ?? new Set<string>())],
      ["ga.jspm.io"],
    );
    assert.equal(runtime.remoteFetchTimeoutMs, 4321);
    assert.equal(runtime.browserSourceSandboxMode, "none");
  } finally {
    await app.stop();
  }
});

test("renderify facade keeps explicit runtime options over config defaults", async () => {
  const { app, dependencies } = createRenderify({
    llm: new StaticPlanLLM(),
    config: new RuntimeBoundConfig(),
    runtimeOptions: {
      remoteFetchTimeoutMs: 9876,
      browserSourceSandboxMode: "iframe",
      allowArbitraryNetwork: true,
      allowedNetworkHosts: ["example.com"],
    },
  });

  await app.start();
  try {
    const runtime = dependencies.runtime as unknown as {
      allowArbitraryNetwork?: boolean;
      allowedNetworkHosts?: Set<string>;
      remoteFetchTimeoutMs?: number;
      browserSourceSandboxMode?: string;
    };

    assert.equal(runtime.remoteFetchTimeoutMs, 9876);
    assert.equal(runtime.browserSourceSandboxMode, "iframe");
    assert.equal(runtime.allowArbitraryNetwork, false);
    assert.deepEqual(
      [...(runtime.allowedNetworkHosts ?? new Set<string>())],
      ["ga.jspm.io"],
    );
  } finally {
    await app.stop();
  }
});

test("app startup respects the injected provider's endpoint, model and credentials", async () => {
  const original = process.env;
  process.env = {
    ...original,
    RENDERIFY_LLM_PROVIDER: "openai",
    RENDERIFY_LLM_MODEL: "environment-model",
    RENDERIFY_LLM_API_KEY: "environment-key",
    RENDERIFY_LLM_BASE_URL: "https://environment.example/v1",
  };
  try {
    for (const provider of ["openai", "anthropic"]) {
      const requests: unknown[] = [];
      const llm = createLLMInterpreter({
        provider,
        providerOptions: {
          apiKey: "explicit-key",
          baseUrl: "https://explicit.example/v1",
          model: "explicit-model",
          fetchImpl: async (url: RequestInfo | URL, init?: RequestInit) => {
            const headers = new Headers(init?.headers);
            requests.push([
              String(url),
              JSON.parse(String(init?.body)).model,
              headers.get("x-api-key") ?? headers.get("authorization"),
            ]);
            return Response.json({
              content: [{ type: "text", text: "ok" }],
              choices: [{ message: { content: "ok" } }],
            });
          },
        },
      });
      const { app } = createRenderify({ llm });
      await app.start();
      try {
        await llm.generateResponse({ prompt: "hello" });
        const isOpenAI = provider === "openai";
        assert.deepEqual(requests, [
          [
            "https://explicit.example/v1/" +
              (isOpenAI ? "chat/completions" : "messages"),
            "explicit-model",
            isOpenAI ? "Bearer explicit-key" : "explicit-key",
          ],
        ]);
      } finally {
        await app.stop();
      }
    }
  } finally {
    process.env = original;
  }
});

test("the facade selects the Anthropic interpreter from the environment", async () => {
  const original = process.env;
  process.env = {
    ...original,
    RENDERIFY_LLM_PROVIDER: "ANTHROPIC",
    RENDERIFY_LLM_MODEL: "environment-model",
    RENDERIFY_LLM_API_KEY: "environment-key",
    RENDERIFY_LLM_BASE_URL: "https://anthropic.example/v1",
  };
  try {
    const { dependencies } = createRenderify();
    assert.ok(dependencies.llm instanceof AnthropicLLMInterpreter);
    const explicit = createRenderify({ llmProvider: "openai" });
    assert.ok(explicit.dependencies.llm instanceof OpenAILLMInterpreter);
    await explicit.app.start();
    try {
      const config = explicit.dependencies.config;
      assert.equal(config.get("llmModel"), "gpt-6.1-terra");
      assert.equal(config.get("llmBaseUrl"), "https://api.openai.com/v1");
      assert.equal(config.get("llmApiKey"), undefined);
    } finally {
      await explicit.app.stop();
    }
  } finally {
    process.env = original;
  }
});
