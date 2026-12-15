export const PROVIDERS = {
  ollama: {
    label: 'Ollama', local: true, endpoint: 'http://localhost:11434', context: 8192,
    help: 'Runs on your computer. Install Ollama, then run "ollama pull llama3.2" to get a model.',
  },
  custom: {
    label: 'LM Studio or other OpenAI-compatible server', local: true, endpoint: 'http://localhost:1234/v1',
    context: 8192, key: 'optional',
    help: 'Works with LM Studio, llama.cpp, vLLM, OpenRouter, Groq and others. The address usually ends in /v1.',
  },
  gemini: {
    label: 'Google Gemini', base: 'https://generativelanguage.googleapis.com/v1beta/openai', context: 200000,
    key: 'required', keyUrl: 'https://aistudio.google.com/apikey',
  },
  openai: {
    label: 'OpenAI', base: 'https://api.openai.com/v1', context: 100000,
    key: 'required', keyUrl: 'https://platform.openai.com/api-keys',
  },
  huggingface: {
    label: 'Hugging Face', base: 'https://router.huggingface.co/v1', context: 32000,
    key: 'required', keyUrl: 'https://huggingface.co/settings/tokens',
  },
};

export function defaults() {
  const providers = {};
  for (const [id, p] of Object.entries(PROVIDERS)) {
    providers[id] = { key: '', model: '', context: p.context, endpoint: p.endpoint || '' };
  }
  return { provider: 'ollama', providers, youtubeKey: '', maxComments: 100, whisper: 'small' };
}

// Carry over what people saved in version 0.2.
export function migrate(old) {
  const s = defaults();
  if (PROVIDERS[old.apiProvider]) s.provider = old.apiProvider;
  for (const id of ['openai', 'gemini', 'huggingface']) {
    s.providers[id].key = old[`${id}ApiKey`] || '';
    if (s.providers[id].key) s.providers[id].model = old[`${id}Model`] || '';
  }
  if (old.ollamaEndpoint) s.providers.ollama.endpoint = old.ollamaEndpoint;
  if (old.ollamaModel) s.providers.ollama.model = old.ollamaModel;
  s.youtubeKey = old.youtubeApiKey || '';
  return s;
}

const OLD_KEYS = ['apiProvider', 'openaiApiKey', 'openaiModel', 'huggingfaceApiKey', 'huggingfaceModel',
  'geminiApiKey', 'geminiModel', 'ollamaEndpoint', 'ollamaModel', 'youtubeApiKey'];

export async function loadSettings() {
  const { settings } = await chrome.storage.local.get('settings');
  if (settings) {
    const d = defaults();
    for (const id in d.providers) Object.assign(d.providers[id], settings.providers?.[id]);
    return { ...d, ...settings, providers: d.providers };
  }
  const old = await chrome.storage.local.get(OLD_KEYS);
  const fresh = migrate(old);
  if (Object.keys(old).length) {
    await saveSettings(fresh);
    await chrome.storage.local.remove(OLD_KEYS);
  }
  return fresh;
}

export const saveSettings = (settings) => chrome.storage.local.set({ settings });

/**
 * Ollama answers 403 to browser-extension origins. Drop the Origin header on our own
 * requests to it. initiatorDomains limits this to the extension, so websites still
 * cannot reach the user's Ollama server.
 */
export async function syncOllamaRule(settings) {
  let origin;
  try { origin = new URL(settings.providers.ollama.endpoint).origin; } catch { origin = null; }
  await chrome.declarativeNetRequest.updateDynamicRules({
    removeRuleIds: [1],
    addRules: origin ? [{
      id: 1,
      action: { type: 'modifyHeaders', requestHeaders: [{ header: 'origin', operation: 'remove' }] },
      condition: {
        urlFilter: `|${origin}/`,
        initiatorDomains: [chrome.runtime.id],
        resourceTypes: ['xmlhttprequest'],
      },
    }] : [],
  });
}

export function isLocalUrl(url) {
  try {
    const h = new URL(url).hostname;
    return h === 'localhost' || h === '[::1]' || h.endsWith('.local')
      || /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(h);
  } catch { return false; }
}
