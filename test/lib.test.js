import test from 'node:test';
import assert from 'node:assert/strict';
import { estimateTokens, parseTranscript, rank, toPassages, toSeconds, toStamp, words } from '../lib/transcript.js';
import { classify, parseMoods, score, tally, toneOverTime, topTerms } from '../lib/sentiment.js';
import { isAboutComments, isWholeVideo, pickSource } from '../lib/answer.js';
import { defaults, isLocalUrl, migrate } from '../lib/settings.js';
import { chat, chatModels, stripThinking, suggestModel } from '../lib/llm.js';
import { advice, parseCheck, quoteFinder } from '../lib/check.js';
import { idFromUrl } from '../lib/page.js';

test('timestamps convert both ways', () => {
  for (const s of ['0:04', '12:34', '1:02:03']) assert.equal(toStamp(toSeconds(s)), s);
});

test('reads SRT, VTT, stamped and plain transcripts', () => {
  assert.deepEqual(
    parseTranscript('1\n00:00:01,500 --> 00:00:03,000\nHello <i>there</i>\n\n2\n00:01:00,000 --> 00:01:02,000\nBye'),
    [{ t: 1.5, text: 'Hello there' }, { t: 60, text: 'Bye' }],
  );
  assert.equal(parseTranscript('WEBVTT\n\n00:02.000 --> 00:04.000\nHi')[0].t, 2);
  assert.deepEqual(parseTranscript('0:05\nfirst line\n[1:10] second'), [{ t: 5, text: 'first line' }, { t: 70, text: 'second' }]);
  assert.deepEqual(parseTranscript('just words'), [{ t: null, text: 'just words' }]);
  assert.deepEqual(parseTranscript('  \n'), []);
});

test('keeps Tamil and Telugu words whole', () => {
  assert.deepEqual(words('நன்றி బాగుంది'), ['நன்றி', 'బాగుంది']);
  assert.ok(estimateTokens('நன்றி நன்றி') > estimateTokens('hello hello'));
});

test('ranks the passage that answers the question first', () => {
  const p = toPassages([{ t: 0, text: 'welcome everyone' }, { t: 60, text: 'gradient descent lowers the cost' }, { t: 120, text: 'the end' }]);
  assert.equal(rank(p, 'How does gradient descent work?')[0].p.t, 60);
  assert.equal(rank(p, 'bananas').length, 0);
});

test('classifies sentiment, including negation, emoji and other languages', () => {
  const want = {
    'This is amazing, thank you': 'positive',
    'Worst video ever': 'negative',
    'not good at all': 'negative',
    'This is not bad': 'positive',
    '🔥🔥🔥': 'positive',
    'He was born in 1980': 'neutral',
    'semma video bro': 'positive',
    'மொக்கை': 'negative',
    'చాలా బాగుంది': 'positive',
    'これは何ですか': 'unknown',
  };
  for (const [text, mood] of Object.entries(want)) assert.equal(classify(text), mood, text);
  assert.ok(Math.abs(score('love love love love amazing perfect').value) <= 1);
});

test('tallies and finds repeated terms', () => {
  const c = [{ text: 'The animation rocks', mood: 'positive', likes: 5 }, { text: 'animation style?', mood: 'neutral', likes: 1 }];
  assert.equal(tally(c, (x) => x.likes).positive, 5);
  assert.deepEqual(topTerms(c), [['animation', 2]]);
});

test('tone chart needs enough signal', () => {
  const seg = (text) => Array.from({ length: 40 }, (_, i) => ({ t: i * 10, text }));
  assert.equal(toneOverTime(seg('the matrix has rows')), null);
  assert.ok(toneOverTime(seg('this is great')).every((b) => b.value > 0));
});

test('reads labels from tidy and untidy model replies', () => {
  assert.deepEqual([...parseMoods('1: positive\n2. Negative\n**3**: mixed\nSure!')], [[1, 'positive'], [2, 'negative'], [3, 'neutral']]);
});

test('spots question types', () => {
  assert.ok(isWholeVideo('Summarize the video'));
  assert.ok(!isWholeVideo('What is a neuron?'));
  assert.ok(isAboutComments('What do viewers say in the comments?'));
  assert.ok(!isAboutComments('What is a neuron?'));
});

test('a long transcript is searched, and the choice is reported', async () => {
  const segments = Array.from({ length: 400 }, (_, i) => ({
    t: i * 30, text: i === 300 ? 'the secret ingredient is saffron' : `filler words number ${i} about cooking rice slowly`,
  }));
  const r = await pickSource(defaults(), { segments, video: {} }, 'What is the secret ingredient?', 500);
  assert.match(r.text, /saffron/);
  assert.ok(r.partial && estimateTokens(r.text) <= 520);
  const small = await pickSource(defaults(), { segments: segments.slice(0, 3), video: {} }, 'x', 500);
  assert.equal(small.label, 'Based on the full transcript');
});

test('settings, addresses and model output', () => {
  const s = migrate({ apiProvider: 'gemini', geminiApiKey: 'k', geminiModel: 'm' });
  assert.deepEqual([s.provider, s.providers.gemini.key, s.providers.gemini.model], ['gemini', 'k', 'm']);
  assert.ok(isLocalUrl('http://192.168.1.4:11434') && !isLocalUrl('https://openrouter.ai/api/v1'));
  assert.equal(stripThinking('<think>hmm</think>\nHi'), 'Hi');
  assert.equal(idFromUrl('https://www.youtube.com/shorts/abcdefghijk'), 'abcdefghijk');
  assert.equal(idFromUrl('https://example.com/watch?v=x'), null);
});

test('lists only chat models and suggests a current one', () => {
  const gemini = chatModels('gemini', ['antigravity-preview-05-2026', 'gemini-2.5-flash', 'gemini-3.5-flash', 'gemini-3.5-flash-image',
    'gemini-3.5-flash-preview-tts', 'gemini-2.5-pro', 'gemini-live-2.5-flash', 'gemini-embedding-001', 'gemma-3-27b-it', 'nano-banana-pro-preview']);
  assert.deepEqual(gemini, ['gemini-2.5-flash', 'gemini-3.5-flash', 'gemini-2.5-pro', 'gemma-3-27b-it']);
  assert.equal(suggestModel('gemini', gemini), 'gemini-3.5-flash');
  assert.equal(suggestModel('gemini', ['gemini-flash-latest', 'gemma-3-27b-it']), 'gemini-flash-latest');
  assert.equal(suggestModel('huggingface', ['a/b']), '');
  assert.equal(suggestModel('ollama', ['llama3.2:latest']), 'llama3.2:latest');
});

test('retries without a system message when the model refuses one', async (t) => {
  const s = defaults();
  s.provider = 'gemini';
  Object.assign(s.providers.gemini, { key: 'k', model: 'gemma-3-27b-it' });
  const sent = [];
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    const { messages } = JSON.parse(init.body);
    sent.push(messages);
    return messages[0].role === 'system'
      ? new Response('[{"error":{"message":"Developer instruction is not enabled for models/gemma-3-27b-it"}}]', { status: 400 })
      : new Response('data: {"choices":[{"delta":{"content":"Hello"}}]}\n\ndata: [DONE]\n\n');
  });
  const messages = [{ role: 'system', content: 'Rules' }, { role: 'user', content: 'Hi' }];
  assert.equal(await chat(s, messages), 'Hello');
  assert.deepEqual(sent[1], [{ role: 'user', content: 'Rules\n\nHi' }]);
});

test('other errors are not retried', async (t) => {
  const s = defaults();
  s.provider = 'gemini';
  Object.assign(s.providers.gemini, { key: 'k', model: 'x' });
  const f = t.mock.method(globalThis, 'fetch', async () => new Response('{"error":{"message":"API key not valid"}}', { status: 400 }));
  await assert.rejects(chat(s, [{ role: 'system', content: 'a' }, { role: 'user', content: 'b' }]), /key was rejected.*API key not valid/);
  assert.equal(f.mock.callCount(), 1);
});

test('the check keeps only quotes that are really in the video, and finds their time itself', () => {
  const segments = [{ t: 0, text: 'Hello, I am a heart' }, { t: 5, text: 'doctor in Chennai.' }, { t: 60, text: 'இந்த மருந்து எல்லா நோயையும் குணப்படுத்தும்' }];
  const find = quoteFinder(segments, 'Buy my tonic with code CURE10 today');
  const r = parseCheck([
    'TYPE | Health advice', '**TOPIC** | Health',
    'SELF | "I am a heart doctor in Chennai"',
    'SELF | I have no medical degree at all',
    '- WARNING | இந்த மருந்து எல்லா நோயையும் குணப்படுத்தும் | miracle promise',
    'WARNING | buy my tonic with code CURE10 | selling',
    'CLAIM | இந்த மருந்து எல்லா நோயையும் குணப்படுத்தும் | no good evidence | No drug cures everything',
    'CLAIM | vaccines cause every illness known | disputed | invented quote',
  ].join('\n'), find);
  assert.deepEqual([r.type, r.topic, r.dropped], ['Health advice', 'health', 2]);
  assert.deepEqual(r.self.map((x) => x.t), [0]);
  assert.deepEqual(r.warnings.map((x) => [x.t, x.from]), [[60, 'transcript'], [null, 'description']]);
  assert.equal(r.claims.length, 1);
});

test('advice comes from the evidence', () => {
  const base = { topic: 'health', claims: [], warnings: [], hasTranscript: true };
  assert.equal(advice({ ...base, warnings: [{}] }).level, 'high');
  assert.equal(advice({ ...base, claims: [{ rating: 'supported' }] }).level, 'some');
  assert.equal(advice({ ...base, topic: 'other' }).level, 'none');
  assert.match(advice({ ...base, hasTranscript: false }).text, /Not enough/);
});
