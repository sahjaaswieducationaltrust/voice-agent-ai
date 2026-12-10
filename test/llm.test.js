import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SentenceSplitter, normaliseHistory } from '../src/llm.js';
import { prefetch } from '../src/pipeline.js';

const split = (chunks, opts) => {
  const s = new SentenceSplitter(opts);
  const out = chunks.flatMap((c) => s.push(c));
  return [...out, ...s.flush()];
};

test('splits streamed text into sentences', () => {
  const text = "Oh right. It's about me payments! Have they stopped? Yeah.";
  const tokens = text.match(/\S+\s*/g);
  assert.deepEqual(split(tokens), ["Oh right. It's about me payments!", 'Have they stopped?', 'Yeah.']);
});

test('does not split until a sentence is complete', () => {
  const s = new SentenceSplitter();
  assert.deepEqual(s.push('Hello there, I'), []);
  assert.deepEqual(s.push("'m ringing about the bill. And"), ["Hello there, I'm ringing about the bill."]);
  assert.deepEqual(s.flush(), ['And']);
});

test('breaks very long sentences at a comma', () => {
  const long = 'well I rang them on Monday, and then again on Tuesday, and nobody ever got back to me about any of it, so here I am again ringing you lot';
  const parts = split([long], { maxChars: 60 });
  assert.ok(parts.length > 1);
  assert.ok(parts.every((p) => p.length <= 60 + 2));
  assert.equal(parts.join(' '), long);
});

test('history merges same-role turns and starts with the user', () => {
  assert.deepEqual(
    normaliseHistory([
      { role: 'assistant', content: 'Hiya.' },
      { role: 'user', content: 'Hello.' },
      { role: 'user', content: ' Who is this? ' },
      { role: 'assistant', content: '' },
    ]),
    [
      { role: 'user', content: '[Call connected]' },
      { role: 'assistant', content: 'Hiya.' },
      { role: 'user', content: 'Hello.\nWho is this?' },
    ],
  );
});

test('prefetch reads ahead and replays everything in order', async () => {
  let produced = 0;
  async function* source() {
    for (let i = 0; i < 3; i++) {
      produced++;
      yield i;
    }
  }
  const it = prefetch(source());
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(produced, 3, 'consumed before anyone read');
  const got = [];
  for await (const v of it) got.push(v);
  assert.deepEqual(got, [0, 1, 2]);
});

test('prefetch surfaces errors to the reader', async () => {
  async function* bad() {
    yield 1;
    throw new Error('tts down');
  }
  const got = [];
  await assert.rejects(async () => {
    for await (const v of prefetch(bad())) got.push(v);
  }, /tts down/);
  assert.deepEqual(got, [1]);
});
