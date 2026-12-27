import { makeImageSaveable, openImageViewer } from '../media/image-viewer.js';
import { imageMetadata, imageDuration, imageTimingBreakdown } from '../media/image-metadata.js';

import { ACTIVE_STATUSES } from '../state/generation-state.js';
import { iconMarkup } from './icons.js';

const STATUS_TEXT = {
  queued: '排队中',
  generating: '正在生成…',
  downloading: '正在下载图片…',
  saving: '正在保存到酒馆…',
  interrupted: '生成被中断',
  cancelled: '已取消',
};

function button(label, className, handler, symbol = '') {
  const element = document.createElement('button');
  element.type = 'button';
  element.className = `stia-button ${className || ''}`.trim();
  if (symbol) {
    const icon = document.createElement('span');
    icon.className = 'stia-button__icon';
    icon.setAttribute('aria-hidden', 'true');
    const drawn = iconMarkup(symbol);
    if (drawn) icon.innerHTML = drawn;
    else icon.textContent = symbol;
    element.append(icon);
  }
  const text = document.createElement('span');
  text.textContent = label;
  element.append(text);
  element.addEventListener('click', handler);
  return element;
}

async function copyPrompt(prompt) {
  try {
    if (globalThis.navigator?.clipboard?.writeText) {
      await globalThis.navigator.clipboard.writeText(prompt);
      return true;
    }
  } catch {
    // The browser can deny Clipboard API access even when it is available.
  }
  // Support local-network HTTP sessions, where navigator.clipboard may be absent.
  if (typeof document.execCommand !== 'function') return false;
  const focused = document.activeElement;
  const field = document.createElement('textarea');
  field.value = prompt;
  field.readOnly = true;
  field.style.cssText = 'position:fixed;top:0;left:0;opacity:0;pointer-events:none';
  document.body.append(field);
  try {
    field.select();
    field.setSelectionRange(0, field.value.length);
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    field.remove();
    focused?.focus({ preventScroll: true });
  }
}

function promptDetails(prompt) {
  const details = document.createElement('details');
  details.className = 'stia-prompt';
  const summary = document.createElement('summary');
  summary.textContent = '◉  查看提示词';
  const text = document.createElement('pre');
  text.textContent = prompt;
  const tools = document.createElement('div');
  tools.className = 'stia-prompt__tools';
  const status = document.createElement('span');
  status.className = 'stia-muted';
  status.setAttribute('role', 'status');
  const copy = button('一键复制', 'stia-button--ghost', async () => {
    status.textContent = '';
    status.textContent = await copyPrompt(text.textContent) ? '已复制' : '复制失败，请长按或选中文字复制';
  });
  tools.append(status, copy);
  details.append(summary, tools, text);
  return details;
}

function displaySize(value) {
  return String(value || '').replace(/(\d)x(\d)/gi, '$1×$2');
}

function statusHeading(symbol, title, subtitle, tone = '') {
  const heading = document.createElement('div');
  heading.className = `stia-card__status ${tone}`.trim();
  const icon = document.createElement('span');
  icon.className = 'stia-card__status-icon';
  icon.textContent = symbol;
  const copy = document.createElement('span');
  const strong = document.createElement('strong');
  strong.textContent = title;
  copy.append(strong);
  if (subtitle) {
    const small = document.createElement('small');
    small.textContent = subtitle;
    copy.append(small);
  }
  heading.append(icon, copy);
  return heading;
}

export function createCard({
  tag,
  api,
  getState,
  getSettings = () => ({}),
  onGenerate,
  onRecover,
  canRecover = () => false,
  canResumeLatent = () => false,
  onImportOriginal,
  canImportOriginal = () => false,
  onAdjustRegenerate,
  onOpenGallery,
  onOpenSettings,
  onCancel,
  onRemove,
}) {
  const root = document.createElement('section');
  root.className = 'stia-card';
  root.dataset.tagId = tag.tagId;
  root.setAttribute('aria-label', '画笺生图卡片');
  let renderedSignature;
  let renderedBody;
  let mediaCache;
  let currentView;
  let resumeObserver;
  let resumedArtwork;

  function fetchExisting(attempt) {
    resumeObserver?.disconnect();
    resumedArtwork = attempt.latentArtworkId;
    return onGenerate(tag, 'manual', {
      requireIdle: true, provider: 'openai', presetId: attempt.presetId,
      prompt: attempt.promptSnapshot ?? tag.prompt, recoveryTaskId: 'art:' + attempt.latentArtworkId,
    });
  }

  // Only resume a visible legacy failure, once. Never scan or download a whole chat.
  function resumeWhenVisible(attempt) {
    if (typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(entries => {
      if (observer !== resumeObserver || resumedArtwork === attempt.latentArtworkId
        || !entries.some(entry => entry.isIntersecting)) return;
      observer.disconnect();
      if (root.isConnected && currentView?.attempt?.attemptId === attempt.attemptId && canResumeLatent(attempt)) {
        void fetchExisting(attempt);
      }
    });
    resumeObserver = observer;
    observer.observe(root);
  }
  // Local browsing state: viewing history must not change the saved latest image.
  let selectedResultId;

  function changeImage(offset) {
    const { available, imageIndex, newest } = currentView;
    const target = available[imageIndex + offset];
    if (!target) return;
    const restoreFocus = document.activeElement?.classList?.contains('stia-card__page-button')
      && root.contains?.(document.activeElement);
    selectedResultId = target.resultId === newest.resultId ? undefined : target.resultId;
    render();
    if (restoreFocus) {
      const control = root.querySelector(offset < 0 ? '.stia-card__page-previous' : '.stia-card__page-next');
      const focusTarget = control?.disabled ? root.querySelector('.stia-card__page-count') : control;
      focusTarget?.focus({ preventScroll: true });
    }
  }

  function pagination(available, imageIndex) {
    if (available.length < 2) return null;
    const controls = document.createElement('nav');
    controls.className = 'stia-card__pagination';
    controls.setAttribute('aria-label', '图片历史翻页');
    const previous = button('上一张', 'stia-card__page-button stia-card__page-previous', () => changeImage(-1), '‹');
    previous.disabled = imageIndex === 0;
    const count = document.createElement('span');
    count.className = 'stia-card__page-count';
    count.tabIndex = -1;
    count.setAttribute('aria-live', 'polite');
    count.textContent = `${imageIndex + 1} / ${available.length}`;
    count.setAttribute('aria-label', `第 ${imageIndex + 1} 张，共 ${available.length} 张`);
    const next = button('下一张', 'stia-card__page-button stia-card__page-next', () => changeImage(1), '›');
    next.disabled = imageIndex === available.length - 1;
    controls.append(previous, count, next);
    return controls;
  }

  // 图片只绑定一次事件；复用后读取最新快照，避免回调仍指向旧提示词或旧结果。
  function openOriginal() {
    const { latest, actualPrompt, metadata, imageSrc } = currentView;
    return openImageViewer({
      src: imageSrc,
      alt: actualPrompt.slice(0, 120),
      filename: latest.resultId,
      prompt: actualPrompt,
      meta: [metadata.presetName, `画质 ${metadata.quality}`, metadata.model, metadata.size].filter(Boolean).join(' · '),
    });
  }

  function adjustRegenerate() {
    const { latest, attempt, actualPrompt, actualNegativePrompt } = currentView;
    return onAdjustRegenerate(tag, {
      prompt: actualPrompt,
      negativePrompt: actualNegativePrompt,
      provider: latest?.provider || attempt?.provider || 'openai',
      ...(latest ? { result: latest } : {}),
      attempt,
    });
  }

  /* 一键删除：卡片、消息里的 <draw> 注入词、标签元数据一起清掉，不留痕迹。
     只在失败和待生成两种状态提供；已出图的走画廊删除，生成中的先取消。 */
  function removeButton() {
    return button('删除', 'stia-button--ghost stia-card__remove', () => onRemove(tag), '🗑');
  }

  // 找回 reads a finished gateway task again; 导入 stores a file the user downloaded. Neither generates.
  function recoveryButtons({ recover, importOriginal }) {
    const buttons = [];
    if (recover) buttons.push(button(recover === 'latent' ? '找回 Latent 图片' : '找回流港图片', 'stia-button--ghost', () => onRecover(tag), '⇩'));
    if (importOriginal) buttons.push(button('导入原图', 'stia-button--ghost', () => onImportOriginal(tag), '↑'));
    return buttons;
  }

  // Rarely used actions sit behind one "更多" button so the card keeps two or three obvious choices.
  // A single extra action is shown directly: a menu holding one item only costs a tap.
  function moreActions(items) {
    const extras = items.filter(Boolean);
    if (extras.length < 2) return extras;
    const menu = document.createElement('div');
    menu.className = 'stia-card__more';
    const list = document.createElement('div');
    list.className = 'stia-card__more-list';
    list.hidden = true;
    list.append(...extras);
    const toggle = button('更多', 'stia-button--quiet stia-card__more-toggle', () => {
      list.hidden = !list.hidden;
      toggle.setAttribute('aria-expanded', String(!list.hidden));
    }, '⋯');
    toggle.setAttribute('aria-expanded', 'false');
    menu.append(toggle, list);
    return [menu];
  }

  function pendingControls(attempts, { showRoll = true, recovery = {} } = {}) {
    const pending = document.createElement('div');
    pending.className = 'stia-card__pending';
    const hint = document.createElement('small');
    hint.className = 'stia-muted';
    hint.textContent = `仍有 ${attempts.length} 个任务在生成；并行重 roll 不会停止旧请求，返回的图片都会保存`;
    pending.append(hint);
    const actions = document.createElement('div');
    actions.className = 'stia-actions stia-actions--fill';
    if (showRoll) actions.append(button('并行重 roll', 'stia-card__act-main', () => onGenerate(tag, 'manual'), '↻'));
    actions.append(...moreActions([
      onOpenSettings && button('换 Key / 预设', 'stia-button--ghost', onOpenSettings, '⚙'),
      ...recoveryButtons(recovery),
    ]));
    pending.append(actions);
    for (const attempt of attempts) {
      const row = document.createElement('div');
      row.className = 'stia-card__task';
      const copy = document.createElement('span');
      copy.className = 'stia-card__task-copy';
      const name = document.createElement('strong');
      name.textContent = `${attempt.backupForAttemptId ? '备用 · ' : ''}${attempt.presetNameSnapshot || attempt.model || '生成任务'} · ${String(attempt.attemptId || '').slice(-6)}`;
      const status = document.createElement('small');
      status.textContent = attempt.statusMessage || STATUS_TEXT[attempt.status] || '处理中';
      copy.append(name, status);
      const cancelLabel = attempts.length === 1 ? (attempt.status === 'queued' ? '取消排队' : '取消') : '取消此任务';
      row.append(copy, button(cancelLabel, 'stia-button--ghost', () => onCancel(attempt.attemptId), '×'));
      pending.append(row);
    }
    return pending;
  }

  function render() {
    const state = getState(tag.tagId) || {};
    const attempts = state.attempts || [];
    const activeAttempts = attempts.filter(item => ACTIVE_STATUSES.has(item.status));
    const activeAttempt = activeAttempts[0];
    const resultOrder = new Map((state.tag?.resultIds || []).map((id, index) => [id, index]));
    const available = (state.results || []).filter(result => result.status === 'available')
      .sort((left, right) => (resultOrder.get(left.resultId) ?? resultOrder.size) - (resultOrder.get(right.resultId) ?? resultOrder.size));
    const newest = available.find(result => result.resultId === state.tag?.latestResultId)
      || available.at(-1);
    if (selectedResultId && !available.some(result => result.resultId === selectedResultId)) {
      selectedResultId = undefined;
    }
    const latest = available.find(result => result.resultId === selectedResultId) || newest;
    const imageIndex = available.indexOf(latest);
    const resultAttempt = attempts.find(item => item.attemptId === latest?.attemptId);
    const newestAttempt = attempts.find(item => item.attemptId === newest?.attemptId);
    const hasParallelWork = activeAttempts.length > 1
      || activeAttempts.some(item => item.parallel)
      || (newestAttempt?.parallel && activeAttempts.some(item => item.createdAt <= newestAttempt.createdAt));
    const attempt = latest && (!activeAttempts.length || hasParallelWork)
      ? (resultAttempt || (!latest.attemptId ? attempts.find(item => item.status === 'succeeded') : undefined))
      : (activeAttempt || attempts[0]);
    const actualPrompt = latest?.prompt
      || latest?.promptSnapshot
      || attempt?.promptSnapshot
      || attempt?.resolvedPrompt
      || tag.prompt;
    const actualNegativePrompt = latest?.negativePrompt
      || latest?.negativePromptSnapshot
      || attempt?.negativePromptSnapshot
      || '';
    const recoveringNow = activeAttempts.some(item => item.recoveryTaskId || item.importedImage);
    const recovery = {
      recover: typeof onRecover === 'function' && !recoveringNow && canRecover(),
      importOriginal: typeof onImportOriginal === 'function' && canImportOriginal() && !recoveringNow,
    };
    const canAdjust = getSettings()?.enablePromptOverrideRegenerate === true
      && typeof onAdjustRegenerate === 'function';
    const metadataAttempt = latest
      ? (resultAttempt || (!latest.attemptId ? attempts.find(item => item.status === 'succeeded') : undefined))
      : attempt;
    const metadata = imageMetadata(latest, metadataAttempt);
    const duration = imageDuration(latest, metadataAttempt);
    const breakdown = imageTimingBreakdown(latest);
    // Spell the stages out on the card only when fetching the finished image was the slow part.
    const slowTransfer = breakdown
      && (latest.transferTiming.receiveMs + (latest.transferTiming.saveMs || 0)) >= 20_000;
    const size = latest && (!activeAttempts.length || hasParallelWork)
      ? metadata.size : displaySize(attempt?.parameters?.size || '');
    const ratioLabel = {
      square: '方形',
      portrait: '竖图',
      landscape: '横图',
    }[tag.ratio] || '';
    const active = activeAttempts.length > 0;
    const mode = active && !(latest && hasParallelWork) ? 'active' : latest ? 'succeeded'
      : attempt && ['failed', 'interrupted', 'cancelled'].includes(attempt.status) ? 'failed' : 'idle';
    const fetchOnly = mode === 'failed' && attempt.status !== 'cancelled'
      && /^[a-z0-9_-]{1,160}$/i.test(attempt.latentArtworkId || '');
    const resumeLegacy = fetchOnly && attempt.status === 'failed' && !state.historyUnavailable
      && !state.tag?.resultIds?.length && !state.tag?.latestResultId
      && attempt.errorMessage?.includes('下载原图：未收到完整响应')
      && resumedArtwork !== attempt.latentArtworkId && canResumeLatent(attempt);
    const imageSrc = mode === 'succeeded' ? api.fileUrl(latest.resultId) : '';
    currentView = { latest, attempt, actualPrompt, actualNegativePrompt, size, imageSrc, metadata, available, imageIndex, newest };
    // 只比较实际画面需要的数据，不受其他卡片、更新时间、收藏或无关设置影响。
    const signature = JSON.stringify(mode === 'active'
      ? [mode, attempt.attemptId, attempt.status, attempt.requestMode, attempt.statusMessage,
        attempt.model, size, Boolean(latest)]
      : mode === 'succeeded'
        ? [mode, latest.resultId, imageSrc, actualPrompt, size, available.map(item => item.resultId), imageIndex, canAdjust, metadata, duration, breakdown]
        : [mode, attempt?.status, attempt?.model, attempt?.errorMessage, Boolean(attempt),
          size, ratioLabel, actualPrompt, canAdjust, Boolean(state.tag?.resultIds?.length),
          attempt?.latentArtworkId, attempt?.presetId, resumeLegacy])
      + JSON.stringify([recovery.recover, recovery.importOriginal])
      + JSON.stringify(activeAttempts.map(item => [item.attemptId, item.status, item.statusMessage, item.model, item.presetNameSnapshot, item.parameters?.size]));
    if (signature === renderedSignature) return;
    resumeObserver?.disconnect();
    resumeObserver = null;
    if (resumeLegacy) resumeWhenVisible(attempt);
    const promptOpen = root.querySelector?.('.stia-prompt')?.open || false;
    const details = () => {
      const element = promptDetails(actualPrompt);
      element.open = promptOpen;
      return element;
    };
    if (mode !== 'succeeded') root.replaceChildren();
    // 真正删除图片后释放缓存；重新生成期间保留，以便取消或失败后恢复原图。
    if (!latest) mediaCache = null;
    root.className = 'stia-card';

    if (mode === 'active') {
      const body = document.createElement('div');
      body.className = 'stia-card__body';
      const isAutoQueue = activeAttempt.status === 'queued' && activeAttempt.requestMode === 'auto';
      const isRegenerating = Boolean(latest) && !isAutoQueue;
      root.classList.add(isAutoQueue ? 'stia-card--queued' : 'stia-card--generating');
      body.append(statusHeading(
        isAutoQueue ? '◷' : '◌',
        isAutoQueue
          ? '自动排队中'
          : (activeAttempt.importedImage ? '正在导入原图…'
            : activeAttempt.recoveryTaskId ? '正在找回图片…'
            : isRegenerating ? '正在重新生成…' : (STATUS_TEXT[activeAttempt.status] || '处理中')),
        isAutoQueue
          ? '等待当前生成任务完成'
          : (activeAttempts.length > 1 ? `${activeAttempts.length} 个生成任务并行，旧请求继续接图` : (activeAttempt.statusMessage || `${activeAttempt.model || '当前模型'} · ${size || '默认尺寸'}`)),
        isAutoQueue ? 'is-warning' : 'is-accent',
      ));
      if (!isAutoQueue) {
        const shimmer = document.createElement('div');
        shimmer.className = 'stia-card__shimmer';
        body.append(shimmer);
      }
      body.append(pendingControls(activeAttempts, { recovery }));
      root.append(body);
      renderedBody = body;
      renderedSignature = signature;
      return;
    }

    if (latest) {
      root.classList.add('stia-card--succeeded');
      if (mediaCache?.resultId !== latest.resultId || mediaCache?.src !== imageSrc) {
        const media = document.createElement('div');
        media.className = 'stia-card__media';
        const image = document.createElement('img');
        image.className = 'stia-card__image';
        image.src = imageSrc;
        image.loading = 'lazy';
        makeImageSaveable(image, openOriginal);
        media.append(image);
        mediaCache = { resultId: latest.resultId, src: imageSrc, media, image };
      }
      const { media, image } = mediaCache;
      const alt = actualPrompt.slice(0, 120);
      if (image.alt !== alt) image.alt = alt;
      const body = document.createElement('div');
      body.className = 'stia-card__body';
      const completion = document.createElement('div');
      completion.className = 'stia-card__completion';
      const done = document.createElement('span');
      done.className = 'stia-success';
      done.textContent = latest.latentPreview ? '✓ 已完成 · 预览图' : '✓ 已完成';
      const doneInfo = document.createElement('span');
      doneInfo.className = 'stia-card__done';
      doneInfo.append(done);
      if (duration) {
        const elapsed = document.createElement('span');
        elapsed.className = 'stia-card__duration stia-muted';
        elapsed.textContent = `· 用时 ${duration}${slowTransfer ? ` · ${breakdown}` : ''}`;
        elapsed.title = '从本次任务开始到图片保存完成，包含上游等待、重试和下载时间'
          + (breakdown ? `。本次：${breakdown}` : '');
        doneInfo.append(elapsed);
      } else if (breakdown && latest.recoveredFromTask) {
        // A recovered picture doubles as a read-only speed test of the line to the gateway.
        const elapsed = document.createElement('span');
        elapsed.className = 'stia-card__duration stia-muted';
        elapsed.textContent = `· 找回：${breakdown}`;
        doneInfo.append(elapsed);
      }
      const history = document.createElement('span');
      history.className = 'stia-muted';
      history.textContent = `历史 ${available.length} 张`;
      const historyInfo = document.createElement('span');
      historyInfo.className = 'stia-card__history';
      historyInfo.append(history);
      if (metadata.size) {
        const dimensions = document.createElement('span');
        dimensions.className = 'stia-card__size';
        dimensions.textContent = metadata.size;
        dimensions.title = `尺寸：${metadata.size}`;
        historyInfo.append(dimensions);
      }
      // The pager shares the status line, so nothing is drawn over the picture.
      const pages = pagination(available, imageIndex);
      completion.append(doneInfo);
      if (pages) completion.append(pages);
      const info = document.createElement('div');
      info.className = 'stia-card__metadata';
      info.append(historyInfo);
      for (const [kind, label, value] of [
        ['preset', '预设', metadata.presetName],
        ['quality', '画质', metadata.quality],
        ['model', '模型', metadata.model],
      ]) {
        const item = document.createElement('span');
        item.className = `stia-card__meta stia-card__meta--${kind}`;
        item.title = `${label}：${value}`;
        const key = document.createElement('small');
        key.textContent = label;
        const text = document.createElement('span');
        text.textContent = value;
        item.append(key, text);
        info.append(item);
      }
      const actions = document.createElement('div');
      actions.className = 'stia-actions stia-actions--fill';
      actions.append(
        button(active ? '并行重 roll' : '重新生成', 'stia-button--primary stia-card__act-main', () => onGenerate(tag, 'manual', { requireIdle: !active }), '↻'),
        button('查看 / 保存', 'stia-button--quiet', openOriginal, '⌕'),
        button('画廊', 'stia-button--quiet', () => onOpenGallery(tag.tagId), '▦'),
      );
      if (canAdjust) {
        actions.append(button('调整后重绘', 'stia-card__act-adjust', adjustRegenerate, '✎'));
      }
      if (!active) actions.append(...moreActions(recoveryButtons(recovery)));
      body.append(completion, info, actions, details());
      if (active) body.append(pendingControls(activeAttempts, { showRoll: false, recovery }));
      if (media.parentNode === root) {
        // 同一张图仍在原位置：仅替换文字与按钮，图片不摘下、不重写 src。
        renderedBody.replaceWith(body);
      } else {
        root.replaceChildren(media, body);
      }
      renderedBody = body;
      renderedSignature = signature;
      return;
    }

    const body = document.createElement('div');
    body.className = 'stia-card__body';
    if (attempt && ['failed', 'interrupted', 'cancelled'].includes(attempt.status)) {
      root.classList.add('stia-card--failed');
      body.append(statusHeading(
        '×',
        fetchOnly ? '已出图，取图未完成' : attempt.status === 'failed' ? '生成失败' : STATUS_TEXT[attempt.status],
        fetchOnly && attempt.errorMessage?.includes('从私人作品库下载后导入')
          ? '重新取图只读取这张作品，不会再次生图。' : attempt.errorMessage || '请稍后重试',
        'is-danger',
      ));
      const actions = document.createElement('div');
      actions.className = 'stia-actions stia-actions--fill';
      actions.append(button(fetchOnly ? '重新取图' : '重试', 'stia-button--primary stia-card__act-main', () => {
        if (fetchOnly) return fetchExisting(attempt);
        onGenerate(tag, 'manual', { requireIdle: true });
      }, '↻'));
      if (canAdjust) actions.append(button('调整后重绘', 'stia-card__act-adjust', adjustRegenerate, '✎'));
      actions.append(...moreActions([
        fetchOnly && button('重新生成', 'stia-button--ghost', () => onGenerate(tag, 'manual', { requireIdle: true }), '↻'),
        onOpenSettings && button('换 Key / 预设', 'stia-button--ghost', onOpenSettings, '⚙'),
        ...recoveryButtons(recovery),
        onRemove && removeButton(),
      ]));
      body.append(actions, details());
      root.append(body);
      renderedBody = body;
      renderedSignature = signature;
      return;
    }

    root.classList.add('stia-card--idle');
    body.append(statusHeading(
      '▧',
      '等待生成',
      `${attempt?.model || '使用当前预设模型'} · ${size || ratioLabel || '默认尺寸'}`,
      'is-accent',
    ));
    if (state.tag?.resultIds?.length) {
      const deleted = document.createElement('p');
      deleted.className = 'stia-muted';
      deleted.textContent = '上一张图片已删除，可以重新生成。';
      body.append(deleted);
    }
    const actions = document.createElement('div');
    actions.className = 'stia-actions stia-actions--fill';
    actions.append(button(attempt ? '重新生成' : '生成图片', 'stia-button--primary stia-card__act-main', () => {
      onGenerate(tag, 'manual', { requireIdle: true });
    }, '▧'));
    if (canAdjust && attempt) actions.append(button('调整后重绘', 'stia-card__act-adjust', adjustRegenerate, '✎'));
    actions.append(...moreActions([...recoveryButtons(recovery), onRemove && removeButton()]));
    body.append(details(), actions);
    root.append(body);
    renderedBody = body;
    renderedSignature = signature;
  }

  return { root, render, disconnect: () => resumeObserver?.disconnect(), updateTag(nextTag) { tag = nextTag; } };
}
