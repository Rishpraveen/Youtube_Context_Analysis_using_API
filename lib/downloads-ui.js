// The download menu and the list of running and finished jobs.
import { button, h } from './dom.js';

const CHOICES = [
  ['best', 'Best quality', 'MP4 or MKV'],
  ['1080', 'Up to 1080p', 'MP4'],
  ['720', 'Up to 720p', 'MP4, smaller file'],
  ['audio', 'Audio only', 'MP3'],
];
const KIND = { best: 'Best quality', 1080: '1080p', 720: '720p', audio: 'Audio', transcript: 'Transcript' };

const call = (cmd, extra) => chrome.runtime.sendMessage({ type: 'helper', cmd, ...extra });

function setup(root, retry, { whisper, error } = {}) {
  const command = `python install.py${whisper ? ' --whisper' : ''}`;
  root.replaceChildren(...[
    h('h2', {}, whisper ? 'Add speech recognition' : 'Set up downloads'),
    h('p', { class: 'muted' }, whisper
      ? 'Writing a transcript on your computer needs an extra package, and a speech model of about 500 MB on first use.'
      : 'Downloads use yt-dlp, which runs on your computer. You set it up once and need Python 3.10 or later.'),
    error ? h('div', { class: 'error' }, error) : null,
    h('ol', {},
      h('li', {}, 'Open a terminal in the extension’s ', h('code', {}, 'helper'), ' folder.'),
      h('li', {}, 'Run ', h('code', {}, command))),
    h('div', { class: 'row' }, button('Check again', retry, 'btn solid'), button('Close', () => { root.hidden = true; })),
  ].filter(Boolean));
}

/** Ask the helper what it can do. Shows setup steps and returns null if it is not ready. */
async function ready(root, needWhisper, retry) {
  root.hidden = false;
  root.replaceChildren(h('div', { class: 'status' }, 'Checking the download helper'));
  const info = await call('hello').catch((e) => ({ error: e.message }));
  if (info?.ytdlp && (!needWhisper || info.whisper)) return info;
  setup(root, retry, { whisper: needWhisper, error: info?.error && !info.missing ? `The helper did not start: ${info.error}` : '' });
  return null;
}

export async function openMenu(root, video) {
  const info = await ready(root, false, () => openMenu(root, video));
  if (!info) return;
  root.replaceChildren(...[
    h('h2', {}, 'Download this video'),
    h('div', { class: 'choices' }, CHOICES.map(([kind, label, note]) => h('button', {
      type: 'button',
      onclick: () => {
        root.hidden = true;
        call('start', { video: video.id, title: video.title, kind });
      },
    }, h('span', {}, label), h('span', { class: 'muted small' }, kind === 'audio' && !info.ffmpeg ? 'M4A' : note)))),
    info.ffmpeg ? null : h('p', { class: 'muted small' }, 'ffmpeg is not installed, so quality is limited.'),
    h('p', { class: 'muted small' }, 'Files go to your Downloads folder. Download only videos you have the right to keep.'),
    button('Close', () => { root.hidden = true; }),
  ].filter(Boolean));
  root.querySelector('button').focus();
}

export async function startTranscript(root, video, model) {
  if (!await ready(root, true, () => startTranscript(root, video, model))) return;
  root.hidden = true;
  call('start', { video: video.id, title: video.title, kind: 'transcript', model });
}

export function renderJobs(root, jobs) {
  // Keep keyboard focus while progress redraws the list.
  const focus = document.activeElement?.dataset?.job;
  root.hidden = !jobs.length;
  root.replaceChildren(...jobs.map((j) => {
    const percent = j.status === 'running' && j.part != null ? Math.round(j.part * 100) : null;
    const act = (label, cmd) => {
      const b = button(label, () => call(cmd, { id: j.id }), 'text-btn');
      b.dataset.job = `${j.id}${cmd}`;
      return b;
    };
    return h('div', { class: `job ${j.status}` },
      h('div', { class: 'job-title', title: j.title }, `${KIND[j.kind]}: ${j.title}`),
      h('div', { class: 'row small' },
        h('span', { class: 'job-text', role: j.status === 'running' ? null : 'status' }, percent == null ? j.text : `${j.text}, ${percent}%`),
        j.status === 'running' ? act('Cancel', 'cancel') : null,
        j.file ? act('Show in folder', 'show') : null,
        j.status === 'running' ? null : act('Dismiss', 'dismiss')),
      j.status === 'running' ? h('progress', percent == null ? { 'aria-label': j.text } : { max: 100, value: percent, 'aria-label': j.text }) : null);
  }));
  if (focus) root.querySelector(`[data-job="${focus}"]`)?.focus();
}
