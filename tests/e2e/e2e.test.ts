import assert from "node:assert/strict";
import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { type Browser, chromium } from "playwright";

interface CommandResult {
  code: number;
  stdout: string;
  stderr: string;
}

const REPO_ROOT = process.cwd();
const TSX_CLI = path.join(REPO_ROOT, "node_modules", "tsx", "dist", "cli.mjs");
const RENDERIFY_CLI_ENTRY = path.join(
  REPO_ROOT,
  "packages",
  "cli",
  "src",
  "index.ts",
);

test("e2e: cli render-plan executes plan file", async () => {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "renderify-e2e-plan-"));

  try {
    const result = await runCli(
      ["render-plan", "examples/runtime/counter-plan.json"],
      {
        RENDERIFY_SESSION_FILE: path.join(tempDir, "session.json"),
      },
    );

    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /Count: 0/);
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});

test("e2e: cli rejects invalid runtime plan file", async () => {
  const tempDir = await mkdtemp(
    path.join(os.tmpdir(), "renderify-e2e-invalid-plan-"),
  );
  const invalidPlanPath = path.join(tempDir, "bad-plan.json");

  try {
    await writeFile(invalidPlanPath, '{"id":"bad"}', "utf8");

    const result = await runCli(["render-plan", invalidPlanPath], {
      RENDERIFY_SESSION_FILE: path.join(tempDir, "session.json"),
    });

    assert.notEqual(result.code, 0);
    assert.match(result.stderr, /Invalid RuntimePlan JSON/);
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});

test("e2e: cli render-plan executes runtime source module", async () => {
  const tempDir = await mkdtemp(
    path.join(os.tmpdir(), "renderify-e2e-source-plan-"),
  );
  const sourcePlanPath = path.join(tempDir, "source-plan.json");

  try {
    const sourcePlan = {
      specVersion: "runtime-plan/v1",
      id: "source_render_plan",
      version: 1,
      capabilities: {
        domWrite: true,
      },
      root: {
        type: "element",
        tag: "section",
        children: [
          {
            type: "text",
            value: "fallback root",
          },
        ],
      },
      source: {
        language: "js",
        code: [
          "export default () => ({",
          '  type: "element",',
          '  tag: "section",',
          "  children: [{ type: 'text', value: 'runtime source works' }],",
          "});",
        ].join("\n"),
      },
    };

    await writeFile(
      sourcePlanPath,
      JSON.stringify(sourcePlan, null, 2),
      "utf8",
    );

    const result = await runCli(["render-plan", sourcePlanPath], {
      RENDERIFY_SECURITY_PROFILE: "relaxed",
      RENDERIFY_SESSION_FILE: path.join(tempDir, "session.json"),
    });

    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /runtime source works/);
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});

test("e2e: cli render-plan executes template-literal TSX source with remote dependency", async () => {
  const tempDir = await mkdtemp(
    path.join(os.tmpdir(), "renderify-e2e-tsx-template-source-"),
  );
  const sourcePlanPath = path.join(tempDir, "tsx-template-source-plan.json");
  const port = await allocatePort();

  const dependencyServer = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (req.method === "GET" && url.pathname === "/deps/date-format.js") {
      const moduleSource = [
        "export function format(input) {",
        "  const value = input instanceof Date ? input : new Date(input);",
        "  return value.toISOString().slice(0, 10);",
        "}",
      ].join("\n");
      const body = Buffer.from(moduleSource, "utf8");
      res.statusCode = 200;
      res.setHeader("content-type", "text/javascript; charset=utf-8");
      res.setHeader("content-length", body.length);
      res.end(body);
      return;
    }

    const notFound = Buffer.from("not found", "utf8");
    res.statusCode = 404;
    res.setHeader("content-type", "text/plain; charset=utf-8");
    res.setHeader("content-length", notFound.length);
    res.end(notFound);
  });

  await new Promise<void>((resolve, reject) => {
    dependencyServer.once("error", reject);
    dependencyServer.listen(port, "127.0.0.1", () => {
      dependencyServer.off("error", reject);
      resolve();
    });
  });

  try {
    const sourcePlan = {
      specVersion: "runtime-plan/v1",
      id: "tsx_template_source_render_plan",
      version: 1,
      capabilities: {
        domWrite: true,
      },
      root: {
        type: "element",
        tag: "section",
        children: [
          {
            type: "text",
            value: "fallback root",
          },
        ],
      },
      source: {
        language: "tsx",
        runtime: "renderify",
        code: `
          import { format } from "http://127.0.0.1:${port}/deps/date-format.js";

          export default function App() {
            return <section>Today: {format(new Date(0))}</section>;
          }
        `,
      },
    };

    await writeFile(
      sourcePlanPath,
      JSON.stringify(sourcePlan, null, 2),
      "utf8",
    );

    const result = await runCli(["render-plan", sourcePlanPath], {
      RENDERIFY_SECURITY_PROFILE: "relaxed",
      RENDERIFY_SESSION_FILE: path.join(tempDir, "session.json"),
    });

    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /Today:\s*1970-01-01/);
    assert.doesNotMatch(result.stdout, /fallback root/);
  } finally {
    await closeServer(dependencyServer);
    await rm(tempDir, { recursive: true, force: true });
  }
});

test("e2e: cli probe-plan reports dependency preflight failures", async () => {
  const tempDir = await mkdtemp(
    path.join(os.tmpdir(), "renderify-e2e-probe-plan-"),
  );
  const probePlanPath = path.join(tempDir, "probe-plan.json");

  try {
    const probePlan = {
      specVersion: "runtime-plan/v1",
      id: "probe_plan_preflight",
      version: 1,
      capabilities: {
        domWrite: true,
      },
      root: {
        type: "element",
        tag: "section",
        children: [
          {
            type: "text",
            value: "fallback probe root",
          },
        ],
      },
      source: {
        language: "js",
        code: [
          'import "./styles.css";',
          "export default () => ({ type: 'text', value: 'ok' });",
        ].join("\n"),
      },
    };

    await writeFile(probePlanPath, JSON.stringify(probePlan, null, 2), "utf8");

    const result = await runCli(["probe-plan", probePlanPath], {
      RENDERIFY_RUNTIME_PREFLIGHT: "true",
      RENDERIFY_RUNTIME_PREFLIGHT_FAIL_FAST: "true",
      RENDERIFY_SECURITY_PROFILE: "trusted",
    });

    assert.notEqual(result.code, 0, result.stderr);
    const report = JSON.parse(result.stdout.trim()) as {
      ok: boolean;
      dependencyStatuses?: Array<{
        usage?: string;
        ok?: boolean;
      }>;
      runtimeDiagnostics: Array<{ code?: string }>;
    };

    assert.equal(report.ok, false);
    assert.ok(Array.isArray(report.dependencyStatuses));
    assert.ok(
      report.dependencyStatuses?.some(
        (item) => item.usage === "source-import" && item.ok === false,
      ),
    );
    assert.ok(
      report.runtimeDiagnostics.some(
        (item) =>
          item.code === "RUNTIME_PREFLIGHT_SOURCE_IMPORT_RELATIVE_UNRESOLVED",
      ),
    );
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});

test("e2e: cli uses the OpenAI default model when none is configured", async () => {
  const tempDir = await mkdtemp(
    path.join(os.tmpdir(), "renderify-e2e-openai-"),
  );
  const port = await allocatePort();
  const { requests, close } = await startFakeOpenAIServer(port);

  try {
    const result = await runCli(["plan", "runtime from openai provider"], {
      RENDERIFY_SESSION_FILE: path.join(tempDir, "session.json"),
      RENDERIFY_LLM_PROVIDER: "openai",
      RENDERIFY_LLM_API_KEY: "test-key",
      RENDERIFY_LLM_BASE_URL: `http://127.0.0.1:${port}/v1`,
      RENDERIFY_LLM_MODEL: "",
    });

    assert.equal(result.code, 0, result.stderr);
    const plan = JSON.parse(result.stdout.trim()) as {
      id: string;
      version: number;
      root: {
        type: string;
      };
    };

    assert.equal(plan.id, "fake_openai_plan");
    assert.equal(plan.version, 1);
    assert.equal(plan.root.type, "element");
    assert.equal(requests.length, 1);
    assert.equal(requests[0].model, "gpt-6.1-terra");

    const responseFormat = requests[0].response_format as {
      type?: string;
      json_schema?: {
        name?: string;
      };
    };
    assert.equal(responseFormat.type, "json_schema");
    assert.equal(responseFormat.json_schema?.name, "runtime_plan");
  } finally {
    await close();
    await rm(tempDir, { recursive: true, force: true });
  }
});

test("e2e: cli uses google provider when configured", async () => {
  const tempDir = await mkdtemp(
    path.join(os.tmpdir(), "renderify-e2e-google-"),
  );
  const port = await allocatePort();
  const { requests, close } = await startFakeGoogleServer(port);

  try {
    const result = await runCli(["plan", "runtime from google provider"], {
      RENDERIFY_SESSION_FILE: path.join(tempDir, "session.json"),
      RENDERIFY_LLM_PROVIDER: "google",
      RENDERIFY_LLM_API_KEY: "test-google-key",
      RENDERIFY_LLM_BASE_URL: `http://127.0.0.1:${port}/v1beta`,
      RENDERIFY_LLM_MODEL: "gemini-2.5-flash",
    });

    assert.equal(result.code, 0, result.stderr);
    const plan = JSON.parse(result.stdout.trim()) as {
      id: string;
      version: number;
      root: {
        type: string;
      };
    };

    assert.equal(plan.id, "fake_google_plan");
    assert.equal(plan.version, 1);
    assert.equal(plan.root.type, "element");
    assert.equal(requests.length, 1);
    assert.equal(requests[0].headers.get("x-goog-api-key"), "test-google-key");

    const generationConfig = requests[0].body.generationConfig as {
      responseMimeType?: string;
    };
    assert.equal(generationConfig.responseMimeType, "application/json");
  } finally {
    await close();
    await rm(tempDir, { recursive: true, force: true });
  }
});

test("e2e: playground api supports prompt and stream flow", async () => {
  const tempDir = await mkdtemp(
    path.join(os.tmpdir(), "renderify-e2e-playground-"),
  );
  const port = await allocatePort();
  const openaiPort = await allocatePort();
  const { close } = await startFakeOpenAIServer(openaiPort);
  const baseUrl = `http://127.0.0.1:${port}`;

  const processHandle = startPlayground(port, {
    RENDERIFY_SESSION_FILE: path.join(tempDir, "session.json"),
    RENDERIFY_LLM_PROVIDER: "openai",
    RENDERIFY_LLM_API_KEY: "test-key",
    RENDERIFY_LLM_BASE_URL: `http://127.0.0.1:${openaiPort}/v1`,
    RENDERIFY_LLM_MODEL: "custom-openai-model",
  });

  try {
    await waitForHealth(`${baseUrl}/api/health`, 10000);

    const crossOriginResponse = await fetch(`${baseUrl}/api/prompt`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "https://attacker.example",
      },
      body: JSON.stringify({ prompt: "cross-origin request" }),
    });
    assert.equal(crossOriginResponse.status, 403);

    const sameOriginResponse = await fetch(`${baseUrl}/api/prompt`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: baseUrl,
      },
      body: JSON.stringify({ prompt: "same-origin request" }),
    });
    assert.equal(sameOriginResponse.status, 200);

    const promptResponse = await fetchJson(`${baseUrl}/api/prompt`, {
      method: "POST",
      body: {
        prompt: "e2e playground prompt",
      },
    });
    const promptBody = promptResponse.body as {
      traceId?: unknown;
      html?: unknown;
      plan?: { id?: unknown };
    };
    assert.equal(promptResponse.status, 200);
    assert.equal(typeof promptBody.traceId, "string");
    assert.equal(typeof promptBody.html, "string");
    assert.equal(typeof promptBody.plan?.id, "string");

    const streamEvents = await fetchNdjson(`${baseUrl}/api/prompt-stream`, {
      prompt: "e2e playground stream",
    });
    assert.ok(streamEvents.length > 0);
    assert.ok(streamEvents.some((item) => item.type === "llm-delta"));
    assert.ok(streamEvents.some((item) => item.type === "final"));

    const probeResponse = await fetchJson(`${baseUrl}/api/probe-plan`, {
      method: "POST",
      body: {
        plan: {
          specVersion: "runtime-plan/v1",
          id: "playground_probe_plan",
          version: 1,
          capabilities: { domWrite: true },
          root: {
            type: "element",
            tag: "section",
            children: [{ type: "text", value: "probe" }],
          },
        },
      },
    });
    assert.equal(probeResponse.status, 200);
    const probeBody = probeResponse.body as {
      safe?: unknown;
      runtimeDiagnostics?: unknown;
    };
    assert.equal(probeBody.safe, true);
    assert.ok(Array.isArray(probeBody.runtimeDiagnostics));
  } finally {
    processHandle.kill("SIGTERM");
    await onceExit(processHandle, 3000);
    await close();
    await rm(tempDir, { recursive: true, force: true });
  }
});

test("e2e: playground prompt endpoints auto-hydrate source import module manifest", async () => {
  const tempDir = await mkdtemp(
    path.join(os.tmpdir(), "renderify-e2e-playground-prompt-manifest-"),
  );
  const port = await allocatePort();
  const openaiPort = await allocatePort();
  const { close } = await startFakeOpenAIServerSourceRuntimePlan(openaiPort);
  const baseUrl = `http://127.0.0.1:${port}`;

  const processHandle = startPlayground(port, {
    RENDERIFY_SESSION_FILE: path.join(tempDir, "session.json"),
    RENDERIFY_LLM_PROVIDER: "openai",
    RENDERIFY_LLM_API_KEY: "test-key",
    RENDERIFY_LLM_BASE_URL: `http://127.0.0.1:${openaiPort}/v1`,
    RENDERIFY_LLM_MODEL: "custom-openai-model",
    RENDERIFY_SECURITY_PROFILE: "relaxed",
  });

  try {
    await waitForHealth(`${baseUrl}/api/health`, 10000);

    const promptResponse = await fetchJson(`${baseUrl}/api/prompt`, {
      method: "POST",
      body: {
        prompt: "source import manifest prompt",
      },
    });
    assert.equal(promptResponse.status, 200);
    const promptPayload = promptResponse.body as {
      planDetail?: {
        moduleManifest?: Record<
          string,
          {
            resolvedUrl?: unknown;
          }
        >;
      };
    };
    const promptPreactHooks =
      promptPayload.planDetail?.moduleManifest?.["preact/hooks"];
    assert.equal(typeof promptPreactHooks?.resolvedUrl, "string");
    assert.match(String(promptPreactHooks?.resolvedUrl ?? ""), /preact/i);

    const streamEvents = await fetchNdjson(`${baseUrl}/api/prompt-stream`, {
      prompt: "source import manifest stream prompt",
    });
    const finalEvent = streamEvents.find((item) => item.type === "final") as
      | {
          final?: {
            planDetail?: {
              moduleManifest?: Record<
                string,
                {
                  resolvedUrl?: unknown;
                }
              >;
            };
          };
        }
      | undefined;
    assert.ok(finalEvent);
    const streamPreactHooks =
      finalEvent?.final?.planDetail?.moduleManifest?.["preact/hooks"];
    assert.equal(typeof streamPreactHooks?.resolvedUrl, "string");
    assert.match(String(streamPreactHooks?.resolvedUrl ?? ""), /preact/i);
  } finally {
    processHandle.kill("SIGTERM");
    await onceExit(processHandle, 3000);
    await close();
    await rm(tempDir, { recursive: true, force: true });
  }
});

test("e2e: playground prints llm request/response logs by default", async () => {
  const tempDir = await mkdtemp(
    path.join(os.tmpdir(), "renderify-e2e-playground-llm-log-"),
  );
  const port = await allocatePort();
  const openaiPort = await allocatePort();
  const { close } = await startFakeOpenAIServer(openaiPort);
  const baseUrl = `http://127.0.0.1:${port}`;

  const processHandle = startPlayground(port, {
    RENDERIFY_SESSION_FILE: path.join(tempDir, "session.json"),
    RENDERIFY_LLM_PROVIDER: "openai",
    RENDERIFY_LLM_API_KEY: "test-key",
    RENDERIFY_LLM_BASE_URL: `http://127.0.0.1:${openaiPort}/v1`,
    RENDERIFY_LLM_MODEL: "custom-openai-model",
  });

  let playgroundStdout = "";
  processHandle.stdout.on("data", (chunk: Buffer | string) => {
    playgroundStdout += String(chunk);
  });

  try {
    await waitForHealth(`${baseUrl}/api/health`, 10000);

    const promptResponse = await fetchJson(`${baseUrl}/api/prompt`, {
      method: "POST",
      body: {
        prompt: "llm terminal log prompt",
      },
    });
    assert.equal(promptResponse.status, 200);

    await waitForTextInOutput(
      () =>
        playgroundStdout.includes("[playground-llm]") &&
        playgroundStdout.includes("request#") &&
        playgroundStdout.includes("response#"),
      5000,
      "playground llm request/response logs",
    );

    assert.match(
      playgroundStdout,
      /\[playground-llm\].*request#\d+ POST .*chat\/completions/,
    );
    assert.match(playgroundStdout, /"authorization":"\[REDACTED\]"/);
    assert.match(playgroundStdout, /"body":\{"model":"custom-openai-model"/);
    assert.match(playgroundStdout, /"contentRedacted":true/);
    assert.doesNotMatch(playgroundStdout, /llm terminal log prompt/);
    assert.doesNotMatch(playgroundStdout, /OpenAI provider plan/);
    assert.match(playgroundStdout, /"statusCode":200/);
  } finally {
    processHandle.kill("SIGTERM");
    await onceExit(processHandle, 3000);
    await close();
    await rm(tempDir, { recursive: true, force: true });
  }
});

test("e2e: playground bounds and redacts oversized llm logs", async () => {
  const tempDir = await mkdtemp(
    path.join(os.tmpdir(), "renderify-e2e-playground-llm-log-bounded-"),
  );
  const port = await allocatePort();
  const openaiPort = await allocatePort();
  const requestMarker = "PRIVATE_REQUEST_MARKER";
  const responseMarker = "PRIVATE_RESPONSE_MARKER";
  const { close } = await startFakeOpenAIServer(openaiPort, {
    responsePadding: `${responseMarker}${"y".repeat(70_000)}`,
  });
  const baseUrl = `http://127.0.0.1:${port}`;
  const processHandle = startPlayground(port, {
    RENDERIFY_SESSION_FILE: path.join(tempDir, "session.json"),
    RENDERIFY_LLM_PROVIDER: "openai",
    RENDERIFY_LLM_API_KEY: "test-key",
    RENDERIFY_LLM_BASE_URL: `http://127.0.0.1:${openaiPort}/v1`,
    RENDERIFY_LLM_MODEL: "custom-openai-model",
  });
  let playgroundStdout = "";
  processHandle.stdout.on("data", (chunk: Buffer | string) => {
    playgroundStdout += String(chunk);
  });

  try {
    await waitForHealth(`${baseUrl}/api/health`, 10000);

    const promptResponse = await fetchJson(`${baseUrl}/api/prompt`, {
      method: "POST",
      body: {
        prompt: `${requestMarker}${"x".repeat(70_000)}`,
      },
    });
    assert.equal(promptResponse.status, 200);

    await waitForTextInOutput(
      () =>
        playgroundStdout.includes("[playground-llm]") &&
        playgroundStdout.includes('"truncated":true'),
      5000,
      "bounded playground llm logs",
    );
    assert.doesNotMatch(playgroundStdout, new RegExp(requestMarker));
    assert.doesNotMatch(playgroundStdout, new RegExp(responseMarker));
  } finally {
    processHandle.kill("SIGTERM");
    await onceExit(processHandle, 3000);
    await close();
    await rm(tempDir, { recursive: true, force: true });
  }
});

test("e2e: playground logs codex responses requests with sensitive headers redacted", async () => {
  const tempDir = await mkdtemp(
    path.join(os.tmpdir(), "renderify-e2e-playground-codex-log-"),
  );
  const port = await allocatePort();
  const codexPort = await allocatePort();
  const { close } = await startFakeCodexServer(codexPort);
  const baseUrl = `http://127.0.0.1:${port}`;
  const accessToken = codexAccessToken("acct_e2e_codex");

  const processHandle = startPlayground(port, {
    RENDERIFY_SESSION_FILE: path.join(tempDir, "session.json"),
    RENDERIFY_LLM_PROVIDER: "openai-codex",
    RENDERIFY_CODEX_ACCESS_TOKEN: accessToken,
    RENDERIFY_LLM_BASE_URL: `http://127.0.0.1:${codexPort}/backend-api/codex`,
    RENDERIFY_LLM_MODEL: "gpt-5.5",
  });

  let playgroundStdout = "";
  processHandle.stdout.on("data", (chunk: Buffer | string) => {
    playgroundStdout += String(chunk);
  });

  try {
    await waitForHealth(`${baseUrl}/api/health`, 10000);

    const promptResponse = await fetchJson(`${baseUrl}/api/prompt`, {
      method: "POST",
      body: {
        prompt: "codex llm terminal log prompt",
      },
    });
    assert.equal(promptResponse.status, 200);

    await waitForTextInOutput(
      () =>
        playgroundStdout.includes("[playground-llm]") &&
        playgroundStdout.includes("/backend-api/codex/responses") &&
        playgroundStdout.includes("response#"),
      5000,
      "playground codex llm request/response logs",
    );

    assert.match(
      playgroundStdout,
      /\[playground-llm\].*request#\d+ POST .*backend-api\/codex\/responses/,
    );
    assert.match(playgroundStdout, /"authorization":"\[REDACTED\]"/);
    assert.match(playgroundStdout, /"chatgpt-account-id":"\[REDACTED\]"/);
    assert.doesNotMatch(playgroundStdout, /acct_e2e_codex/);
    assert.match(playgroundStdout, /"body":\{"model":"gpt-5.5"/);
    assert.match(playgroundStdout, /"contentRedacted":true/);
    assert.doesNotMatch(playgroundStdout, /codex llm terminal log prompt/);
    assert.match(playgroundStdout, /"statusCode":200/);
  } finally {
    processHandle.kill("SIGTERM");
    await onceExit(processHandle, 3000);
    await close();
    await rm(tempDir, { recursive: true, force: true });
  }
});

test("e2e: playground debug stats endpoint returns disabled snapshot when debug is off", async () => {
  const tempDir = await mkdtemp(
    path.join(os.tmpdir(), "renderify-e2e-playground-debug-disabled-"),
  );
  const port = await allocatePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const processHandle = startPlayground(port, {
    RENDERIFY_SESSION_FILE: path.join(tempDir, "session.json"),
  });

  try {
    await waitForHealth(`${baseUrl}/api/health`, 10000);

    const statsResponse = await fetchJson(`${baseUrl}/api/debug/stats`, {
      method: "GET",
    });
    assert.equal(statsResponse.status, 200);

    const statsBody = statsResponse.body as {
      enabled?: unknown;
      inbound?: {
        totalRequests?: unknown;
      };
      outbound?: {
        totalRequests?: unknown;
      };
      error?: unknown;
    };

    assert.equal(statsBody.enabled, false);
    assert.equal(statsBody.inbound?.totalRequests, 0);
    assert.equal(statsBody.outbound?.totalRequests, 0);
    assert.match(
      String(statsBody.error ?? ""),
      /Playground debug mode is disabled/i,
    );
  } finally {
    processHandle.kill("SIGTERM");
    await onceExit(processHandle, 3000);
    await rm(tempDir, { recursive: true, force: true });
  }
});

test("e2e: playground debug mode exposes inbound/outbound request distribution", async () => {
  const tempDir = await mkdtemp(
    path.join(os.tmpdir(), "renderify-e2e-playground-debug-"),
  );
  const port = await allocatePort();
  const openaiPort = await allocatePort();
  const { close } = await startFakeOpenAIServer(openaiPort);
  const baseUrl = `http://127.0.0.1:${port}`;

  const processHandle = startPlayground(port, {
    RENDERIFY_PLAYGROUND_DEBUG: "1",
    RENDERIFY_SESSION_FILE: path.join(tempDir, "session.json"),
    RENDERIFY_LLM_PROVIDER: "openai",
    RENDERIFY_LLM_API_KEY: "test-key",
    RENDERIFY_LLM_BASE_URL: `http://127.0.0.1:${openaiPort}/v1`,
    RENDERIFY_LLM_MODEL: "custom-openai-model",
  });

  try {
    await waitForHealth(`${baseUrl}/api/health`, 10000);

    const pageResponse = await fetch(`${baseUrl}/`);
    assert.equal(pageResponse.status, 200);
    const pageHtml = await pageResponse.text();
    assert.match(pageHtml, /id="refresh-debug"/);
    assert.match(pageHtml, /id="debug-status"/);
    assert.match(pageHtml, /id="debug-output"/);

    const promptResponse = await fetchJson(`${baseUrl}/api/prompt`, {
      method: "POST",
      body: {
        prompt: "debug stats prompt",
      },
    });
    assert.equal(promptResponse.status, 200);

    const statsResponse = await fetchJson(`${baseUrl}/api/debug/stats`, {
      method: "GET",
    });
    assert.equal(statsResponse.status, 200);
    const statsBody = statsResponse.body as {
      enabled?: unknown;
      inbound?: {
        totalRequests?: unknown;
        routes?: Array<{
          key?: unknown;
          count?: unknown;
        }>;
      };
      outbound?: {
        totalRequests?: unknown;
        targets?: Array<{
          key?: unknown;
          count?: unknown;
        }>;
      };
      recent?: unknown[];
    };

    assert.equal(statsBody.enabled, true);
    assert.equal(typeof statsBody.inbound?.totalRequests, "number");
    assert.equal(typeof statsBody.outbound?.totalRequests, "number");

    const inboundPromptRoute = (statsBody.inbound?.routes ?? []).find(
      (item) => item.key === "POST /api/prompt",
    );
    assert.equal(typeof inboundPromptRoute?.count, "number");
    assert.ok((inboundPromptRoute?.count as number) >= 1);

    const outboundModelRequest = (statsBody.outbound?.targets ?? []).find(
      (item) =>
        String(item.key ?? "").includes(
          `127.0.0.1:${openaiPort}/v1/chat/completions`,
        ),
    );
    assert.equal(typeof outboundModelRequest?.count, "number");
    assert.ok((outboundModelRequest?.count as number) >= 1);
    assert.doesNotMatch(
      JSON.stringify(statsBody.recent ?? []),
      /debug stats prompt/,
    );
  } finally {
    processHandle.kill("SIGTERM");
    await onceExit(processHandle, 3000);
    await close();
    await rm(tempDir, { recursive: true, force: true });
  }
});

test("e2e: single-shot llm mode fails closed without extra requests", async () => {
  const tempDir = await mkdtemp(
    path.join(os.tmpdir(), "renderify-e2e-playground-single-shot-"),
  );
  const port = await allocatePort();
  const openaiPort = await allocatePort();
  const { requests, close } =
    await startFakeOpenAIServerStructuredInvalidResponse(openaiPort);
  const baseUrl = `http://127.0.0.1:${port}`;

  const processHandle = startPlayground(port, {
    RENDERIFY_PLAYGROUND_DEBUG: "1",
    RENDERIFY_SESSION_FILE: path.join(tempDir, "session.json"),
    RENDERIFY_LLM_PROVIDER: "openai",
    RENDERIFY_LLM_API_KEY: "test-key",
    RENDERIFY_LLM_BASE_URL: `http://127.0.0.1:${openaiPort}/v1`,
    RENDERIFY_LLM_MODEL: "custom-openai-model",
    RENDERIFY_LLM_USE_STRUCTURED_OUTPUT: "true",
    RENDERIFY_LLM_STRUCTURED_RETRY: "false",
    RENDERIFY_LLM_STRUCTURED_FALLBACK_TEXT: "false",
    RENDERIFY_LLM_MAX_RETRIES: "0",
  });

  try {
    await waitForHealth(`${baseUrl}/api/health`, 10000);

    const promptResponse = await fetchJson(`${baseUrl}/api/prompt`, {
      method: "POST",
      body: {
        prompt: "single-shot mode prompt",
      },
    });
    assert.equal(promptResponse.status, 500);
    assert.match(
      String((promptResponse.body as { error?: unknown }).error ?? ""),
      /LLM did not produce a renderable RuntimePlan/,
    );
    assert.equal(requests.length, 1);

    const statsResponse = await fetchJson(`${baseUrl}/api/debug/stats`, {
      method: "GET",
    });
    assert.equal(statsResponse.status, 200);
    const statsBody = statsResponse.body as {
      outbound?: {
        targets?: Array<{
          key?: unknown;
          count?: unknown;
        }>;
      };
    };

    const outboundModelRequest = (statsBody.outbound?.targets ?? []).find(
      (item) =>
        String(item.key ?? "").includes(
          `127.0.0.1:${openaiPort}/v1/chat/completions`,
        ),
    );
    assert.equal(outboundModelRequest?.count, 1);
  } finally {
    processHandle.kill("SIGTERM");
    await onceExit(processHandle, 3000);
    await close();
    await rm(tempDir, { recursive: true, force: true });
  }
});

test("e2e: playground api auto-hydrates moduleManifest for bare specifiers", async () => {
  const tempDir = await mkdtemp(
    path.join(os.tmpdir(), "renderify-e2e-playground-manifest-auto-"),
  );
  const port = await allocatePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const processHandle = startPlayground(port, {
    RENDERIFY_SESSION_FILE: path.join(tempDir, "session.json"),
  });

  try {
    await waitForHealth(`${baseUrl}/api/health`, 10000);

    const response = await fetchJson(`${baseUrl}/api/plan`, {
      method: "POST",
      body: {
        plan: {
          specVersion: "runtime-plan/v1",
          id: "playground_auto_manifest_plan",
          version: 1,
          capabilities: {
            domWrite: true,
            allowedModules: ["recharts"],
          },
          root: {
            type: "element",
            tag: "section",
            children: [{ type: "text", value: "auto manifest" }],
          },
        },
      },
    });

    assert.equal(response.status, 200);
    const payload = response.body as {
      html?: unknown;
      planDetail?: {
        moduleManifest?: {
          recharts?: {
            resolvedUrl?: unknown;
          };
        };
      };
    };

    assert.match(String(payload.html ?? ""), /auto manifest/);
    assert.equal(
      typeof payload.planDetail?.moduleManifest?.recharts?.resolvedUrl,
      "string",
    );
    assert.match(
      String(payload.planDetail?.moduleManifest?.recharts?.resolvedUrl ?? ""),
      /recharts/i,
    );
  } finally {
    processHandle.kill("SIGTERM");
    await onceExit(processHandle, 3000);
    await rm(tempDir, { recursive: true, force: true });
  }
});

test("e2e: playground executes preact source with an explicitly mapped third-party import", async () => {
  const tempDir = await mkdtemp(
    path.join(os.tmpdir(), "renderify-e2e-playground-third-party-source-"),
  );
  const port = await allocatePort();
  const dependencyPort = await allocatePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const specifier = "playground-test-widget";
  const dependencySource =
    'export const label = "server third-party source executed";';
  const dependencyUrl = `http://127.0.0.1:${dependencyPort}/widget.js`;
  const dependencyServer = createServer((_req, res) => {
    const body = Buffer.from(dependencySource, "utf8");
    res.statusCode = 200;
    res.setHeader("content-type", "text/javascript; charset=utf-8");
    res.setHeader("content-length", body.length);
    res.end(body);
  });
  await new Promise<void>((resolve, reject) => {
    dependencyServer.once("error", reject);
    dependencyServer.listen(dependencyPort, "127.0.0.1", () => {
      dependencyServer.off("error", reject);
      resolve();
    });
  });
  const processHandle = startPlayground(port, {
    RENDERIFY_SECURITY_PROFILE: "relaxed",
    RENDERIFY_SESSION_FILE: path.join(tempDir, "session.json"),
  });

  try {
    await waitForHealth(`${baseUrl}/api/health`, 10000);

    const response = await fetchJson(`${baseUrl}/api/plan`, {
      method: "POST",
      body: {
        plan: {
          specVersion: "runtime-plan/v1",
          id: "playground_third_party_source_plan",
          version: 1,
          capabilities: {
            domWrite: true,
            allowedModules: [specifier],
          },
          imports: [specifier],
          moduleManifest: {
            [specifier]: {
              resolvedUrl: dependencyUrl,
            },
          },
          root: {
            type: "element",
            tag: "section",
            children: [{ type: "text", value: "fallback-only" }],
          },
          source: {
            language: "tsx",
            runtime: "preact",
            code: [
              `import { label } from "${specifier}";`,
              "export default function App() {",
              "  return <section>{label}</section>;",
              "}",
            ].join("\n"),
          },
        },
      },
    });

    assert.equal(response.status, 200, JSON.stringify(response.body));
    const payload = response.body as {
      html?: unknown;
      diagnostics?: Array<{ level?: unknown; code?: unknown }>;
      planDetail?: {
        source?: unknown;
      };
    };

    assert.match(
      String(payload.html ?? ""),
      /server third-party source executed/,
    );
    assert.doesNotMatch(String(payload.html ?? ""), /fallback-only/);
    assert.ok(payload.planDetail?.source);
    assert.equal(
      (payload.diagnostics ?? []).some(
        (diagnostic) => diagnostic.level === "error",
      ),
      false,
    );
  } finally {
    processHandle.kill("SIGTERM");
    await onceExit(processHandle, 3000);
    await closeServer(dependencyServer);
    await rm(tempDir, { recursive: true, force: true });
  }
});

test("e2e: playground preserves explicit moduleManifest pins", async () => {
  const tempDir = await mkdtemp(
    path.join(os.tmpdir(), "renderify-e2e-playground-manifest-explicit-"),
  );
  const port = await allocatePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const processHandle = startPlayground(port, {
    RENDERIFY_SESSION_FILE: path.join(tempDir, "session.json"),
  });
  const specifier = "npm:user-pinned-package@1.2.3";
  const descriptor = {
    resolvedUrl: "https://ga.jspm.io/npm:user-pinned-package@1.2.3/index.js",
    version: "1.2.3",
    integrity:
      "sha384-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
    signer: "user",
  };

  try {
    await waitForHealth(`${baseUrl}/api/health`, 10000);

    const response = await fetchJson(`${baseUrl}/api/plan`, {
      method: "POST",
      body: {
        plan: {
          specVersion: "runtime-plan/v1",
          id: "playground_explicit_manifest_plan",
          version: 1,
          capabilities: {
            domWrite: true,
            allowedModules: [specifier],
          },
          imports: [specifier],
          moduleManifest: {
            [specifier]: descriptor,
          },
          root: {
            type: "element",
            tag: "section",
            children: [{ type: "text", value: "explicit manifest" }],
          },
        },
      },
    });

    assert.equal(response.status, 200);
    const payload = response.body as {
      planDetail?: {
        moduleManifest?: Record<string, unknown>;
      };
    };
    assert.deepEqual(
      payload.planDetail?.moduleManifest?.[specifier],
      descriptor,
    );
  } finally {
    processHandle.kill("SIGTERM");
    await onceExit(processHandle, 3000);
    await rm(tempDir, { recursive: true, force: true });
  }
});

test("e2e: strict playground hydrates missing module integrity", async () => {
  const tempDir = await mkdtemp(
    path.join(os.tmpdir(), "renderify-e2e-playground-manifest-integrity-"),
  );
  const port = await allocatePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const moduleUrl = "https://ga.jspm.io/npm:integrity-fixture@1.0.0/index.js";
  const moduleSource = "export default 1;";
  const fetchPreloadPath = path.join(tempDir, "fetch-preload.mjs");
  await writeFile(
    fetchPreloadPath,
    [
      "const originalFetch = globalThis.fetch;",
      `const moduleUrl = ${JSON.stringify(moduleUrl)};`,
      `const moduleSource = ${JSON.stringify(moduleSource)};`,
      "globalThis.fetch = async (input, init) => {",
      "  if (String(input) === moduleUrl) {",
      "    return new Response(moduleSource, { status: 200 });",
      "  }",
      "  return await originalFetch(input, init);",
      "};",
    ].join("\n"),
    "utf8",
  );
  const processHandle = startPlayground(port, {
    NODE_OPTIONS: `--import=${pathToFileURL(fetchPreloadPath).href}`,
    RENDERIFY_SECURITY_PROFILE: "strict",
    RENDERIFY_SESSION_FILE: path.join(tempDir, "session.json"),
  });
  const specifier = "integrity-fixture";

  try {
    await waitForHealth(`${baseUrl}/api/health`, 10000);

    const response = await fetchJson(`${baseUrl}/api/plan`, {
      method: "POST",
      body: {
        plan: {
          specVersion: "runtime-plan/v1",
          id: "playground_strict_integrity_plan",
          version: 1,
          capabilities: {
            domWrite: true,
            allowedModules: [specifier],
          },
          imports: [specifier],
          moduleManifest: {
            [specifier]: {
              resolvedUrl: moduleUrl,
              version: "1.0.0",
              signer: "user",
            },
          },
          root: {
            type: "element",
            tag: "section",
            children: [{ type: "text", value: "strict integrity" }],
          },
        },
      },
    });

    assert.equal(response.status, 200);
    const payload = response.body as {
      planDetail?: {
        moduleManifest?: Record<
          string,
          {
            integrity?: unknown;
          }
        >;
      };
    };
    const expectedIntegrity = `sha384-${createHash("sha384")
      .update(moduleSource)
      .digest("base64")}`;
    assert.equal(
      payload.planDetail?.moduleManifest?.[specifier]?.integrity,
      expectedIntegrity,
    );
  } finally {
    processHandle.kill("SIGTERM");
    await onceExit(processHandle, 3000);
    await rm(tempDir, { recursive: true, force: true });
  }
});

test("e2e: playground api accepts inline runtime source module specifiers", async () => {
  const tempDir = await mkdtemp(
    path.join(os.tmpdir(), "renderify-e2e-playground-inline-source-"),
  );
  const port = await allocatePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const processHandle = startPlayground(port, {
    RENDERIFY_SECURITY_PROFILE: "trusted",
    RENDERIFY_SESSION_FILE: path.join(tempDir, "session.json"),
  });

  try {
    await waitForHealth(`${baseUrl}/api/health`, 10000);

    const response = await fetchJson(`${baseUrl}/api/plan`, {
      method: "POST",
      body: {
        plan: {
          specVersion: "runtime-plan/v1",
          id: "playground_inline_source_plan",
          version: 1,
          root: {
            type: "component",
            module: "inline://todo-app-source",
            exportName: "TodoApp",
            props: {},
          },
          imports: ["inline://todo-app-source"],
          capabilities: {
            domWrite: true,
            allowedModules: ["inline://todo-app-source"],
          },
          source: {
            language: "js",
            runtime: "renderify",
            exportName: "TodoApp",
            code: [
              "export function TodoApp() {",
              '  return { type: "element", tag: "section", children: [{ type: "text", value: "inline source ok" }] };',
              "}",
            ].join("\n"),
          },
        },
      },
    });

    assert.equal(response.status, 200);
    const payload = response.body as {
      html?: unknown;
      diagnostics?: Array<{
        code?: unknown;
      }>;
    };
    assert.match(String(payload.html ?? ""), /inline source ok/);
    assert.ok(
      !(payload.diagnostics ?? []).some(
        (diagnostic) => diagnostic.code === "SECURITY_POLICY_VIOLATION",
      ),
    );
  } finally {
    processHandle.kill("SIGTERM");
    await onceExit(processHandle, 3000);
    await rm(tempDir, { recursive: true, force: true });
  }
});

test("e2e: playground hash plan64 auto-renders on load", async () => {
  const tempDir = await mkdtemp(
    path.join(os.tmpdir(), "renderify-e2e-playground-hash-plan64-"),
  );
  const port = await allocatePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const processHandle = startPlayground(port, {
    RENDERIFY_SESSION_FILE: path.join(tempDir, "session.json"),
  });

  let browser: Browser | undefined;

  try {
    await waitForHealth(`${baseUrl}/api/health`, 10000);

    browser = await chromium.launch({ headless: true });

    const page = await browser.newPage();
    const plan = {
      specVersion: "runtime-plan/v1",
      id: "playground_hash_plan64",
      version: 1,
      capabilities: {
        domWrite: true,
      },
      root: {
        type: "element",
        tag: "section",
        children: [
          {
            type: "text",
            value: "Hello from plan64 hash",
          },
        ],
      },
    };
    const plan64 = toBase64Url(JSON.stringify(plan));

    await page.goto(`${baseUrl}/#plan64=${plan64}`, {
      waitUntil: "networkidle",
    });

    await page.waitForFunction(() => {
      const status = document.getElementById("status")?.textContent ?? "";
      return (
        status.includes("Hash payload rendered.") ||
        status.includes("Hash payload render failed.")
      );
    });

    const status = await page.textContent("#status");
    assert.match(status ?? "", /Hash payload rendered./);

    const htmlOutput = await page.textContent("#html-output");
    assert.match(htmlOutput ?? "", /Hello from plan64 hash/);

    const planEditorValue = await page.inputValue("#plan-editor");
    const parsed = JSON.parse(planEditorValue) as { id?: string };
    assert.equal(parsed.id, "playground_hash_plan64");
  } finally {
    await browser?.close();
    processHandle.kill("SIGTERM");
    await onceExit(processHandle, 3000);
    await rm(tempDir, { recursive: true, force: true });
  }
});

test("e2e: playground hash source renders server output without browser re-execution", async () => {
  const tempDir = await mkdtemp(
    path.join(os.tmpdir(), "renderify-e2e-playground-hash-js64-"),
  );
  const port = await allocatePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const processHandle = startPlayground(port, {
    RENDERIFY_SECURITY_PROFILE: "trusted",
    RENDERIFY_SESSION_FILE: path.join(tempDir, "session.json"),
  });

  let browser: Browser | undefined;

  try {
    await waitForHealth(`${baseUrl}/api/health`, 10000);

    browser = await chromium.launch({ headless: true });

    const page = await browser.newPage();
    await page.addInitScript(() => {
      const root = window as typeof window & {
        __renderifyCreatedBlobUrls?: number;
      };
      root.__renderifyCreatedBlobUrls = 0;
      const originalCreateObjectURL = URL.createObjectURL.bind(URL);
      Object.defineProperty(URL, "createObjectURL", {
        configurable: true,
        value: (...args: Parameters<typeof URL.createObjectURL>) => {
          root.__renderifyCreatedBlobUrls =
            (root.__renderifyCreatedBlobUrls ?? 0) + 1;
          return originalCreateObjectURL(...args);
        },
      });
    });
    const sourceCode = [
      "if (typeof document !== 'undefined') {",
      "  document.documentElement.dataset.renderifySourceReexecuted = 'true';",
      "}",
      "export default () => ({",
      "  type: 'element',",
      "  tag: 'section',",
      "  children: [{ type: 'text', value: 'Hello from js64 hash source' }],",
      "});",
    ].join("\n");
    const source64 = toBase64Url(sourceCode);

    await page.goto(
      `${baseUrl}/#js64=${source64}&runtime=renderify&id=playground_hash_source_js64`,
      {
        waitUntil: "networkidle",
      },
    );

    await page.waitForFunction(() => {
      const status = document.getElementById("status")?.textContent ?? "";
      return (
        status.includes("Hash payload rendered.") ||
        status.includes("Hash payload render failed.")
      );
    });

    const status = await page.textContent("#status");
    assert.match(status ?? "", /Hash payload rendered./);

    const htmlOutput = await page.textContent("#html-output");
    assert.match(htmlOutput ?? "", /Hello from js64 hash source/);

    const planEditorValue = await page.inputValue("#plan-editor");
    const parsed = JSON.parse(planEditorValue) as {
      id?: string;
      source?: {
        language?: string;
        runtime?: string;
      };
    };

    assert.equal(parsed.id, "playground_hash_source_js64");
    assert.equal(parsed.source?.language, "js");
    assert.equal(parsed.source?.runtime, "renderify");

    const browserExecution = await page.evaluate(() => ({
      marker: document.documentElement.dataset.renderifySourceReexecuted,
      blobUrls:
        (
          window as typeof window & {
            __renderifyCreatedBlobUrls?: number;
          }
        ).__renderifyCreatedBlobUrls ?? 0,
    }));
    assert.equal(browserExecution.marker, undefined);
    assert.equal(browserExecution.blobUrls, 0);
  } finally {
    await browser?.close();
    processHandle.kill("SIGTERM");
    await onceExit(processHandle, 3000);
    await rm(tempDir, { recursive: true, force: true });
  }
});

test("e2e: trusted playground mounts interactive Material UI JSX", async () => {
  const tempDir = await mkdtemp(
    path.join(os.tmpdir(), "renderify-e2e-playground-mui-browser-"),
  );
  const port = await allocatePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const processHandle = startPlayground(port, {
    RENDERIFY_SECURITY_PROFILE: "trusted",
    RENDERIFY_RUNTIME_MAX_EXECUTION_MS: "30000",
    RENDERIFY_SESSION_FILE: path.join(tempDir, "session.json"),
  });

  let browser: Browser | undefined;

  try {
    await waitForHealth(`${baseUrl}/api/health`, 10000);
    browser = await chromium.launch({ headless: true });
    const page = await browser.newPage();
    const pageErrors: string[] = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));

    await page.goto(baseUrl, { waitUntil: "domcontentloaded" });
    const plan = {
      specVersion: "runtime-plan/v1",
      id: "playground_mui_browser_interaction",
      version: 1,
      root: {
        type: "element",
        tag: "section",
        children: [{ type: "text", value: "server fallback" }],
      },
      imports: ["preact/hooks", "@mui/material"],
      moduleManifest: {
        "preact/hooks": {
          resolvedUrl:
            "https://ga.jspm.io/npm:preact@10.28.3/hooks/dist/hooks.mjs",
          version: "10.28.3",
        },
        "@mui/material": {
          resolvedUrl: "https://ga.jspm.io/npm:@mui/material@9.2.0/index.mjs",
          version: "9.2.0",
        },
      },
      capabilities: {
        domWrite: true,
        allowedModules: ["preact/hooks", "@mui/material"],
      },
      source: {
        language: "jsx",
        runtime: "preact",
        code: [
          'import { useState } from "preact/hooks";',
          'import { Button, Stack, TextField } from "@mui/material";',
          "export default function TodoApp() {",
          '  const [draft, setDraft] = useState("");',
          "  const [todos, setTodos] = useState([]);",
          "  const addTodo = () => {",
          "    const text = draft.trim();",
          "    if (!text) return;",
          "    setTodos((current) => [...current, text]);",
          '    setDraft("");',
          "  };",
          "  return (",
          "    <Stack>",
          '      <TextField label="Task" value={draft} onInput={(event) => setDraft(event.currentTarget.value)} />',
          '      <Button variant="contained" onClick={addTodo}>Add</Button>',
          "      {todos.map((todo) => <div key={todo}>{todo}</div>)}",
          "    </Stack>",
          "  );",
          "}",
        ].join("\n"),
      },
    };

    await page.fill("#plan-editor", JSON.stringify(plan));
    await page.click("#run-plan");
    await page.waitForFunction(
      () => document.getElementById("status")?.textContent === "Plan rendered.",
      undefined,
      { timeout: 90000 },
    );

    assert.equal(
      await page.getAttribute("#html-output", "data-runtime"),
      "react",
    );
    const addButton = page.locator("#html-output button", { hasText: "Add" });
    assert.equal(
      await addButton.evaluate(
        (element) => getComputedStyle(element).backgroundColor,
      ),
      "rgb(25, 118, 210)",
    );
    await page.fill("#html-output input[type=text]", "browser interaction");
    await addButton.click();
    await page.waitForFunction(() =>
      document
        .getElementById("html-output")
        ?.textContent?.includes("browser interaction"),
    );
    assert.deepEqual(pageErrors, []);
  } finally {
    await browser?.close();
    processHandle.kill("SIGTERM");
    await onceExit(processHandle, 3000);
    await rm(tempDir, { recursive: true, force: true });
  }
});

test("e2e: framework adapters mount, update, unmount and fallback in browser", async () => {
  const e2eTempRoot = path.join(REPO_ROOT, ".tmp");
  await mkdir(e2eTempRoot, { recursive: true });
  const tempDir = await mkdtemp(
    path.join(e2eTempRoot, "renderify-e2e-framework-adapters-"),
  );
  const harnessSourcePath = path.join(tempDir, "framework-adapters-harness.ts");
  const harnessBundlePath = path.join(tempDir, "framework-adapters-harness.js");
  const port = await allocatePort();
  const baseUrl = `http://127.0.0.1:${port}`;

  let browser: Browser | undefined;
  let closeHarnessServer: (() => Promise<void>) | undefined;

  try {
    const runtimeFrameworkAdaptersPath = path
      .join(REPO_ROOT, "packages", "runtime", "src", "framework-adapters.ts")
      .replace(/\\/g, "/");
    const harnessSource = FRAMEWORK_ADAPTERS_HARNESS_SOURCE.replace(
      "__RUNTIME_FRAMEWORK_ADAPTERS_PATH__",
      runtimeFrameworkAdaptersPath,
    );

    await writeFile(harnessSourcePath, harnessSource, "utf8");

    const esbuildResult = await runCommand("pnpm", [
      "exec",
      "esbuild",
      harnessSourcePath,
      "--bundle",
      "--format=esm",
      "--platform=browser",
      "--target=es2022",
      `--outfile=${harnessBundlePath}`,
    ]);
    assert.equal(esbuildResult.code, 0, esbuildResult.stderr);

    const fsPromises = await import("node:fs/promises");
    const harnessBundle = await fsPromises.readFile(harnessBundlePath, "utf8");

    closeHarnessServer = await startFrameworkAdapterHarnessServer({
      port,
      harnessBundle,
    });

    browser = await chromium.launch({ headless: true });

    const page = await browser.newPage();
    await page.goto(baseUrl, {
      waitUntil: "networkidle",
    });

    const report = (await page.evaluate(async () => {
      // @ts-expect-error runtime-served test harness module
      const harness = await import("/adapter-harness.js");
      return await harness.runFrameworkAdapterE2E();
    })) as {
      vue: {
        firstText: string;
        secondText: string;
        finalText: string;
        trace: string[];
        fallbackText: string;
        fallbackError: string | null;
      };
      solid: {
        firstText: string;
        secondText: string;
        finalText: string;
        trace: string[];
        fallbackText: string;
        fallbackError: string | null;
      };
      svelte: {
        firstText: string;
        secondText: string;
        finalText: string;
        trace: string[];
        fallbackText: string;
        fallbackError: string | null;
      };
    };

    assert.deepEqual(report.vue.trace, [
      "mount:one",
      "unmount:one",
      "mount:two",
      "unmount:two",
    ]);
    assert.equal(report.vue.firstText, "vue:one");
    assert.equal(report.vue.secondText, "vue:two");
    assert.equal(report.vue.finalText, "vue-complete");
    assert.equal(report.vue.fallbackText, "vue-fallback");
    assert.match(report.vue.fallbackError ?? "", /vue loader failed/);

    assert.deepEqual(report.solid.trace, [
      "mount:solid:one",
      "unmount:solid:one",
      "mount:solid:two",
      "unmount:solid:two",
    ]);
    assert.equal(report.solid.firstText, "solid:one");
    assert.equal(report.solid.secondText, "solid:two");
    assert.equal(report.solid.finalText, "solid-complete");
    assert.equal(report.solid.fallbackText, "solid-fallback");
    assert.match(report.solid.fallbackError ?? "", /solid loader failed/);

    assert.deepEqual(report.svelte.trace, [
      "mount:one",
      "unmount:one",
      "mount:two",
      "unmount:two",
    ]);
    assert.equal(report.svelte.firstText, "svelte:one");
    assert.equal(report.svelte.secondText, "svelte:two");
    assert.equal(report.svelte.finalText, "svelte-complete");
    assert.equal(report.svelte.fallbackText, "svelte-fallback");
    assert.match(report.svelte.fallbackError ?? "", /svelte loader failed/);
  } finally {
    await browser?.close();
    if (closeHarnessServer) {
      await closeHarnessServer();
    }
    await rm(tempDir, { recursive: true, force: true });
  }
});

test("e2e: renderPlanInBrowser covers auto-pin-latest and manifest-only modes", async () => {
  const e2eTempRoot = path.join(REPO_ROOT, ".tmp");
  await mkdir(e2eTempRoot, { recursive: true });
  const tempDir = await mkdtemp(
    path.join(e2eTempRoot, "renderify-e2e-autopin-manifest-modes-"),
  );
  const harnessSourcePath = path.join(tempDir, "autopin-manifest-harness.ts");
  const harnessBundlePath = path.join(tempDir, "autopin-manifest-harness.js");
  const port = await allocatePort();
  const baseUrl = `http://127.0.0.1:${port}`;

  let browser: Browser | undefined;
  let closeHarnessServer: (() => Promise<void>) | undefined;

  try {
    const runtimeIndexPath = path
      .join(REPO_ROOT, "packages", "runtime", "src", "index.ts")
      .replace(/\\/g, "/");
    const harnessSource = AUTOPIN_MANIFEST_HARNESS_SOURCE.replace(
      "__RUNTIME_INDEX_PATH__",
      runtimeIndexPath,
    );

    await writeFile(harnessSourcePath, harnessSource, "utf8");

    const esbuildResult = await runCommand("pnpm", [
      "exec",
      "esbuild",
      harnessSourcePath,
      "--bundle",
      "--format=esm",
      "--platform=browser",
      "--target=es2022",
      `--outfile=${harnessBundlePath}`,
    ]);
    assert.equal(esbuildResult.code, 0, esbuildResult.stderr);

    const fsPromises = await import("node:fs/promises");
    const harnessBundle = await fsPromises.readFile(harnessBundlePath, "utf8");

    closeHarnessServer = await startAutoPinManifestHarnessServer({
      port,
      harnessBundle,
    });

    browser = await chromium.launch({ headless: true });

    const page = await browser.newPage();
    await page.goto(baseUrl, {
      waitUntil: "networkidle",
    });

    const report = (await page.evaluate(async () => {
      // @ts-expect-error runtime-served test harness module
      const harness = await import("/auto-pin-harness.js");
      return await harness.runAutoPinManifestE2E(window.location.origin);
    })) as {
      autoPinHtml: string;
      autoPinDiagnostics: string[];
      autoPinSecuritySafe: boolean;
      manifestOnlyHtml: string;
      manifestOnlyDiagnostics: string[];
      manifestOnlySecuritySafe: boolean;
    };

    assert.match(report.autoPinHtml, /Today:\s*1970-01-01/);
    assert.doesNotMatch(report.autoPinHtml, /fallback root/);
    assert.equal(
      report.autoPinDiagnostics.includes("RUNTIME_MANIFEST_MISSING"),
      false,
    );
    assert.equal(report.autoPinSecuritySafe, true);

    assert.match(report.manifestOnlyHtml, /Today:\s*1970-01-01/);
    assert.doesNotMatch(report.manifestOnlyHtml, /fallback root/);
    assert.equal(
      report.manifestOnlyDiagnostics.includes("RUNTIME_MANIFEST_MISSING"),
      false,
    );
    assert.equal(report.manifestOnlySecuritySafe, true);
  } finally {
    await browser?.close();
    if (closeHarnessServer) {
      await closeHarnessServer();
    }
    await rm(tempDir, { recursive: true, force: true });
  }
});

function toBase64Url(value: string): string {
  return Buffer.from(value, "utf8").toString("base64url");
}

async function runCli(
  args: string[],
  envOverrides: Record<string, string>,
): Promise<CommandResult> {
  return new Promise<CommandResult>((resolve) => {
    const child = spawn(
      process.execPath,
      [TSX_CLI, RENDERIFY_CLI_ENTRY, ...args],
      {
        cwd: REPO_ROOT,
        env: {
          ...process.env,
          ...envOverrides,
        },
        stdio: "pipe",
      },
    );

    let stdout = "";
    let stderr = "";

    child.stdout.on("data", (chunk: Buffer | string) => {
      stdout += String(chunk);
    });
    child.stderr.on("data", (chunk: Buffer | string) => {
      stderr += String(chunk);
    });

    child.on("close", (code) => {
      resolve({
        code: code ?? -1,
        stdout,
        stderr,
      });
    });
  });
}

function startPlayground(
  port: number,
  envOverrides: Record<string, string>,
): ChildProcessWithoutNullStreams {
  return spawn(
    process.execPath,
    [TSX_CLI, RENDERIFY_CLI_ENTRY, "playground", String(port)],
    {
      cwd: REPO_ROOT,
      env: {
        ...process.env,
        ...envOverrides,
      },
      stdio: "pipe",
    },
  );
}

async function waitForHealth(url: string, timeoutMs: number): Promise<void> {
  const started = Date.now();
  // eslint-disable-next-line no-constant-condition
  while (true) {
    try {
      const response = await fetch(url);
      if (response.ok) {
        return;
      }
    } catch {
      // ignore and retry
    }

    if (Date.now() - started > timeoutMs) {
      throw new Error(`playground health check timed out: ${url}`);
    }

    await sleep(120);
  }
}

async function waitForTextInOutput(
  predicate: () => boolean,
  timeoutMs: number,
  label: string,
): Promise<void> {
  const started = Date.now();
  // eslint-disable-next-line no-constant-condition
  while (true) {
    if (predicate()) {
      return;
    }

    if (Date.now() - started > timeoutMs) {
      throw new Error(`timed out waiting for ${label}`);
    }

    await sleep(80);
  }
}

async function fetchJson(
  url: string,
  input: {
    method: "GET" | "POST";
    body?: Record<string, unknown>;
  },
): Promise<{ status: number; body: unknown }> {
  const response = await fetch(url, {
    method: input.method,
    headers: {
      "content-type": "application/json",
    },
    body: input.body ? JSON.stringify(input.body) : undefined,
  });

  const body = (await response.json()) as unknown;
  return {
    status: response.status,
    body,
  };
}

async function fetchNdjson(
  url: string,
  body: Record<string, unknown>,
): Promise<Array<Record<string, unknown>>> {
  const response = await fetch(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    throw new Error(`NDJSON request failed with status ${response.status}`);
  }

  const text = await response.text();
  const lines = text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  return lines.map((line) => JSON.parse(line) as Record<string, unknown>);
}

async function startFakeOpenAIServer(
  port: number,
  options: { responsePadding?: string } = {},
): Promise<{
  requests: Record<string, unknown>[];
  close: () => Promise<void>;
}> {
  const requests: Record<string, unknown>[] = [];
  const plan = {
    id: "fake_openai_plan",
    version: 1,
    capabilities: {
      domWrite: true,
    },
    root: {
      type: "element",
      tag: "section",
      children: [
        {
          type: "text",
          value: "OpenAI provider plan",
        },
      ],
    },
  };

  const server = createServer(
    (req: IncomingMessage, res: ServerResponse): void => {
      void (async () => {
        const method = (req.method ?? "GET").toUpperCase();
        const pathName = new URL(req.url ?? "/", "http://127.0.0.1").pathname;

        if (method !== "POST" || pathName !== "/v1/chat/completions") {
          sendJson(res, 404, { error: { message: "not found" } });
          return;
        }

        const body = await readJsonRequest(req);
        requests.push(body);

        sendJson(res, 200, {
          id: "chatcmpl_e2e_openai",
          model: body.model,
          ...(options.responsePadding
            ? { debug_padding: options.responsePadding }
            : {}),
          usage: {
            total_tokens: 64,
          },
          choices: [
            {
              message: {
                content: JSON.stringify(plan),
              },
            },
          ],
        });
      })().catch((error: unknown) => {
        sendJson(res, 500, {
          error: {
            message: error instanceof Error ? error.message : String(error),
          },
        });
      });
    },
  );

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });

  return {
    requests,
    close: () => closeServer(server),
  };
}

async function startFakeCodexServer(port: number): Promise<{
  requests: Record<string, unknown>[];
  close: () => Promise<void>;
}> {
  const requests: Record<string, unknown>[] = [];
  const plan = {
    id: "fake_codex_plan",
    version: 1,
    capabilities: {
      domWrite: true,
    },
    root: {
      type: "element",
      tag: "section",
      children: [
        {
          type: "text",
          value: "Codex provider plan",
        },
      ],
    },
  };

  const server = createServer(
    (req: IncomingMessage, res: ServerResponse): void => {
      void (async () => {
        const method = (req.method ?? "GET").toUpperCase();
        const pathName = new URL(req.url ?? "/", "http://127.0.0.1").pathname;

        if (method !== "POST" || pathName !== "/backend-api/codex/responses") {
          sendJson(res, 404, { error: { message: "not found" } });
          return;
        }

        const body = await readJsonRequest(req);
        requests.push(body);

        if (!Array.isArray(body.input)) {
          sendJson(res, 400, { detail: "Input must be a list" });
          return;
        }

        if (
          typeof body.instructions !== "string" ||
          body.instructions.trim().length === 0
        ) {
          sendJson(res, 400, { detail: "Instructions are required" });
          return;
        }

        if (body.stream !== true) {
          sendJson(res, 400, { detail: "Stream must be set to true" });
          return;
        }

        sendSse(res, [
          {
            type: "response.completed",
            response: {
              id: "resp_e2e_codex",
              model: "gpt-5.5",
              usage: {
                total_tokens: 64,
              },
              output_text: JSON.stringify(plan),
            },
          },
        ]);
      })().catch((error: unknown) => {
        sendJson(res, 500, {
          error: {
            message: error instanceof Error ? error.message : String(error),
          },
        });
      });
    },
  );

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });

  return {
    requests,
    close: () => closeServer(server),
  };
}

async function startFakeOpenAIServerSourceRuntimePlan(port: number): Promise<{
  requests: Record<string, unknown>[];
  close: () => Promise<void>;
}> {
  const requests: Record<string, unknown>[] = [];
  const plan = {
    specVersion: "runtime-plan/v1",
    id: "fake_openai_source_runtime_plan",
    version: 1,
    capabilities: {
      domWrite: true,
    },
    root: {
      type: "element",
      tag: "section",
      children: [
        {
          type: "text",
          value: "fallback root",
        },
      ],
    },
    source: {
      language: "js",
      runtime: "renderify",
      exportName: "default",
      code: [
        "import { useState } from 'preact/hooks';",
        "export default function App() {",
        "  return {",
        "    type: 'element',",
        "    tag: 'section',",
        "    children: [{ type: 'text', value: 'source runtime root' }],",
        "  };",
        "}",
      ].join("\n"),
    },
  };

  const server = createServer(
    (req: IncomingMessage, res: ServerResponse): void => {
      void (async () => {
        const method = (req.method ?? "GET").toUpperCase();
        const pathName = new URL(req.url ?? "/", "http://127.0.0.1").pathname;

        if (method !== "POST" || pathName !== "/v1/chat/completions") {
          sendJson(res, 404, { error: { message: "not found" } });
          return;
        }

        const body = await readJsonRequest(req);
        requests.push(body);

        sendJson(res, 200, {
          id: "chatcmpl_e2e_openai_source_runtime",
          model: body.model,
          usage: {
            total_tokens: 128,
          },
          choices: [
            {
              message: {
                content: JSON.stringify(plan),
              },
            },
          ],
        });
      })().catch((error: unknown) => {
        sendJson(res, 500, {
          error: {
            message: error instanceof Error ? error.message : String(error),
          },
        });
      });
    },
  );

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });

  return {
    requests,
    close: () => closeServer(server),
  };
}

async function startFakeOpenAIServerStructuredInvalidResponse(
  port: number,
): Promise<{
  requests: Record<string, unknown>[];
  close: () => Promise<void>;
}> {
  const requests: Record<string, unknown>[] = [];
  const fallbackPlan = {
    id: "fake_openai_fallback_plan",
    version: 1,
    capabilities: {
      domWrite: true,
    },
    root: {
      type: "element",
      tag: "section",
      children: [
        {
          type: "text",
          value: "fallback plan response",
        },
      ],
    },
  };

  const structuredInvalidPayload = {
    id: "invalid",
    version: 0,
    capabilities: {},
    root: {
      type: "invalid-node-type",
    },
  };

  const server = createServer(
    (req: IncomingMessage, res: ServerResponse): void => {
      void (async () => {
        const method = (req.method ?? "GET").toUpperCase();
        const pathName = new URL(req.url ?? "/", "http://127.0.0.1").pathname;

        if (method !== "POST" || pathName !== "/v1/chat/completions") {
          sendJson(res, 404, { error: { message: "not found" } });
          return;
        }

        const body = await readJsonRequest(req);
        requests.push(body);

        const isStructured =
          typeof body.response_format === "object" &&
          body.response_format !== null;
        const content = isStructured
          ? JSON.stringify(structuredInvalidPayload)
          : JSON.stringify(fallbackPlan);

        sendJson(res, 200, {
          id: "chatcmpl_e2e_openai_structured_invalid",
          model: body.model,
          usage: {
            total_tokens: 64,
          },
          choices: [
            {
              message: {
                content,
              },
            },
          ],
        });
      })().catch((error: unknown) => {
        sendJson(res, 500, {
          error: {
            message: error instanceof Error ? error.message : String(error),
          },
        });
      });
    },
  );

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });

  return {
    requests,
    close: () => closeServer(server),
  };
}

async function startFakeGoogleServer(port: number): Promise<{
  requests: Array<{ headers: Headers; body: Record<string, unknown> }>;
  close: () => Promise<void>;
}> {
  const requests: Array<{ headers: Headers; body: Record<string, unknown> }> =
    [];
  const plan = {
    id: "fake_google_plan",
    version: 1,
    capabilities: {
      domWrite: true,
    },
    root: {
      type: "element",
      tag: "section",
      children: [
        {
          type: "text",
          value: "Google provider plan",
        },
      ],
    },
  };

  const server = createServer(
    (req: IncomingMessage, res: ServerResponse): void => {
      void (async () => {
        const method = (req.method ?? "GET").toUpperCase();
        const pathName = new URL(req.url ?? "/", "http://127.0.0.1").pathname;

        if (
          method !== "POST" ||
          pathName !== "/v1beta/models/gemini-2.5-flash:generateContent"
        ) {
          sendJson(res, 404, { error: { message: "not found" } });
          return;
        }

        const body = await readJsonRequest(req);
        requests.push({
          headers: new Headers(req.headers as HeadersInit),
          body,
        });

        sendJson(res, 200, {
          modelVersion: "gemini-2.5-flash",
          usageMetadata: {
            totalTokenCount: 48,
          },
          candidates: [
            {
              finishReason: "STOP",
              content: {
                parts: [
                  {
                    text: JSON.stringify(plan),
                  },
                ],
              },
            },
          ],
        });
      })().catch((error: unknown) => {
        sendJson(res, 500, {
          error: {
            message: error instanceof Error ? error.message : String(error),
          },
        });
      });
    },
  );

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });

  return {
    requests,
    close: () => closeServer(server),
  };
}

const allocatedPorts = new Set<number>();

async function allocatePort(): Promise<number> {
  const { createServer } = await import("node:net");

  return new Promise<number>((resolve, reject) => {
    const attempt = () => {
      const server = createServer();

      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => {
        const address = server.address();
        if (!address || typeof address === "string") {
          reject(new Error("failed to allocate port"));
          return;
        }

        const port = address.port;
        server.close((closeError) => {
          if (closeError) {
            reject(closeError);
            return;
          }

          if (allocatedPorts.has(port)) {
            attempt();
            return;
          }

          allocatedPorts.add(port);
          resolve(port);
        });
      });
    };

    attempt();
  });
}

async function onceExit(
  child: ChildProcessWithoutNullStreams,
  timeoutMs: number,
): Promise<void> {
  if (child.exitCode !== null) {
    return;
  }

  await Promise.race([
    new Promise<void>((resolve) => {
      child.once("exit", () => resolve());
    }),
    sleep(timeoutMs),
  ]);
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.statusCode = status;
  res.setHeader("content-type", "application/json; charset=utf-8");
  res.setHeader("content-length", Buffer.byteLength(body));
  res.end(body);
}

function sendSse(res: ServerResponse, payloads: unknown[]): void {
  const body = payloads
    .map(
      (payload) =>
        `event: response.completed\ndata: ${JSON.stringify(payload)}\n\n`,
    )
    .join("");
  res.statusCode = 200;
  res.setHeader("content-type", "text/event-stream; charset=utf-8");
  res.setHeader("content-length", Buffer.byteLength(body));
  res.end(body);
}

async function readJsonRequest(
  req: IncomingMessage,
): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }

  if (chunks.length === 0) {
    return {};
  }

  return JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<
    string,
    unknown
  >;
}

function codexAccessToken(accountId: string): string {
  const header = base64UrlEncode({ alg: "none", typ: "JWT" });
  const payload = base64UrlEncode({
    "https://api.openai.com/auth": {
      chatgpt_account_id: accountId,
    },
  });
  return `${header}.${payload}.signature`;
}

function base64UrlEncode(payload: unknown): string {
  return Buffer.from(JSON.stringify(payload), "utf8")
    .toString("base64")
    .replace(/=/g, "")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");
}

async function closeServer(server: Server): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => {
      if (error) {
        reject(error);
        return;
      }

      resolve();
    });
  });
}

async function runCommand(
  command: string,
  args: string[],
): Promise<CommandResult> {
  return new Promise<CommandResult>((resolve) => {
    const child = spawn(command, args, {
      cwd: REPO_ROOT,
      env: process.env,
      stdio: "pipe",
    });

    let stdout = "";
    let stderr = "";

    child.stdout.on("data", (chunk: Buffer | string) => {
      stdout += String(chunk);
    });
    child.stderr.on("data", (chunk: Buffer | string) => {
      stderr += String(chunk);
    });

    child.on("close", (code) => {
      resolve({
        code: code ?? -1,
        stdout,
        stderr,
      });
    });
  });
}

async function startFrameworkAdapterHarnessServer(input: {
  port: number;
  harnessBundle: string;
}): Promise<() => Promise<void>> {
  const html = [
    "<!doctype html>",
    "<html>",
    "  <head>",
    '    <meta charset="utf-8" />',
    "    <title>Renderify Framework Adapter E2E</title>",
    "  </head>",
    "  <body>",
    '    <main id="app"></main>',
    "  </body>",
    "</html>",
  ].join("\n");

  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");

    if (req.method === "GET" && url.pathname === "/") {
      const body = Buffer.from(html, "utf8");
      res.statusCode = 200;
      res.setHeader("content-type", "text/html; charset=utf-8");
      res.setHeader("content-length", body.length);
      res.end(body);
      return;
    }

    if (req.method === "GET" && url.pathname === "/adapter-harness.js") {
      const body = Buffer.from(input.harnessBundle, "utf8");
      res.statusCode = 200;
      res.setHeader("content-type", "text/javascript; charset=utf-8");
      res.setHeader("content-length", body.length);
      res.end(body);
      return;
    }

    const notFound = Buffer.from("not found", "utf8");
    res.statusCode = 404;
    res.setHeader("content-type", "text/plain; charset=utf-8");
    res.setHeader("content-length", notFound.length);
    res.end(notFound);
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(input.port, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });

  return () => closeServer(server);
}

async function startAutoPinManifestHarnessServer(input: {
  port: number;
  harnessBundle: string;
}): Promise<() => Promise<void>> {
  const html = [
    "<!doctype html>",
    "<html>",
    "  <head>",
    '    <meta charset="utf-8" />',
    "    <title>Renderify AutoPin Manifest E2E</title>",
    "  </head>",
    "  <body>",
    '    <main id="app"></main>',
    "  </body>",
    "</html>",
  ].join("\n");

  const formatModuleSource = [
    "export function format(input, pattern = 'yyyy-MM-dd') {",
    "  const value = input instanceof Date ? input : new Date(input);",
    "  if (pattern !== 'yyyy-MM-dd') {",
    "    throw new Error('unsupported format pattern: ' + pattern);",
    "  }",
    "  return value.toISOString().slice(0, 10);",
    "}",
  ].join("\n");

  const packageJsonSource = JSON.stringify({
    name: "date-fns",
    version: "4.1.0",
    exports: {
      ".": {
        import: {
          default: "./index.js",
        },
      },
      "./format": {
        import: {
          default: "./format.js",
        },
      },
    },
  });

  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");

    if (req.method === "GET" && url.pathname === "/") {
      const body = Buffer.from(html, "utf8");
      res.statusCode = 200;
      res.setHeader("content-type", "text/html; charset=utf-8");
      res.setHeader("content-length", body.length);
      res.end(body);
      return;
    }

    if (req.method === "GET" && url.pathname === "/auto-pin-harness.js") {
      const body = Buffer.from(input.harnessBundle, "utf8");
      res.statusCode = 200;
      res.setHeader("content-type", "text/javascript; charset=utf-8");
      res.setHeader("content-length", body.length);
      res.end(body);
      return;
    }

    if (req.method === "GET" && url.pathname === "/npm:date-fns") {
      const body = Buffer.from("4.1.0", "utf8");
      res.statusCode = 200;
      res.setHeader("content-type", "text/plain; charset=utf-8");
      res.setHeader("content-length", body.length);
      res.end(body);
      return;
    }

    if (
      req.method === "GET" &&
      url.pathname === "/npm:date-fns@4.1.0/package.json"
    ) {
      const body = Buffer.from(packageJsonSource, "utf8");
      res.statusCode = 200;
      res.setHeader("content-type", "application/json; charset=utf-8");
      res.setHeader("content-length", body.length);
      res.end(body);
      return;
    }

    if (
      req.method === "GET" &&
      url.pathname === "/npm:date-fns@4.1.0/format.js"
    ) {
      const body = Buffer.from(formatModuleSource, "utf8");
      res.statusCode = 200;
      res.setHeader("content-type", "text/javascript; charset=utf-8");
      res.setHeader("content-length", body.length);
      res.end(body);
      return;
    }

    const notFound = Buffer.from("not found", "utf8");
    res.statusCode = 404;
    res.setHeader("content-type", "text/plain; charset=utf-8");
    res.setHeader("content-length", notFound.length);
    res.end(notFound);
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(input.port, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });

  return () => closeServer(server);
}

const AUTOPIN_MANIFEST_HARNESS_SOURCE = `
import { JspmModuleLoader, renderPlanInBrowser } from "__RUNTIME_INDEX_PATH__";

const mountRoot = (id) => {
  const existing = document.getElementById(id);
  if (existing) {
    existing.remove();
  }

  const container = document.createElement("section");
  container.id = id;
  document.body.appendChild(container);
  return container;
};

const createPlan = (id, manifest) => ({
  specVersion: "runtime-plan/v1",
  id,
  version: 1,
  capabilities: {
    domWrite: true,
    maxExecutionMs: 8000,
  },
  root: {
    type: "element",
    tag: "section",
    children: [{ type: "text", value: "fallback root" }],
  },
  ...(manifest ? { moduleManifest: manifest } : {}),
  source: {
    language: "js",
    runtime: "renderify",
    code: [
      'import { format } from "date-fns/format";',
      "export default function App() {",
      "  return {",
      "    type: 'element',",
      "    tag: 'section',",
      "    children: [",
      "      { type: 'text', value: 'Today: ' + format(new Date(0), 'yyyy-MM-dd') },",
      "    ],",
      "  };",
      "}",
    ].join("\\n"),
  },
});

export async function runAutoPinManifestE2E(baseUrl) {
  const autoPinMount = mountRoot("auto-pin-mode");
  const autoPinLoader = new JspmModuleLoader({
    cdnBaseUrl: baseUrl,
  });
  const autoPinResult = await renderPlanInBrowser(
    createPlan("auto_pin_latest_default"),
    {
      target: autoPinMount,
      autoPinModuleLoader: autoPinLoader,
      autoPinFetchTimeoutMs: 4000,
      securityInitialization: { profile: "relaxed" },
      runtimeOptions: {
        moduleLoader: autoPinLoader,
        remoteFallbackCdnBases: [],
        remoteFetchTimeoutMs: 4000,
        remoteFetchRetries: 0,
        remoteFetchBackoffMs: 10,
      },
    },
  );

  const manifestOnlyMount = mountRoot("manifest-only-mode");
  const manifestOnlyLoader = new JspmModuleLoader({
    cdnBaseUrl: baseUrl,
  });
  const manifestOnlyResult = await renderPlanInBrowser(
    createPlan("manifest_only_mode", {
      "date-fns/format": {
        resolvedUrl: baseUrl + "/npm:date-fns@4.1.0/format.js",
        version: "4.1.0",
      },
    }),
    {
      target: manifestOnlyMount,
      autoPinLatestModuleManifest: false,
      securityInitialization: { profile: "relaxed" },
      runtimeOptions: {
        moduleLoader: manifestOnlyLoader,
        remoteFallbackCdnBases: [],
        remoteFetchTimeoutMs: 4000,
        remoteFetchRetries: 0,
        remoteFetchBackoffMs: 10,
      },
    },
  );

  return {
    autoPinHtml: autoPinMount.innerHTML,
    autoPinDiagnostics: autoPinResult.execution.diagnostics.map((item) => item.code),
    autoPinSecuritySafe: autoPinResult.security.safe,
    manifestOnlyHtml: manifestOnlyMount.innerHTML,
    manifestOnlyDiagnostics: manifestOnlyResult.execution.diagnostics.map(
      (item) => item.code,
    ),
    manifestOnlySecuritySafe: manifestOnlyResult.security.safe,
  };
}
`;

const FRAMEWORK_ADAPTERS_HARNESS_SOURCE = `
import { h, render } from "preact";
import {
  SolidAdapter,
  SvelteAdapter,
  VueAdapter,
} from "__RUNTIME_FRAMEWORK_ADAPTERS_PATH__";

const flushEffects = async () => {
  await new Promise((resolve) => setTimeout(resolve, 25));
  await new Promise((resolve) => setTimeout(resolve, 25));
};

const mountRoot = (id) => {
  const existing = document.getElementById(id);
  if (existing) {
    existing.remove();
  }

  const container = document.createElement("section");
  container.id = id;
  document.body.appendChild(container);
  return container;
};

async function runVueScenario() {
  const trace = [];
  const component = { name: "FakeVueComponent" };
  const mount = mountRoot("vue-root");

  const loadVue = async () => ({
    createApp(_component, props) {
      const label = String(props?.label ?? "");
      return {
        mount(target) {
          trace.push("mount:" + label);
          target.textContent = "vue:" + label;
        },
        unmount() {
          trace.push("unmount:" + label);
        },
      };
    },
  });

  render(
    h(VueAdapter, {
      component,
      props: { label: "one" },
      loadVue,
      fallbackText: "vue-fallback",
    }),
    mount,
  );
  await flushEffects();
  const firstText = mount.textContent ?? "";

  render(
    h(VueAdapter, {
      component,
      props: { label: "two" },
      loadVue,
      fallbackText: "vue-fallback",
    }),
    mount,
  );
  await flushEffects();
  const secondText = mount.textContent ?? "";

  render(h("div", null, "vue-complete"), mount);
  await flushEffects();
  const finalText = mount.textContent ?? "";

  const fallbackMount = mountRoot("vue-fallback-root");
  render(
    h(VueAdapter, {
      component,
      props: { label: "fallback" },
      loadVue: async () => {
        throw new Error("vue loader failed");
      },
      fallbackText: "vue-fallback",
    }),
    fallbackMount,
  );
  await flushEffects();
  const fallbackText = fallbackMount.textContent ?? "";
  const fallbackError =
    fallbackMount
      .querySelector("[data-renderify-framework='vue']")
      ?.getAttribute("data-renderify-framework-error") ?? null;

  render(h("div", null, "cleanup"), fallbackMount);
  await flushEffects();

  return {
    firstText,
    secondText,
    finalText,
    trace,
    fallbackText,
    fallbackError,
  };
}

async function runSolidScenario() {
  const trace = [];
  const mount = mountRoot("solid-root");
  const component = (props) => "solid:" + String(props?.label ?? "");

  const loadSolidWeb = async () => ({
    render(factory, target) {
      const output = String(factory());
      trace.push("mount:" + output);
      target.textContent = output;
      return () => {
        trace.push("unmount:" + output);
      };
    },
  });

  render(
    h(SolidAdapter, {
      component,
      props: { label: "one" },
      loadSolidWeb,
      fallbackText: "solid-fallback",
    }),
    mount,
  );
  await flushEffects();
  const firstText = mount.textContent ?? "";

  render(
    h(SolidAdapter, {
      component,
      props: { label: "two" },
      loadSolidWeb,
      fallbackText: "solid-fallback",
    }),
    mount,
  );
  await flushEffects();
  const secondText = mount.textContent ?? "";

  render(h("div", null, "solid-complete"), mount);
  await flushEffects();
  const finalText = mount.textContent ?? "";

  const fallbackMount = mountRoot("solid-fallback-root");
  render(
    h(SolidAdapter, {
      component,
      props: { label: "fallback" },
      loadSolidWeb: async () => {
        throw new Error("solid loader failed");
      },
      fallbackText: "solid-fallback",
    }),
    fallbackMount,
  );
  await flushEffects();
  const fallbackText = fallbackMount.textContent ?? "";
  const fallbackError =
    fallbackMount
      .querySelector("[data-renderify-framework='solid']")
      ?.getAttribute("data-renderify-framework-error") ?? null;

  render(h("div", null, "cleanup"), fallbackMount);
  await flushEffects();

  return {
    firstText,
    secondText,
    finalText,
    trace,
    fallbackText,
    fallbackError,
  };
}

async function runSvelteScenario() {
  const trace = [];
  const mount = mountRoot("svelte-root");

  class FakeSvelteComponent {
    constructor(options) {
      this.label = String(options.props?.label ?? "");
      this.target = options.target;
      trace.push("mount:" + this.label);
      this.target.textContent = "svelte:" + this.label;
    }

    $destroy() {
      trace.push("unmount:" + this.label);
    }
  }

  const loadSvelte = async () => ({ runtime: "fake" });

  render(
    h(SvelteAdapter, {
      component: FakeSvelteComponent,
      props: { label: "one" },
      loadSvelte,
      fallbackText: "svelte-fallback",
    }),
    mount,
  );
  await flushEffects();
  const firstText = mount.textContent ?? "";

  render(
    h(SvelteAdapter, {
      component: FakeSvelteComponent,
      props: { label: "two" },
      loadSvelte,
      fallbackText: "svelte-fallback",
    }),
    mount,
  );
  await flushEffects();
  const secondText = mount.textContent ?? "";

  render(h("div", null, "svelte-complete"), mount);
  await flushEffects();
  const finalText = mount.textContent ?? "";

  const fallbackMount = mountRoot("svelte-fallback-root");
  render(
    h(SvelteAdapter, {
      component: FakeSvelteComponent,
      props: { label: "fallback" },
      loadSvelte: async () => {
        throw new Error("svelte loader failed");
      },
      fallbackText: "svelte-fallback",
    }),
    fallbackMount,
  );
  await flushEffects();
  const fallbackText = fallbackMount.textContent ?? "";
  const fallbackError =
    fallbackMount
      .querySelector("[data-renderify-framework='svelte']")
      ?.getAttribute("data-renderify-framework-error") ?? null;

  render(h("div", null, "cleanup"), fallbackMount);
  await flushEffects();

  return {
    firstText,
    secondText,
    finalText,
    trace,
    fallbackText,
    fallbackError,
  };
}

export async function runFrameworkAdapterE2E() {
  return {
    vue: await runVueScenario(),
    solid: await runSolidScenario(),
    svelte: await runSvelteScenario(),
  };
}
`;
