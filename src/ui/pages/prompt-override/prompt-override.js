function promptLimit(provider) {
  return provider === 'novelai' ? 20_000 : 32_000;
}

export function validatePromptOverride(prompt, negativePrompt = '', provider = 'openai') {
  const normalizedPrompt = String(prompt || '').trim();
  const normalizedNegative = String(negativePrompt || '').trim();
  if (!normalizedPrompt) throw new Error('本次提示词不能为空');
  const limit = promptLimit(provider);
  if (normalizedPrompt.length > limit) throw new Error(`本次提示词不能超过 ${limit} 个字符`);
  if (normalizedNegative.length > 20_000) throw new Error('本次负面提示词不能超过 20000 个字符');
  return { prompt: normalizedPrompt, negativePrompt: normalizedNegative };
}

function action(label, className = '') {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = `stia-button ${className}`.trim();
  button.textContent = label;
  return button;
}

function field(labelText, control) {
  const label = document.createElement('label');
  label.className = 'stia-field';
  const text = document.createElement('span');
  text.textContent = labelText;
  label.append(text, control);
  return label;
}

export function createPromptOverrideDialog() {
  const overlay = document.createElement('div');
  overlay.className = 'stia-prompt-override';
  overlay.hidden = true;
  if (overlay.showPopover) overlay.setAttribute('popover', 'manual');
  const panel = document.createElement('section');
  panel.className = 'stia-prompt-override__panel';
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-modal', 'true');
  panel.setAttribute('aria-label', '临时调整提示词后重绘');
  const heading = document.createElement('h3');
  heading.textContent = '调整后重绘';
  const hint = document.createElement('p');
  hint.className = 'stia-muted';
  hint.textContent = '本次修改只用于下一次生成，不会改写聊天正文或原生图标签。';
  const prompt = document.createElement('textarea');
  prompt.rows = 9;
  prompt.maxLength = promptLimit('openai');
  const negative = document.createElement('textarea');
  negative.rows = 5;
  negative.maxLength = 20_000;
  const negativeField = field('本次负面提示词', negative);
  const error = document.createElement('p');
  error.className = 'stia-status stia-error';
  error.setAttribute('role', 'alert');
  error.hidden = true;
  const buttons = document.createElement('div');
  buttons.className = 'stia-actions stia-actions--fill';
  const cancel = action('取消');
  const submit = action('用此提示词生成', 'stia-button--primary');
  buttons.append(cancel, submit);
  const header = document.createElement('div');
  header.className = 'stia-prompt-override__header';
  const close = action('×');
  close.setAttribute('aria-label', '关闭');
  header.append(heading, close);
  const content = document.createElement('div');
  content.className = 'stia-prompt-override__content';
  content.append(hint, field('本次提示词', prompt), negativeField, error);
  panel.append(header, content, buttons);
  overlay.append(panel);
  document.body.append(overlay);

  let resolvePending = null;
  let currentProvider = 'openai';

  // Mobile keyboards can both shrink and pan the visible viewport.
  const viewport = window.visualViewport;
  function fit() {
    if (overlay.hidden) return;
    Object.assign(overlay.style, {
      top: (viewport?.offsetTop || 0) + 'px',
      left: (viewport?.offsetLeft || 0) + 'px',
      width: (viewport?.width || window.innerWidth) + 'px',
      height: (viewport?.height || window.innerHeight) + 'px',
    });
  }

  function finish(value) {
    if (!resolvePending) return;
    const resolve = resolvePending;
    resolvePending = null;
    viewport?.removeEventListener('resize', fit);
    viewport?.removeEventListener('scroll', fit);
    window.removeEventListener('resize', fit);
    overlay.hidePopover?.();
    overlay.hidden = true;
    document.body.classList.remove('stia-modal-open');
    resolve(value);
  }

  close.addEventListener('click', () => finish(null));
  cancel.addEventListener('click', () => finish(null));
  overlay.addEventListener('click', event => {
    if (event.target === overlay) finish(null);
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !overlay.hidden) finish(null);
  });
  submit.addEventListener('click', () => {
    try {
      const value = validatePromptOverride(prompt.value, negative.value, currentProvider);
      error.hidden = true;
      finish(value);
    } catch (validationError) {
      error.textContent = validationError.message;
      error.hidden = false;
      content.scrollTop = content.scrollHeight;
    }
  });

  function open({ prompt: initialPrompt, negativePrompt = '', provider = 'openai' }) {
    if (resolvePending) finish(null);
    currentProvider = provider;
    prompt.maxLength = promptLimit(provider);
    prompt.value = String(initialPrompt || '');
    negative.value = String(negativePrompt || '');
    negativeField.hidden = provider !== 'novelai';
    error.hidden = true;
    overlay.hidden = false;
    document.body.classList.add('stia-modal-open');
    overlay.showPopover?.();
    viewport?.addEventListener('resize', fit);
    viewport?.addEventListener('scroll', fit);
    window.addEventListener('resize', fit);
    fit();
    content.scrollTop = 0;
    const target = window.matchMedia?.('(pointer: coarse)')?.matches ? close : prompt;
    target.focus({ preventScroll: true });
    return new Promise(resolve => { resolvePending = resolve; });
  }

  return { open, close: () => finish(null), root: overlay };
}
