import test from 'node:test';
import assert from 'node:assert/strict';
import { deflateRawSync } from 'node:zlib';
import {
  buildNovelAiPayload,
  composeNovelAiNegativePrompt,
  composeNovelAiPrompt,
  generateNovelAiImages,
  normalizeNovelAiEndpoint,
  unzipNovelAiImages,
} from '../../src/ui/api/novelai-direct.js';
import { PNG_BASE64 } from '../mocks/mock-upstream.js';

test('NovelAI 暂时失败后自动重试，成功即停止且保持提示词与随机种子', async t => {
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  const bodies = [];
  globalThis.fetch = async (_url, options) => {
    bodies.push(JSON.parse(options.body));
    return new Response(JSON.stringify(bodies.length < 3
      ? { error: { message: 'temporarily unavailable' } }
      : { images: [PNG_BASE64] }), { status: bodies.length < 3 ? 502 : 200,
      headers: { 'Content-Type': 'application/json' } });
  };
  const result = await generateNovelAiImages({
    config: { baseUrl: 'https://example.com', model: 'nai-diffusion-4-5-full', defaultSize: '832x1216', seed: -1 },
    apiKey: 'test', prompt: 'original', artistPrompt: 'artist', parameters: {},
    settings: { enableSmartRetry: true }, retryDelays: [0, 0, 0],
  });
  assert.equal(result.sources.length, 1);
  assert.equal(bodies.length, 3);
  assert.deepEqual(bodies[1], bodies[0]);
  assert.deepEqual(bodies[2], bodies[0]);
});

function storedZip(name, data, method = 0) {
  const nameBytes = Buffer.from(name);
  const body = Buffer.from(data);
  const compressed = method === 8 ? deflateRawSync(body) : body;
  const local = Buffer.alloc(30 + nameBytes.length + compressed.length);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(0, 6);
  local.writeUInt16LE(method, 8);
  local.writeUInt32LE(compressed.length, 18);
  local.writeUInt32LE(body.length, 22);
  local.writeUInt16LE(nameBytes.length, 26);
  nameBytes.copy(local, 30);
  compressed.copy(local, 30 + nameBytes.length);

  const central = Buffer.alloc(46 + nameBytes.length);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(20, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt16LE(0, 8);
  central.writeUInt16LE(method, 10);
  central.writeUInt32LE(compressed.length, 20);
  central.writeUInt32LE(body.length, 24);
  central.writeUInt16LE(nameBytes.length, 28);
  central.writeUInt32LE(0, 42);
  nameBytes.copy(central, 46);

  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(1, 8);
  eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(central.length, 12);
  eocd.writeUInt32LE(local.length, 16);
  return Buffer.concat([local, central, eocd]);
}

test('NovelAI 按画师串、正文、质量标签的顺序组装提示词', () => {
  assert.equal(
    composeNovelAiPrompt('1girl, sunset', 'artist:sample', {
      model: 'nai-diffusion-4-5-full',
      qualityTags: true,
    }),
    'artist:sample, 1girl, sunset, very aesthetic, masterpiece, no text',
  );
  assert.equal(
    composeNovelAiPrompt('1girl', '', { model: 'nai-diffusion-4-5-full', qualityTags: false }),
    '1girl',
  );
});

test('NovelAI V5 支持关闭、Light 与 Standard 三档质量词', () => {
  const base = { model: 'nai-diffusion-5-full' };
  assert.equal(
    composeNovelAiPrompt('1girl', 'artist:sample', { ...base, v5QualityPreset: 'none' }),
    'artist:sample, 1girl',
  );
  assert.equal(
    composeNovelAiPrompt('1girl', 'artist:sample', { ...base, v5QualityPreset: 'light' }),
    'artist:sample, 1girl, very aesthetic, amazing quality, no text',
  );
  assert.equal(
    composeNovelAiPrompt('1girl', 'artist:sample', { ...base, v5QualityPreset: 'standard' }),
    'artist:sample, 1girl, very aesthetic, masterpiece, no text',
  );
});

test('NovelAI V5 负面预设按画师负面、全局负面、官方预设的顺序合并', () => {
  const negative = composeNovelAiNegativePrompt('avoid artist', {
    model: 'nai-diffusion-5-full',
    negativePrompt: 'avoid global',
    v5UcPreset: 'light',
  });
  assert.match(negative, /^avoid artist, avoid global, lowres, bad hands/);
  assert.match(negative, /0::ai-generated::$/);
  assert.equal(
    composeNovelAiNegativePrompt('avoid artist', {
      model: 'nai-diffusion-4-5-full',
      negativePrompt: 'avoid global',
      v5UcPreset: 'heavy',
    }),
    'avoid artist, avoid global',
  );
});

test('NovelAI V5 请求记录所选质量档且不会让上游重复套用 UC', () => {
  const generated = buildNovelAiPayload({
    config: {
      model: 'nai-diffusion-5-full',
      sampler: 'k_euler',
      noiseSchedule: 'karras',
      defaultSize: '768x1152',
      defaultCount: 1,
      steps: 28,
      scale: 5,
      seed: 42,
      negativePrompt: '',
      v5QualityPreset: 'light',
      v5UcPreset: 'human_focus',
      variety: false,
    },
    prompt: '1girl',
    artistPrompt: '',
    artistNegativePrompt: 'custom negative',
  });
  assert.match(generated.resolvedPrompt, /amazing quality/);
  assert.doesNotMatch(generated.resolvedPrompt, /masterpiece/);
  assert.match(generated.resolvedNegativePrompt, /custom negative/);
  assert.match(generated.resolvedNegativePrompt, /mismatched pupils/);
  assert.equal(generated.body.parameters.qualityPresetId, 'light');
  assert.equal(generated.body.parameters.tag_hint_qt, 1);
  assert.equal(generated.body.parameters.ucPresetId, 'none');
});

test('NovelAI 站点可填写 Base URL 或完整生图端点', () => {
  assert.equal(
    normalizeNovelAiEndpoint('https://image.novelai.net', '/ai/generate-image'),
    'https://image.novelai.net/ai/generate-image',
  );
  assert.equal(
    normalizeNovelAiEndpoint('https://nai.example/ai/generate-image', '/ai/generate-image'),
    'https://nai.example/ai/generate-image',
  );
  assert.equal(
    normalizeNovelAiEndpoint('https://relay.example/api', '/ai/generate-image'),
    'https://relay.example/api/generate-direct',
  );
});

test('Aurora 常见的 /api/v1 地址会自动切换到原生 NAI 路由', () => {
  assert.equal(
    normalizeNovelAiEndpoint('https://relay.example/api/v1', '/ai/generate-image'),
    'https://relay.example/api/generate-direct',
  );
  assert.equal(
    normalizeNovelAiEndpoint('https://relay.example/api/v1/', '/ai/generate-image'),
    'https://relay.example/api/generate-direct',
  );
  assert.equal(
    normalizeNovelAiEndpoint('https://relay.example/api/v1', '/custom/nai'),
    'https://relay.example/api/v1/custom/nai',
  );
});

test('NovelAI V4.5 请求包含官方提示词结构和可复现种子', () => {
  const generated = buildNovelAiPayload({
    config: {
      model: 'nai-diffusion-4-5-full',
      sampler: 'k_euler',
      noiseSchedule: 'karras',
      defaultSize: '832x1216',
      defaultCount: 1,
      steps: 28,
      scale: 5,
      cfgRescale: 0,
      seed: 1234,
      negativePrompt: 'bad hands',
      qualityTags: true,
      variety: true,
    },
    prompt: '1girl',
    artistPrompt: 'artist:sample',
    size: '512x768',
    count: 2,
  });
  assert.equal(generated.seed, 1234);
  assert.equal(generated.body.input, generated.resolvedPrompt);
  assert.equal(generated.body.model, 'nai-diffusion-4-5-full');
  assert.equal(generated.body.parameters.width, 512);
  assert.equal(generated.body.parameters.height, 768);
  assert.equal(generated.body.parameters.n_samples, 2);
  assert.equal(generated.body.parameters.v4_prompt.caption.base_caption, generated.resolvedPrompt);
  assert.equal(generated.body.parameters.v4_negative_prompt.caption.base_caption, 'bad hands');
  assert.equal(generated.body.parameters.skip_cfg_above_sigma, 59.04722600415217);
  assert.equal('sm' in generated.body.parameters, false);
  assert.equal('sm_dyn' in generated.body.parameters, false);
});

test('NovelAI ZIP 图片包可解出原始图片字节', async () => {
  const png = Buffer.from(PNG_BASE64, 'base64');
  const zip = storedZip('image_0.png', png);
  const images = await unzipNovelAiImages(zip);
  assert.equal(images.length, 1);
  assert.deepEqual(Buffer.from(images[0]), png);
});

test('NovelAI Deflate ZIP 图片包可在浏览器流中解压', async () => {
  const png = Buffer.from(PNG_BASE64, 'base64');
  const zip = storedZip('image_0.png', png, 8);
  const images = await unzipNovelAiImages(zip);
  assert.deepEqual(Buffer.from(images[0]), png);
});

test('NAI 中转站使用 Bearer Key、原生请求体并解析 ZIP 响应', async t => {
  const originalFetch = globalThis.fetch;
  const png = Buffer.from(PNG_BASE64, 'base64');
  const zip = storedZip('image_0.png', png);
  let request;
  globalThis.fetch = async (url, options) => {
    request = { url, options, body: JSON.parse(options.body) };
    return new Response(zip, {
      status: 200,
      headers: { 'Content-Type': 'application/zip' },
    });
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  const result = await generateNovelAiImages({
    config: {
      baseUrl: 'https://nai-relay.example',
      generationPath: '/ai/generate-image',
      model: 'nai-diffusion-4-5-full',
      sampler: 'k_euler',
      noiseSchedule: 'karras',
      defaultSize: '512x768',
      defaultCount: 1,
      steps: 28,
      scale: 5,
      cfgRescale: 0,
      seed: 7,
      negativePrompt: '',
      qualityTags: true,
      variety: true,
      timeoutMs: 1000,
    },
    apiKey: 'relay-secret-key',
    artistPrompt: 'artist:sample',
    prompt: '1girl',
    parameters: { size: '512x768', count: 1 },
    settings: { allowHttp: false, maxImageBytes: 1024 * 1024 },
  });
  assert.equal(request.url, 'https://nai-relay.example/ai/generate-image');
  assert.equal(request.options.headers.Authorization, 'Bearer relay-secret-key');
  assert.equal(request.body.action, 'generate');
  assert.equal(request.body.model, 'nai-diffusion-4-5-full');
  assert.equal(request.body.parameters.width, 512);
  assert.equal(request.body.parameters.height, 768);
  assert.match(request.body.input, /^artist:sample, 1girl/);
  assert.equal(result.sources[0].sourceType, 'bytes');
  assert.deepEqual(result.sources[0].value, new Uint8Array(png));
  assert.equal(result.seed, 7);
});

test('Latent 旧预设默认直收图片包，不等连接关闭，超时不重发，找回仍只读', async t => {
  const { createDirectApiClient } = await import('../../src/ui/api/direct-client.js');
  const { createMemoryGalleryMetadataStore } = await import('../../src/ui/api/gallery-metadata-store.js');
  const tag = { tagId: 'latent-tag', prompt: '水彩', ordinal: 0, attempts: [], resultIds: [] };
  const message = { mes: '<draw>水彩</draw>', extra: { stImageAtelier: { tags: [tag] } } };
  const keys = new Map();
  const client = createDirectApiClient({
    compat: { chat: () => [message], currentChatId: () => 'chat', save: async () => {}, headers: () => ({}) },
    extensionSettings: {}, saveSettingsDebounced() {}, galleryStore: createMemoryGalleryMetadataStore(),
    keyStorage: { getItem: k => keys.get(k), setItem: (k, v) => keys.set(k, v) },
  });
  const requests = [];
  const uploads = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url === '/api/images/upload') {
      uploads.push(JSON.parse(options.body));
      return Response.json({ path: 'user/images/latent.png' });
    }
    requests.push({ url, method: options.method, body: options.body && JSON.parse(options.body),
      authorization: options.headers.Authorization, key: options.headers['Idempotency-Key'] });
    if (url.endsWith('/generate/status')) return Response.json({ workersOnline: 1 });
    if (url.endsWith('/ai/generate-image')) {
      if (requests.length > 2) return Response.json({ message: 'timeout' }, { status: 504 });
      const zip = storedZip('image_0.png', Buffer.from(PNG_BASE64, 'base64'), 8);
      return new Response(new ReadableStream({
        start(c) {
          c.enqueue(zip.subarray(0, -11));
          c.enqueue(zip.subarray(-11));
          // Deliberately no close: an intact ZIP must be enough.
        },
      }));
    }
    if (url.endsWith('/generate/job-1')) return Response.json({ id: 'job-1', status: 'succeeded', artworkId: 'pic-1' });
    return new Response(Buffer.from(PNG_BASE64, 'base64'), { headers: { 'Content-Type': 'image/png' } });
  });
  await client.updateSettings({ enableSmartRetry: true });
  const preset = await client.createPreset({ template: 'latent', name: 'Latent' });
  await client.updatePreset(preset.id, { apiKey: 'latent-key', generationPath: '/api/novelai/ai/generate-image', extraBody: { num_inference_steps: 6, seed: 0 } });
  const input = { tagId: tag.tagId, prompt: tag.prompt, requestMode: 'manual',
    parameters: { quality: 'max', count: 3, ratio: 'landscape' } };
  const done = await client.generate({ ...input, attemptId: 'one' });
  assert.equal(done.status, 'succeeded');
  assert.deepEqual(requests.map(r => r.url), ['/api/generate/status',
    '/api/novelai/ai/generate-image'].map(path => 'https://latent.moe' + path));
  assert.ok(requests.every(r => r.authorization === 'Bearer latent-key'));
  assert.deepEqual(requests[1].body, { input: '水彩', model: 'nai-diffusion-4-5-full',
    parameters: { width: 1536, height: 928, steps: 6, sampler: 'k_euler', seed: 0 } });
  assert.equal(uploads[0].image, PNG_BASE64);
  assert.equal(tag.latestResultId, done.resultIds[0]);
  assert.equal(done.parameters.size, '1536x928');
  await assert.rejects(client.generate({ ...input, attemptId: 'long', prompt: '花'.repeat(2001) }), /2000/);
  await assert.rejects(client.generate({ ...input, attemptId: 'two' }), /私人作品库/);
  assert.equal(requests.filter(r => r.method === 'POST').length, 2);
  const before = requests.length;
  await client.generate({ ...input, attemptId: 'recover', recoveryTaskId: 'job:job-1' });
  await client.generate({ ...input, attemptId: 'link', recoveryTaskId: 'art:pic-2' });
  assert.deepEqual(requests.slice(before).map(r => r.method + ' ' + new URL(r.url).pathname),
    ['GET /api/generate/job-1', 'GET /api/media/pic-1', 'GET /api/media/pic-2']);
});

test('Latent 无可用节点不提交，断流只读原作品，找回链接仅限本域', async t => {
  const { generateLatentImage, latentRecoveryId } = await import('../../src/ui/api/latent-direct.js');
  const { LATENT_PRESET } = await import('../../src/ui/api/moss-image.js');
  assert.equal(latentRecoveryId('https://latent.moe/artwork/ab-12?x=1'), 'art:ab-12');
  assert.equal(latentRecoveryId('https://other.example/artwork/ab'), '');
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push(options.method + ' ' + new URL(url).pathname);
    if (url.endsWith('/status')) return Response.json({ workersOnline: 0 });
    if (url.includes('/api/media/')) throw new TypeError('disconnected');
    return new Response(Buffer.from(PNG_BASE64, 'base64'));
  });
  const params = { preset: LATENT_PRESET, settings: {}, apiKey: 'key', prompt: '海边' };
  await assert.rejects(generateLatentImage(params), /未提交/);
  await assert.rejects(generateLatentImage({ ...params, recoveryId: '../oops' }), /找回/);
  const images = await generateLatentImage({ ...params, recoveryId: 'art:pic' });
  assert.equal(images[0].sourceType, 'bytes');
  assert.deepEqual(calls, ['GET /api/generate/status', 'GET /api/media/pic', 'GET /api/media/pic', 'GET /media/pic']);
});

test('Latent 取图允许存储跳转，原图断流自动取同一作品预览，不重发生图', async t => {
  const { generateLatentImage } = await import('../../src/ui/api/latent-direct.js');
  const { LATENT_PRESET } = await import('../../src/ui/api/moss-image.js');
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push({ url, method: options.method, redirect: options.redirect, auth: options.headers.Authorization });
    if (url.endsWith('/status')) return Response.json({ workersOnline: 1 });
    if (url.endsWith('/generate/a')) return Response.json({ id: 'a', status: 'succeeded', artworkId: 'abc' });
    const png = Buffer.from(PNG_BASE64, 'base64');
    if (url.endsWith('?size=preview')) return new Response(png);
    if (url.endsWith('?size=original')) return new Response(png.subarray(0, 15), {
      headers: { 'Content-Length': String(png.length) },
    });
    throw new TypeError('Failed to fetch');
  });
  const params = { preset: LATENT_PRESET, settings: { enableSmartRetry: true },
    recoveryId: 'job:a', apiKey: 'key', prompt: '海边' };
  const images = await generateLatentImage(params);
  assert.equal(images[0].latentPreview, true);
  assert.equal(Buffer.from(images[0].value).toString('base64'), PNG_BASE64);
  assert.equal(calls.filter(call => call.method === 'POST').length, 0);
  assert.equal(calls[0].redirect, 'error');
  assert.ok(calls.slice(1).every(call => call.method === 'GET' && call.redirect === 'follow'
    && call.auth === 'Bearer key' && new URL(call.url).origin === 'https://latent.moe'));
  assert.equal(calls.at(-1).url, 'https://latent.moe/api/media/abc?size=preview');
});

test('Latent 取消和无效密钥不会触发后续下载或重发', async t => {
  const { generateLatentImage } = await import('../../src/ui/api/latent-direct.js');
  const { LATENT_PRESET } = await import('../../src/ui/api/moss-image.js');
  const controller = new AbortController();
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push(options.method);
    if (calls.length === 1) return new Response(null, { status: 401 });
    controller.abort(new Error('cancelled'));
    throw controller.signal.reason;
  });
  const params = { preset: LATENT_PRESET, settings: {}, recoveryId: 'art:abc', apiKey: 'key', signal: controller.signal };
  await assert.rejects(generateLatentImage(params), /401/);
  await assert.rejects(generateLatentImage(params), /cancelled/);
  assert.deepEqual(calls, ['GET', 'GET']);
});

test('Latent 酒馆代取：未安装不提交，已安装保留原生任务号，旧图只读', async t => {
  const { generateLatentImage } = await import('../../src/ui/api/latent-direct.js');
  const { LATENT_PRESET } = await import('../../src/ui/api/moss-image.js');
  const calls = [];
  let installed = false;
  const ids = {};
  const params = { preset: { ...LATENT_PRESET, latentBridge: true }, settings: {},
    apiKey: 'my-key', prompt: '猫', submissionKey: 'once', tavernHeaders: () => ({ 'X-CSRF-Token': 'st' }),
    onIds: data => Object.assign(ids, data) };
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    calls.push(url);
    if (url.startsWith('/api/plugins/atelier-latent/')) {
      assert.equal(init.headers.Authorization, undefined);
      assert.equal(init.headers['X-CSRF-Token'], 'st');
      assert.equal(init.redirect, 'error');
      if (url.endsWith('/health')) {
        assert.equal(init.body, undefined);
        return installed ? Response.json({ id: 'atelier-latent' }) : new Response(null, { status: 404 });
      }
      assert.deepEqual(JSON.parse(init.body), { artworkId: 'old', apiKey: 'my-key' });
      return new Response(Buffer.from(PNG_BASE64, 'base64'));
    }
    assert.equal(init.headers['X-CSRF-Token'], undefined);
    if (url.endsWith('/status')) return Response.json({ workersOnline: 1 });
    if (url.endsWith('/generate/job')) return Response.json({ id: 'job', status: 'succeeded', artworkId: 'old' });
    assert.equal(init.headers['Idempotency-Key'], 'once');
    return Response.json({ id: 'job', status: 'queued' });
  });
  await assert.rejects(generateLatentImage(params), /未连接酒馆取图助手/);
  assert.deepEqual(calls, ['/api/plugins/atelier-latent/health']);
  installed = true;
  const result = await generateLatentImage(params);
  assert.deepEqual(ids, { latentJobId: 'job', latentArtworkId: 'old' });
  assert.equal(Buffer.from(result[0].value).toString('base64'), PNG_BASE64);
  assert.equal(calls.filter(x => x.endsWith('/generate')).length, 1);
  calls.length = 0;
  await generateLatentImage({ ...params, recoveryId: 'art:old' });
  assert.deepEqual(calls, ['/api/plugins/atelier-latent/health', '/api/plugins/atelier-latent/read']);
});

test('Latent 取图助手只访问指定作品、不转发酒馆头或跟随跳转', async t => {
  const { init } = await import('../../downloads/atelier-latent.mjs');
  let read;
  init({ get() {}, post(_path, fn) { read = fn; } });
  const res = { once() {}, set() {}, type() { return this; }, sendStatus: n => n, send: v => v };
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push([url, options]);
    return new Response(Buffer.from(PNG_BASE64, 'base64'));
  });
  const run = artworkId => read({ body: { artworkId, apiKey: 'key' }, headers: { Cookie: 'secret' } }, res);
  assert.equal(await run('../other'), 400);
  assert.equal((await run('a-1')).toString('base64'), PNG_BASE64);
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], 'https://latent.moe/api/media/a-1?size=original');
  assert.deepEqual(calls[0][1].headers, { Authorization: 'Bearer key' });
  assert.equal(calls[0][1].redirect, 'error');
});
