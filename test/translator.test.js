import test from 'node:test';
import assert from 'node:assert/strict';
import { ChromeStorageCacheStore, TranslationService } from '../src/core/translator.js';

test('TranslationService falls back from Google to Edge and persists normalized cache to ChromeStorageCacheStore', async () => {
  const memoryArea = {
    data: {},
    async get(key) {
      return { [key]: this.data[key] };
    },
    async set(obj) {
      Object.assign(this.data, obj);
    }
  };

  let calls = 0;
  const fetchImpl = async (url) => {
    calls++;
    if (url.includes('translate.googleapis.com')) {
      return { ok: false, status: 503, text: async () => '' };
    }
    if (url.includes('edge.microsoft.com')) {
      return { ok: true, status: 200, text: async () => 'jwt' };
    }
    if (url.includes('api-edge.cognitive.microsofttranslator.com')) {
      return { ok: true, status: 200, json: async () => [{ translations: [{ text: '欢迎使用实时字幕。' }] }] };
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  const cache1 = new ChromeStorageCacheStore({ storageArea: memoryArea, flushDelayMs: 0 });
  const svc1 = new TranslationService({ fetchImpl, cacheStore: cache1 });
  const r1 = await svc1.translate('Welcome to live captions.', { translatorProvider: 'auto', targetLang: 'zh-Hans' });
  assert.equal(r1.text, '欢迎使用实时字幕。');
  assert.equal(r1.providerUsed, 'edge');
  assert.equal(r1.cached, false);

  const callsBeforeReload = calls;
  const cache2 = new ChromeStorageCacheStore({ storageArea: memoryArea, flushDelayMs: 0 });
  const loaded = await cache2.load();
  assert.equal(loaded, 1);

  const svc2 = new TranslationService({ fetchImpl, cacheStore: cache2 });
  const r2 = await svc2.translate('  welcome   to live captions. ', { translatorProvider: 'auto', targetLang: 'zh-Hans' });
  assert.equal(r2.text, '欢迎使用实时字幕。');
  assert.equal(r2.cached, true);
  assert.equal(calls, callsBeforeReload);
});

test('TranslationService routes Ollama to native /api/chat with think:false and strips <think> tags', async () => {
  let req = null;
  const fetchImpl = async (url, init) => {
    req = { url, body: JSON.parse(init.body) };
    return {
      ok: true,
      status: 200,
      json: async () => ({ message: { content: '<think>reasoning</think>本地大模型翻译成功。' } })
    };
  };

  const svc = new TranslationService({ fetchImpl });
  const res = await svc.translate('Local LLM works.', {
    translatorProvider: 'ollama',
    targetLang: 'zh-Hans',
    ollamaBaseUrl: 'http://127.0.0.1:11434/v1',
    ollamaModel: 'qwen3:8b-local'
  });
  assert.equal(res.text, '本地大模型翻译成功。');
  assert.equal(req.url, 'http://127.0.0.1:11434/api/chat');
  assert.equal(req.body.think, false);
  assert.equal(req.body.stream, false);
});

test('TranslationService propagates sourceLang to Google/Edge URLs and isolates cache keys by sourceLang', async () => {
  const urls = [];
  const fetchImpl = async (url) => {
    urls.push(url);
    return {
      ok: true,
      status: 200,
      json: async () => [[['你好']]]
    };
  };

  const svc = new TranslationService({ fetchImpl });
  await svc.translate('こんにちは', { translatorProvider: 'google', sourceLang: 'ja', targetLang: 'zh-Hans' });
  await svc.translate('こんにちは', { translatorProvider: 'google', sourceLang: 'auto', targetLang: 'zh-Hans' });

  assert.equal(urls.length, 2);
  assert.ok(urls[0].includes('sl=ja'));
  assert.ok(urls[1].includes('sl=auto'));
});

test('TranslationService streams Ollama NDJSON deltas, suppresses partial <think> tags, and caches final result', async () => {
  const encoder = new TextEncoder();
  const chunks = [
    '{"message":{"content":"<think>draft "}}\n',
    '{"message":{"content":"reasoning</think>你"}}\n',
    '{"message":{"content":"好，世"}}\n{"message":{"content":"界。"}}\n'
  ];

  let req = null;
  let fetchCalls = 0;
  const fetchImpl = async (url, init) => {
    fetchCalls++;
    req = { url, body: JSON.parse(init.body) };
    const stream = new ReadableStream({
      start(controller) {
        for (const chunk of chunks) {
          controller.enqueue(encoder.encode(chunk));
        }
        controller.close();
      }
    });
    return {
      ok: true,
      status: 200,
      body: stream
    };
  };

  const partials = [];
  const svc = new TranslationService({ fetchImpl });
  const r1 = await svc.translate(
    'Hello world.',
    {
      translatorProvider: 'ollama',
      targetLang: 'zh-Hans',
      ollamaBaseUrl: 'http://127.0.0.1:11434',
      ollamaModel: 'qwen3:8b-local'
    },
    { onPartial: (text) => partials.push(text) }
  );

  assert.equal(req.url, 'http://127.0.0.1:11434/api/chat');
  assert.equal(req.body.stream, true);
  assert.equal(req.body.think, false);
  assert.deepEqual(partials, ['你', '你好，世', '你好，世界。']);
  assert.equal(r1.text, '你好，世界。');
  assert.equal(r1.providerUsed, 'ollama');
  assert.equal(r1.cached, false);

  const r2 = await svc.translate(
    'Hello world.',
    {
      translatorProvider: 'ollama',
      targetLang: 'zh-Hans',
      ollamaBaseUrl: 'http://127.0.0.1:11434',
      ollamaModel: 'qwen3:8b-local'
    },
    { onPartial: () => {} }
  );
  assert.equal(r2.text, '你好，世界。');
  assert.equal(r2.cached, true);
  assert.equal(fetchCalls, 1);
});
