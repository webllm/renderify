import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { isRuntimePlan } from "../../packages/ir/src/index";
import { parseDeclarativeMcpPlan } from "../../packages/mcp-app/src/index";

const TEMPLATE_DIR = path.join(process.cwd(), "templates/mcp-server");

interface RenderifyStructuredContent {
  renderify?: { plan?: unknown };
}

function readTasks(result: { structuredContent?: unknown }) {
  const plan = (result.structuredContent as RenderifyStructuredContent)
    ?.renderify?.plan;
  assert.ok(isRuntimePlan(plan), "tool result does not carry a RuntimePlan");
  // The same validator the MCP view applies before rendering.
  parseDeclarativeMcpPlan(plan);
  return (plan.state?.initial.tasks ?? []) as Array<{
    id: number;
    title: string;
    done: boolean;
  }>;
}

test("e2e: the MCP server template serves an interactive task board", async () => {
  const client = new Client({ name: "template-test", version: "1.0.0" });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["--import", "tsx", "src/server.ts"],
    cwd: TEMPLATE_DIR,
    stderr: "pipe",
  });
  await client.connect(transport);
  try {
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map((tool) => tool.name).sort(), [
      "add_task",
      "complete_task",
      "show_tasks",
    ]);
    const display = tools.find((tool) => tool.name === "show_tasks");
    assert.match(
      JSON.stringify(display?._meta ?? {}),
      /ui:\/\/renderify-task-board\/board/,
    );

    const shown = await client.callTool({ name: "show_tasks", arguments: {} });
    assert.equal(readTasks(shown).length, 2);

    const resource = await client.readResource({
      uri: "ui://renderify-task-board/board",
    });
    const html = String(
      (resource.contents[0] as { text?: string } | undefined)?.text ?? "",
    );
    assert.match(html, /add_task/);
    assert.match(html, /complete_task/);

    // What the view sends when the form is submitted and a row is completed.
    const added = await client.callTool({
      name: "add_task",
      arguments: { title: "Write the release notes" },
    });
    const afterAdd = readTasks(added);
    assert.equal(afterAdd.at(-1)?.title, "Write the release notes");

    const completed = await client.callTool({
      name: "complete_task",
      arguments: { id: afterAdd.at(-1)?.id },
    });
    assert.equal(readTasks(completed).at(-1)?.done, true);

    const invalid = await client.callTool({
      name: "add_task",
      arguments: { title: "" },
    });
    assert.equal(invalid.isError, true);
  } finally {
    await client.close();
  }
});

test("e2e: Next.js chat sends render_ui through Responses with the default or explicit model", async (t) => {
  const previous = process.env;
  process.env = { OPENAI_API_KEY: "template-test-key" };
  t.after(() => {
    process.env = previous;
  });
  const requests: unknown[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    requests.push({
      url: String(url),
      model: body.model,
      tool: body.tools?.[0]?.name,
      stream: body.stream,
    });
    const event = {
      type: "response.completed",
      response: {
        id: "resp_test",
        object: "response",
        status: "completed",
        created_at: 1700000000,
        model: body.model,
        output: [],
        usage: { input_tokens: 10, output_tokens: 0, total_tokens: 10 },
      },
    };
    return new Response(`data: ${JSON.stringify(event)}\n\ndata: [DONE]\n\n`, {
      headers: { "content-type": "text/event-stream" },
    });
  });
  const route = path.resolve("templates/nextjs-chat/app/api/chat/route.ts");
  const { POST } = await import(pathToFileURL(route).href);
  for (const model of ["gpt-6.1-terra", "custom-model"]) {
    if (model === "custom-model") process.env.OPENAI_MODEL = model;
    const response = await POST(
      new Request("https://example.test/api/chat", {
        method: "POST",
        body: JSON.stringify({
          messages: [
            {
              id: "1",
              role: "user",
              parts: [{ type: "text", text: "Build a counter" }],
            },
          ],
        }),
      }),
    );
    assert.match(await response.text(), /"type":"finish"/);
    assert.deepEqual(requests.splice(0), [
      {
        url: "https://api.openai.com/v1/responses",
        model,
        tool: "render_ui",
        stream: true,
      },
    ]);
  }
});
