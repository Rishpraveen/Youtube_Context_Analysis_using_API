import test from 'node:test';
import assert from 'node:assert/strict';
import { estimateTokens, parseTranscript, rank, toPassages, toSeconds, toStamp, words } from '../lib/transcript.js';
import { classify, parseMoods, score, tally, toneOverTime, topTerms } from '../lib/sentiment.js';
import { isAboutComments, isWholeVideo, pickSource } from '../lib/answer.js';
import { defaults, isLocalUrl, migrate } from '../lib/settings.js';
import { stripThinking } from '../lib/llm.js';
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
