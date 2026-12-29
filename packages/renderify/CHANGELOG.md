# renderify

## 0.11.1

### Patch Changes

- dc73270: Upgrade the Anthropic default to `claude-sonnet-5-6`. Use automatic tool selection without sampling parameters and validate tool input or JSON locally. Sonnet 5.6 uses low effort and a default limit of 18,432 tokens to accommodate thinking. Explicit `maxTokens` limits still apply. Truncated responses now surface an error.
- 7c23281: Switch the OpenAI default from the retired GPT-5 mini to `gpt-6.1-terra`. At release, standard short-context prices per million tokens rise from $0.25 to $1 for input and from $2 to $5 for output. Remove or update explicit model pins in `RENDERIFY_LLM_MODEL`, provider options, or the Next.js template's `OPENAI_MODEL`. Custom model IDs still take precedence.
- 25a0226: Keep provider-specific credentials, endpoints, and model IDs together during app startup. `createRenderify()` now selects the interpreter configured by `RENDERIFY_LLM_PROVIDER`. Explicitly switching providers in code no longer inherits connection settings scoped to another provider.
- Updated dependencies [dc73270]
- Updated dependencies [7c23281]
- Updated dependencies [25a0226]
  - @renderify/core@0.11.1
  - @renderify/llm@0.11.1

## 0.11.0

### Minor Changes

- Release alongside the 0.11 runtime: prompts in the CLI and SDK facade now generate plans with forms, lists, and conditions, using the RuntimePlan contract shared by every provider.

### Patch Changes

- Updated dependencies [8086c6b]
- Updated dependencies [0553ac5]
- Updated dependencies [af7d8bf]
- Updated dependencies [5fdbd52]
- Updated dependencies [0b2c7e6]
  - @renderify/runtime@0.11.0
  - @renderify/ir@0.11.0
  - @renderify/security@0.11.0
  - @renderify/core@0.11.0
  - @renderify/llm@0.11.0

## 0.10.0

### Minor Changes

- c9d35da, e3d1e99, 81a7a64, 4d452ba: Ship the interactive React and Material
  UI source runtime through the main SDK facade, including host-selectable
  renderers, coherent browser module graphs, and server-rendered Emotion styles.
- ea8da82, 40e23c7, 99d8109, a78fd4b, 9d8a287, 1be185b: Ship the fail-closed
  0.10 generation and validation pipeline through the main package, with
  structured terminal recovery, actionable Codex diagnostics, strict node
  shapes, and path-only declarative templates.

### Patch Changes

- Updated dependencies:
  - @renderify/core@0.10.0
  - @renderify/ir@0.10.0
  - @renderify/llm@0.10.0
  - @renderify/runtime@0.10.0
  - @renderify/security@0.10.0

## 0.9.0

### Minor Changes

- af75248, 46c479f, 86c22fd: Expose Codex Spark reasoning controls through the
  SDK facade, including the public `OpenAICodexReasoningEffort` type and
  fail-fast validation for invalid effort configuration.
- af75248, 924f4fa, 2be9f5e: Ship the hardened RuntimePlan normalization,
  structured repair, and React-style object rendering pipeline through the main
  `renderify` package.

### Patch Changes

- Updated dependencies:
  - @renderify/core@0.9.0
  - @renderify/ir@0.9.0
  - @renderify/llm@0.9.0
  - @renderify/runtime@0.9.0
  - @renderify/security@0.9.0

## 0.8.0

### Minor Changes

- 996edaa, da3fc0a: Re-export `OpenAICodexLLMInterpreter`, `OpenAICodexLLMInterpreterOptions`, and `openaiCodexLLMProvider` so the top-level SDK can configure and create the new `openai-codex` provider directly, and document the CLI authentication flow used to select it.

### Patch Changes

- 7d9e4ae, c12f809: Publish unambiguous `.mjs` and `.cjs` entry points and make package cleanup work cross-platform.
- Updated dependencies:
  - @renderify/core@0.8.0
  - @renderify/ir@0.8.0
  - @renderify/llm@0.8.0
  - @renderify/runtime@0.8.0
  - @renderify/security@0.8.0

## 0.7.0

### Minor Changes

- fix

### Patch Changes

- Updated dependencies [e86c0ad]
- Updated dependencies
- Updated dependencies [17a4f62]
  - @renderify/core@0.7.0
  - @renderify/llm@0.7.0
  - @renderify/runtime@0.7.0
  - @renderify/ir@0.7.0
  - @renderify/security@0.7.0

## 0.6.1

### Patch Changes

- Re-export `renderTrustedPlanInBrowser` and `createTrustedInteractiveSession` from the top-level SDK facade.

- Updated dependencies []:
  - @renderify/core@0.6.1
  - @renderify/ir@0.6.1
  - @renderify/llm@0.6.1
  - @renderify/runtime@0.6.1
  - @renderify/security@0.6.1

## 0.6.0

### Minor Changes

- fix renderify

### Patch Changes

- Updated dependencies []:
  - @renderify/core@0.6.0
  - @renderify/ir@0.6.0
  - @renderify/llm@0.6.0
  - @renderify/runtime@0.6.0
  - @renderify/security@0.6.0

## 0.5.0

### Minor Changes

- fix renderify

### Patch Changes

- Updated dependencies []:
  - @renderify/core@0.5.0
  - @renderify/ir@0.5.0
  - @renderify/llm@0.5.0
  - @renderify/runtime@0.5.0
  - @renderify/security@0.5.0

## 0.4.0

### Minor Changes

- fix renderify

### Patch Changes

- Updated dependencies []:
  - @renderify/core@0.4.0
  - @renderify/ir@0.4.0
  - @renderify/llm@0.4.0
  - @renderify/runtime@0.4.0
  - @renderify/security@0.4.0

## 0.3.0

### Minor Changes

- fix render and update docs

### Patch Changes

- Updated dependencies []:
  - @renderify/core@0.3.0
  - @renderify/ir@0.3.0
  - @renderify/llm@0.3.0
  - @renderify/runtime@0.3.0
  - @renderify/security@0.3.0

## 0.2.0

### Minor Changes

- fix renderer

### Patch Changes

- Updated dependencies []:
  - @renderify/core@0.2.0
  - @renderify/ir@0.2.0
  - @renderify/llm@0.2.0
  - @renderify/runtime@0.2.0
  - @renderify/security@0.2.0

## 0.1.0

### Minor Changes

- implement core

### Patch Changes

- Updated dependencies []:
  - @renderify/core@0.1.0
  - @renderify/ir@0.1.0
  - @renderify/llm@0.1.0
  - @renderify/runtime@0.1.0
  - @renderify/security@0.1.0
