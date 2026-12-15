import { button, h } from './lib/dom.js';
import { openMenu, renderJobs, startTranscript } from './lib/downloads-ui.js';
import { PROVIDERS, isLocalUrl, loadSettings, saveSettings, syncOllamaRule } from './lib/settings.js';
import { listModels, suggestModel } from './lib/llm.js';
import { ask, commentThemes, isAboutComments, labelComments } from './lib/answer.js';
import { REGISTERS, checkVideo } from './lib/check.js';
import { classify, tally, toneOverTime, topTerms } from './lib/sentiment.js';
import { parseTranscript, toStamp, words } from './lib/transcript.js';
import { renderMarkdown } from './lib/markdown.js';
import { cacheClear, cacheGet, cachePut, callPage, fetchComments, idFromUrl } from './lib/page.js';

const $ = (id) => document.getElementById(id);
const TABS = ['ask', 'insights', 'transcript'];
const onlySettings = location.hash === '#settings';

const compact = (n) => new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 }).format(n);
const full = (n) => new Intl.NumberFormat('en').format(n);

function copyButton(getText, cls) {
  const b = button('Copy', async () => {
    await navigator.clipboard.writeText(getText());
    b.textContent = 'Copied';
    setTimeout(() => { b.textContent = 'Copy'; }, 1500);
  }, cls);
  return b;
}

let settings = await loadSettings();
let tab = 'ask';
let state = null;
const states = new Map();
let windowId;

/* ---------- following the active video ---------- */

function stateFor(id, tabId) {
  let s = states.get(id);
  if (!s) {
    s = { id, video: { id, title: 'Loading…', chapters: [] }, chat: [], filter: { mood: 'all', term: '' }, search: '' };
    states.set(id, s);
  }
  s.tabId = tabId;
  return s;
}

async function follow() {
  const [t] = await chrome.tabs.query({ active: true, windowId });
  const id = t && idFromUrl(t.url);
  if (!id) {
    state = null;
    $('download').hidden = true;
    render();
    return;
  }
  if (state?.id === id && state.tabId === t.id && !state.incomplete) return;
  $('download').hidden = true;
  const s = state = stateFor(id, t.id);
  s.incomplete = false;
  render();
  s.segments ||= await cacheGet(id);
  await loadVideo(s);
  if (s === state) render();
}

async function loadVideo(s) {
  for (let i = 0; i < 5; i++) {
    const v = await callPage(s.tabId, { type: 'video' }).catch(() => null);
    if (s !== state) return;
    if (v?.id === s.id && v.title && !v.partial) { s.video = v; return; }
    await new Promise((r) => setTimeout(r, 600));
  }
  if (s.video.title === 'Loading…') s.video.title = 'This video';
  s.incomplete = true; // try again the next time this video is shown
}

async function seek(t) {
  const { tabId } = state;
  const ad = (await callPage(tabId, { type: 'time' }).catch(() => null))?.ad;
  if (ad) notify('An ad is playing. The video will jump there when it ends.');
  callPage(tabId, { type: 'seek', t }).catch(() => {});
}

function notify(text) {
  const t = $('tip');
  t.textContent = text;
  t.hidden = false;
  t.style.left = '16px';
  t.style.top = `${innerHeight - 130}px`;
  setTimeout(() => { if (t.textContent === text) t.hidden = true; }, 4000);
}

/* ---------- loading transcript and comments ---------- */

const TRANSCRIPT_ERRORS = {
  short: 'YouTube shows transcripts only in the standard player. Open this Short there, then try again.',
  none: 'This video has no transcript on YouTube.',
  empty: 'YouTube did not load the transcript. Try again in a moment.',
  changed: 'The video changed while loading. Try again.',
};

function loadTranscript(s) {
  if (s.segments?.length) return Promise.resolve();
  s.loadingTranscript ||= (async () => {
    s.transcriptError = null;
    try {
      const r = await callPage(s.tabId, { type: 'transcript' });
      if (r?.id === s.id && r.segments) {
        s.segments = r.segments;
        await cachePut(s.id, r.segments);
      } else s.transcriptError = r?.error in TRANSCRIPT_ERRORS ? r.error : 'empty';
    } catch {
      if (!s.segments) s.transcriptError = 'empty';
    }
    s.loadingTranscript = null;
    if (s === state) renderTab('transcript');
  })();
  return s.loadingTranscript;
}

const COMMENT_ERRORS = {
  short: 'Comments on Shorts need a YouTube API key. Add one in Settings, or open the Short in the standard player.',
  none: 'No comments were found. They may be turned off for this video.',
  changed: 'The video changed while loading. Try again.',
};

async function loadComments(s) {
  if (s.comments) return;
  let list;
  if (settings.youtubeKey) {
    list = await fetchComments(s.id, settings.youtubeKey, settings.maxComments);
    if (!list.length) throw new Error(COMMENT_ERRORS.none);
  } else {
    const r = await callPage(s.tabId, { type: 'comments', max: settings.maxComments });
    if (r?.error) throw new Error(COMMENT_ERRORS[r.error] || 'The comments could not be read. Try again.');
    if (r.id !== s.id) throw new Error(COMMENT_ERRORS.changed);
    list = r.comments;
    if (r.total) s.video.commentCount = r.total;
  }
  s.comments = list.map((c) => ({ ...c, mood: classify(c.text) }));
}

/* ---------- shared view pieces ---------- */

const modelName = () => settings.providers[settings.provider].model;

function destination() {
  const { label, endpoint } = PROVIDERS[settings.provider];
  if (!endpoint) return `sent to ${label}`;
  const url = settings.providers[settings.provider].endpoint;
  return isLocalUrl(url) ? 'runs locally' : `sent to ${new URL(url).hostname}`;
}

const status = (text) => h('div', { class: 'status' }, h('span', {}, text));
const errorBox = (text, ...actions) => h('div', { class: 'error', role: 'alert' }, text, actions.length ? h('div', { class: 'row' }, actions) : null);

function tip(el, text) {
  const show = () => {
    const t = $('tip');
    t.textContent = text;
    t.hidden = false;
    const r = el.getBoundingClientRect();
    t.style.left = `${Math.max(8, Math.min(innerWidth - t.offsetWidth - 8, r.left + r.width / 2 - t.offsetWidth / 2))}px`;
    t.style.top = `${r.top > t.offsetHeight + 12 ? r.top - t.offsetHeight - 6 : r.bottom + 6}px`;
  };
  const hide = () => { $('tip').hidden = true; };
  el.addEventListener('pointerenter', show);
  el.addEventListener('pointerleave', hide);
  el.addEventListener('focus', show);
  el.addEventListener('blur', hide);
  el.setAttribute('aria-label', text);
  return el;
}

function render() {
  $('tip').hidden = true;
  const inSettings = tab === 'settings';
  $('title').textContent = inSettings ? 'Settings' : state?.video.title || 'Ask about a video';
  $('title').title = $('title').textContent;
  $('tabs').hidden = inSettings;
  $('open-settings').hidden = inSettings;
  $('open-download').hidden = inSettings || !state;
  $('novideo').hidden = inSettings || !!state;
  $('settings').hidden = !inSettings;
  for (const t of TABS) {
    const on = t === tab;
    $(`tab-${t}`).setAttribute('aria-selected', on);
    $(`tab-${t}`).tabIndex = on ? 0 : -1;
    $(t).hidden = !on || !state;
  }
  if (inSettings) renderSettings();
  else if (state) renderTab(tab);
}

function renderTab(name) {
  if (name !== tab || !state) return;
  ({ ask: renderAsk, insights: renderInsights, transcript: renderTranscript })[name]();
}

function go(name) {
  tab = name;
  if (name === 'transcript' && state && !state.segments && !state.transcriptError) loadTranscript(state);
  render();
}

/* ---------- Ask ---------- */

const SUGGESTIONS = [
  ['Summarize the video', 'Summarize the video'],
  ['Key takeaways', 'List the key takeaways from the video'],
  ['Can I trust this video?', null],
  ['Explain this moment', 'Explain what is being said at this moment in simple terms'],
  ['What do viewers think?', 'What do viewers say in the comments? Cover praise, criticism and questions'],
  ['Quiz me', 'Quiz me on the video with five short questions, then list the answers at the end'],
];

function renderAsk() {
  const s = state;
  const box = $('chat');
  const ready = !!modelName();
  box.replaceChildren();
  if (!s.chat.length && !s.pending && !s.askError) {
    box.append(h('h2', {}, 'What would you like to know?'));
    if (ready) {
      box.append(
        h('p', { class: 'muted' }, 'Answers come from the transcript, with timestamps you can click.'),
        h('div', { class: 'chips' }, SUGGESTIONS.map(([label, q]) => button(label, () => {
          if (q) { send(q); return; }
          go('insights');
          check(s);
        }))),
      );
    } else {
      box.append(
        h('p', { class: 'muted' }, 'First choose a model. It can run on your computer, or you can use your own API key.'),
        h('div', { class: 'chips' }, button('Choose a model', () => go('settings'), 'btn solid')),
      );
    }
  }
  for (const m of s.chat) box.append(message(m));
  if (s.pending) {
    box.append(h('div', { class: 'msg user' }, s.pending), h('div', { class: 'msg', id: 'live' }));
    paintLive(s);
  }
  if (s.askError) {
    box.append(
      h('div', { class: 'msg user' }, s.askError.question),
      errorBox(s.askError.text, button('Try again', () => send(s.askError.question)), button('Settings', () => go('settings'))),
    );
  }
  $('send').setAttribute('aria-label', s.busy ? 'Stop' : 'Send');
  $('send').title = s.busy ? 'Stop' : 'Send';
  $('send').querySelector('path').setAttribute('d', s.busy ? 'M8 8h8v8H8z' : 'M12 19V5M6 11l6-6 6 6');
  updateSend();
  $('model-line').textContent = ready ? `${modelName()}, ${destination()}. Answers can be wrong.` : 'No model selected';
  box.scrollTop = box.scrollHeight;
}

function message(m) {
  if (m.role === 'user') return h('div', { class: 'msg user' }, m.text);
  return h('div', { class: 'msg' }, renderMarkdown(m.text, seek),
    h('div', { class: 'foot' }, h('span', {}, m.label), copyButton(() => m.text, 'text-btn')));
}

function paintLive(s) {
  const live = $('live');
  if (s !== state || tab !== 'ask' || !live) return;
  const box = $('chat');
  const atEnd = box.scrollHeight - box.scrollTop - box.clientHeight < 60;
  live.replaceChildren(s.partial ? renderMarkdown(s.partial, seek) : status(s.statusText));
  if (atEnd) box.scrollTop = box.scrollHeight;
}

async function send(question) {
  const s = state;
  question = question.trim();
  if (!question || !s || s.busy) return;
  if (!modelName()) { go('settings'); return; }
  s.busy = new AbortController();
  const { signal } = s.busy;
  Object.assign(s, { askError: null, pending: question, partial: '', statusText: 'Reading the transcript' });
  const say = (text) => { s.statusText = text; paintLive(s); };
  renderTab('ask');
  let frame = 0;
  try {
    await loadTranscript(s);
    signal.throwIfAborted();
    if (isAboutComments(question) && !s.comments) {
      say('Loading comments');
      await loadComments(s);
      signal.throwIfAborted();
    }
    const now = (await callPage(s.tabId, { type: 'time' }).catch(() => null))?.t;
    const { text, label } = await ask(settings, s, question, {
      signal,
      now,
      onStatus: say,
      onText: (p) => {
        s.partial = p;
        frame ||= requestAnimationFrame(() => { frame = 0; paintLive(s); });
      },
    });
    s.chat.push({ role: 'user', text: question }, { role: 'assistant', text, label });
  } catch (e) {
    if (e.name !== 'AbortError') s.askError = { text: e.message, question };
    else if (s.partial) s.chat.push({ role: 'user', text: question }, { role: 'assistant', text: s.partial, label: 'Stopped early' });
  }
  cancelAnimationFrame(frame);
  Object.assign(s, { busy: null, pending: null, partial: '' });
  if (s === state) renderTab('ask');
}

function updateSend() {
  $('send').disabled = !state?.busy && !$('question').value.trim();
}
function grow() {
  const q = $('question');
  q.style.height = 'auto';
  q.style.height = `${q.scrollHeight}px`;
  updateSend();
}
$('question').addEventListener('input', grow);
$('question').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    if (!state?.busy) $('composer').requestSubmit();
  }
});
$('composer').addEventListener('submit', (e) => {
  e.preventDefault();
  if (state?.busy) { state.busy.abort(); return; }
  const q = $('question').value;
  if (!q.trim()) return;
  $('question').value = '';
  grow();
  send(q);
});
$('model-line').addEventListener('click', () => go('settings'));

/* ---------- Insights ---------- */

const MOODS = { positive: 'Positive', neutral: 'Neutral', negative: 'Negative', unknown: 'Not read' };

/** Run a slow Insights job with a status line, a Stop button and error reporting. */
async function work(s, task, first, job) {
  if (s.working) return;
  s.stopWork = new AbortController();
  s.task = task;
  s.insightError = null;
  const say = (text) => { s.working = text; if (s === state) renderTab('insights'); };
  say(first);
  try {
    await job(say, s.stopWork.signal);
  } catch (e) {
    if (e.name !== 'AbortError') s.insightError = e.message;
  }
  s.working = s.stopWork = null;
  if (s === state) renderTab('insights');
}

const analyse = (s) => work(s, 'comments', 'Reading the transcript', async (say) => {
  await loadTranscript(s);
  say('Loading comments');
  await loadComments(s);
});

const analyseWithModel = (s) => work(s, 'comments', 'Reading comments', async (say, signal) => {
  const moods = await labelComments(settings, s, { signal, onStatus: say });
  if (!moods.size) throw new Error('The model did not return labels that could be read. Try a larger model.');
  s.comments.forEach((c, i) => { if (moods.has(i)) c.mood = moods.get(i); });
  s.labelledBy = { model: modelName(), read: moods.size };
  say('Finding common themes');
  s.themes = await commentThemes(settings, s, { signal });
});

const check = (s) => (modelName() ? work(s, 'check', 'Reading the transcript', async (say, signal) => {
  await loadTranscript(s);
  signal.throwIfAborted();
  await loadVideo(s); // YouTube adds its source note a little after the page opens
  s.check = { ...await checkVideo(settings, s, { signal, onStatus: say }), model: modelName() };
}) : go('settings'));

function renderInsights() {
  const s = state;
  const root = $('insights');
  const top = root.scrollTop;
  root.replaceChildren(...[statsBlock(s), checkBlock(s), commentsBlock(s), toneBlock(s), s.comments && listBlock(s)].filter(Boolean));
  root.scrollTop = top;
}

function statsBlock({ video: v }) {
  const items = [
    v.views && [compact(v.views), 'views', full(v.views)],
    v.likes && [compact(v.likes), 'likes', full(v.likes)],
    v.commentCount && [compact(v.commentCount), 'comments', full(v.commentCount)],
    v.views && v.likes && [(v.likes / v.views * 100).toFixed(1), 'likes per 100 views'],
  ].filter(Boolean);
  return items.length > 0 && h('div', { class: 'block stats' },
    items.map(([value, label, exact]) => h('div', { title: exact }, h('b', {}, value), h('span', {}, label))));
}

const link = (text, href) => h('a', { href, target: '_blank', rel: 'noreferrer' }, text);

function quoted(item, label, note) {
  const where = item.t != null ? h('button', { type: 'button', class: 'stamp', title: 'Play from here', onclick: () => seek(item.t) }, toStamp(item.t))
    : h('span', { class: 'muted' }, item.from === 'description' ? 'in the description' : '');
  return h('li', {}, label && h('strong', {}, label), label && h('br'), `“${item.quote}” `, where, note && h('div', { class: 'muted small' }, note));
}

function checkBlock(s) {
  const c = s.check;
  const busy = s.working && s.task === 'check';
  const box = h('div', { class: 'block', id: 'check' }, h('h2', {}, 'Can I trust this?'));
  if (s.insightError && s.task === 'check') box.append(errorBox(s.insightError));
  if (busy) box.append(h('div', { class: 'row' }, status(s.working), button('Stop', () => s.stopWork?.abort(), 'text-btn')));
  if (!c) {
    if (!busy) {
      box.append(
        h('p', { class: 'muted' }, 'Finds the type of video, what the speaker says about their qualifications, and claims or warning signs to check.'),
        button(modelName() ? 'Check this video' : 'Choose a model', () => check(s), 'btn solid'),
      );
    }
    return box;
  }
  const { channel, sourceLabel, paid } = s.video;
  const registers = REGISTERS[c.topic] || [];
  const section = (title, items) => items.length > 0 && [h('h3', {}, title), h('ul', {}, items)];
  box.append(...[
    h('p', { class: `advice ${c.advice.level}` }, c.advice.text),
    h('p', {}, h('strong', {}, 'Type: '), c.type),
    h('h3', {}, 'Who is speaking'),
    sourceLabel && h('p', {}, `YouTube’s note on this channel: “${sourceLabel}”.`),
    c.self.length
      ? [h('p', {}, 'They say this about themselves. It has not been verified:'), h('ul', {}, c.self.map((x) => quoted(x)))]
      : h('p', {}, c.hasTranscript ? 'No qualification was found in the transcript or description.' : 'No qualification was found in the description.'),
    registers.length > 0 && [
      h('p', {}, 'Look up their name on an official register:'),
      h('ul', {}, registers.map(([name, url]) => h('li', {}, link(name, url)))),
    ],
    channel && h('p', {}, link(`Search the web for ${channel}`, `https://www.google.com/search?q=${encodeURIComponent(`"${channel}" qualifications`)}`)),
    section('Warning signs', c.warnings.map((x) => quoted(x, x.label))),
    section('Claims to check', c.claims.map((x) => quoted(x, x.label, x.reason))),
    (paid || c.promo) && h('p', {}, paid ? 'YouTube marks this video as including paid promotion.' : 'The description mentions sponsors, discounts or affiliate links.'),
    h('p', { class: 'muted small' }, `Ratings are the opinion of ${c.model}, not a fact check, and it can be wrong. A missing qualification or YouTube note does not mean someone is unqualified.`),
    !busy && button('Check again', () => check(s)),
  ].flat().filter(Boolean));
  return box;
}

function splitBar(counts, total) {
  return h('div', { class: 'split' }, Object.entries(counts).filter(([, n]) => n).map(([mood, n]) => {
    const pct = Math.round((n / total) * 100);
    const b = h('button', { type: 'button', class: mood, onclick: () => { state.filter = { mood, term: '' }; renderInsights(); } }, pct >= 12 ? `${pct}%` : '');
    b.style.flex = `${n} 1 0`;
    return tip(b, `${MOODS[mood]}: ${n} comments (${pct}%)`);
  }));
}

const legend = (moods) => h('div', { class: 'legend' }, moods.map((m) => h('span', {}, h('i', { class: m }), MOODS[m])));

function headline(n, total) {
  const felt = n.positive + n.negative;
  if (felt < total * 0.15) return 'Mostly neutral';
  if (Math.abs(n.positive - n.negative) < felt * 0.25) return 'Mixed';
  return n.positive > n.negative ? 'More positive than negative' : 'More negative than positive';
}

function commentsBlock(s) {
  const box = h('div', { class: 'block' }, h('h2', {}, 'How viewers feel'));
  const mine = s.task === 'comments';
  if (s.insightError && mine) box.append(errorBox(s.insightError));
  const progress = s.working && mine && h('div', { class: 'row' }, status(s.working), s.comments && button('Stop', () => s.stopWork?.abort(), 'text-btn'));
  if (!s.comments) {
    if (progress) box.append(progress);
    else {
      box.append(
        h('p', { class: 'muted' }, `Reads up to ${settings.maxComments} top comments.${settings.youtubeKey ? '' : ' The page scrolls down while they load, then returns to where you were.'}`),
        button(s.insightError && mine ? 'Try again' : 'Analyse comments', () => analyse(s)),
      );
    }
    return box;
  }

  const total = s.comments.length;
  const n = tally(s.comments);
  const likes = tally(s.comments, (c) => c.likes);
  const liked = Object.values(likes).reduce((a, b) => a + b, 0);
  const share = (m) => Math.round((likes[m] / liked) * 100);
  const skipped = s.labelledBy ? total - s.labelledBy.read : 0;
  box.append(
    h('p', {}, `${headline(n, total)}, across ${total} ${total === 1 ? 'comment' : 'comments'}.`),
    splitBar(n, total),
    legend(Object.keys(n).filter((m) => n[m])),
  );
  if (liked) box.append(h('p', { class: 'muted small' }, `Weighted by likes: ${share('positive')}% positive, ${share('negative')}% negative.`));
  box.append(h('p', { class: 'muted small' }, s.labelledBy
    ? `Labelled by ${s.labelledBy.model}.${skipped ? ` It skipped ${skipped}, which keep the quick estimate.` : ''}`
    : `Quick estimate from a word list, made on your device. It misses sarcasm${n.unknown ? ' and could not read some languages' : ''}.`));
  if (progress) box.append(progress);
  else if (!s.themes) {
    box.append(button(modelName() ? `Analyse with ${modelName()}` : 'Choose a model for deeper analysis', () => (modelName() ? analyseWithModel(s) : go('settings'))));
  }
  if (s.themes) box.append(h('div', { class: 'prose' }, renderMarkdown(s.themes, seek)));
  return box;
}

function toneBlock(s) {
  const bins = s.segments && toneOverTime(s.segments);
  if (!bins) return null;
  const name = (b) => (!b.hits ? 'No emotional words' : b.value > 0.15 ? 'Positive' : b.value < -0.15 ? 'Negative' : 'Neutral');
  const end = bins.at(-1).end;
  return h('div', { class: 'block' },
    h('h2', {}, 'Tone of the video'),
    h('p', { class: 'muted small' }, 'Emotional words in the transcript over time. Select a bar to play from there.'),
    legend(['positive', 'negative']),
    h('div', { class: 'tone' }, bins.map((b) => {
      const bar = h('i', { class: b.value >= 0 ? 'positive' : 'negative' });
      bar.style.height = `${Math.abs(b.value) * 50}%`;
      return tip(h('button', { type: 'button', onclick: () => seek(b.start) }, b.value ? bar : null), `${name(b)}, ${toStamp(b.start)} to ${toStamp(b.end)}`);
    })),
    h('div', { class: 'axis' }, [0, end / 2, end].map((t) => h('span', {}, toStamp(t)))),
    h('details', {}, h('summary', {}, 'Show as a table'),
      h('table', {}, h('tr', {}, ['From', 'Tone', 'Score (-1 to 1)'].map((x) => h('th', {}, x))),
        bins.map((b) => h('tr', {}, [toStamp(b.start), name(b), b.value.toFixed(2)].map((x) => h('td', {}, x)))))));
}

function listBlock(s) {
  const f = s.filter;
  const n = tally(s.comments);
  const asks = (c) => /[?？؟]/.test(c.text);
  const questions = s.comments.filter(asks).length;
  const set = (patch) => { s.filter = { ...f, ...patch }; renderInsights(); };
  const pill = (label, count, on, click) => h('button', { type: 'button', class: 'pill', 'aria-pressed': String(on), onclick: click }, label, h('span', {}, count));
  const terms = topTerms(s.comments);
  const shown = s.comments.filter((c) => (f.mood === 'all' || (f.mood === 'question' ? asks(c) : c.mood === f.mood))
    && (!f.term || words(c.text).includes(f.term)));
  return h('div', { class: 'block' },
    h('h2', {}, 'Comments'),
    h('div', { class: 'pills' },
      pill('All', s.comments.length, f.mood === 'all', () => set({ mood: 'all' })),
      Object.keys(n).filter((m) => n[m]).map((m) => pill(MOODS[m], n[m], f.mood === m, () => set({ mood: m }))),
      questions > 0 && pill('Questions', questions, f.mood === 'question', () => set({ mood: 'question' }))),
    terms.length > 0 && h('p', { class: 'muted small' }, 'Often mentioned'),
    terms.length > 0 && h('div', { class: 'pills' }, terms.map(([w, c]) => pill(w, c, f.term === w, () => set({ term: f.term === w ? '' : w })))),
    shown.length ? shown.map((c) => h('div', { class: 'comment' },
      h('div', { class: 'who' }, h('span', {}, h('i', { class: `dot ${c.mood}` }), MOODS[c.mood]), h('span', {}, c.author), h('span', {}, c.when),
        c.likes > 0 && h('span', {}, `${compact(c.likes)} likes`)),
      h('p', {}, c.text))) : h('p', { class: 'muted' }, 'No comments match these filters.'));
}

/* ---------- Transcript ---------- */

function renderTranscript() {
  const s = state;
  const root = $('transcript');
  if (!s.segments?.length) {
    root.replaceChildren(s.loadingTranscript ? status('Reading the transcript from YouTube') : noTranscript(s));
    return;
  }
  const list = h('div');
  const count = h('span', { class: 'muted small' });
  const fill = () => {
    const q = s.search.trim().toLowerCase();
    const hits = q ? s.segments.filter((x) => x.text.toLowerCase().includes(q)) : s.segments;
    count.textContent = q ? `${hits.length} of ${s.segments.length} lines` : '';
    list.replaceChildren(...hits.map((x) => h('button', { type: 'button', class: 'seg', onclick: () => x.t != null && seek(x.t) },
      h('span', {}, x.t == null ? '' : toStamp(x.t)), highlight(x.text, q))));
  };
  const plain = () => s.segments.map((x) => (x.t == null ? x.text : `${toStamp(x.t)}  ${x.text}`)).join('\n');
  root.replaceChildren(
    h('div', { class: 'tools row' },
      h('input', { type: 'search', placeholder: 'Search transcript', 'aria-label': 'Search transcript', value: s.search, oninput: (e) => { s.search = e.target.value; fill(); } }),
      copyButton(plain),
      button('Save', () => {
        const href = URL.createObjectURL(new Blob([plain()], { type: 'text/plain' }));
        h('a', { href, download: `${s.video.title.replace(/[\\/:*?"<>|]/g, '').slice(0, 80)}.txt` }).click();
        setTimeout(() => URL.revokeObjectURL(href), 1000);
      }),
      count),
    list,
  );
  fill();
}

function highlight(text, q) {
  const out = h('span');
  const low = text.toLowerCase();
  let at = 0;
  // Lower-casing can change the length of a few characters; skip marking then.
  if (q && low.length === text.length) {
    for (let i = low.indexOf(q); i >= 0; i = low.indexOf(q, at)) {
      out.append(text.slice(at, i), h('mark', {}, text.slice(i, i + q.length)));
      at = i + q.length;
    }
  }
  out.append(text.slice(at));
  return out;
}

function noTranscript(s) {
  const area = h('textarea', { class: 'field', rows: 6, placeholder: 'Paste a transcript or subtitles here', 'aria-label': 'Transcript text' });
  const note = h('p', { class: 'small', role: 'alert' });
  const use = (text) => {
    const segments = parseTranscript(text);
    if (!segments.length) { note.textContent = 'No text was found. Try an .srt, .vtt or .txt file.'; return; }
    Object.assign(s, { segments, notes: null, transcriptError: null });
    cachePut(s.id, segments);
    renderTranscript();
  };
  const file = h('input', { type: 'file', accept: '.srt,.vtt,.txt', hidden: true, onchange: async (e) => e.target.files[0] && use(await e.target.files[0].text()) });
  return h('div', {},
    h('h2', {}, 'No transcript yet'),
    h('p', { class: 'muted' }, TRANSCRIPT_ERRORS[s.transcriptError] || 'The transcript has not been loaded.'),
    s.transcriptError === 'short'
      ? button('Open in standard player', () => chrome.tabs.update(s.tabId, { url: `https://www.youtube.com/watch?v=${s.id}` }), 'btn solid')
      : button('Try again', () => { loadTranscript(s); renderTranscript(); }, 'btn solid'),
    h('h3', {}, 'Make one on your computer'),
    h('p', { class: 'muted small' }, 'Downloads the audio and turns speech into text. Long videos can take a while.'),
    button('Transcribe this video', () => startTranscript($('download'), s.video, settings.whisper)),
    h('h3', {}, 'Use your own'),
    area,
    h('div', { class: 'row' }, button('Use this text', () => use(area.value)), button('Choose a file', () => file.click()), file),
    note);
}

/* ---------- Settings ---------- */

function renderSettings() {
  const draft = structuredClone(settings);
  const note = h('div', { role: 'status' });
  const fields = h('div');
  const bind = (obj, key, number) => (e) => { obj[key] = number ? Number(e.target.value) : e.target.value.trim(); };

  // Ask for access to servers that are not in the manifest. Must be the first thing a click does.
  async function allow(id) {
    if (!PROVIDERS[id].endpoint) return;
    let u;
    try { u = new URL(draft.providers[id].endpoint); } catch { /* handled below */ }
    if (!u || !/^https?:$/.test(u.protocol)) throw new Error('Enter a full address, such as http://localhost:1234/v1');
    if (!await chrome.permissions.request({ origins: [`${u.protocol}//${u.hostname}/*`] })) {
      throw new Error('Access to that server was not allowed, so it cannot be used.');
    }
  }

  const context = h('input', { id: 'context', type: 'number', min: 2048, step: 1024, oninput: (e) => bind(draft.providers[draft.provider], 'context', true)(e) });

  function providerFields() {
    const id = draft.provider;
    const meta = PROVIDERS[id];
    const conf = draft.providers[id];
    const model = h('input', { id: 'model', value: conf.model, placeholder: 'Type a name or load the list', autocomplete: 'off', spellcheck: 'false', oninput: bind(conf, 'model') });
    const picker = h('select', { 'aria-label': 'Model', hidden: true, onchange: () => { conf.model = picker.value; } });
    const load = button('Load models', async () => {
      note.replaceChildren();
      load.disabled = true;
      load.textContent = 'Loading…';
      try {
        await allow(id);
        if (id === 'ollama') await syncOllamaRule(draft);
        const found = await listModels(draft, id);
        if (!found.length) throw new Error(id === 'ollama' ? 'Ollama is running but has no models. Run "ollama pull llama3.2" first.' : 'The server returned no models. Type the name instead.');
        if (!found.includes(conf.model)) conf.model = suggestModel(id, found);
        picker.replaceChildren(conf.model ? '' : h('option', { value: '' }, 'Choose a model'), ...found.map((m) => h('option', { value: m }, m)));
        picker.value = conf.model;
        picker.hidden = false;
        model.hidden = true;
      } catch (e) {
        note.replaceChildren(errorBox(e.message));
      }
      load.disabled = false;
      load.textContent = 'Load models';
    });
    fields.replaceChildren(...[
      meta.help && h('p', { class: 'muted small' }, meta.help),
      meta.endpoint && h('label', { for: 'endpoint' }, 'Server address'),
      meta.endpoint && h('input', { id: 'endpoint', type: 'url', value: conf.endpoint, oninput: bind(conf, 'endpoint') }),
      meta.key && h('label', { for: 'key' }, meta.key === 'optional' ? 'API key (if the server needs one)' : 'API key'),
      meta.key && h('input', { id: 'key', type: 'password', value: conf.key, autocomplete: 'off', oninput: bind(conf, 'key') }),
      meta.keyUrl && h('a', { class: 'small', href: meta.keyUrl, target: '_blank', rel: 'noreferrer' }, `Get a key from ${meta.label}`),
      h('label', { for: 'model' }, 'Model'),
      h('div', { class: 'with-btn' }, h('div', {}, model, picker), load),
    ].filter(Boolean));
    context.value = conf.context;
  }

  const provider = h('select', { id: 'provider', onchange: (e) => { draft.provider = e.target.value; note.replaceChildren(); providerFields(); } },
    [['On your computer or server', true], ['With an API key', false]].map(([label, local]) => h('optgroup', { label },
      Object.entries(PROVIDERS).filter(([, p]) => !!p.local === local).map(([id, p]) => h('option', { value: id }, p.label)))));
  provider.value = draft.provider;

  async function save() {
    const id = draft.provider;
    const conf = draft.providers[id];
    note.replaceChildren();
    try {
      await allow(id);
      if (PROVIDERS[id].key === 'required' && !conf.key) throw new Error(`Add your ${PROVIDERS[id].label} API key first.`);
      if (!conf.model) throw new Error('Choose a model first.');
      conf.context = Math.max(2048, conf.context || PROVIDERS[id].context);
      draft.maxComments = Math.min(500, Math.max(20, draft.maxComments || 100));
      await syncOllamaRule(draft);
      await saveSettings(draft);
      settings = structuredClone(draft);
      for (const s of states.values()) s.askError = null;
      if (onlySettings) note.replaceChildren(h('p', {}, 'Saved.'));
      else go('ask');
    } catch (e) { note.replaceChildren(errorBox(e.message)); }
  }

  const whisper = h('select', { id: 'whisper', onchange: bind(draft, 'whisper') },
    [['base', 'Base (150 MB)'], ['small', 'Small (500 MB)'], ['medium', 'Medium (1.5 GB)']].map(([v, label]) => h('option', { value: v }, label)));
  whisper.value = draft.whisper;

  const clear = button('Delete saved transcripts', async () => {
    const n = await cacheClear();
    clear.textContent = `Deleted ${n}`;
    clear.disabled = true;
  });

  $('settings').replaceChildren(
    h('label', { for: 'provider' }, 'Where the model runs'), provider, fields,
    h('details', { class: 'more' }, h('summary', {}, 'More options'),
      h('label', { for: 'context' }, 'Context size (tokens)'), context,
      h('p', { class: 'muted small' }, 'How much the model can read at once. Larger values need more memory. Long videos are read in parts.'),
      h('label', { for: 'max' }, 'Comments to read'),
      h('input', { id: 'max', type: 'number', min: 20, max: 500, step: 20, value: draft.maxComments, oninput: bind(draft, 'maxComments', true) }),
      h('label', { for: 'whisper' }, 'Speech model for videos without captions'),
      whisper,
      h('p', { class: 'muted small' }, 'Larger models are more accurate, especially outside English, but slower.'),
      h('label', { for: 'yt' }, 'YouTube Data API key (optional)'),
      h('input', { id: 'yt', type: 'password', value: draft.youtubeKey, autocomplete: 'off', oninput: bind(draft, 'youtubeKey') }),
      h('p', { class: 'muted small' }, 'Loads comments without scrolling the page, and works on Shorts.'),
      clear),
    h('div', { class: 'row actions' }, button('Save', save, 'btn solid'), !onlySettings && button('Cancel', () => go('ask'))),
    note,
    h('p', { class: 'muted small' }, 'Keys are stored unencrypted in this browser profile. Each key is sent only to its own service.'),
  );
  providerFields();
}

/* ---------- start ---------- */

for (const t of TABS) $(`tab-${t}`).addEventListener('click', () => go(t));
$('tabs').addEventListener('keydown', (e) => {
  const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
  if (!step) return;
  const next = TABS[(TABS.indexOf(tab) + step + TABS.length) % TABS.length];
  go(next);
  $(`tab-${next}`).focus();
});
$('open-settings').addEventListener('click', () => { $('download').hidden = true; go('settings'); });
$('open-download').addEventListener('click', () => {
  if ($('download').hidden) openMenu($('download'), state.video);
  else $('download').hidden = true;
});
$('download').addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  $('download').hidden = true;
  $('open-download').focus();
});

if (onlySettings) {
  tab = 'settings';
  render();
} else {
  windowId = (await chrome.windows.getCurrent()).id;
  chrome.tabs.onActivated.addListener((i) => { if (i.windowId === windowId) follow(); });
  chrome.tabs.onUpdated.addListener((id, change, t) => {
    if (t.active && t.windowId === windowId && (change.url || change.title || change.status === 'complete')) follow();
  });
  chrome.storage.onChanged.addListener(async (c, area) => {
    if (area === 'session' && c.jobs) renderJobs($('jobs'), c.jobs.newValue || []);
    if (area !== 'local') return;
    const made = state && !state.segments && c[`t:${state.id}`]?.newValue;
    if (made) {
      Object.assign(state, { segments: made, transcriptError: null });
      renderTab('transcript');
    }
    if (!c.settings) return;
    settings = await loadSettings();
    if (tab !== 'settings') render();
  });
  renderJobs($('jobs'), (await chrome.storage.session.get('jobs')).jobs || []);
  await follow();
}
