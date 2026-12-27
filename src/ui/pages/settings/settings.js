import {
  LATENT_PRESET, LATENT_PATH, isLatentUrl, latentSize,
  MOSS_MODELS, isMossImage, isMossPreset, isOfficialMossUrl, mossOptions, checkMossSize,
} from '../../api/moss-image.js';
import { normalizeBackupSettings } from '../../../shared/backup-generation.js';
import { createGalleryPage } from '../gallery/gallery.js';
import {
  NOVELAI_MODELS,
  NOVELAI_SAMPLERS,
  normalizeNovelAiEndpoint,
} from '../../api/novelai-direct.js';

/* 三个生图参数下拉都带一个「不发送」：选中后无论 <draw> 标签写了什么都不发这个字段，
   交给上游用自己的默认值。对应预设里的 sendSize / sendQuality / sendN。 */
export const SKIP_PARAM_OPTION = Object.freeze(['', '不发送（由上游决定）']);

export const IMAGE_SIZE_OPTIONS = Object.freeze([
  ['auto', 'auto（由模型决定）'],
  ['256x256', '256 × 256（方图）'],
  ['512x512', '512 × 512（方图）'],
  ['640x640', '640 × 640（方图）'],
  ['768x768', '768 × 768（方图）'],
  ['1024x1024', '1024 × 1024（方图）'],
  ['512x768', '512 × 768（竖图 2:3）'],
  ['512x1024', '512 × 1024（竖图 1:2）'],
  ['576x1024', '576 × 1024（竖图 9:16）'],
  ['768x1024', '768 × 1024（竖图 3:4）'],
  ['768x1152', '768 × 1152（竖图 2:3）'],
  ['832x1216', '832 × 1216（竖图）'],
  ['896x1152', '896 × 1152（竖图）'],
  ['1024x1536', '1024 × 1536（竖图 2:3）'],
  ['1024x1792', '1024 × 1792（竖图）'],
  ['768x512', '768 × 512（横图 3:2）'],
  ['1024x512', '1024 × 512（横图 2:1）'],
  ['1024x576', '1024 × 576（横图 16:9）'],
  ['1024x768', '1024 × 768（横图 4:3）'],
  ['1152x768', '1152 × 768（横图 3:2）'],
  ['1216x832', '1216 × 832（横图）'],
  ['1152x896', '1152 × 896（横图）'],
  ['1536x1024', '1536 × 1024（横图 3:2）'],
  ['1792x1024', '1792 × 1024（横图）'],
]);

function field(labelText, control) {
  const label = document.createElement('label');
  label.className = 'stia-field';
  const text = document.createElement('span');
  text.textContent = labelText;
  label.append(text, control);
  return label;
}

function input(type = 'text') {
  const element = document.createElement('input');
  element.type = type;
  return element;
}

function select(options = []) {
  const element = document.createElement('select');
  for (const [value, label] of options) {
    const option = document.createElement('option');
    option.value = value;
    option.textContent = label;
    element.append(option);
  }
  return element;
}

function action(label, handler, primary = false) {
  const element = document.createElement('button');
  element.type = 'button';
  element.className = `stia-button${primary ? ' stia-button--primary' : ''}`;
  element.textContent = label;
  element.addEventListener('click', handler);
  return element;
}

function safeFilename(value) {
  return String(value || 'artist-presets')
    .trim()
    .replace(/[<>:"/\\|?*\u0000-\u001F]/g, '-')
    .replace(/[. ]+$/g, '')
    .slice(0, 60) || 'artist-presets';
}

function downloadJson(filename, value) {
  const blob = new Blob([`${JSON.stringify(value, null, 2)}\n`], {
    type: 'application/json;charset=utf-8',
  });
  const href = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = href;
  link.download = filename;
  link.hidden = true;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(href), 0);
}

export function createToolPanel({ api, store, notify }) {
  const overlay = document.createElement('div');
  overlay.className = 'stia-overlay';
  overlay.hidden = true;
  const panel = document.createElement('section');
  panel.className = 'stia-panel';
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-modal', 'true');
  panel.setAttribute('aria-label', '画笺工具窗口');

  const header = document.createElement('header');
  const heading = document.createElement('h2');
  heading.textContent = '画笺';
  const health = document.createElement('span');
  health.className = 'stia-health';
  health.textContent = '正在连接…';
  const close = action('×', () => hide());
  close.className = 'stia-icon-button';
  close.setAttribute('aria-label', '关闭');
  header.append(heading, health, close);

  // One row of tabs: four settings pages, then the gallery.
  const tabs = document.createElement('nav');
  tabs.className = 'stia-tabs';
  tabs.setAttribute('aria-label', '画笺页面');
  const tabButtons = new Map();
  const panes = new Map();
  for (const [id, label] of [['api', '接口'], ['image', '画面'], ['behavior', '行为'], ['maintenance', '维护'], ['gallery', '画廊']]) {
    const tab = action(label, () => showTab(id));
    tabButtons.set(id, tab);
    tabs.append(tab);
    if (id === 'gallery') continue;
    const pane = document.createElement('div');
    pane.className = 'stia-pane';
    pane.dataset.pane = id;
    panes.set(id, pane);
  }
  let currentPane = 'api';

  const settingsPage = document.createElement('section');
  settingsPage.className = 'stia-settings-page';
  const gallery = createGalleryPage(api);
  gallery.root.hidden = true;

  const enabled = input('checkbox');
  const autoGenerate = input('checkbox');
  const enablePromptOverrideRegenerate = input('checkbox');
  const showRecoveryTools = input('checkbox');
  const enableSmartRetry = input('checkbox');
  const keepWaitingOnTimeout = input('checkbox');
  const enableBackupPreset = input('checkbox');
  const backupPresetSelector = select();
  backupPresetSelector.setAttribute('aria-label', '选择备用 API 预设');
  const backupWaitSeconds = input('number');
  backupWaitSeconds.min = '1';
  backupWaitSeconds.max = '86400';
  backupWaitSeconds.step = '1';
  backupWaitSeconds.value = '180';
  backupWaitSeconds.inputMode = 'numeric';
  const themeMode = select([
    ['tavern', '跟随酒馆主题'],
    ['light', '日间模式'],
    ['dark', '夜间模式'],
  ]);
  const cleanupByAge = input('checkbox');
  const cleanupDays = input('number');
  cleanupDays.min = '1';
  cleanupDays.max = '3650';
  cleanupDays.inputMode = 'numeric';
  const cleanupByCount = input('checkbox');
  const cleanupCount = input('number');
  cleanupCount.min = '1';
  cleanupCount.max = '10000';
  cleanupCount.inputMode = 'numeric';
  const executionMode = select([
    ['direct', '免服务端直连（推荐，一键安装）'],
    ['server', 'Server Plugin 增强模式'],
  ]);
  const allowHttp = input('checkbox');
  const generationProvider = input('hidden');
  generationProvider.value = 'openai';
  const presetSelector = select();
  presetSelector.setAttribute('aria-label', '选择 API 预设');
  const presetName = input();
  presetName.placeholder = '例如：主站 API、备用 API';
  const baseUrl = input('url');
  baseUrl.placeholder = 'https://api.example.com';
  const apiKey = input('password');
  apiKey.placeholder = '留空则保留当前预设的密钥';
  apiKey.autocomplete = 'new-password';
  const model = select([['', '请先拉取模型']]);
  let relayTemplate = false;
  const customModel = input();
  customModel.placeholder = '填写中转站提供的完整模型名';
  const customModelField = field('手动填写模型名', customModel);
  const selectedModel = () => model.value || (relayTemplate ? customModel.value.trim() : '');
  const usingMoss = () => relayTemplate || isMossImage(selectedModel());
  const usingLatent = () => usingMoss() && isLatentUrl(baseUrl.value) && api.mode() === 'direct';
  const latentSteps = select([4, 5, 6, 7, 8].map(n => [String(n), n + ' 步']));
  const latentStepsField = field('Latent 步数', latentSteps);
  const latentBridge = input('checkbox');
  const latentBridgeField = field('酒馆代取', latentBridge);
  latentBridgeField.classList.add('stia-field--check');
  const latentResolution = select([
    ['928x1536', '竖图 · 928 × 1536'],
    ['1024x1024', '方图 · 1024 × 1024'],
    ['1536x928', '横图 · 1536 × 928'],
  ]);
  const latentSizeField = field('Latent 默认尺寸', latentResolution);
  const modelsPath = input();
  modelsPath.placeholder = '/v1/models';
  const generationPath = input();
  generationPath.placeholder = '/v1/images/generations';
  const defaultSize = select([SKIP_PARAM_OPTION, ...IMAGE_SIZE_OPTIONS]);
  const defaultQuality = select([
    SKIP_PARAM_OPTION,
    ['auto', 'auto'],
    ['low', 'low'],
    ['medium', 'medium'],
    ['high', 'high'],
    ['xhigh', 'xhigh'],
    ['max', 'max'],
    ['standard', 'standard'],
    ['hd', 'hd'],
  ]);
  const defaultCount = select([
    SKIP_PARAM_OPTION,
    ['1', '1 张'],
    ['2', '2 张'],
    ['3', '3 张'],
    ['4', '4 张'],
  ]);
  const timeout = input('number');
  timeout.min = '30';
  timeout.max = '3600';
  const extraBody = document.createElement('textarea');
  extraBody.rows = 4;
  extraBody.placeholder = '{"background":"transparent"}';
  const responseFormat = select([
    ['b64_json', 'b64_json（内嵌返回，推荐）'],
    ['url', 'url（图床地址，需图床允许 CORS）'],
    ['', '不发送（由上游决定）'],
  ]);

  const mossFields = document.createElement('details');
  mossFields.className = 'stia-advanced';
  mossFields.hidden = true;
  const mossTitle = document.createElement('summary');
  mossTitle.textContent = 'MOSS-Image 参数';
  const mossHint = document.createElement('small');
  mossHint.className = 'stia-muted';
  const mossGrid = document.createElement('div');
  mossGrid.className = 'stia-form-grid';
  const mossNegative = document.createElement('textarea');
  mossNegative.rows = 3;
  const mossSeed = input('number');
  const mossSteps = input('number');
  const mossScale = input('number');
  const mossEnhance = input('checkbox');
  const mossWatermark = input('checkbox');
  Object.assign(mossSeed, { min: '0', max: String(Number.MAX_SAFE_INTEGER), placeholder: '留空随机' });
  Object.assign(mossSteps, { min: '1', max: '100', placeholder: '留空使用模型默认值' });
  Object.assign(mossScale, { min: '0', max: '10', step: 'any', placeholder: '大于 1 时负向提示词生效' });
  mossGrid.append(field('负向提示词', mossNegative), field('随机种子', mossSeed),
    field('推理步数（1–100）', mossSteps), field('引导系数（0–10）', mossScale));
  mossGrid.append(latentStepsField, latentBridgeField);
  for (const [label, control] of [['智能改写（额外计费）', mossEnhance], ['可见水印', mossWatermark]]) {
    const item = field(label, control);
    item.classList.add('stia-field--check');
    mossGrid.append(item);
  }
  mossFields.append(mossTitle, mossGrid);

  function readLatentOptions() {
    const options = { num_inference_steps: Number(latentSteps.value) };
    if (mossSeed.validity.badInput) throw new Error('Latent 种子须为非负整数');
    if (mossSeed.value !== '') options.seed = mossSeed.valueAsNumber;
    return mossOptions(options, false);
  }

  function readMossOptions(official) {
    const values = { negative_prompt: mossNegative.value.trim() };
    if (official || mossEnhance.checked) values.prompt_enhance = mossEnhance.checked;
    if (official || !mossWatermark.checked) values.output_watermark = { enabled: mossWatermark.checked };
    for (const [key, control] of [['seed', mossSeed], ['num_inference_steps', mossSteps], ['guidance_scale', mossScale]]) {
      if (control.validity.badInput) throw new Error('MOSS-Image 参数请输入有效数字');
      if (control.value !== '') values[key] = control.valueAsNumber;
    }
    return mossOptions(values, official);
  }

  function syncMossControls() {
    const moss = usingMoss();
    const official = moss && isOfficialMossUrl(baseUrl.value);
    const latent = usingLatent();
    customModelField.hidden = latent || !relayTemplate || Boolean(model.value);
    modelField.hidden = test.hidden = latent;
    modelsPath.closest('label').hidden = generationPath.closest('label').hidden = latent;
    latentStepsField.hidden = latentSizeField.hidden = latentBridgeField.hidden = !latent;
    defaultSizeField.hidden = latent;
    for (const control of [mossNegative, mossScale, mossSteps, mossEnhance, mossWatermark]) {
      control.closest('label').hidden = latent;
    }
    mossFields.hidden = mossHint.hidden = !moss;
    mossHint.textContent = official
      ? '一次一张，返回 PNG 链接；提示词最多 4000 字符。直连需要接口和图床允许跨域。'
      : '请使用中转站的模型名。可在高级设置里调整生图路径、图片返回格式和额外参数，选填参数以站点支持为准。';
    generationMossHint.textContent = 'MOSS-Image 参数可在「接口」中设置。';
    defaultQualityField.hidden = defaultCountField.hidden = moss;
    responseFormatField.hidden = extraBodyField.hidden = official || latent;
    if (latent) {
      mossHint.textContent = latentBridge.checked
        ? '酒馆代取需安装 atelier-latent.mjs。取图时会将 Latent Key 交给当前酒馆服务器，请仅在可信酒馆开启。'
        : 'Latent · 默认直接接收图片包。提示词最多 2000 字符，每次一张。找回旧图可安装取图助手后开启「酒馆代取」。';
    }
    generationMossHint.hidden = !moss;
    defaultSize.querySelector('option[value="auto"]').disabled = official;
    if (official && defaultSize.value === 'auto') defaultSize.value = '';
    if (!moss) mossFields.open = false;
    normalizePreview();
  }
  model.addEventListener('change', syncMossControls);
  latentBridge.addEventListener('change', syncMossControls);
  baseUrl.addEventListener('input', syncMossControls);

  const novelAiBaseUrl = input('url');
  novelAiBaseUrl.placeholder = '例如：https://中转站/api（填 /api/v1 也会自动兼容）';
  const novelAiGenerationPath = input();
  novelAiGenerationPath.placeholder = '/ai/generate-image';
  const novelAiKey = input('password');
  novelAiKey.placeholder = '留空则保留当前中转站 Key / NAI Token';
  novelAiKey.autocomplete = 'new-password';
  const novelAiModel = select(NOVELAI_MODELS.map(item => [item.id, item.label]));
  const novelAiSampler = select(NOVELAI_SAMPLERS);
  const novelAiSchedule = select([
    ['karras', 'Karras'],
    ['native', 'Native'],
    ['exponential', 'Exponential'],
    ['polyexponential', 'Polyexponential'],
  ]);
  const novelAiSize = select(IMAGE_SIZE_OPTIONS.filter(([value]) => value !== 'auto'));
  const novelAiCount = select([
    ['1', '1 张'],
    ['2', '2 张'],
    ['3', '3 张'],
    ['4', '4 张'],
  ]);
  const novelAiSteps = input('number');
  novelAiSteps.min = '1';
  novelAiSteps.max = '50';
  const novelAiScale = input('number');
  novelAiScale.min = '0';
  novelAiScale.max = '20';
  novelAiScale.step = '0.1';
  const novelAiCfgRescale = input('number');
  novelAiCfgRescale.min = '0';
  novelAiCfgRescale.max = '1';
  novelAiCfgRescale.step = '0.01';
  const novelAiSeed = input('number');
  novelAiSeed.min = '-1';
  novelAiSeed.placeholder = '-1 表示随机';
  const novelAiTimeout = input('number');
  novelAiTimeout.min = '30';
  novelAiTimeout.max = '3600';
  const novelAiNegative = document.createElement('textarea');
  novelAiNegative.rows = 4;
  novelAiNegative.placeholder = '所有画师预设都会附加的全局负面词；通常留空';
  const novelAiQualityTags = input('checkbox');
  const novelAiV5QualityPreset = select([
    ['none', '关闭（不自动追加）'],
    ['light', 'Light（清爽质量词）'],
    ['standard', 'Standard（标准质量词）'],
  ]);
  const novelAiV5UcPreset = select([
    ['none', '无（只使用自己填写的负面词）'],
    ['light', 'Light（轻量纠错）'],
    ['heavy', 'Heavy（强力排错）'],
    ['human_focus', 'Human Focus（人物优先）'],
  ]);
  const novelAiSmea = input('checkbox');
  const novelAiSmeaDyn = input('checkbox');
  const novelAiVariety = input('checkbox');

  const artistSelector = select();
  artistSelector.setAttribute('aria-label', '选择画师串预设');
  const artistName = input();
  artistName.placeholder = '例如：柔光厚涂、赛璐璐';
  const artistPrompt = document.createElement('textarea');
  artistPrompt.rows = 4;
  artistPrompt.placeholder = '输入正面画师标签或风格串；生成时会自动放在正文提示词前';
  const artistNegativePrompt = document.createElement('textarea');
  artistNegativePrompt.rows = 4;
  artistNegativePrompt.placeholder = '输入这套画师串配套的负面标签；可留空';
  const artistImportInput = input('file');
  artistImportInput.accept = '.json,application/json';
  artistImportInput.hidden = true;
  const status = document.createElement('p');
  status.className = 'stia-status';
  status.setAttribute('role', 'status');
  const urlPreview = document.createElement('code');
  urlPreview.className = 'stia-url-preview';
  const novelAiUrlPreview = document.createElement('code');
  novelAiUrlPreview.className = 'stia-url-preview';
  let presets = [];
  let activePresetId = '';
  let artistPresets = [];
  let activeArtistPresetId = '';
  let novelAiConfig = null;
  let currentEngine = 'openai';
  let gptMode = 'direct';
  let editingMoss = false;
  let presetDirty = false;
  let generationSaveHint = null;
  let generationSaveButton = null;

  function setGenerationParametersDirty(dirty) {
    if (!generationSaveHint || !generationSaveButton) return;
    generationSaveHint.textContent = dirty
      ? '参数已修改，点“保存生图参数”后才会用于下次生图。'
      : '当前生图参数已保存。';
    generationSaveButton.classList.toggle('stia-button--primary', dirty);
  }

  function normalizePreview() {
    try {
      if (usingLatent()) {
        urlPreview.textContent = LATENT_PRESET.baseUrl + LATENT_PATH;
        return;
      }
      const url = new URL(baseUrl.value);
      const baseParts = url.pathname.split('/').filter(Boolean);
      const route = String(generationPath.value || '/v1/images/generations')
        .split('/')
        .filter(Boolean);
      if (baseParts.at(-1)?.toLowerCase() === 'v1' && route[0]?.toLowerCase() === 'v1') {
        route.shift();
      }
      url.pathname = `/${[...baseParts, ...route].join('/')}`;
      urlPreview.textContent = url.toString();
    } catch {
      urlPreview.textContent = '填写 Base URL 后显示最终请求地址';
    }
  }
  baseUrl.addEventListener('input', normalizePreview);
  generationPath.addEventListener('input', normalizePreview);

  function normalizeNovelAiPreview() {
    try {
      novelAiUrlPreview.textContent = normalizeNovelAiEndpoint(
        novelAiBaseUrl.value,
        novelAiGenerationPath.value || '/ai/generate-image',
      );
    } catch {
      novelAiUrlPreview.textContent = '填写 NAI 中转站或兼容站地址后显示最终请求地址';
    }
  }
  novelAiBaseUrl.addEventListener('input', normalizeNovelAiPreview);
  novelAiGenerationPath.addEventListener('input', normalizeNovelAiPreview);

  async function run(control, operation) {
    control.disabled = true;
    status.className = 'stia-status';
    status.textContent = '处理中…';
    try {
      await operation();
    } catch (error) {
      status.className = 'stia-status stia-error';
      status.textContent = error.message;
    } finally {
      control.disabled = false;
    }
  }

  function syncCleanupControls() {
    cleanupDays.disabled = !cleanupByAge.checked;
    cleanupCount.disabled = !cleanupByCount.checked;
  }

  cleanupByAge.addEventListener('change', syncCleanupControls);
  cleanupByCount.addEventListener('change', syncCleanupControls);
  themeMode.addEventListener('change', async () => {
    store.set({
      settings: { ...store.state.settings, themeMode: themeMode.value },
    });
    await run(themeMode, async () => {
      const nextSettings = await api.updateSettings({ themeMode: themeMode.value });
      store.set({ settings: nextSettings });
      status.textContent = themeMode.value === 'tavern'
        ? '已跟随酒馆主题'
        : `已切换为${themeMode.value === 'light' ? '日间' : '夜间'}模式`;
    });
  });

  async function persistBooleanSetting(control, key, enabledText, disabledText) {
    const previous = store.state.settings?.[key] === true;
    const desired = control.checked;
    control.disabled = true;
    status.className = 'stia-status';
    status.textContent = '正在保存…';
    store.set({ settings: { ...store.state.settings, [key]: desired } });
    try {
      const nextSettings = await api.updateSettings({ [key]: desired });
      control.checked = nextSettings?.[key] ?? desired;
      store.set({ settings: { ...store.state.settings, ...nextSettings, [key]: control.checked } });
      status.textContent = control.checked ? enabledText : disabledText;
    } catch (error) {
      control.checked = previous;
      store.set({ settings: { ...store.state.settings, [key]: previous } });
      status.className = 'stia-status stia-error';
      status.textContent = `保存失败：${error.message}`;
    } finally {
      control.disabled = false;
    }
  }

  enabled.addEventListener('change', () => {
    void persistBooleanSetting(enabled, 'enabled', '扩展已启用', '扩展已关闭');
  });
  autoGenerate.addEventListener('change', () => {
    void persistBooleanSetting(autoGenerate, 'autoGenerate', '自动生图已开启', '自动生图已关闭');
  });
  enablePromptOverrideRegenerate.addEventListener('change', () => {
    void persistBooleanSetting(
      enablePromptOverrideRegenerate,
      'enablePromptOverrideRegenerate',
      '临时修改提示词后重绘已开启',
      '临时修改提示词后重绘已关闭',
    );
  });
  showRecoveryTools.addEventListener('change', () => {
    void persistBooleanSetting(
      showRecoveryTools,
      'showRecoveryTools',
      '卡片已显示「找回图片」和「导入原图」',
      '卡片已隐藏「找回图片」和「导入原图」',
    );
  });
  enableSmartRetry.addEventListener('change', () => {
    void persistBooleanSetting(
      enableSmartRetry,
      'enableSmartRetry',
      '生成失败后智能重试已开启',
      '生成失败后智能重试已关闭',
    );
  });

  keepWaitingOnTimeout.addEventListener('change', () => {
    void persistBooleanSetting(
      keepWaitingOnTimeout, 'keepWaitingOnTimeout',
      '超时后继续等待已开启，原请求不会因等待提醒而中断',
      '已恢复超时中断模式',
    );
  });

  function syncBackupControls() {
    const supported = generationProvider.value === 'openai' && executionMode.value === 'direct';
    enableBackupPreset.disabled = !supported;
    backupPresetSelector.disabled = !supported;
    backupWaitSeconds.disabled = !supported;
  }

  function updateBackupSelector(selectedId = backupPresetSelector.value || '') {
    backupPresetSelector.replaceChildren();
    const placeholder = document.createElement('option');
    placeholder.value = '';
    placeholder.textContent = '请选择备用预设（与主预设不同）';
    backupPresetSelector.append(placeholder);
    for (const preset of presets.filter(item => item.id !== activePresetId)) {
      const option = document.createElement('option');
      option.value = preset.id;
      option.textContent = preset.name;
      backupPresetSelector.append(option);
    }
    if (selectedId && ![...backupPresetSelector.options].some(option => option.value === selectedId)) {
      const unavailable = document.createElement('option');
      unavailable.value = selectedId;
      unavailable.textContent = selectedId === activePresetId ? '当前备用与主预设相同，请重新选择' : '原备用预设已删除，请重新选择';
      unavailable.disabled = true;
      backupPresetSelector.append(unavailable);
    }
    backupPresetSelector.value = selectedId;
  }

  async function persistBackupOptions() {
    const options = normalizeBackupSettings({
      backupPresetId: backupPresetSelector.value,
      backupWaitSeconds: backupWaitSeconds.value,
      enableBackupPreset: enableBackupPreset.checked,
    });
    backupWaitSeconds.value = String(options.backupWaitSeconds);
    try {
      const nextSettings = await api.updateSettings(options);
      store.set({ settings: { ...store.state.settings, ...nextSettings } });
      status.className = 'stia-status';
      status.textContent = '备用预设和等待时长已保存';
    } catch (error) {
      status.className = 'stia-status stia-error';
      status.textContent = `保存失败：${error.message}`;
    }
  }
  backupPresetSelector.addEventListener('change', () => { void persistBackupOptions(); });
  backupWaitSeconds.addEventListener('change', () => { void persistBackupOptions(); });
  enableBackupPreset.addEventListener('change', async () => {
    if (enableBackupPreset.checked && !presets.some(item => item.id === backupPresetSelector.value && item.id !== activePresetId)) {
      enableBackupPreset.checked = false;
      status.className = 'stia-status stia-error';
      status.textContent = '请先选择与主预设不同的备用 API 预设';
      return;
    }
    await persistBooleanSetting(enableBackupPreset, 'enableBackupPreset', '备用预设自动并行生成已开启', '备用预设自动并行生成已关闭');
    syncBackupControls();
  });

  function updateModelList(models, selectedValue = '') {
    const values = (models || []).map(item => item.id).filter(id =>
      id && (api.mode() === 'server' || relayTemplate || isMossImage(id) === editingMoss));
    if (selectedValue && !values.includes(selectedValue)) values.unshift(selectedValue);
    model.replaceChildren();
    if (relayTemplate || !values.length) {
      const option = document.createElement('option');
      option.value = '';
      option.textContent = relayTemplate ? '手动填写模型名'
        : editingMoss || api.mode() === 'server' ? '拉取模型或选择内置 MOSS-Image' : '请先拉取模型';
      model.append(option);
    }
    for (const value of values) {
      const option = document.createElement('option');
      option.value = value;
      option.textContent = value === selectedValue && !(models || []).some(item => item.id === value)
        ? `${value}（已保存）`
        : value;
      model.append(option);
    }
    const builtins = document.createElement('optgroup');
    builtins.label = 'MOSS-Image · 内置模型（需接口支持）';
    for (const [id, label] of MOSS_MODELS) {
      if (values.includes(id)) continue;
      const option = document.createElement('option');
      option.value = id;
      option.textContent = label + ' · ' + id;
      builtins.append(option);
    }
    if ((editingMoss || api.mode() === 'server') && builtins.children.length) model.append(builtins);
    model.value = selectedValue || (relayTemplate ? values.find(isMossImage) : values[0]) || '';
    syncMossControls();
  }

  function setSelectValue(control, value, label = value) {
    const normalized = String(value || '').replace(/(\d)\s*[×✕✖＊*X]\s*(\d)/g, '$1x$2');
    if (normalized && ![...control.options].some(option => option.value === normalized)) {
      const option = document.createElement('option');
      option.value = normalized;
      option.textContent = label;
      control.append(option);
    }
    control.value = normalized;
  }

  function updateArtistSelector(activeId = activeArtistPresetId) {
    artistSelector.replaceChildren();
    for (const preset of artistPresets) {
      const option = document.createElement('option');
      option.value = preset.id;
      option.textContent = preset.name;
      artistSelector.append(option);
    }
    artistSelector.value = activeId;
  }

  function loadArtistFields(preset) {
    if (!preset) return;
    activeArtistPresetId = preset.id;
    artistSelector.value = preset.id;
    artistName.value = preset.name || '';
    artistPrompt.value = preset.prompt || '';
    artistNegativePrompt.value = preset.negativePrompt || '';
  }

  function loadNovelAiFields(config) {
    if (!config) return;
    novelAiConfig = config;
    novelAiBaseUrl.value = config.baseUrl || '';
    novelAiGenerationPath.value = config.generationPath || '/ai/generate-image';
    novelAiKey.value = '';
    novelAiKey.placeholder = config.hasApiKey
      ? `当前已保存：${config.apiKeyMask}`
      : '当前尚未保存中转站 Key / NAI Token';
    setSelectValue(novelAiModel, config.model || 'nai-diffusion-4-5-full');
    setSelectValue(novelAiSampler, config.sampler || 'k_euler');
    setSelectValue(novelAiSchedule, config.noiseSchedule || 'karras');
    setSelectValue(
      novelAiSize,
      config.defaultSize || '832x1216',
      String(config.defaultSize || '832x1216').replace(/x/gi, ' × '),
    );
    setSelectValue(novelAiCount, String(config.defaultCount || 1), `${config.defaultCount || 1} 张`);
    novelAiSteps.value = String(config.steps ?? 28);
    novelAiScale.value = String(config.scale ?? 5);
    novelAiCfgRescale.value = String(config.cfgRescale ?? 0);
    novelAiSeed.value = String(config.seed ?? -1);
    novelAiTimeout.value = String(Math.round((config.timeoutMs || 180000) / 1000));
    novelAiNegative.value = config.negativePrompt || '';
    novelAiQualityTags.checked = config.qualityTags !== false;
    setSelectValue(
      novelAiV5QualityPreset,
      config.v5QualityPreset || (config.qualityTags === false ? 'none' : 'standard'),
    );
    setSelectValue(novelAiV5UcPreset, config.v5UcPreset || 'none');
    novelAiSmea.checked = Boolean(config.smea);
    novelAiSmeaDyn.checked = Boolean(config.smeaDyn);
    novelAiVariety.checked = config.variety !== false;
    syncNovelAiModelControls();
    normalizeNovelAiPreview();
  }

  function syncNovelAiModelControls() {
    const isV3 = novelAiModel.value === 'nai-diffusion-3';
    const isV5 = novelAiModel.value.includes('nai-diffusion-5');
    novelAiSmea.disabled = !isV3;
    novelAiSmeaDyn.disabled = !isV3 || !novelAiSmea.checked;
    novelAiLegacyQualityField.hidden = isV5;
    novelAiV5QualityField.hidden = !isV5;
    novelAiV5UcField.hidden = !isV5;
  }

  async function saveCurrentArtistPreset(presetId = activeArtistPresetId) {
    if (!presetId) throw new Error('没有可保存的画师串预设');
    const preset = await api.updateArtistPreset(presetId, {
      name: artistName.value.trim() || '未命名画师串',
      prompt: artistPrompt.value.trim(),
      negativePrompt: artistNegativePrompt.value.trim(),
    });
    const index = artistPresets.findIndex(item => item.id === preset.id);
    if (index >= 0) artistPresets[index] = preset;
    else artistPresets.push(preset);
    updateArtistSelector(preset.id);
    loadArtistFields(preset);
    return preset;
  }

  async function saveNovelAiConfig() {
    const config = await api.updateNovelAi({
      baseUrl: novelAiBaseUrl.value.trim(),
      generationPath: novelAiGenerationPath.value.trim() || '/ai/generate-image',
      apiKey: novelAiKey.value,
      model: novelAiModel.value,
      sampler: novelAiSampler.value,
      noiseSchedule: novelAiSchedule.value,
      defaultSize: novelAiSize.value,
      defaultCount: Number(novelAiCount.value),
      steps: Number(novelAiSteps.value),
      scale: Number(novelAiScale.value),
      cfgRescale: Number(novelAiCfgRescale.value),
      seed: Number(novelAiSeed.value),
      timeoutMs: Number(novelAiTimeout.value) * 1000,
      negativePrompt: novelAiNegative.value.trim(),
      qualityTags: novelAiModel.value.includes('nai-diffusion-5')
        ? novelAiV5QualityPreset.value !== 'none'
        : novelAiQualityTags.checked,
      v5QualityPreset: novelAiV5QualityPreset.value,
      v5UcPreset: novelAiV5UcPreset.value,
      smea: novelAiSmea.checked,
      smeaDyn: novelAiSmeaDyn.checked,
      variety: novelAiVariety.checked,
    });
    novelAiKey.value = '';
    novelAiKey.placeholder = config.hasApiKey
      ? `当前已保存：${config.apiKeyMask}`
      : '当前尚未保存中转站 Key / NAI Token';
    novelAiConfig = config;
    return config;
  }

  function loadPresetFields(preset) {
    if (!preset) return;
    activePresetId = preset.id;
    editingMoss = api.mode() === 'direct' && isMossPreset(preset);
    presetDirty = false;
    presetSelector.value = preset.id;
    updateBackupSelector();
    presetName.value = preset.name || '';
    baseUrl.value = preset.baseUrl || '';
    modelsPath.value = preset.modelsPath || '/v1/models';
    generationPath.value = preset.generationPath || '/v1/images/generations';
    if (preset.sendSize === false) {
      defaultSize.value = '';
    } else {
      setSelectValue(
        defaultSize,
        preset.defaultSize || '1024x1024',
        String(preset.defaultSize || '1024x1024').replace(/x/gi, ' × '),
      );
    }
    if (preset.sendQuality === false) {
      defaultQuality.value = '';
    } else {
      setSelectValue(defaultQuality, preset.defaultQuality || 'auto');
    }
    if (preset.sendN === false) {
      defaultCount.value = '';
    } else {
      setSelectValue(defaultCount, String(preset.defaultCount || 1), `${preset.defaultCount || 1} 张`);
    }
    timeout.value = String(Math.round((preset.timeoutMs || 180000) / 1000));
    relayTemplate = preset.mossRelay === true;
    customModel.value = '';
    const moss = isMossPreset(preset);
    const options = moss ? preset.extraBody || {} : {};
    latentSteps.value = String([4, 5, 6, 7, 8].includes(options.num_inference_steps) ? options.num_inference_steps : 4);
    latentResolution.value = latentSize(preset.defaultSize);
    latentBridge.checked = preset.latentBridge === true;
    mossSeed.value = options.seed ?? '';
    mossSteps.value = options.num_inference_steps ?? '';
    mossScale.value = options.guidance_scale ?? '';
    mossNegative.value = options.negative_prompt || '';
    mossEnhance.checked = options.prompt_enhance === true;
    mossWatermark.checked = options.output_watermark?.enabled !== false;
    const extra = { ...preset.extraBody };
    if (moss) {
      for (const key of ['seed', 'num_inference_steps', 'guidance_scale', 'negative_prompt']) delete extra[key];
      if (options.prompt_enhance === true) delete extra.prompt_enhance;
      if (options.output_watermark?.enabled === false) delete extra.output_watermark;
    }
    extraBody.value = JSON.stringify(moss && isOfficialMossUrl(preset.baseUrl) ? {} : extra, null, 2);
    setSelectValue(responseFormat, preset.responseFormat ?? 'b64_json');
    apiKey.value = '';
    apiKey.placeholder = preset.hasApiKey
      ? `当前预设已保存：${preset.apiKeyMask}`
      : '当前预设尚未保存密钥';
    updateModelList(preset.cachedModels, preset.selectedModel);
    normalizePreview();
    setGenerationParametersDirty(false);
  }

  function updatePresetSelector(activeId = activePresetId) {
    presetSelector.replaceChildren();
    const moss = isMossPreset(presets.find(p => p.id === activeId));
    for (const preset of presets) {
      if (api.mode() === 'direct' && isMossPreset(preset) !== moss) continue;
      const option = document.createElement('option');
      option.value = preset.id;
      option.textContent = preset.name;
      presetSelector.append(option);
    }
    presetSelector.value = activeId;
    updateBackupSelector();
  }

  function parseExtraBody() {
    try {
      return extraBody.value.trim() ? JSON.parse(extraBody.value) : {};
    } catch {
      throw new Error('额外请求参数不是有效 JSON');
    }
  }

  async function saveCurrentPreset(presetId = activePresetId) {
    if (!presetId) throw new Error('没有可保存的 API 预设');
    const previous = presets.find(item => item.id === presetId) || {};
    const moss = usingMoss();
    const official = moss && isOfficialMossUrl(baseUrl.value);
    if (official) {
      checkMossSize(defaultSize.value);
      if (/\/chat\/completions\/?$/i.test(generationPath.value.trim())) {
        throw new Error('MOSS-Image 请使用 /v1/images/generations 生图路径');
      }
    }
    const latent = usingLatent();
    const preset = await api.updatePreset(presetId, {
      name: presetName.value.trim() || '未命名预设',
      baseUrl: baseUrl.value.trim(),
      apiKey: apiKey.value,
      modelsPath: modelsPath.value.trim() || '/v1/models',
      generationPath: latent ? LATENT_PATH : generationPath.value.trim() || '/v1/images/generations',
      ...(latent ? { latentBridge: latentBridge.checked } : {}),
      selectedModel: latent ? LATENT_PRESET.selectedModel : selectedModel(),
      /* 「不发送」时保留上一次的默认值，改回来不用重新选 */
      defaultSize: latent ? latentResolution.value : defaultSize.value || previous.defaultSize || '1024x1024',
      defaultQuality: defaultQuality.value || previous.defaultQuality || 'auto',
      defaultCount: Number(defaultCount.value || previous.defaultCount || 1),
      timeoutMs: Number(timeout.value) * 1000,
      sendSize: latent || defaultSize.value !== '',
      sendQuality: !moss && defaultQuality.value !== '',
      sendN: !moss && defaultCount.value !== '',
      responseFormat: official ? 'url' : responseFormat.value,
      extraBody: latent ? readLatentOptions() : official ? readMossOptions(true)
        : moss ? { ...readMossOptions(false), ...parseExtraBody() } : parseExtraBody(),
    });
    apiKey.value = '';
    apiKey.placeholder = preset.hasApiKey
      ? `当前预设已保存：${preset.apiKeyMask}`
      : '当前预设尚未保存密钥';
    const index = presets.findIndex(item => item.id === preset.id);
    if (index >= 0) presets[index] = preset;
    else presets.push(preset);
    updatePresetSelector(preset.id);
    presetDirty = false;
    setGenerationParametersDirty(false);
    return preset;
  }

  async function saveGenerationParameters() {
    if (!activePresetId) throw new Error('没有可保存的 API 预设');
    const previous = presets.find(item => item.id === activePresetId) || {};
    const moss = usingMoss();
    const latent = usingLatent();
    const wasLatent = isMossPreset(previous) && isLatentUrl(previous.baseUrl) && api.mode() === 'direct';
    if (isMossPreset(previous) !== moss || latent !== wasLatent) {
      throw new Error('切换 MOSS-Image 前后，请先到「接口」保存预设');
    }
    if (moss && isOfficialMossUrl(previous.baseUrl)) checkMossSize(defaultSize.value);
    const preset = await api.updatePreset(activePresetId, {
      /* 只保存这三个生图参数，避免触碰尚未完成的 URL / Key / 高级 JSON 编辑。 */
      defaultSize: latent ? latentResolution.value : defaultSize.value || previous.defaultSize || '1024x1024',
      defaultQuality: defaultQuality.value || previous.defaultQuality || 'auto',
      defaultCount: Number(defaultCount.value || previous.defaultCount || 1),
      sendSize: latent || defaultSize.value !== '',
      sendQuality: !moss && defaultQuality.value !== '',
      sendN: !moss && defaultCount.value !== '',
    });
    const index = presets.findIndex(item => item.id === preset.id);
    if (index >= 0) presets[index] = preset;
    else presets.push(preset);
    store.set({ preset });
    setGenerationParametersDirty(false);
    return preset;
  }

  const fetchModels = action('拉取模型', async () => run(fetchModels, async () => {
    let preset = await saveCurrentPreset();
    const result = await api.listModels(preset.id);
    if (activePresetId !== preset.id) return;
    updateModelList(result.models, preset.selectedModel);
    preset = usingMoss() && !isMossPreset(preset)
      ? await saveCurrentPreset()
      : await api.updatePreset(preset.id, { selectedModel: selectedModel() });
    const index = presets.findIndex(item => item.id === preset.id);
    if (index >= 0) presets[index] = { ...preset, cachedModels: result.models };
    store.set({ preset });
    status.textContent = `已拉取 ${result.models.length} 个模型，请在左侧下拉框选择`;
  }));

  const modelRow = document.createElement('div');
  modelRow.className = 'stia-inline-control';
  modelRow.append(model, fetchModels);
  const modelField = field('模型', modelRow);

  const createPreset = action('新建', () => {
    if (currentEngine !== 'moss') return addPreset(createPreset);
    mossActions.hidden = !mossActions.hidden;
    createPreset.setAttribute('aria-expanded', String(!mossActions.hidden));
  });
  const createLatent = action('Latent', () => addPreset(createLatent, 'latent'));
  const createRelay = action('第三方中转', () => addPreset(createRelay, 'moss-relay'));
  const createMoss = action('MOSS 官方', () => addPreset(createMoss, 'moss'));
  const mossActions = document.createElement('div');
  mossActions.className = 'stia-actions stia-actions--fill stia-moss-templates';
  mossActions.hidden = true;
  mossActions.append(createLatent, createRelay, createMoss);
  createMoss.classList.add('stia-button--ghost');
  async function addPreset(trigger, template) {
    const defaultName = { latent: 'Latent · MOSS-Image', 'moss-relay': 'MOSS 中转', moss: 'MOSS-Image' }[template] || '新预设';
    const name = window.prompt('给这个 API 预设起个名字', defaultName);
    if (name == null) return;
    await run(trigger, async () => {
      if (activePresetId) await saveCurrentPreset();
      const preset = await api.createPreset({ name: name.trim() || defaultName, template });
      presets.push(preset);
      activePresetId = preset.id;
      updatePresetSelector(preset.id);
      loadPresetFields(preset);
      setProvider(editingMoss ? 'moss' : 'openai');
      store.set({ preset });
      status.textContent = {
        latent: '已新建 Latent 预设，填写 Latent API Key 后保存即可。',
        'moss-relay': '已新建 MOSS 中转预设。填写中转站的地址和 Key，拉取或手填模型名后保存。',
        moss: '已新建 MOSS 官方预设。填写官方 API Key 后保存。',
      }[template] || `已新建预设“${preset.name}”`;
    });
  }

  const deletePreset = action('删除', async () => {
    const current = presets.find(item => item.id === activePresetId);
    if (!current || !confirm(`确定删除 API 预设“${current.name}”吗？`)) return;
    await run(deletePreset, async () => {
      const result = await api.deletePreset(activePresetId);
      presets = presets.filter(item => item.id !== activePresetId);
      const preset = result.activePreset;
      activePresetId = preset.id;
      updatePresetSelector(preset.id);
      loadPresetFields(preset);
      setProvider(editingMoss ? 'moss' : 'openai');
      store.set({ preset });
      status.textContent = '预设已删除';
    });
  });
  deletePreset.classList.add('stia-button--danger');

  const presetRow = document.createElement('div');
  presetRow.className = 'stia-inline-control';
  presetRow.append(presetSelector, createPreset, deletePreset);

  presetSelector.addEventListener('change', async () => {
    const nextId = presetSelector.value;
    const previousId = activePresetId;
    if (!nextId || nextId === previousId) return;
    await run(presetSelector, async () => {
      await saveCurrentPreset(previousId);
      const selected = await api.selectPreset(nextId);
      activePresetId = selected.id;
      const local = presets.find(item => item.id === selected.id);
      const preset = { ...local, ...selected };
      loadPresetFields(preset);
      setProvider(editingMoss ? 'moss' : 'openai');
      store.set({ preset });
      status.textContent = `已切换到“${preset.name}”`;
    });
    if (activePresetId === previousId) presetSelector.value = previousId;
  });

  const createArtistPreset = action('新建', async () => {
    const name = window.prompt('给这套画师串起个名字', '新画师串');
    if (name == null) return;
    await run(createArtistPreset, async () => {
      if (activeArtistPresetId) await saveCurrentArtistPreset();
      const preset = await api.createArtistPreset({ name: name.trim() || '新画师串' });
      artistPresets.push(preset);
      activeArtistPresetId = preset.id;
      updateArtistSelector(preset.id);
      loadArtistFields(preset);
      store.set({ artistPreset: preset });
      status.textContent = `已新建画师串“${preset.name}”`;
    });
  });

  const deleteArtistPreset = action('删除', async () => {
    const current = artistPresets.find(item => item.id === activeArtistPresetId);
    if (!current || !confirm(`确定删除画师串预设“${current.name}”吗？`)) return;
    await run(deleteArtistPreset, async () => {
      const result = await api.deleteArtistPreset(activeArtistPresetId);
      artistPresets = artistPresets.filter(item => item.id !== activeArtistPresetId);
      const preset = result.activeArtistPreset;
      activeArtistPresetId = preset.id;
      updateArtistSelector(preset.id);
      loadArtistFields(preset);
      store.set({ artistPreset: preset });
      status.textContent = '画师串预设已删除';
    });
  });
  deleteArtistPreset.classList.add('stia-button--danger');

  const artistPresetRow = document.createElement('div');
  artistPresetRow.className = 'stia-inline-control';
  artistPresetRow.append(artistSelector, createArtistPreset, deleteArtistPreset);

  const exportCurrentArtistPreset = action('⇧ 导出当前', async () => {
    await run(exportCurrentArtistPreset, async () => {
      const preset = await saveCurrentArtistPreset();
      const payload = await api.exportArtistPresets({ presetIds: [preset.id] });
      downloadJson(`image-atelier-${safeFilename(preset.name)}.json`, payload);
      store.set({ artistPreset: preset });
      status.textContent = `已导出画师串“${preset.name}”`;
    });
  });

  const exportAllArtistPresets = action('⇧ 导出全部', async () => {
    await run(exportAllArtistPresets, async () => {
      const preset = await saveCurrentArtistPreset();
      const payload = await api.exportArtistPresets();
      const date = new Date().toISOString().slice(0, 10);
      downloadJson(`image-atelier-artist-presets-${date}.json`, payload);
      store.set({ artistPreset: preset });
      status.textContent = `已导出 ${payload.presets.length} 条非空画师串预设`;
    });
  });

  const importArtistPresets = action('⇩ 导入 JSON', () => {
    artistImportInput.value = '';
    artistImportInput.click();
  });

  artistImportInput.addEventListener('change', async () => {
    const file = artistImportInput.files?.[0];
    if (!file) return;
    await run(importArtistPresets, async () => {
      if (file.size > 2 * 1024 * 1024) throw new Error('分享文件不能超过 2 MB');
      await saveCurrentArtistPreset();
      let payload;
      try {
        payload = JSON.parse(await file.text());
      } catch {
        throw new Error('无法读取这个 JSON 文件，请确认文件内容完整');
      }
      const result = await api.importArtistPresets(payload);
      artistPresets = result.artistPresets;
      activeArtistPresetId = result.activeArtistPresetId;
      updateArtistSelector(activeArtistPresetId);
      loadArtistFields(result.activeArtistPreset);
      store.set({ artistPreset: result.activeArtistPreset });
      status.textContent = result.skippedCount
        ? `已导入 ${result.importedCount} 条，跳过 ${result.skippedCount} 条完全重复的画师串`
        : `已导入 ${result.importedCount} 条画师串预设`;
    });
  });

  const artistTransferActions = document.createElement('div');
  artistTransferActions.className = 'stia-actions stia-actions--fill';
  artistTransferActions.append(
    exportCurrentArtistPreset,
    exportAllArtistPresets,
    importArtistPresets,
    artistImportInput,
  );

  artistSelector.addEventListener('change', async () => {
    const nextId = artistSelector.value;
    const previousId = activeArtistPresetId;
    if (!nextId || nextId === previousId) return;
    await run(artistSelector, async () => {
      await saveCurrentArtistPreset(previousId);
      const preset = await api.selectArtistPreset(nextId);
      activeArtistPresetId = preset.id;
      loadArtistFields(preset);
      store.set({ artistPreset: preset });
      status.textContent = `已切换到画师串“${preset.name}”`;
    });
    if (activeArtistPresetId === previousId) artistSelector.value = previousId;
  });

  const clearNovelAiKey = action('清除', async () => {
    if (!confirm('确定清除已保存的 NAI 中转站 Key / Token 吗？')) return;
    await run(clearNovelAiKey, async () => {
      await api.clearNovelAiSecret();
      if (novelAiConfig) Object.assign(novelAiConfig, { hasApiKey: false, apiKeyMask: '' });
      novelAiKey.value = '';
      novelAiKey.placeholder = '当前尚未保存中转站 Key / NAI Token';
      status.textContent = 'NAI 中转站 Key / Token 已清除';
    });
  });
  clearNovelAiKey.classList.add('stia-button--danger-soft', 'stia-button--compact');

  const save = action('保存预设', saveSettings, true);
  const test = action('测试模型接口', async () => run(test, async () => {
    const preset = await saveCurrentPreset();
    const result = await api.testPreset(preset.id);
    store.set({ preset });
    status.textContent = `模型接口连接成功，共发现 ${result.modelCount} 个模型；生图接口会在实际生成时单独验证`;
  }));
  const clearKey = action('清除当前预设密钥', async () => {
    if (!confirm('确定清除当前 API 预设保存的密钥吗？')) return;
    await run(clearKey, async () => {
      await api.clearSecret(activePresetId);
      const current = presets.find(item => item.id === activePresetId);
      if (current) Object.assign(current, { hasApiKey: false, apiKeyMask: '' });
      apiKey.value = '';
      apiKey.placeholder = '当前预设尚未保存密钥';
      status.textContent = '当前预设的密钥已清除';
    });
  });
  clearKey.textContent = '清除';
  clearKey.setAttribute('aria-label', '清除当前预设密钥');
  clearKey.classList.add('stia-button--danger-soft', 'stia-button--compact');

  const enabledField = field('扩展已启用', enabled);
  enabledField.classList.add('stia-switch-field', 'stia-switch-field--row');
  const enabledDescription = document.createElement('small');
  enabledDescription.textContent = '关闭后不再识别画图标签，已有图片不受影响';
  enabledField.querySelector('span')?.append(enabledDescription);

  const engineSwitch = document.createElement('div');
  engineSwitch.className = 'stia-engine-switch';
  const openAiEngine = action('GPT / OpenAI', async () => run(openAiEngine, () => changeProvider('openai')));
  const novelAiEngine = action('NovelAI', async () => run(novelAiEngine, () => changeProvider('novelai')));
  const mossEngine = action('MOSS', async () => run(mossEngine, () => changeProvider('moss')));
  engineSwitch.append(openAiEngine, novelAiEngine, mossEngine);

  const apiSection = document.createElement('section');
  apiSection.className = 'stia-section';
  const apiTitle = document.createElement('h3');
  const apiHeading = document.createTextNode('API 配置');
  apiTitle.innerHTML = '<span aria-hidden="true">▤</span> ';
  apiTitle.append(apiHeading);
  const apiGrid = document.createElement('div');
  apiGrid.className = 'stia-form-stack';
  const presetField = field('API 预设', presetRow);
  const keyRow = document.createElement('div');
  keyRow.className = 'stia-inline-control';
  keyRow.append(apiKey, clearKey);
  const urlField = field('Base URL', baseUrl);
  urlField.append(urlPreview);
  apiGrid.append(
    presetField,
    mossActions,
    field('预设名称', presetName),
    urlField,
    field('API Key', keyRow),
    modelField,
    customModelField,
    mossHint,
    mossFields,
  );
  const apiActions = document.createElement('div');
  apiActions.className = 'stia-actions stia-actions--fill';
  save.textContent = '✓  保存预设';
  test.textContent = '⌁  测试模型接口';
  apiActions.append(save, test);
  apiSection.append(apiTitle, apiGrid, apiActions);

  const generationSection = document.createElement('section');
  generationSection.className = 'stia-section';
  const generationTitle = document.createElement('h3');
  generationTitle.innerHTML = '<span aria-hidden="true">▧</span> 生图参数';
  const generationGrid = document.createElement('div');
  generationGrid.className = 'stia-form-grid stia-form-grid--compact';
  const defaultSizeField = field('默认尺寸（标签未指定 ratio 时）', defaultSize);
  const sizeDescription = document.createElement('small');
  sizeDescription.className = 'stia-muted';
  sizeDescription.textContent = '标签上的 ratio 会使用高级设置中对应的比例映射，并优先于这里；选“不发送”则始终不发 size。';
  defaultSizeField.append(sizeDescription);
  const defaultQualityField = field('默认质量', defaultQuality);
  const qualityDescription = document.createElement('small');
  qualityDescription.className = 'stia-muted';
  qualityDescription.textContent = '标签上的 quality 属性优先于这里；选「不发送」则无论标签写了什么都不发该参数。';
  defaultQualityField.append(qualityDescription);
  const defaultCountField = field('默认数量', defaultCount);
  const generationMossHint = document.createElement('small');
  generationMossHint.className = 'stia-muted';
  generationGrid.append(defaultSizeField, latentSizeField, defaultQualityField, defaultCountField, generationMossHint);
  generationSaveHint = document.createElement('small');
  generationSaveHint.className = 'stia-muted';
  generationSaveButton = action('✓  保存生图参数', async () => run(generationSaveButton, async () => {
    const preset = await saveGenerationParameters();
    const sizeText = preset.sendSize === false ? '不发送 size' : preset.defaultSize;
    if (isMossPreset(preset)) {
      status.textContent = 'MOSS-Image 参数已保存：' + sizeText + (isOfficialMossUrl(preset.baseUrl) ? ' · 1 张' : '');
      return;
    }
    const qualityText = preset.sendQuality === false ? '不发送 quality' : preset.defaultQuality;
    const countText = preset.sendN === false ? '不发送 n' : `${preset.defaultCount} 张`;
    status.textContent = `生图参数已保存：${sizeText} · ${qualityText} · ${countText}`;
  }), true);
  const generationActions = document.createElement('div');
  generationActions.className = 'stia-actions stia-actions--fill';
  generationActions.append(generationSaveButton);
  for (const control of [defaultSize, latentResolution, defaultQuality, defaultCount]) {
    control.addEventListener('change', () => setGenerationParametersDirty(true));
  }
  setGenerationParametersDirty(false);
  const autoField = field('自动生图', autoGenerate);
  autoField.classList.add('stia-switch-field', 'stia-switch-field--row');
  const autoDescription = document.createElement('small');
  autoDescription.textContent = '新消息完成后自动生成图片';
  autoField.querySelector('span')?.append(autoDescription);
  generationSection.append(generationTitle, generationGrid, generationSaveHint, generationActions);

  const novelAiSection = document.createElement('section');
  novelAiSection.className = 'stia-section stia-section--novelai';
  novelAiSection.hidden = true;
  const novelAiTitle = document.createElement('h3');
  novelAiTitle.innerHTML = '<span aria-hidden="true">✦</span> NovelAI 配置';
  const novelAiGrid = document.createElement('div');
  novelAiGrid.className = 'stia-form-stack';
  const novelAiKeyRow = document.createElement('div');
  novelAiKeyRow.className = 'stia-inline-control';
  novelAiKeyRow.append(novelAiKey, clearNovelAiKey);
  const novelAiUrlField = field('NAI 中转站 / 兼容站 URL', novelAiBaseUrl);
  novelAiUrlField.append(novelAiUrlPreview);
  novelAiGrid.append(
    novelAiUrlField,
    field('中转站 Key / NAI Token', novelAiKeyRow),
    field('模型', novelAiModel),
  );

  const artistHeading = document.createElement('h4');
  artistHeading.className = 'stia-subheading';
  artistHeading.textContent = '画师串预设（每套独立正面 + 负面）';
  const artistGrid = document.createElement('div');
  artistGrid.className = 'stia-form-stack stia-artist-preset';
  artistGrid.append(
    field('选择预设', artistPresetRow),
    field('预设分享（JSON）', artistTransferActions),
    field('预设名称', artistName),
    field('正面画师串 / 风格串', artistPrompt),
    field('该预设的负面画师串 / 排除串', artistNegativePrompt),
  );
  const artistHint = document.createElement('small');
  artistHint.className = 'stia-muted';
  artistHint.textContent = '切换画师预设时，名称、正面串和负面串会一起保存并切换。正面按“该预设正面串 → 正文 → 质量标签”组合；负面按“该预设负面串 → 全局附加负面词 → V5 负面预设”组合。';
  artistGrid.append(artistHint);

  const novelAiParametersHeading = document.createElement('h4');
  novelAiParametersHeading.className = 'stia-subheading';
  novelAiParametersHeading.textContent = '生图参数';
  const novelAiParameters = document.createElement('div');
  novelAiParameters.className = 'stia-form-grid stia-form-grid--compact';
  novelAiParameters.append(
    field('默认尺寸', novelAiSize),
    field('默认数量', novelAiCount),
    field('采样器', novelAiSampler),
    field('噪声调度', novelAiSchedule),
    field('步数', novelAiSteps),
    field('Prompt Guidance', novelAiScale),
    field('种子（-1 随机）', novelAiSeed),
  );

  const novelAiAdvanced = document.createElement('details');
  novelAiAdvanced.className = 'stia-advanced';
  const novelAiAdvancedSummary = document.createElement('summary');
  novelAiAdvancedSummary.textContent = 'NovelAI 高级设置';
  const novelAiAdvancedGrid = document.createElement('div');
  novelAiAdvancedGrid.className = 'stia-form-grid';
  const novelAiLegacyQualityField = field('自动加入模型质量标签', novelAiQualityTags);
  novelAiLegacyQualityField.classList.add('stia-field--check');
  const novelAiV5QualityField = field('V5 质量词预设', novelAiV5QualityPreset);
  const v5QualityHint = document.createElement('small');
  v5QualityHint.className = 'stia-muted';
  v5QualityHint.textContent = 'Light 追加 amazing quality；Standard 追加 masterpiece。强画风需要保真时可关闭。';
  novelAiV5QualityField.append(v5QualityHint);
  const novelAiV5UcField = field('V5 负面预设', novelAiV5UcPreset);
  const v5UcHint = document.createElement('small');
  v5UcHint.className = 'stia-muted';
  v5UcHint.textContent = '会在画师串负面词与全局负面词之后合并官方 V5 排错词；只对 V5 生效。';
  novelAiV5UcField.append(v5UcHint);
  novelAiAdvancedGrid.append(
    novelAiLegacyQualityField,
    novelAiV5QualityField,
    novelAiV5UcField,
  );
  for (const [labelText, control] of [
    ['SMEA', novelAiSmea],
    ['SMEA DYN', novelAiSmeaDyn],
    ['Variety', novelAiVariety],
  ]) {
    const item = field(labelText, control);
    item.classList.add('stia-field--check');
    novelAiAdvancedGrid.append(item);
  }
  novelAiAdvancedGrid.append(
    field('Guidance Rescale', novelAiCfgRescale),
    field('生图路径', novelAiGenerationPath),
    field('等待提醒 / 超时（秒）', novelAiTimeout),
    field('全局附加负面提示词（所有预设共用，可留空）', novelAiNegative),
  );
  novelAiAdvanced.append(novelAiAdvancedSummary, novelAiAdvancedGrid);

  const saveNovelAi = action('✓  保存 NovelAI 配置', saveSettings, true);
  const novelAiActions = document.createElement('div');
  novelAiActions.className = 'stia-actions stia-actions--fill';
  novelAiActions.append(saveNovelAi);
  const novelAiNotice = document.createElement('p');
  novelAiNotice.className = 'stia-warning';
  novelAiNotice.textContent = '支持 NAI 原生站与 Aurora 中转：官方/原生站使用 /ai/generate-image；Aurora 可填写以 /api 或 /api/v1 结尾的地址，插件会自动请求 /api/generate-direct。也可直接填写完整生图端点；兼容 ZIP、JSON/Base64 与流式 NDJSON 图片返回。Key 只保存在当前酒馆账户中。';
  novelAiSection.append(
    novelAiTitle,
    novelAiGrid,
    artistHeading,
    artistGrid,
    novelAiParametersHeading,
    novelAiParameters,
    novelAiAdvanced,
    novelAiActions,
    novelAiNotice,
  );

  const automationSection = document.createElement('section');
  automationSection.className = 'stia-section stia-section--compact';
  const promptOverrideField = field('允许临时修改提示词后重绘', enablePromptOverrideRegenerate);
  promptOverrideField.classList.add('stia-switch-field', 'stia-switch-field--row');
  const promptOverrideDescription = document.createElement('small');
  promptOverrideDescription.textContent = '在卡片上显示“调整后重绘”；只影响下一次生成，不改聊天正文';
  promptOverrideField.querySelector('span')?.append(promptOverrideDescription);
  const smartRetryField = field('生成失败后智能重试', enableSmartRetry);
  smartRetryField.classList.add('stia-switch-field', 'stia-switch-field--row');
  const smartRetryDescription = document.createElement('small');
  smartRetryDescription.textContent = '首次失败后最多自动重试 3 次（含参数兼容回退）；暂时性网络、超时、限流和 5xx 错误会间隔重试。达到上限即停止；取消、审核、密钥或余额错误不重试。生图失败会显示酒馆横幅提醒';
  smartRetryField.querySelector('span')?.append(smartRetryDescription);
  const waitingField = field('超时后继续等待图片', keepWaitingOnTimeout);
  waitingField.classList.add('stia-switch-field', 'stia-switch-field--row');
  const waitingDescription = document.createElement('small');
  waitingDescription.textContent = '默认开启：达到预设时间只提醒，不中断也不因等待过久而重发。可在生成卡片点“并行重 roll”，旧请求继续跑；先保存新 Key 或切换 API 预设，再发起新一轮。关闭后恢复超时中断';
  waitingField.querySelector('span')?.append(waitingDescription);
  const backupField = field('备用预设自动并行生成', enableBackupPreset);
  backupField.classList.add('stia-switch-field', 'stia-switch-field--row');
  const backupDescription = document.createElement('small');
  backupDescription.textContent = '默认关闭，仅适用于 GPT 免服务端直连。超过下方等待时长后，自动用备用预设再发一次，并弹出酒馆提示；主请求继续等待，两边回图都会保存。每个主任务只触发一次，备用任务不再触发备用；会产生额外生图请求。启用时主请求会继续等图，不受超时中断开关影响';
  backupField.querySelector('span')?.append(backupDescription);
  const automationTitle = document.createElement('h3');
  automationTitle.textContent = '生成行为';
  automationSection.append(automationTitle, enabledField, autoField, promptOverrideField, smartRetryField, waitingField,
    backupField, field('备用 API 预设', backupPresetSelector), field('备用生成等待时长（秒）', backupWaitSeconds));

  const cardSection = document.createElement('section');
  cardSection.className = 'stia-section stia-section--compact';
  const cardTitle = document.createElement('h3');
  cardTitle.textContent = '卡片与外观';
  const recoveryField = field('卡片显示找回图片和导入原图', showRecoveryTools);
  recoveryField.classList.add('stia-switch-field', 'stia-switch-field--row');
  const recoveryDescription = document.createElement('small');
  recoveryDescription.textContent = '默认关闭。打开后，免服务端直连的卡片「更多」里会出现「导入原图」，Latent 和流港预设还会出现对应的找回按钮；两者都不会重新生图';
  recoveryField.querySelector('span')?.append(recoveryDescription);

  const appearanceSection = document.createElement('section');
  appearanceSection.className = 'stia-section';
  const appearanceTitle = document.createElement('h3');
  appearanceTitle.textContent = '画廊与聊天维护';
  const themeField = field('界面主题', themeMode);
  const themeHint = document.createElement('small');
  themeHint.className = 'stia-muted';
  themeHint.textContent = '日间和夜间模式使用独立高对比配色；跟随模式会读取酒馆当前主题色。';
  themeField.append(themeHint);

  const cleanupHeading = document.createElement('h4');
  cleanupHeading.className = 'stia-subheading';
  cleanupHeading.textContent = '画廊自动清理';
  const retentionGrid = document.createElement('div');
  retentionGrid.className = 'stia-retention-grid';
  const ageToggle = field('按时间自动清理', cleanupByAge);
  ageToggle.classList.add('stia-switch-field', 'stia-switch-field--row');
  const ageDescription = document.createElement('small');
  ageDescription.textContent = '删除早于指定天数的图片';
  ageToggle.querySelector('span')?.append(ageDescription);
  const countToggle = field('按数量自动清理', cleanupByCount);
  countToggle.classList.add('stia-switch-field', 'stia-switch-field--row');
  const countDescription = document.createElement('small');
  countDescription.textContent = '只保留最新的指定张数';
  countToggle.querySelector('span')?.append(countDescription);
  retentionGrid.append(
    ageToggle,
    field('保留天数', cleanupDays),
    countToggle,
    field('最多保留图片数', cleanupCount),
  );
  const cleanupNotice = document.createElement('p');
  cleanupNotice.className = 'stia-warning';
  cleanupNotice.textContent = '两项可单独或同时启用；同时启用时，任一规则命中的旧图片都会被永久删除。仅清理画笺自己登记的图片，不会触碰酒馆或其他扩展的图片。';
  const saveMaintenance = action('✓  保存规则并立即检查', async () => {
    if ((cleanupByAge.checked || cleanupByCount.checked)
      && !confirm('保存后会立即按规则永久删除旧图片，且无法撤销。确定继续吗？')) return;
    await run(saveMaintenance, async () => {
      const nextSettings = await api.updateSettings({
        themeMode: themeMode.value,
        galleryCleanupByAge: cleanupByAge.checked,
        galleryMaxAgeDays: Number(cleanupDays.value) || 7,
        galleryCleanupByCount: cleanupByCount.checked,
        galleryMaxCount: Number(cleanupCount.value) || 200,
      });
      store.set({ settings: nextSettings });
      const result = await api.cleanupGallery();
      status.textContent = result.enabled
        ? `清理规则已保存；本次删除 ${result.deletedCount} 张，保留 ${result.keptCount} 张${result.failedCount ? `，${result.failedCount} 张删除失败` : ''}`
        : '画廊自动清理已关闭';
    });
  }, true);
  saveMaintenance.classList.add('stia-button--full');
  const sizeLabel = bytes => bytes >= 1024 * 1024
    ? `${(bytes / 1024 / 1024).toFixed(2)} MB`
    : `${(bytes / 1024).toFixed(1)} KB`;
  const slimFeedback = document.createElement('p');
  slimFeedback.className = 'stia-status';
  slimFeedback.setAttribute('role', 'status');
  slimFeedback.setAttribute('aria-live', 'polite');
  const slimChat = action('瘦身当前聊天', async () => {
    await run(slimChat, async () => {
      slimChat.textContent = '瘦身中…';
      slimFeedback.className = 'stia-status stia-progress';
      slimFeedback.textContent = '正在读取当前聊天，请稍候…';
      // Give the browser a chance to show progress before scanning a large chat.
      await new Promise(resolve => setTimeout(resolve, 0));
      try {
        const result = await api.slimCurrentChat(({ stage, beforeBytes, afterBytes }) => {
          slimFeedback.textContent = {
            loading: '正在读取画廊资料…',
            scanning: `正在检查聊天标签（原有 ${sizeLabel(beforeBytes)}）…`,
            storing: `正在转存旧图与任务资料（原有 ${sizeLabel(beforeBytes)}）…`,
            saving: `正在保存聊天：${sizeLabel(beforeBytes)} → ${sizeLabel(afterBytes)}…`,
          }[stage] || '正在瘦身…';
        });
        const summary = result.changed
          ? `瘦身完成：tags ${sizeLabel(result.beforeBytes)} → ${sizeLabel(result.afterBytes)}。${result.unresolved ? `有 ${result.unresolved} 条旧引用缺少图片路径，详情见控制台。` : '旧图片资料已转存。'}`
          : `当前聊天已经瘦身：tags ${sizeLabel(result.afterBytes)}，无需重复处理。`;
        slimFeedback.className = 'stia-status';
        slimFeedback.textContent = summary;
        status.textContent = summary;
        notify?.(result.unresolved ? 'warning' : 'success', summary, '画笺 · 聊天瘦身');
      } catch (error) {
        const message = `瘦身失败：${error?.message || '未知错误'}`;
        slimFeedback.className = 'stia-status stia-error';
        slimFeedback.textContent = message;
        notify?.('error', message, '画笺 · 聊天瘦身');
        throw error;
      } finally {
        slimChat.textContent = '瘦身当前聊天';
      }
    });
  });
  slimChat.classList.add('stia-button--full');
  const slimHint = document.createElement('small');
  slimHint.className = 'stia-muted';
  slimHint.textContent = '把本聊天楼层和滑动分支中的旧生图记录转入独立画廊文件，只保留轻量引用；完成后只保存一次聊天。可重复执行。';
  cardSection.append(cardTitle, recoveryField, themeField);
  appearanceSection.append(
    appearanceTitle,
    cleanupHeading,
    retentionGrid,
    cleanupNotice,
    saveMaintenance,
    slimChat,
    slimFeedback,
    slimHint,
  );

  const warning = document.createElement('p');
  warning.className = 'stia-warning';
  warning.textContent = '直连模式下，每个预设的 Key 独立保存在当前酒馆账户中；中转站必须允许 CORS。HTTP 仅适合受信任的本地服务。';
  const advanced = document.createElement('details');
  advanced.className = 'stia-advanced';
  const advancedSummary = document.createElement('summary');
  advancedSummary.textContent = '高级设置';
  const advancedGrid = document.createElement('div');
  advancedGrid.className = 'stia-form-grid';
  for (const [labelText, control] of [
    ['允许 HTTP（不安全）', allowHttp],
  ]) {
    const item = field(labelText, control);
    item.classList.add('stia-field--check');
    advancedGrid.append(item);
  }
  const responseFormatField = field('图片返回格式', responseFormat);
  const extraBodyField = field('额外请求参数 JSON', extraBody);
  advancedGrid.append(
    field('运行模式', executionMode),
    field('模型列表路径', modelsPath),
    field('生图路径', generationPath),
    field('等待提醒 / 超时（秒）', timeout),
    responseFormatField,
    extraBodyField,
    warning,
  );
  advanced.append(advancedSummary, advancedGrid);

  for (const section of [apiSection, advanced, generationSection]) {
    section.addEventListener('input', event => {
      if (event.target !== presetSelector && event.target !== executionMode) presetDirty = true;
    });
  }

  function setProvider(provider) {
    const isNovelAi = provider === 'novelai';
    const moss = provider === 'moss';
    currentEngine = provider;
    // MOSS uses the direct preset pipeline, including the existing queue and gallery.
    generationProvider.value = isNovelAi ? 'novelai' : 'openai';
    apiSection.hidden = advanced.hidden = isNovelAi;
    generationSection.hidden = isNovelAi || moss;
    novelAiSection.hidden = !isNovelAi;
    apiHeading.textContent = moss ? 'MOSS-Image 配置' : 'API 配置';
    // Keep a single copy of the size controls and a single save action in MOSS.
    (moss ? mossGrid : generationGrid).prepend(defaultSizeField, latentSizeField);
    mossFields.open = moss;
    tabButtons.get('image').hidden = isNovelAi || moss;
    if (provider !== 'openai' && currentPane === 'image') showTab('api');
    for (const [button, id] of [[openAiEngine, 'openai'], [novelAiEngine, 'novelai'], [mossEngine, 'moss']]) {
      button.classList.toggle('stia-button--primary', id === provider);
      button.setAttribute('aria-pressed', String(id === provider));
    }
    executionMode.disabled = isNovelAi || moss;
    executionMode.closest('label').hidden = moss;
    executionMode.value = provider === 'openai' ? gptMode : 'direct';
    mossActions.hidden = true;
    if (moss) createPreset.setAttribute('aria-expanded', 'false');
    else createPreset.removeAttribute('aria-expanded');
    createPreset.disabled = deletePreset.disabled = executionMode.value === 'server';
    syncBackupControls();
    health.textContent = isNovelAi ? '● NovelAI 兼容接口已就绪'
      : moss ? '● MOSS-Image · 免服务端直连'
      : api.mode() === 'server' ? '● Server Plugin 已连接' : '● 免服务端模式已就绪';
  }

  async function selectEnginePreset(engine, settings) {
    const data = await api.getPresets();
    const items = data.items || [];
    const moss = engine === 'moss';
    const group = items.filter(item => api.mode() === 'server' || isMossPreset(item) === moss);
    const lastId = moss ? settings.lastMossPresetId : settings.lastGptPresetId;
    let preset = group.find(item => item.id === data.activePresetId)
      || group.find(item => item.id === lastId)
      || group.find(item => item.hasApiKey) || group[0];
    if (!preset) {
      if (api.mode() === 'server') throw new Error('增强模式没有可用的 API 预设');
      preset = await api.createPreset(moss ? { name: 'Latent · MOSS-Image', template: 'latent' } : { name: 'GPT / OpenAI' });
      items.push(preset);
    } else if (preset.id !== data.activePresetId) {
      preset = await api.selectPreset(preset.id);
    }
    presets = items;
    activePresetId = preset.id;
    updatePresetSelector(preset.id);
    loadPresetFields(preset);
    return preset;
  }

  async function changeProvider(engine) {
    if (engine === currentEngine) {
      status.textContent = '';
      return;
    }
    const buttons = [openAiEngine, novelAiEngine, mossEngine];
    for (const button of buttons) button.disabled = true;
    const previousMode = api.mode();
    const previousProvider = generationProvider.value;
    let switching = false;
    try {
      if (currentEngine !== 'novelai' && presetDirty) await saveCurrentPreset();
      if (currentEngine === 'openai') gptMode = previousMode;
      const mode = engine === 'openai' ? gptMode : 'direct';
      const remember = {};
      if (mode === 'direct') {
        remember.gptExecutionMode = gptMode;
        if (previousMode === 'direct' && currentEngine !== 'novelai') {
          remember[editingMoss ? 'lastMossPresetId' : 'lastGptPresetId'] = activePresetId;
        }
      }
      switching = true;
      const settings = await api.updateSettings({
        generationProvider: engine === 'novelai' ? 'novelai' : 'openai', executionMode: mode, ...remember,
      });
      const preset = engine === 'novelai' ? store.state.preset : await selectEnginePreset(engine, settings);
      if (previousMode !== mode) syncSettingsControls(settings);
      store.set({ settings, preset });
      setProvider(engine);
      status.textContent = engine === 'novelai' ? '已切换到 NovelAI'
        : engine === 'moss' && !preset.hasApiKey ? '已切换到 MOSS。填写当前预设的 Key，或点「新建」选择其他站点。'
        : '已切换到“' + preset.name + '”';
    } catch (error) {
      if (switching) {
        await api.updateSettings({ generationProvider: previousProvider, executionMode: previousMode });
      }
      throw error;
    } finally {
      for (const button of buttons) button.disabled = false;
    }
  }

  novelAiSmea.addEventListener('change', () => {
    novelAiSmeaDyn.disabled = novelAiModel.value !== 'nai-diffusion-3' || !novelAiSmea.checked;
    if (!novelAiSmea.checked) novelAiSmeaDyn.checked = false;
  });
  novelAiModel.addEventListener('change', syncNovelAiModelControls);

  panes.get('api').append(engineSwitch, apiSection, novelAiSection, advanced);
  panes.get('image').append(generationSection);
  panes.get('behavior').append(automationSection, cardSection);
  panes.get('maintenance').append(appearanceSection);
  settingsPage.append(...panes.values(), status);

  async function saveSettings() {
    const saveControl = generationProvider.value === 'novelai' ? saveNovelAi : save;
    await run(saveControl, async () => {
      const previousMode = api.mode();
      const provider = generationProvider.value === 'novelai' ? 'novelai' : 'openai';
      const requestedMode = provider === 'novelai' ? 'direct' : executionMode.value;
      let preset = store.state.preset;
      let savedNovelAi = store.state.novelAi;
      let savedArtist = store.state.artistPreset;
      if (provider === 'novelai') {
        savedNovelAi = await saveNovelAiConfig();
        savedArtist = await saveCurrentArtistPreset();
      } else {
        preset = await saveCurrentPreset();
      }
      const nextSettings = await api.updateSettings({
        enabled: enabled.checked,
        autoGenerate: autoGenerate.checked,
        enablePromptOverrideRegenerate: enablePromptOverrideRegenerate.checked,
        enableSmartRetry: enableSmartRetry.checked,
        keepWaitingOnTimeout: keepWaitingOnTimeout.checked,
        ...normalizeBackupSettings({ enableBackupPreset: enableBackupPreset.checked,
          backupPresetId: backupPresetSelector.value, backupWaitSeconds: backupWaitSeconds.value }),
        generationProvider: provider,
        executionMode: requestedMode,
        allowHttp: allowHttp.checked,
        themeMode: themeMode.value,
        galleryCleanupByAge: cleanupByAge.checked,
        galleryMaxAgeDays: Number(cleanupDays.value) || 7,
        galleryCleanupByCount: cleanupByCount.checked,
        galleryMaxCount: Number(cleanupCount.value) || 200,
      });
      if (provider === 'openai' && previousMode !== requestedMode) {
        preset = await selectEnginePreset('openai', nextSettings);
        gptMode = requestedMode;
        syncSettingsControls(nextSettings);
      }
      store.set({
        settings: nextSettings,
        preset,
        novelAi: savedNovelAi,
        artistPreset: savedArtist,
      });
      await api.health();
      setProvider(currentEngine);
      health.classList.add('is-ready');
      status.textContent = provider === 'novelai'
        ? `NovelAI 配置与画师串“${savedArtist.name}”已保存`
        : executionMode.value === 'direct'
          ? `API 预设“${preset.name}”已保存`
          : '设置已保存；当前为 Server Plugin 增强模式';
    });
  }

  function syncSettingsControls(settings) {
    enabled.checked = settings.enabled;
    autoGenerate.checked = settings.autoGenerate;
    enablePromptOverrideRegenerate.checked = settings.enablePromptOverrideRegenerate === true;
    showRecoveryTools.checked = settings.showRecoveryTools === true;
    enableSmartRetry.checked = settings.enableSmartRetry === true;
    keepWaitingOnTimeout.checked = settings.keepWaitingOnTimeout !== false;
    const backupOptions = normalizeBackupSettings(settings);
    enableBackupPreset.checked = backupOptions.enableBackupPreset;
    backupWaitSeconds.value = String(backupOptions.backupWaitSeconds);
    updateBackupSelector(backupOptions.backupPresetId);
    themeMode.value = ['tavern', 'light', 'dark'].includes(settings.themeMode)
      ? settings.themeMode
      : 'tavern';
    cleanupByAge.checked = settings.galleryCleanupByAge === true;
    cleanupDays.value = String(settings.galleryMaxAgeDays || 7);
    cleanupByCount.checked = settings.galleryCleanupByCount === true;
    cleanupCount.value = String(settings.galleryMaxCount || 200);
    syncCleanupControls();
    allowHttp.checked = settings.allowHttp;
  }

  async function load() {
    try {
      const [healthData, settings, presetData, novelAiData] = await Promise.all([
        api.health(), api.getSettings(), api.getPresets(), api.getNovelAi(),
      ]);
      presets = presetData.items || [];
      const preset = presets.find(item => item.id === presetData.activePresetId) || presets[0];
      if (!preset) throw new Error('没有可用的 API 预设');
      artistPresets = novelAiData.artistPresets || [];
      const artistPreset = artistPresets
        .find(item => item.id === novelAiData.activeArtistPresetId) || artistPresets[0];
      if (!artistPreset) throw new Error('没有可用的画师串预设');
      activePresetId = preset.id;
      activeArtistPresetId = artistPreset.id;
      updatePresetSelector(preset.id);
      updateArtistSelector(artistPreset.id);
      const provider = settings.generationProvider === 'novelai' ? 'novelai' : 'openai';
      health.classList.add('is-ready');
      syncSettingsControls(settings);
      executionMode.value = provider === 'novelai'
        ? 'direct'
        : settings.executionMode || healthData.mode || 'direct';
      gptMode = provider === 'novelai' || (api.mode() === 'direct' && isMossPreset(preset))
        ? settings.gptExecutionMode || 'direct' : executionMode.value;
      loadPresetFields(preset);
      loadNovelAiFields(novelAiData.config);
      loadArtistFields(artistPreset);
      syncNovelAiModelControls();
      store.set({
        health: healthData,
        settings,
        preset,
        novelAi: novelAiData.config,
        artistPreset,
        serviceError: null,
      });
      setProvider(provider === 'novelai' ? provider : editingMoss ? 'moss' : 'openai');
    } catch (error) {
      health.textContent = api.mode() === 'server'
        ? '○ Server Plugin 未连接'
        : '○ 免服务端模式初始化失败';
      health.classList.remove('is-ready');
      status.className = 'stia-status stia-error';
      status.textContent = error.message;
      store.set({ serviceError: error });
    }
  }

  executionMode.addEventListener('change', () => {
    const serverMode = executionMode.value === 'server';
    createPreset.disabled = serverMode;
    deletePreset.disabled = serverMode;
    syncBackupControls();
  });

  // 'settings' is the entry other code asks for (tool menu, "换 Key / 预设"): it opens the API page.
  function showTab(name) {
    let target = name === 'settings' ? 'api' : name;
    if (!tabButtons.has(target) || tabButtons.get(target).hidden) target = 'api';
    currentPane = target;
    const isGallery = target === 'gallery';
    settingsPage.hidden = isGallery;
    gallery.root.hidden = !isGallery;
    for (const [id, pane] of panes) pane.hidden = id !== target;
    for (const [id, tab] of tabButtons) {
      tab.classList.toggle('stia-button--primary', id === target);
      tab.setAttribute('aria-pressed', String(id === target));
    }
    if (isGallery) void gallery.load({ reset: true });
  }

  function show(tabName = 'settings') {
    overlay.hidden = false;
    document.body.classList.add('stia-modal-open');
    showTab(tabName);
    close.focus();
  }

  function hide() {
    overlay.hidden = true;
    document.body.classList.remove('stia-modal-open');
  }

  overlay.addEventListener('click', event => {
    if (event.target === overlay) hide();
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !overlay.hidden) hide();
  });
  panel.append(header, tabs, settingsPage, gallery.root);
  overlay.append(panel);
  document.body.append(overlay);
  void load();
  return { show, hide, load };
}
