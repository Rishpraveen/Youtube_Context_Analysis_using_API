export function toSeconds(stamp) {
  return stamp.split(':').reduce((t, n) => t * 60 + parseFloat(n.replace(',', '.')), 0);
}

export function toStamp(sec) {
  sec = Math.max(0, Math.floor(sec));
  const h = Math.floor(sec / 3600);
  const m = Math.floor(sec / 60) % 60;
  const s = String(sec % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}

/** Read pasted text: SRT, VTT, "0:12 words" lines, or plain text. */
export function parseTranscript(input) {
  const text = input.replace(/\r/g, '').replace(/^﻿/, '');
  const out = [];
  if (text.includes('-->')) {
    for (const block of text.split(/\n\s*\n/)) {
      const ls = block.split('\n');
      const i = ls.findIndex((l) => l.includes('-->'));
      if (i < 0) continue;
      const body = ls.slice(i + 1).join(' ').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
      if (body && out.at(-1)?.text !== body) out.push({ t: toSeconds(ls[i].split('-->')[0].trim()), text: body });
    }
    return out;
  }
  const stamp = /^\s*[[(]?((?:\d{1,2}:)?\d{1,3}:\d{2})[\])]?\s*[-–]?\s*(.*)$/;
  let timed = false;
  for (const line of text.split('\n')) {
    const m = line.match(stamp);
    if (m) {
      timed = true;
      out.push({ t: toSeconds(m[1]), text: m[2].trim() });
    } else if (line.trim()) {
      if (timed) out.at(-1).text = `${out.at(-1).text} ${line.trim()}`.trim();
      else out.push({ t: null, text: line.trim() });
    }
  }
  return out.filter((s) => s.text);
}

/** Rough count. Non-Latin scripts cost far more tokens per character. */
export function estimateTokens(s) {
  const wide = (s.match(/[^\x00-ɏ]/g) || []).length;
  return Math.ceil((s.length - wide) / 4 + wide);
}

/** Join short caption lines into passages of about `maxSeconds`. */
export function toPassages(segments, maxSeconds = 45, maxChars = 900) {
  const out = [];
  for (const s of segments) {
    const last = out.at(-1);
    const near = last && (s.t == null || s.t - last.t < maxSeconds);
    if (near && last.text.length + s.text.length < maxChars) last.text += ` ${s.text}`;
    else out.push({ t: s.t, text: s.text });
  }
  return out;
}

export const formatPassage = (p) => (p.t == null ? p.text : `[${toStamp(p.t)}] ${p.text}`);

const STOP = new Set(('a an and are as at be been but by can could did do does for from had has have he her his how i if in '
  + 'into is it its just me my no not of on or our she should so some than that the their them then there these they this to '
  + 'us was we were what when where which who why will with would you your video say says said tell about explain').split(' '));

// \p{M} keeps the vowel signs that Tamil, Telugu and Hindi words depend on.
export const words = (s) => (s.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{M}\p{N}']*/gu) || []);
export const keywords = (s) => words(s).filter((w) => w.length > 1 && !STOP.has(w))
  .map((w) => (/^[a-z]{5,}$/.test(w) ? w.replace(/(ing|ed|es|s)$/, '') : w));

/** BM25 ranking. Returns only passages that share a word with the query, best first. */
export function rank(passages, query) {
  const q = [...new Set(keywords(query))];
  const docs = passages.map((p) => keywords(p.text));
  const avg = docs.reduce((n, d) => n + d.length, 0) / (docs.length || 1) || 1;
  const df = Object.fromEntries(q.map((w) => [w, docs.filter((d) => d.includes(w)).length]));
  return passages.map((p, i) => {
    let score = 0;
    for (const w of q) {
      const tf = docs[i].filter((x) => x === w).length;
      if (!tf) continue;
      const idf = Math.log(1 + (docs.length - df[w] + 0.5) / (df[w] + 0.5));
      score += idf * (tf * 2.2) / (tf + 1.2 * (0.25 + 0.75 * docs[i].length / avg));
    }
    return { p, i, score };
  }).filter((x) => x.score > 0).sort((a, b) => b.score - a.score);
}
