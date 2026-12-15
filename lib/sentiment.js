import { words, keywords } from './transcript.js';

// Small word list so a first read works offline and instantly. It includes common
// romanised and native Tamil, Telugu and Hindi words seen in YouTube comments.
const LEX = {
  3: `amazing awesome brilliant excellent fantastic incredible love loved loves masterpiece outstanding perfect phenomenal superb
    wonderful best legend legendary goat magnificent flawless semma vera sema adipoli mass kirrak adhurs zabardast
    அருமை சூப்பர் అద్భుతం సూపర్ शानदार ज़बरदस्त जबरदस्त`,
  2: `beautiful beautifully clear clearly enjoy enjoyed enjoying favorite favourite fun funny glad good grateful great happy helpful
    impressive informative insightful inspiring interesting masterful nice recommend recommended respect super thank thanks thankful thx
    underrated useful valuable well worth wow win gem talented genius hilarious nalla nallaa romba nandri bagundi baagundi chala
    dhanyavadalu accha acha badhiya mast shukriya dhanyavad நன்றி நல்ல బాగుంది ధన్యవాదాలు अच्छा धन्यवाद बढ़िया`,
  1: `better cool easy easier fine fresh helped helps hope hopeful interested like liked likes lol haha lmao okay pleasant right smart
    solid understand understood learned learnt agree proud support sweet calm`,
  '-1': `bit boring but confused confusing difficult hard long loud miss missed missing problem slow unclear unfortunately weird
    issue issues doubt annoying sad unnecessary lacking repetitive`,
  '-2': `angry bad bored clickbait dislike disappointed disappointing dumb error fail failed fake fraud lie lies lying misleading nonsense
    overrated poor poorly ridiculous rubbish scam sorry stupid ugly unwatchable useless waste wasted wrong worse spam cringe broken
    mokka mosam kevalam waste bakwas bekaar bekar ghatiya kharab மொக்கை மோசம் చెత్త बकवास बेकार खराब`,
  '-3': `awful disgusting hate hated hates horrible pathetic terrible worst garbage trash disgrace toxic`,
};
// Context words that carry no feeling by themselves.
const NOT_SENTIMENT = new Set(['but', 'bit', 'romba', 'chala', 'well', 'right', 'like', 'vera']);
const SCORE = new Map();
for (const [v, list] of Object.entries(LEX)) {
  for (const w of list.split(/\s+/)) if (!NOT_SENTIMENT.has(w)) SCORE.set(w, Number(v));
}
const EMOJI = new Map([
  ...[...'❤🧡💛💚💙💜🖤🤍😍🥰🔥🎉👏🙌💯🏆🤩😘'].map((e) => [e, 2.5]),
  ...[...'👍😊😀😁😂🤣😄😃🙏😎💪✨👌😆🙂'].map((e) => [e, 1.5]),
  ...[...'👎😡🤬🤮💩😠🤢'].map((e) => [e, -2.5]),
  ...[...'😞😢😭😒🙄😕☹😔😴🥱'].map((e) => [e, -1.2]),
]);
const NEGATE = new Set(['not', 'no', 'never', "don't", 'dont', "doesn't", 'doesnt', "didn't", 'didnt', "isn't", 'isnt', "wasn't",
  'wasnt', "can't", 'cant', 'cannot', "won't", 'wont', 'without', 'hardly', 'illa', 'illai', 'ledu', 'nahi', 'nahin']);
const BOOST = new Set(['very', 'really', 'so', 'extremely', 'absolutely', 'super', 'too', 'totally', 'romba', 'chala', 'bahut', 'most']);

/** Score from -1 to 1. `known` is false when nothing in the text was recognised. */
export function score(text) {
  const toks = words(text.replace(/[’‘]/g, "'"));
  let sum = 0;
  let hits = 0;
  toks.forEach((w, i) => {
    let v = SCORE.get(w);
    if (v === undefined) return;
    if (BOOST.has(toks[i - 1])) v *= 1.3;
    if (toks.slice(Math.max(0, i - 3), i).some((x) => NEGATE.has(x))) v *= -0.7;
    sum += v;
    hits++;
  });
  for (const ch of new Set(text)) {
    const v = EMOJI.get(ch);
    if (v) { sum += v; hits++; }
  }
  return { value: sum / Math.sqrt(sum * sum + 12), known: hits > 0 };
}

/** positive, negative, neutral, or unknown for a language the word list cannot read. */
export function classify(text) {
  const { value, known } = score(text);
  if (known) return value > 0.2 ? 'positive' : value < -0.2 ? 'negative' : 'neutral';
  const letters = text.match(/\p{L}/gu) || [];
  const latin = letters.filter((c) => /[a-zA-Z]/.test(c)).length;
  return letters.length && latin / letters.length < 0.5 ? 'unknown' : 'neutral';
}

export function tally(comments, weight = () => 1) {
  const n = { positive: 0, neutral: 0, negative: 0, unknown: 0 };
  for (const c of comments) n[c.mood] += weight(c);
  return n;
}

/** Terms by the number of comments that use them. */
export function topTerms(comments, limit = 10) {
  const count = new Map();
  for (const c of comments) {
    const seen = new Set(words(c.text).filter((w) => w.length > 3 && !/^\d+$/.test(w) && !SCORE.has(w) && keywords(w).length && !FILLER.has(w)));
    for (const w of seen) count.set(w, (count.get(w) || 0) + 1);
  }
  return [...count].filter(([, n]) => n >= Math.max(2, comments.length / 33)).sort((a, b) => b[1] - a[1]).slice(0, limit);
}
const FILLER = new Set(('also because been being even ever every from here like made make many more most much only other over people '
  + 'really same still such than very watch watched watching well went were youtube comment comments channel videos after before '
  + "again always never know think thing things time want going back through while don't didn't it's i'm i've that's you're can't "
  + 'dont didnt thats youre cant doesn\'t isn\'t they\'re something anything everything someone everyone actually another around first '
  + 'look need needed made maybe wait able literally actually definitely exactly basically probably simply just says said tell getting makes making takes guys sure since though where those until years year right will').split(' '));

/** Average tone of the speech in equal time slices, or null if too little was recognised. */
export function toneOverTime(segments, bins = 32) {
  const timed = segments.filter((s) => s.t != null);
  if (timed.length < 12) return null;
  const end = timed.at(-1).t + 5;
  const n = Math.min(bins, Math.floor(timed.length / 3));
  const out = Array.from({ length: n }, (_, i) => ({ start: (i * end) / n, end: ((i + 1) * end) / n, sum: 0, hits: 0 }));
  for (const s of timed) {
    const r = score(s.text);
    const b = out[Math.min(n - 1, Math.floor((s.t / end) * n))];
    if (r.known) { b.sum += r.value; b.hits++; }
  }
  if (out.filter((b) => b.hits).length < n / 3) return null;
  return out.map((b) => ({ start: b.start, end: b.end, value: b.hits ? b.sum / b.hits : 0, hits: b.hits }));
}

/** Read "3: positive" lines from a model. Returns a Map of index to mood. */
export function parseMoods(text) {
  const out = new Map();
  for (const m of text.matchAll(/^\W*(\d+)\W+(positive|negative|neutral|mixed)\b/gim)) {
    const mood = m[2].toLowerCase();
    out.set(Number(m[1]), mood === 'mixed' ? 'neutral' : mood);
  }
  return out;
}
