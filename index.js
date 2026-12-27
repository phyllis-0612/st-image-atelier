import {
  eventSource,
  event_types,
  getRequestHeaders,
  saveChatConditional,
  saveChatDebounced,
  saveSettingsDebounced,
} from '../../../../script.js';
import { extension_settings, getContext } from '../../../extensions.js';
import { accountStorage } from '../../../util/AccountStorage.js';
import { createStCompat } from './src/ui/compat/st-api.js';
import { createApiClient } from './src/ui/api/client.js';
import { isLatentUrl, isMossPreset } from './src/ui/api/moss-image.js';
import { latentRecoveryId } from './src/ui/api/latent-direct.js';
import { isFluxPortPreset } from './src/ui/api/openai-direct.js';
import { createStore } from './src/ui/state/store.js';
import { createAutoQueue } from './src/ui/state/auto-queue.js';
import { createGenerationRunner } from './src/ui/state/generation-runner.js';
import { createMessageRenderer } from './src/ui/renderer/message-renderer.js';
import { createMessageEvents } from './src/ui/events/message-events.js';
import { createToolPanel } from './src/ui/pages/settings/settings.js';
import { installToolMenuEntry } from './src/ui/menu/tool-menu.js';
import { applyThemeMode } from './src/ui/theme/theme.js';
import { removeDrawTagFromMessage } from './src/ui/state/tag-removal.js';
import { createPromptOverrideDialog } from './src/ui/pages/prompt-override/prompt-override.js';

const compat = createStCompat({
  getContext,
  eventSource,
  eventTypes: event_types,
  saveChatConditional,
  saveChatDebounced,
  getRequestHeaders,
});
const api = createApiClient({
  compat,
  extensionSettings: extension_settings,
  saveSettingsDebounced,
  keyStorage: accountStorage,
});
const store = createStore();
store.subscribe(state => {
  document.documentElement.classList.toggle('stia-disabled', !state.settings.enabled);
  applyThemeMode(state.settings.themeMode);
});
applyThemeMode(store.state.settings.themeMode);
const GALLERY_CLEANUP_INTERVAL_MS = 60 * 60 * 1000;

async function runGalleryCleanup() {
  try {
    return await api.cleanupGallery();
  } catch (error) {
    console.warn('[画笺] 画廊自动清理检查失败', error);
    return null;
  }
}

function uuid() {
  return globalThis.crypto?.randomUUID?.()
    || `${Date.now().toString(16)}-${Math.random().toString(16).slice(2)}-4000-8000-${Math.random().toString(16).slice(2).padEnd(12, '0').slice(0, 12)}`;
}

const generationRunner = createGenerationRunner({ api, compat, store, uuid, runGalleryCleanup });
const { generate, refreshTag } = generationRunner;

const autoQueue = createAutoQueue(generate, {
  onQueued(tag) {
    const current = store.state.tagStates.get(tag.tagId) || { tagId: tag.tagId, attempts: [], results: [] };
    store.setTag(tag.tagId, { ...current, attempts: [{
      attemptId: 'queue:' + tag.tagId, tagId: tag.tagId, requestMode: 'auto',
      status: 'queued', statusMessage: '等待前面的自动生图任务完成', localQueue: true,
    }, ...(current.attempts || [])] });
  },
  onDequeued(tag) {
    const current = store.state.tagStates.get(tag.tagId);
    if (current) store.setTag(tag.tagId, { ...current,
      attempts: (current.attempts || []).filter(attempt => attempt.attemptId !== 'queue:' + tag.tagId) });
  },
});
let panel;
let promptOverrideDialog;
const actions = {
  generate,
  // Both only touch pictures that already exist: nothing is generated or billed.
  // Shown only to people who switched them on (设置 → 行为): most never need them.
  canImportOriginal: () => store.state.settings.showRecoveryTools === true
    && api.mode() === 'direct' && store.state.settings.generationProvider !== 'novelai',
  canResumeLatent: attempt => store.state.settings.enabled && api.mode() === 'direct'
    && store.state.settings.generationProvider === 'openai'
    && store.state.preset?.hasApiKey && store.state.preset.id === attempt.presetId
    && isMossPreset(store.state.preset) && isLatentUrl(store.state.preset.baseUrl),
  canRecover: () => store.state.settings.showRecoveryTools === true
    && api.mode() === 'direct' && store.state.settings.generationProvider !== 'novelai'
    && (isMossPreset(store.state.preset) && isLatentUrl(store.state.preset?.baseUrl)
      ? 'latent' : isFluxPortPreset(store.state.preset)),
  recover: tag => {
    const preset = store.state.preset;
    if (isMossPreset(preset) && isLatentUrl(preset.baseUrl)) {
      const last = store.state.tagStates.get(tag.tagId)?.attempts?.find(item =>
        item.presetId === preset.id && (item.latentArtworkId || item.latentJobId));
      const ref = last?.latentArtworkId || (last?.latentJobId ? 'job:' + last.latentJobId : '');
      const value = window.prompt('粘贴 Latent 作品链接或作品 ID。若已填入原任务，直接确认即可。只读取，不重新生图。', ref);
      if (!value?.trim()) return;
      const recoveryTaskId = latentRecoveryId(value);
      if (!recoveryTaskId) {
        compat.notify?.('warning', '请输入 Latent 作品链接、作品 ID 或 job:任务号。', '画笺 · 找回图片');
        return;
      }
      return generate(tag, 'manual', { recoveryTaskId, provider: 'openai' });
    }
    const taskId = window.prompt('粘贴流港「使用记录 → 详情」里的请求 ID（imgtask_ 开头）。只读取已生成的图片，不会重新生图；'
      + '读取时卡片会显示实时速度。')?.trim();
    if (!taskId) return;
    if (!/^imgtask_[a-z0-9_-]{1,120}$/i.test(taskId)) {
      compat.notify?.('warning', '请输入完整的 imgtask_ 图片任务 ID。', '画笺 · 找回图片');
      return;
    }
    return generate(tag, 'manual', { recoveryTaskId: taskId, provider: 'openai' });
  },
  importOriginal: tag => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/png,image/jpeg,image/webp';
    input.addEventListener('change', () => {
      const file = input.files?.[0];
      if (file) void generate(tag, 'manual', { recoveryFile: file, provider: 'openai' });
    }, { once: true });
    input.click();
  },
  adjustRegenerate: async (tag, context = {}) => {
    const provider = store.state.settings.generationProvider || 'openai';
    const value = await promptOverrideDialog.open({
      prompt: context.prompt || tag.prompt,
      negativePrompt: provider === 'novelai'
        ? (context.negativePrompt || store.state.novelAi?.negativePrompt || '')
        : '',
      provider,
    });
    if (!value) return null;
    return generate(tag, 'manual', {
      prompt: value.prompt,
      ...(provider === 'novelai' ? { negativePromptOverride: value.negativePrompt } : {}),
    });
  },
  cancel: async attemptId => {
    if (attemptId.startsWith('queue:') && autoQueue.cancel(attemptId.slice(6))) return;
    await api.cancel(attemptId);
    const entry = [...store.state.tagStates.values()]
      .find(value => value.attempts?.some(attempt => attempt.attemptId === attemptId));
    const tagId = entry?.tagId;
    if (tagId) {
      await refreshTag(tagId);
    }
  },
  openGallery: () => panel.show('gallery'),
  openSettings: () => panel.show('settings'),
  remove: async tag => removeTag(tag),
};
const renderer = createMessageRenderer({ compat, api, store, actions });
const events = createMessageEvents({ compat, api, store, renderer, autoQueue });

/* 一键删除：卡片 + 消息里的 <draw> 注入词 + 标签元数据一起清掉，落盘后不留痕迹。 */
async function removeTag(tag) {
  if (generationRunner.hasActive(tag.tagId)) return false;
  const chat = compat.chat();
  const messageId = chat.findIndex(message => {
    const metadata = message?.extra?.stImageAtelier;
    if (!metadata) return false;
    if (tag.messageUuid && metadata.messageUuid === tag.messageUuid) return true;
    return (metadata.tags || []).some(item => item?.tagId === tag.tagId);
  });
  if (messageId < 0) {
    renderer.removeCard(tag.tagId);
    store.removeTag(tag.tagId);
    return false;
  }
  const { changed } = removeDrawTagFromMessage(chat[messageId], tag.tagId);
  renderer.removeCard(tag.tagId);
  store.removeTag(tag.tagId);
  if (!changed) return false;
  try {
    await compat.save();
  } catch (error) {
    console.error('[画笺] 删除生图标签后无法保存聊天', error);
  }
  await events.processMessage(messageId, { live: false });
  return true;
}

function installToolButton() {
  installToolMenuEntry({
    root: document,
    onOpen: () => panel.show(),
  });
}

function initialize() {
  panel = createToolPanel({ api, store, notify: (level, message, title) => compat.notify(level, message, title) });
  promptOverrideDialog = createPromptOverrideDialog();
  installToolButton();
  events.bind();
  void events.hydrate();
  void runGalleryCleanup();
  setInterval(() => void runGalleryCleanup(), GALLERY_CLEANUP_INTERVAL_MS);
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initialize, { once: true });
} else {
  initialize();
}
