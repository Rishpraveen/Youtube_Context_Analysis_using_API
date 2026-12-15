import { toSeconds } from './transcript.js';

// Builds DOM nodes directly: model output never reaches innerHTML, and links and images are not rendered.
const INLINE = /(`[^`]+`)|(\*\*[^*]+\*\*)|(\*[^*\s][^*]*\*)|([[(]?\b\d{1,2}:\d{2}(?::\d{2})?\b(?:\s*[-–,]\s*\d{1,2}:\d{2}(?::\d{2})?)*[\])]?)/g;

function inline(parent, text, onSeek) {
  let at = 0;
  for (const m of text.matchAll(INLINE)) {
    parent.append(text.slice(at, m.index));
    at = m.index + m[0].length;
    if (m[1]) parent.append(node('code', m[1].slice(1, -1)));
    else if (m[2]) inline(parent.appendChild(node('strong')), m[2].slice(2, -2), onSeek);
    else if (m[3]) inline(parent.appendChild(node('em')), m[3].slice(1, -1), onSeek);
    else {
      m[4].match(/\d{1,2}(?::\d{2}){1,2}/g).forEach((stamp, i) => {
        if (i) parent.append(' ');
        const b = node('button', stamp);
        b.type = 'button';
        b.className = 'stamp';
        b.title = `Play from ${stamp}`;
        b.addEventListener('click', () => onSeek(toSeconds(stamp)));
        parent.append(b);
      });
    }
  }
  parent.append(text.slice(at));
}

function node(tag, text) {
  const e = document.createElement(tag);
  if (text !== undefined) e.textContent = text;
  return e;
}

export function renderMarkdown(text, onSeek) {
  const root = document.createDocumentFragment();
  let list = null;
  let para = null;
  let code = null;
  for (const line of text.split('\n')) {
    if (/^\s*```/.test(line)) {
      code = code ? null : root.appendChild(node('pre'));
      list = para = null;
      continue;
    }
    if (code) { code.append(`${line}\n`); continue; }
    const item = line.match(/^(\s*)(?:[-*•]|(\d+)[.)])\s+(.*)$/);
    const head = line.match(/^#{1,6}\s+(.*)$/);
    if (item) {
      const tag = item[2] ? 'OL' : 'UL';
      if (list?.tagName !== tag) {
        list = root.appendChild(node(tag));
        if (item[2]) list.start = Number(item[2]);
      }
      const li = list.appendChild(node('li'));
      if (item[1].length > 1) li.className = 'nested';
      inline(li, item[3], onSeek);
      para = null;
    } else if (head) {
      inline(root.appendChild(node('h3')), head[1].replace(/\*\*/g, ''), onSeek);
      list = para = null;
    } else if (!line.trim()) {
      para = null;
    } else {
      if (para) para.append(node('br'));
      else para = root.appendChild(node('p'));
      inline(para, line, onSeek);
      list = null;
    }
  }
  return root;
}
