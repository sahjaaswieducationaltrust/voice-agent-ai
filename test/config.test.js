import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';

// config.js reads the environment once at import, so each case runs in a child process.
function configWith(env) {
  const code = "import('./src/config.js').then(({ config }) => console.log(JSON.stringify(config)))";
  const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(DEEPGRAM|LLM|CALL_ENGINE|AUDIO_)/.test(k)));
  const out = execFileSync(process.execPath, ['-e', code], { env: { ...clean, ...env }, encoding: 'utf8' });
  return JSON.parse(out.trim().split('\n').at(-1));
}

test('defaults to Deepgram cloud', () => {
  const c = configWith({ DEEPGRAM_API_KEY: 'k' });
  assert.equal(c.deepgram.mode, 'cloud');
  assert.equal(c.deepgram.httpUrl, 'https://api.deepgram.com');
  assert.equal(c.deepgram.agentUrl, 'wss://agent.deepgram.com/v1/agent/converse');
  assert.equal(c.callEngine, 'auto');
});

test('DEEPGRAM_URL switches everything to self-hosted', () => {
  const c = configWith({ DEEPGRAM_URL: 'http://deepgram-api:8080/' });
  assert.equal(c.deepgram.mode, 'self-hosted');
  assert.equal(c.deepgram.httpUrl, 'http://deepgram-api:8080');
  assert.equal(c.deepgram.wsUrl, 'ws://deepgram-api:8080');
  assert.equal(c.deepgram.agentUrl, 'ws://deepgram-api:8080/v1/agent/converse');
});

test('open_ai is an alias for openai_compatible', () => {
  const c = configWith({ LLM_PROVIDER: 'open_ai', LLM_BASE_URL: 'http://vllm:8000/v1/' });
  assert.equal(c.llm.provider, 'openai_compatible');
  assert.equal(c.llm.baseUrl, 'http://vllm:8000/v1');
});

test('rejects an unknown call engine', () => {
  assert.throws(() => configWith({ CALL_ENGINE: 'magic' }), /CALL_ENGINE must be one of/);
});
