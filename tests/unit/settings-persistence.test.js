import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { createToolPanel } from '../../src/ui/pages/settings/settings.js';
import { createStore } from '../../src/ui/state/store.js';

function clone(value) {
  return structuredClone(value);
}

async function waitFor(predicate, message) {
  for (let index = 0; index < 40; index += 1) {
    if (predicate()) return;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  assert.fail(message);
}

test('总开关即时持久化，独立保存生图参数后立即更新当前预设', async t => {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', {
    url: 'https://tavern.example/',
  });
  const previous = {
    document: globalThis.document,
    window: globalThis.window,
    navigator: globalThis.navigator,
    confirm: globalThis.confirm,
  };
  globalThis.document = dom.window.document;
  globalThis.window = dom.window;
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: dom.window.navigator });
  globalThis.confirm = () => true;
  t.after(() => {
    globalThis.document = previous.document;
    globalThis.window = previous.window;
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: previous.navigator });
    globalThis.confirm = previous.confirm;
    dom.window.close();
  });

  let settings = {
    enabled: true,
    autoGenerate: false,
    enablePromptOverrideRegenerate: false,
    enableSmartRetry: false,
    generationProvider: 'openai',
    executionMode: 'direct',
    themeMode: 'tavern',
    allowHttp: false,
  };
  let preset = {
    id: 'default',
    name: '主站 API',
    baseUrl: 'https://api.example.com',
    modelsPath: '/v1/models',
    generationPath: '/v1/images/generations',
    selectedModel: 'gpt-image-1',
    cachedModels: [{ id: 'gpt-image-1' }],
    defaultSize: '1024x1024',
    defaultQuality: 'auto',
    defaultCount: 1,
    sendSize: true,
    sendQuality: true,
    sendN: true,
    timeoutMs: 180000,
    responseFormat: 'b64_json',
    extraBody: {},
    hasApiKey: true,
    apiKeyMask: 'sk-••••demo',
  };
  const settingsPatches = [];
  const presetPatches = [];
  const api = {
    mode: () => settings.executionMode,
    health: async () => ({ mode: settings.executionMode }),
    getSettings: async () => clone(settings),
    updateSettings: async patch => {
      settingsPatches.push(clone(patch));
      settings = { ...settings, ...patch };
      return clone(settings);
    },
    getPresets: async () => ({ activePresetId: preset.id, items: [clone(preset), { ...clone(preset), id: 'backup', name: '备用 API' }] }),
    updatePreset: async (_id, patch) => {
      presetPatches.push(clone(patch));
      preset = { ...preset, ...patch };
      return clone(preset);
    },
    getNovelAi: async () => ({
      config: {
        baseUrl: '', model: 'nai-diffusion-4-5-full', sampler: 'k_euler',
        defaultSize: '832x1216', defaultCount: 1, steps: 28, scale: 5,
      },
      artistPresets: [{ id: 'default', name: '默认画师串', prompt: '', negativePrompt: '' }],
      activeArtistPresetId: 'default',
    }),
    cleanupGallery: async () => ({}),
    galleryMetadata: async () => ({ items: [] }),
    fileUrl: id => `/images/${id}`,
  };
  const store = createStore();
  const notifications = [];
  const panel = createToolPanel({ api, store, notify: (...args) => notifications.push(args) });
  panel.show();

  await waitFor(() => store.state.preset?.id === 'default', '设置面板未完成初始化');
  const tabs = [...document.querySelectorAll('.stia-tabs button')];
  assert.deepEqual(tabs.map(tab => tab.textContent), ['接口', '画面', '行为', '维护', '画廊']);
  for (const [label, pane] of [['画面', 'image'], ['行为', 'behavior'], ['维护', 'maintenance'], ['接口', 'api']]) {
    tabs.find(tab => tab.textContent === label).click();
    assert.deepEqual([...document.querySelectorAll('.stia-pane')].filter(el => !el.hidden).map(el => el.dataset.pane), [pane]);
  }
  tabs.find(tab => tab.textContent === '画廊').click();
  assert.equal(document.querySelector('.stia-settings-page').hidden, true);
  panel.show('settings');
  assert.equal(document.querySelector('[data-pane="api"]').hidden, false);
  const labels = () => [...document.querySelectorAll('.stia-settings-page label')];
  const controlFor = text => labels().find(label => label.textContent.includes(text))?.querySelector('input, select');

  const recovery = controlFor('卡片显示找回图片和导入原图');
  assert.equal(recovery.checked, false);
  recovery.checked = true;
  recovery.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  await waitFor(() => settingsPatches.some(patch => patch.showRecoveryTools === true), '找回工具开关没有保存');
  await panel.load();
  assert.equal(recovery.checked, true);

  const enabled = controlFor('扩展已启用');
  enabled.checked = false;
  enabled.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  await waitFor(() => settingsPatches.some(patch => patch.enabled === false), '总开关没有立即写入设置');
  assert.equal(settings.enabled, false);
  assert.equal(store.state.settings.enabled, false);

  await panel.load();
  assert.equal(enabled.checked, false, '重新打开设置后不应反弹为开启');

  const backupPreset = document.querySelector('[aria-label="选择备用 API 预设"]');
  const backupTime = controlFor('备用生成等待时长');
  const backupToggle = controlFor('备用预设自动并行生成');
  assert.equal(backupToggle.checked, false);
  assert.equal(backupTime.value, '180');
  assert.deepEqual([...backupPreset.options].map(option => option.value), ['', 'backup']);
  backupPreset.value = 'backup';
  backupPreset.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  await waitFor(() => settings.backupPresetId === 'backup', '备用选择没有保存');
  backupTime.value = '73';
  backupTime.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  await waitFor(() => settings.backupWaitSeconds === 73, '自定义时长没有保存');
  backupToggle.checked = true;
  backupToggle.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  await waitFor(() => settings.enableBackupPreset === true, '备用开关没有保存');
  await panel.load();
  assert.equal(backupToggle.checked, true);
  assert.equal(backupTime.value, '73');
  assert.equal(backupPreset.value, 'backup');
  assert.equal(store.state.preset.id, 'default');

  // GPT and NovelAI both have size/count controls; target the GPT image page explicitly.
  panel.show('image');
  const imageControlFor = text => [...document.querySelectorAll('[data-pane="image"] label')]
    .find(label => label.textContent.includes(text))?.querySelector('input, select');
  const size = imageControlFor('默认尺寸');
  const quality = imageControlFor('默认质量');
  const count = imageControlFor('默认数量');
  size.value = '512x768';
  quality.value = 'high';
  count.value = '2';
  for (const control of [size, quality, count]) {
    control.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  }
  assert.match(document.querySelector('.stia-settings-page').textContent, /参数已修改/);

  const saveParameters = [...document.querySelectorAll('button')]
    .find(button => button.textContent.includes('保存生图参数'));
  saveParameters.click();
  await waitFor(() => presetPatches.some(patch => patch.defaultSize === '512x768'), '生图参数没有独立保存');
  assert.deepEqual(presetPatches.at(-1), {
    defaultSize: '512x768',
    defaultQuality: 'high',
    defaultCount: 2,
    sendSize: true,
    sendQuality: true,
    sendN: true,
  });
  assert.equal(store.state.preset.defaultSize, '512x768');
  assert.equal(store.state.preset.defaultQuality, 'high');
  assert.equal(store.state.preset.defaultCount, 2);

  await panel.load();
  assert.equal(size.value, '512x768');
  assert.equal(quality.value, 'high');
  assert.equal(count.value, '2');

  const novelAiSection = document.querySelector('.stia-section--novelai');
  const novelAiField = text => [...novelAiSection.querySelectorAll('label')]
    .find(label => label.firstElementChild?.textContent === text);
  const novelAiModel = novelAiField('模型').querySelector('select');
  const legacyQuality = novelAiField('自动加入模型质量标签');
  const v5Quality = novelAiField('V5 质量词预设');
  const v5Uc = novelAiField('V5 负面预设');
  assert.equal(legacyQuality.hidden, false);
  assert.equal(v5Quality.hidden, true);
  assert.equal(v5Uc.hidden, true);

  novelAiModel.value = 'nai-diffusion-5-full';
  novelAiModel.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  assert.equal(legacyQuality.hidden, true);
  assert.equal(v5Quality.hidden, false);
  assert.equal(v5Uc.hidden, false);

  novelAiModel.value = 'nai-diffusion-4-5-full';
  novelAiModel.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  assert.equal(legacyQuality.hidden, false);
  assert.equal(v5Quality.hidden, true);
  assert.equal(v5Uc.hidden, true);

  let finishSlim;
  api.slimCurrentChat = onProgress => {
    onProgress({ stage: 'saving', beforeBytes: 19_515_132, afterBytes: 743_652 });
    return new Promise(resolve => { finishSlim = resolve; });
  };
  const slimButton = [...document.querySelectorAll('button')]
    .find(button => button.textContent.includes('瘦身当前聊天'));
  const feedback = document.querySelector('[role="status"][aria-live="polite"]');
  slimButton.click();
  await waitFor(() => Boolean(finishSlim), '瘦身按钮没有开始执行');
  assert.equal(slimButton.disabled, true);
  assert.match(feedback.textContent, /正在保存聊天.*18\.61 MB.*726\.2 KB/);
  finishSlim({ beforeBytes: 19_515_132, afterBytes: 743_652, changed: true, unresolved: 0 });
  await waitFor(() => !slimButton.disabled, '瘦身完成后按钮没有恢复');
  assert.match(feedback.textContent, /瘦身完成.*18\.61 MB.*726\.2 KB/);
  assert.equal(notifications.at(-1)[0], 'success');

  api.slimCurrentChat = async () => { throw new Error('磁盘空间不足'); };
  slimButton.click();
  await waitFor(() => !slimButton.disabled && feedback.classList.contains('stia-error'), '失败没有显示在按钮旁');
  assert.match(feedback.textContent, /磁盘空间不足/);
  assert.equal(notifications.at(-1)[0], 'error');
});

test('MOSS 独立预设无需拉模型，保存参数后切回 GPT 保留原配置', async t => {
  const { createDirectApiClient } = await import('../../src/ui/api/direct-client.js');
  const { createMemoryGalleryMetadataStore } = await import('../../src/ui/api/gallery-metadata-store.js');
  const dom = new JSDOM('<body></body>', { url: 'https://tavern.example/' });
  const previous = { document: globalThis.document, window: globalThis.window };
  globalThis.document = dom.window.document;
  globalThis.window = dom.window;
  t.after(() => { Object.assign(globalThis, previous); dom.window.close(); });
  window.prompt = (_label, name) => name;
  const keys = new Map();
  const api = createDirectApiClient({ galleryStore: createMemoryGalleryMetadataStore(), compat: { chat: () => [] }, extensionSettings: {},
    keyStorage: { getItem: k => keys.get(k), setItem: (k, v) => keys.set(k, v) }, saveSettingsDebounced() {} });
  await api.updatePreset({ baseUrl: 'https://original.example', selectedModel: 'gpt-image-1',
    apiKey: 'original-key', defaultQuality: 'high', extraBody: { background: 'auto' } });
  const store = createStore();
  const panel = createToolPanel({ api, store });
  panel.show();
  await waitFor(() => store.state.preset?.id === 'default', '未初始化');
  const click = text => [...document.querySelectorAll('button')].find(b => b.textContent.includes(text)).click();
  const field = name => [...document.querySelectorAll('[data-pane="api"] label')]
    .find(label => label.firstElementChild?.textContent === name).querySelector('input, select, textarea');
  const engines = [...document.querySelectorAll('.stia-engine-switch button')];
  assert.deepEqual(engines.map(button => button.textContent), ['GPT / OpenAI', 'NovelAI', 'MOSS']);
  const active = () => engines.find(button => button.getAttribute('aria-pressed') === 'true').textContent;
  const presets = document.querySelector('[aria-label="选择 API 预设"]');
  assert.equal(active(), 'GPT / OpenAI');
  assert.equal(field('模型').querySelector('optgroup'), null);
  engines[2].click();
  await waitFor(() => active() === 'MOSS', '未切到 MOSS');
  const firstLatent = store.state.preset.id;
  assert.equal(store.state.preset.baseUrl, 'https://latent.moe');
  assert.equal(store.state.preset.hasApiKey, false);
  assert.equal(presets.options.length, 1);
  assert.equal(field('Latent 默认尺寸').value, '928x1536');
  const addTemplate = name => {
    click('新建');
    const row = document.querySelector('.stia-moss-templates');
    assert.equal(row.hidden, false);
    [...row.querySelectorAll('button')].find(b => b.textContent === name).click();
  };
  addTemplate('MOSS 官方');
  await waitFor(() => store.state.preset?.selectedModel === 'moss-image-sft-1.0', '未创建 MOSS 预设');
  assert.equal(store.state.preset.hasApiKey, false);
  assert.equal(field('Base URL').value, 'https://api.moss.cn/v1');
  assert.equal(field('智能改写（额外计费）').checked, false);
  assert.equal(field('图片返回格式').closest('label').hidden, true);
  const model = field('模型');
  model.value = 'moss-image-turbo-2026-10-19';
  model.dispatchEvent(new window.Event('change'));
  field('随机种子').value = '0';
  field('推理步数（1–100）').value = '4';
  field('API Key').value = 'moss-key';
  click('保存预设');
  await waitFor(() => store.state.preset?.extraBody?.seed === 0, 'MOSS 参数没有保存');
  assert.equal(store.state.preset.extraBody.num_inference_steps, 4);
  assert.equal(store.state.preset.responseFormat, 'url');
  assert.equal(store.state.preset.sendQuality, false);
  await panel.load();
  assert.equal(field('随机种子').value, '0');
  assert.equal(field('模型').value, 'moss-image-turbo-2026-10-19');
  addTemplate('第三方中转');
  await waitFor(() => store.state.preset?.mossRelay, '未创建中转预设');
  assert.equal(store.state.preset.hasApiKey, false);
  assert.equal(field('Base URL').value, '');
  assert.equal(field('图片返回格式').closest('label').hidden, false);
  assert.equal(field('图片返回格式').value, '');
  assert.equal(field('手动填写模型名').closest('label').hidden, false);
  field('Base URL').value = 'https://relay.example/v1';
  field('API Key').value = 'relay-key';
  field('手动填写模型名').value = ' 代理站/绘图别名 ';
  field('随机种子').value = '0';
  field('图片返回格式').value = 'b64_json';
  field('额外请求参数 JSON').value = '{"async":false}';
  click('保存预设');
  await waitFor(() => store.state.preset?.selectedModel === '代理站/绘图别名', '手填模型名没有保存');
  assert.deepEqual(store.state.preset.extraBody, { async: false, seed: 0 });
  assert.equal(store.state.preset.responseFormat, 'b64_json');
  await panel.load();
  assert.equal(field('模型').value, '代理站/绘图别名');
  assert.equal(field('随机种子').value, '0');
  assert.deepEqual(JSON.parse(field('额外请求参数 JSON').value), { async: false });
  addTemplate('Latent');
  await waitFor(() => store.state.preset?.baseUrl === 'https://latent.moe', '未创建 Latent 预设');
  assert.equal(store.state.preset.hasApiKey, false);
  assert.equal(field('模型').closest('label').hidden, true);
  assert.equal(field('负向提示词').closest('label').hidden, true);
  assert.equal(field('图片返回格式').closest('label').hidden, true);
  field('API Key').value = 'latent-key';
  field('Latent 步数').value = '7';
  assert.equal(field('酒馆代取').checked, false);
  field('酒馆代取').click();
  click('保存预设');
  await waitFor(() => store.state.preset?.extraBody?.num_inference_steps === 7, 'Latent 步数未保存');
  assert.equal(store.state.preset.defaultSize, '928x1536');
  assert.equal(store.state.preset.selectedModel, 'MOSS-Image');
  await panel.load();
  assert.equal(field('Latent 步数').value, '7');
  assert.equal(field('酒馆代取').checked, true);
  const lastLatent = store.state.preset.id;
  assert.notEqual(firstLatent, lastLatent);
  assert.equal(presets.options.length, 4);
  assert.equal(active(), 'MOSS');
  engines[0].click();
  await waitFor(() => store.state.preset.id === 'default', '未切回 GPT');
  assert.equal(field('图片返回格式').closest('label').hidden, false);
  assert.equal(store.state.preset.defaultQuality, 'high');
  assert.deepEqual(store.state.preset.extraBody, { background: 'auto' });
  assert.equal(store.state.preset.baseUrl, 'https://original.example');
  assert.equal(store.state.preset.hasApiKey, true);
  assert.equal(presets.options.length, 1);
  assert.equal(active(), 'GPT / OpenAI');
  engines[1].click();
  await waitFor(() => active() === 'NovelAI', '未切到 NovelAI');
  assert.equal(store.state.settings.generationProvider, 'novelai');
  await panel.load();
  assert.equal(active(), 'NovelAI');
  engines[2].click();
  await waitFor(() => active() === 'MOSS', '从 NAI 切换 MOSS 失败');
  assert.equal(store.state.settings.generationProvider, 'openai');
  assert.equal(store.state.preset.id, lastLatent);
  assert.equal((await api.getPresets()).activePresetId, lastLatent);
  assert.equal(field('Latent 步数').value, '7');
  assert.equal((await api.getPresets()).items.length, 5);
});

test('增强 GPT 切到已有 Latent 后刷新，仍能返回原增强预设，切换不写服务器配置', async t => {
  const { createApiClient } = await import('../../src/ui/api/client.js');
  const dom = new JSDOM('<body></body>', { url: 'https://tavern.example/' });
  const previous = { document: globalThis.document, window: globalThis.window };
  globalThis.document = dom.window.document;
  globalThis.window = dom.window;
  t.after(() => { Object.assign(globalThis, previous); dom.window.close(); });
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options = {}) => {
    if (url.startsWith('/user/files/')) return Response.json({ results: {}, attempts: {} });
    calls.push(options.method || 'GET');
    const data = url.endsWith('/presets') ? { activePresetId: 'default', items: [
      { id: 'default', name: 'GPT 增强', selectedModel: 'gpt-image-1', baseUrl: 'https://server.example' },
    ] } : url.endsWith('/health') ? { mode: 'server' } : { autoGenerate: false };
    return Response.json({ ok: true, data });
  });
  const api = createApiClient({
    compat: { chat: () => [], headers: () => ({}) }, saveSettingsDebounced() {},
    keyStorage: { getItem: () => 'test-key', setItem() {} },
    extensionSettings: { stImageAtelier: { settings: { executionMode: 'server', autoGenerate: true },
      presets: [{ id: 'default', name: 'GPT 直连' }, { id: 'old', name: '我的 Latent',
        baseUrl: 'https://latent.moe', selectedModel: 'MOSS-Image', mossRelay: true, extraBody: { seed: 42 } }] } },
  });
  const store = createStore();
  const panel = createToolPanel({ api, store });
  panel.show();
  await waitFor(() => store.state.preset?.name === 'GPT 增强', '未加载增强预设');
  const [gpt, , moss] = document.querySelectorAll('.stia-engine-switch button');
  moss.click();
  await waitFor(() => store.state.preset?.id === 'old', '没有识别之前的 Latent');
  assert.equal(api.mode(), 'direct');
  assert.equal(store.state.preset.extraBody.seed, 42);
  assert.equal(store.state.settings.autoGenerate, true);
  await panel.load();
  assert.equal(moss.getAttribute('aria-pressed'), 'true');
  gpt.click();
  await waitFor(() => store.state.preset?.name === 'GPT 增强', '没恢复增强模式');
  assert.equal(api.mode(), 'server');
  assert.equal(store.state.settings.autoGenerate, false);
  assert.equal(gpt.getAttribute('aria-pressed'), 'true');
  assert.ok(calls.every(method => method === 'GET'));
});
