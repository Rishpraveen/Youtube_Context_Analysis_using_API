// Runs in the background worker, so downloads carry on when the side panel is closed.
import { cachePut } from './page.js';

const HOST = 'com.rishpraveen.youtube_context_analyzer';
let port = null;
let waiting = []; // callers of hello()
let jobs = [];
const segments = new Map(); // job id -> transcript so far

const active = () => jobs.some((j) => j.status === 'running');

const restored = chrome.storage.session.get('jobs').then((r) => {
  // Anything still marked as running belongs to a worker that has since stopped.
  jobs = (r.jobs || []).map((j) => (j.status === 'running' ? { ...j, status: 'error', text: 'Interrupted. Start it again.' } : j));
});

// The panel watches this key, so saving also updates the screen.
const publish = () => chrome.storage.session.set({ jobs });

function update(id, patch) {
  const j = jobs.find((x) => x.id === id);
  if (j) Object.assign(j, patch);
  publish();
}

function connect() {
  if (port) return port;
  const p = port = chrome.runtime.connectNative(HOST);
  p.onMessage.addListener(onMessage);
  p.onDisconnect.addListener(() => {
    const why = chrome.runtime.lastError?.message || '';
    if (port === p) port = null;
    waiting.forEach((f) => f({ missing: /not found/i.test(why), error: why || 'The helper stopped.' }));
    waiting = [];
    for (const j of jobs) if (j.status === 'running') Object.assign(j, { status: 'error', text: 'The helper stopped. Start it again.' });
    publish();
  });
  return p;
}

// An open connection keeps both the helper and this worker alive, so close it when idle.
function rest() {
  setTimeout(() => {
    if (port && !active() && !waiting.length) {
      port.disconnect();
      port = null;
    }
  }, 3000);
}

async function onMessage(m) {
  if (m.type === 'hello') {
    waiting.forEach((f) => f(m));
    waiting = [];
  } else if (m.type === 'progress') {
    update(m.job, { text: m.text, part: m.part ?? null });
  } else if (m.type === 'segments') {
    segments.set(m.job, [...(segments.get(m.job) || []), ...m.segments]);
  } else if (m.type === 'done') {
    const j = jobs.find((x) => x.id === m.job);
    const found = segments.get(m.job);
    segments.delete(m.job);
    if (j?.kind === 'transcript') {
      if (found?.length) {
        await cachePut(j.video, found);
        update(m.job, { status: 'done', text: 'Transcript ready' });
      } else update(m.job, { status: 'error', text: 'No speech was found in this video.' });
    } else update(m.job, { status: 'done', text: 'Saved to Downloads', file: m.file });
  } else if (m.type === 'error') {
    segments.delete(m.job);
    update(m.job, { status: 'error', text: m.text });
  } else if (m.type === 'cancelled') {
    segments.delete(m.job);
    jobs = jobs.filter((j) => j.id !== m.job);
    publish();
  }
  if (m.type !== 'progress' && m.type !== 'segments') rest();
}

const hello = () => new Promise((resolve) => {
  waiting.push(resolve);
  connect().postMessage({ cmd: 'hello' });
});

export async function handle(msg) {
  await restored;
  if (msg.cmd === 'hello') return hello();
  if (msg.cmd === 'start') {
    const same = jobs.find((j) => j.status === 'running' && j.video === msg.video && j.kind === msg.kind);
    if (same) return {};
    const id = crypto.randomUUID();
    jobs = [...jobs.filter((j) => j.video !== msg.video || j.kind !== msg.kind), {
      id, video: msg.video, title: msg.title, kind: msg.kind, status: 'running', text: 'Starting', part: null,
    }];
    publish();
    connect().postMessage({ cmd: 'start', job: id, video: msg.video, kind: msg.kind, model: msg.model });
  } else if (msg.cmd === 'cancel') {
    update(msg.id, { text: 'Cancelling', part: null });
    port?.postMessage({ cmd: 'cancel', job: msg.id });
  } else if (msg.cmd === 'dismiss') {
    jobs = jobs.filter((j) => j.id !== msg.id || j.status === 'running');
    publish();
  } else if (msg.cmd === 'show') {
    const j = jobs.find((x) => x.id === msg.id);
    if (j?.file) connect().postMessage({ cmd: 'show', file: j.file });
    rest();
  }
  return {};
}
