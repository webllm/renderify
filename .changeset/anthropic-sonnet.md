---
"@renderify/core": patch
"@renderify/llm": patch
"@renderify/cli": patch
"renderify": patch
---

Upgrade the Anthropic default to `claude-sonnet-5-6`. Use automatic tool selection without sampling parameters and validate tool input or JSON locally. Sonnet 5.6 uses low effort and a default limit of 18,432 tokens to accommodate thinking. Explicit `maxTokens` limits still apply. Truncated responses now surface an error.
