// The AI providers a person can choose. Claude is the main one (see worker.js); the others are plain HTTPS calls.
export const PROVIDERS = {
  claude: { label: "Claude", model: "claude-opus-5-5", format: /^sk-ant-[A-Za-z0-9_-]{20,300}$/ },
  openai: { label: "OpenAI", model: "gpt-6.2-astra", format: /^sk-[A-Za-z0-9_-]{20,300}$/ },
  gemini: { label: "Gemini", model: "gemini-3.6-flash", format: /^[A-Za-z0-9_-]{20,200}$/ },
  // Any service that speaks the OpenAI chat format (OpenRouter, Groq, Together, Mistral, DeepSeek, and many more).
  custom: { label: "Other (OpenAI-compatible)", model: "", format: /^\S{8,500}$/, needsUrl: true },
};

// The address of a custom provider must be a normal public https address.
export function cleanBaseUrl(text) {
  let u;
  try { u = new URL(String(text || "").trim()); } catch { return null; }
  if (u.protocol !== "https:" || u.username || u.password || u.port && u.port !== "443") return null;
  const h = u.hostname;
  if (!h.includes(".") || /^[\d.]+$/.test(h) || h.includes(":") || /(^|\.)(localhost|local|internal|localdomain)$/i.test(h)) return null;
  return (u.origin + u.pathname).replace(/\/+$/, "");
}
// Model names like "anthropic/claude-sonnet" (OpenRouter) or "llama3:8b" (Ollama) use / : @ + as well as letters and digits.
export const MODEL_FORMAT = /^[A-Za-z0-9._:/@+-]{1,100}$/;

const base = (env, name, dflt) => (env[name] || dflt).replace(/\/$/, "");

// A cheap request that only checks whether the provider accepts the key. Returns false only on a clear "no".
export async function keyAccepted(env, provider, key, fetchImpl = fetch, baseUrl) {
  try {
    if (provider === "custom") {
      const r = await fetchImpl(baseUrl + "/models", { headers: { authorization: "Bearer " + key } });
      return r.status !== 401;
    }
    if (provider === "claude") {
      const r = await fetchImpl(base(env, "ANTHROPIC_API_BASE", "https://api.anthropic.com") + "/v1/models?limit=1", { headers: { "x-api-key": key, "anthropic-version": "2023-06-01" } });
      return r.status !== 401;
    }
    if (provider === "openai") {
      const r = await fetchImpl(base(env, "OPENAI_API_BASE", "https://api.openai.com") + "/v1/models", { headers: { authorization: "Bearer " + key } });
      return r.status !== 401;
    }
    const r = await fetchImpl(base(env, "GEMINI_API_BASE", "https://generativelanguage.googleapis.com") + "/v1beta/models?pageSize=1", { headers: { "x-goog-api-key": key } });
    return ![400, 401, 403].includes(r.status);
  } catch { return true; } // cannot reach them right now: save it anyway, the first real call will tell
}

export class ProviderError extends Error {
  constructor(code, status) { super(code); this.code = code; this.status = status; }
}

// Asks OpenAI or Gemini and returns the reply text. Throws ProviderError("bad_key" | "rate_limited" | "api_error").
export async function complete(env, { provider, key, model, prompt, baseUrl }, fetchImpl = fetch) {
  let r, text;
  if (provider === "openai" || provider === "custom") {
    const url = provider === "custom" ? baseUrl + "/chat/completions" : base(env, "OPENAI_API_BASE", "https://api.openai.com") + "/v1/chat/completions";
    r = await fetchImpl(url, {
      method: "POST",
      headers: { authorization: "Bearer " + key, "content-type": "application/json" },
      body: JSON.stringify({ model, messages: [{ role: "user", content: prompt }] }),
    });
  } else if (provider === "gemini") {
    r = await fetchImpl(base(env, "GEMINI_API_BASE", "https://generativelanguage.googleapis.com") + `/v1beta/models/${encodeURIComponent(model.replace(/^models\//, ""))}:generateContent`, {
      method: "POST",
      headers: { "x-goog-api-key": key, "content-type": "application/json" },
      body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: prompt }] }] }),
    });
  } else throw new ProviderError("api_error", 0);
  if (r.status === 401 || r.status === 403 || (provider === "gemini" && r.status === 400)) throw new ProviderError("bad_key", r.status);
  if (r.status === 429) throw new ProviderError("rate_limited", 429);
  if (!r.ok) throw new ProviderError("api_error", r.status);
  const j = await r.json().catch(() => ({}));
  if (provider !== "gemini") text = j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content;
  else text = ((j.candidates && j.candidates[0] && j.candidates[0].content && j.candidates[0].content.parts) || []).map((p) => p.text || "").join("");
  if (!text) throw new ProviderError("api_error", r.status);
  return { text: String(text), truncated: false };
}
