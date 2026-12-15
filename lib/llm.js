import { PROVIDERS } from './settings.js';

export class LlmError extends Error {}

const trim = (u) => u.trim().replace(/\/+$/, '');

function target(settings, id = settings.provider) {
  const conf = settings.providers[id];
  const meta = PROVIDERS[id];
  return { id, meta, conf, base: trim(meta.base || conf.endpoint || '') };
}

function headers(conf) {
  const h = { 'Content-Type': 'application/json' };
  if (conf.key) h.Authorization = `Bearer ${conf.key}`;
  return h;
}

async function request(t, url, init) {
  let res;
  try {
    res = await fetch(url, init);
  } catch (e) {
    if (e.name === 'AbortError') throw e;
    throw new LlmError(t.meta.local
      ? `Can't reach ${t.base}. Check that the server is running.`
      : `Can't reach ${t.meta.label}. Check your internet connection.`);
  }
  if (res.ok) return res;
  let detail = await res.text().catch(() => '');
  try {
    let j = JSON.parse(detail);
    if (Array.isArray(j)) j = j[0];
    detail = j.error?.message || (typeof j.error === 'string' ? j.error : '') || j.message || detail;
  } catch { /* plain-text error body */ }
  detail = detail.slice(0, 300);
  const why = {
    401: 'The API key was rejected. Check it in Settings.',
    403: 'Access was refused. Check the API key and its permissions.',
    400: 'This model could not handle the request. Try another model in Settings.',
    404: 'That model or address was not found. Pick a model again in Settings.',
    429: 'The provider says you have hit a rate or usage limit. Wait a little, or switch model.',
  }[/api key/i.test(detail) ? 401 : res.status] || `The server returned an error (${res.status}).`;
  throw new LlmError(detail ? `${why} Details: ${detail}` : why);
}

// Providers list every model they host, including ones that cannot hold a text chat.
const NOT_CHAT = /embed|whisper|tts|dall-e|image|moderation|audio|realtime|transcribe|veo|imagen|aqa|sora/i;
const CHAT = {
  gemini: (n) => /^(gemini|gemma)-/.test(n) && !/live|robotics|computer-use|deep-research/.test(n),
  openai: (n) => /^(gpt|chatgpt|o\d)/.test(n) && !/instruct|codex|search|deep-research|-pro\b/.test(n),
};
export const chatModels = (id, names) => names.filter((n) => !NOT_CHAT.test(n) && (CHAT[id]?.(n) ?? true));

/** A sensible first choice, or '' when the user should decide. */
export function suggestModel(id, names) {
  if (id === 'ollama' || id === 'custom') return names[0] || '';
  const stable = { gemini: /^gemini-(\d+(?:\.\d+)?)-flash$/, openai: /^gpt-(\d+(?:\.\d+)?)-mini$/ }[id];
  if (!stable) return '';
  const newest = names.filter((n) => stable.test(n)).sort((a, b) => b.match(stable)[1] - a.match(stable)[1])[0];
  return newest || (names.includes('gemini-flash-latest') ? 'gemini-flash-latest' : '');
}

export async function listModels(settings, id) {
  const t = target(settings, id);
  if (id === 'ollama') {
    const j = await (await request(t, `${t.base}/api/tags`, {})).json();
    return chatModels(id, (j.models || []).map((m) => m.name));
  }
  const j = await (await request(t, `${t.base}/models`, { headers: headers(t.conf) })).json();
  return chatModels(id, (j.data || []).map((m) => m.id.replace(/^models\//, ''))).sort();
}

async function* lines(body) {
  const reader = body.pipeThrough(new TextDecoderStream()).getReader();
  let buf = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += value;
    const parts = buf.split('\n');
    buf = parts.pop();
    yield* parts;
  }
  if (buf) yield buf;
}

export const stripThinking = (s) => s.replace(/<think>[\s\S]*?(<\/think>|$)/g, '').trimStart();

/** Stream a chat completion. onText receives the whole answer so far. */
export async function chat(settings, messages, { signal, onText } = {}) {
  const t = target(settings);
  if (!t.conf.model) throw new LlmError('No model selected. Choose one in Settings.');
  const ollama = t.id === 'ollama';
  const post = (msgs) => request(t, ollama ? `${t.base}/api/chat` : `${t.base}/chat/completions`, {
    method: 'POST',
    signal,
    headers: headers(t.conf),
    body: JSON.stringify({
      model: t.conf.model, messages: msgs, stream: true,
      // Without num_ctx Ollama silently cuts long prompts to its small default.
      ...(ollama && { options: { num_ctx: t.conf.context } }),
    }),
  });
  let res;
  try {
    res = await post(messages);
  } catch (e) {
    // Some models, such as Gemma, accept no system message. Send it as part of the first question instead.
    if (!/(developer|system)[ _](instruction|message|role|prompt)/i.test(e.message) || messages[0].role !== 'system') throw e;
    const [system, first, ...rest] = messages;
    res = await post([{ ...first, content: `${system.content}\n\n${first.content}` }, ...rest]);
  }

  let raw = '';
  for await (const line of lines(res.body)) {
    let data = line.trim();
    if (!ollama) {
      if (!data.startsWith('data:')) continue;
      data = data.slice(5).trim();
      if (data === '[DONE]') break;
    }
    if (!data) continue;
    let j;
    try { j = JSON.parse(data); } catch { continue; }
    if (j.error) throw new LlmError(j.error.message || String(j.error));
    const piece = ollama ? j.message?.content : j.choices?.[0]?.delta?.content;
    if (piece) {
      raw += piece;
      onText?.(stripThinking(raw));
    }
  }
  const text = stripThinking(raw).trim();
  if (!text) throw new LlmError('The model returned an empty answer. Try again or pick another model.');
  return text;
}
