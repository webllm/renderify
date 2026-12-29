# @renderify/llm

## 0.11.1

### Patch Changes

- dc73270: Upgrade the Anthropic default to `claude-sonnet-5-6`. Use automatic tool selection without sampling parameters and validate tool input or JSON locally. Sonnet 5.6 uses low effort and a default limit of 18,432 tokens to accommodate thinking. Explicit `maxTokens` limits still apply. Truncated responses now surface an error.
- 7c23281: Switch the OpenAI default from the retired GPT-5 mini to `gpt-6.1-terra`. At release, standard short-context prices per million tokens rise from $0.25 to $1 for input and from $2 to $5 for output. Remove or update explicit model pins in `RENDERIFY_LLM_MODEL`, provider options, or the Next.js template's `OPENAI_MODEL`. Custom model IDs still take precedence.
- 25a0226: Keep provider-specific credentials, endpoints, and model IDs together during app startup. `createRenderify()` now selects the interpreter configured by `RENDERIFY_LLM_PROVIDER`. Explicitly switching providers in code no longer inherits connection settings scoped to another provider.
- Updated dependencies [dc73270]
- Updated dependencies [7c23281]
- Updated dependencies [25a0226]
  - @renderify/core@0.11.1

## 0.11.0

### Minor Changes

- af7d8bf: Declarative plans can now build real forms and lists without source code.

  - New `each` and `if` RuntimeNodes repeat or conditionally render children, with loop variables (`{{todo.title}}`, `{{index}}`), item keys, and a 10,000-node expansion cap.
  - `bind` keeps an input, textarea, or select in sync with a state path; events from form controls carry their live value in `event.payload.value`; `onEnter` fires on Enter in a field.
  - `form` nodes render as inert containers with emulated submit: `onSubmit` receives the form's named fields. Password and file inputs are never captured.
  - New `remove` action, array-aware paths (`todos.2.done`), whole-segment path templates (`todos.{{event.payload.index}}.done`), and `{"$from"}` references at any depth in action values and event payloads, resolved when the event is handled.
  - MCP Apps pass those resolved payloads as tool arguments and debounce model-context updates from bound inputs.
  - The shared LLM schema, repair diagnostics, and system prompts teach models the new vocabulary.

- 0b2c7e6: Add one LLM contract for RuntimePlans to `@renderify/ir`: `RUNTIME_PLAN_JSON_SCHEMA` and `createRuntimePlanJsonSchema()`, `acceptRuntimePlanCandidate()`, and `diagnoseRuntimePlanCandidate()`. Every built-in provider now sends the same schema, accepts the same recoverable variants (such as a missing `id`), and returns the same specific diagnostics to the structured repair prompt. Previously only the OpenAI Codex provider normalized payloads and explained rejections, and the other providers' schemas had drifted apart.

### Patch Changes

- Updated dependencies [af7d8bf]
- Updated dependencies [0b2c7e6]
  - @renderify/ir@0.11.0
  - @renderify/core@0.11.0

## 0.10.0

### Minor Changes

- 99d8109, a78fd4b, 9d8a287, fdfcbe1, 2e33cfc, 1be185b: Align Codex
  structured output with the complete RuntimePlan contract. The provider now
  validates recursive node shapes, reports field-level repair diagnostics,
  enforces declarative templates and action arrays, and keeps host-owned
  permissions and resource budgets out of model-generated plans.
- 5c1490d: Retry one timed-out Codex streaming response when network retries are
  enabled, while preserving caller aborts and the configured request deadline.

### Patch Changes

- Updated dependencies:
  - @renderify/core@0.10.0
  - @renderify/ir@0.10.0

## 0.9.0

### Minor Changes

- af75248, 46c479f, 86c22fd: Add the public
  `OpenAICodexReasoningEffort` type and Codex reasoning payloads. Spark defaults
  to `low`, accepts `low`, `medium`, `high`, or `xhigh`, and rejects invalid or
  unsupported values before making a request.
- af75248, 533cda9: Strengthen the Codex RuntimePlan schema and instructions,
  normalize compatible structured responses, and generate collision-resistant
  fallback plan IDs.
- bb1a051: Preserve configured Ollama system and fallback instructions when a
  request supplies additional repair guidance.

### Patch Changes

- Updated dependencies:
  - @renderify/core@0.9.0
  - @renderify/ir@0.9.0

## 0.8.0

### Minor Changes

- 996edaa, 2dce214, 8326303, da3fc0a: Add and document `OpenAICodexLLMInterpreter` plus the `openai-codex` registry provider with text responses, SSE streaming, RuntimePlan JSON-schema output, `gpt-5.5` as the default model, and a 300-second default timeout.
- a262fe1: Add native Ollama structured-output requests with RuntimePlan validation, reliability controls, and timeout handling.

### Patch Changes

- 68c4639, 2dce214, 13827f5: Send Codex Responses input as message items, consume structured responses as a stream, and use a schema compatible with the Codex/OpenAI strict structured-output subset.
- 9ebd445: Treat Codex `response.failed`, `response.incomplete`, and top-level error events as failures instead of successful stream completion.
- df6978c: Bound error-response reads, preserve JSON/plain-text error details from one body consumption, and cancel failed bodies before retries without blocking the retry path.
- ac6e194: Cancel and release OpenAI, Codex, Anthropic, Google, and Ollama response streams when callers stop consuming early.
- 3539cca: Make LM Studio honor both provider-native and generic Renderify configuration keys while preserving its local defaults.
- 7d9e4ae, c12f809: Publish unambiguous `.mjs` and `.cjs` entry points and make package cleanup work cross-platform.
- Updated dependencies:
  - @renderify/core@0.8.0
  - @renderify/ir@0.8.0

## 0.7.0

### Minor Changes

- fix

### Patch Changes

- e86c0ad: Clean up package sources to satisfy Biome lint rules.
- Updated dependencies [e86c0ad]
- Updated dependencies
  - @renderify/core@0.7.0
  - @renderify/ir@0.7.0

## 0.6.1

### Patch Changes

- Update OpenAI, Anthropic, and Google provider guidance so `source.runtime="preact"` plans target the trusted browser source lane.

- Updated dependencies []:
  - @renderify/core@0.6.1
  - @renderify/ir@0.6.1

## 0.6.0

### Minor Changes

- fix renderify

### Patch Changes

- Updated dependencies []:
  - @renderify/core@0.6.0
  - @renderify/ir@0.6.0

## 0.5.0

### Minor Changes

- fix renderify

### Patch Changes

- Updated dependencies []:
  - @renderify/core@0.5.0
  - @renderify/ir@0.5.0

## 0.4.0

### Minor Changes

- fix renderify

### Patch Changes

- Updated dependencies []:
  - @renderify/core@0.4.0
  - @renderify/ir@0.4.0

## 0.3.0

### Minor Changes

- fix render and update docs

### Patch Changes

- Updated dependencies []:
  - @renderify/core@0.3.0
  - @renderify/ir@0.3.0

## 0.2.0

### Minor Changes

- fix renderer

### Patch Changes

- Updated dependencies []:
  - @renderify/core@0.2.0
  - @renderify/ir@0.2.0

## 0.1.0

### Minor Changes

- implement core

### Patch Changes

- Updated dependencies []:
  - @renderify/core@0.1.0
  - @renderify/ir@0.1.0
