// Keep this entry point independent of the runtime. Standalone interpreters
// and the application config must start from the same provider settings.
function defaults(model: string, baseUrl: string, timeoutMs = 30_000) {
  return Object.freeze({ model, baseUrl, timeoutMs });
}

export const LLM_PROVIDER_DEFAULTS = Object.freeze({
  openai: defaults("gpt-6.1-terra", "https://api.openai.com/v1"),
  "openai-codex": defaults(
    "gpt-5.5",
    "https://chatgpt.com/backend-api/codex",
    300_000,
  ),
  anthropic: defaults("claude-sonnet-4-5", "https://api.anthropic.com/v1"),
  google: defaults(
    "gemini-2.5-flash",
    "https://generativelanguage.googleapis.com/v1beta",
  ),
  ollama: defaults("qwen2.5-coder:7b", "http://127.0.0.1:11434"),
  lmstudio: defaults("qwen2.5-coder-7b-instruct", "http://127.0.0.1:1234/v1"),
});
