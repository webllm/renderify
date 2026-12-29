---
"@renderify/core": patch
"@renderify/llm": patch
"renderify": patch
---

Keep provider-specific credentials, endpoints, and model IDs together during app startup. `createRenderify()` now selects the interpreter configured by `RENDERIFY_LLM_PROVIDER`. Explicitly switching providers in code no longer inherits connection settings scoped to another provider.
