---
"@renderify/core": patch
"@renderify/llm": patch
"@renderify/cli": patch
"renderify": patch
---

Switch the OpenAI default from the retired GPT-5 mini to `gpt-6.1-terra`. At release, standard short-context prices per million tokens rise from $0.25 to $1 for input and from $2 to $5 for output. Remove or update explicit model pins in `RENDERIFY_LLM_MODEL`, provider options, or the Next.js template's `OPENAI_MODEL`. Custom model IDs still take precedence.
