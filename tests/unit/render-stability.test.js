import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { createMessageRenderer } from '../../src/ui/renderer/message-renderer.js';
import { createStore } from '../../src/ui/state/store.js';
import { imageDuration } from '../../src/ui/media/image-metadata.js';
import { mergeResolvedTagState } from '../../src/ui/state/generation-state.js';

test('历史查询晚返回时仍显示生成动画；普通生成携带防重复标记', t => {
  const { container, state, store, generated } = setup(t);
  state.results = [];
  state.tag.latestResultId = null;
  state.attempts = [];
  store.setTag('tag-1', state);
  [...container.querySelectorAll('button')].find(button => button.textContent.includes('生成图片')).click();
  assert.equal(generated[0][2].requireIdle, true);
  const current = { ...state, attempts: [{ attemptId: 'auto:tag-1', status: 'generating', requestMode: 'auto' }] };
  store.setTag('tag-1', current);
  store.setTag('tag-1', mergeResolvedTagState(current, { ...state, attempts: [] }, state));
  assert.ok(container.querySelector('.stia-card__shimmer'));
  assert.match(container.textContent, /正在生成/);
  assert.equal([...container.querySelectorAll('button')].some(button => button.textContent.includes('生成图片')), false);
  [...container.querySelectorAll('button')].find(button => button.textContent.includes('并行重 roll')).click();
  assert.notEqual(generated[1][2]?.requireIdle, true);
});

test('自动队列中的下一张卡片可见排队状态并可取消', t => {
  const { container, state, store } = setup(t);
  state.results = [];
  state.tag.latestResultId = null;
  state.attempts = [{ attemptId: 'queue:tag-1', requestMode: 'auto', status: 'queued' }];
  store.setTag('tag-1', state);
  assert.match(container.textContent, /自动排队中/);
  assert.match(container.textContent, /取消排队/);
});

test('图片用时格式化秒、分和小时，旧图仅按对应任务补算，缺失或无效记录不显示', () => {
  for (const [milliseconds, expected] of [[0, '1秒'], [999, '1秒'], [59000, '59秒'],
    [60000, '1分'], [83000, '1分23秒'], [1000000, '16分40秒'], [3661000, '1小时1分1秒']]) {
    assert.equal(imageDuration({ generationDurationMs: milliseconds }), expected);
  }
  const attempt = { attemptId: 'a', createdAt: '2026-10-05T00:00:00Z', completedAt: '2026-10-05T00:01:23Z' };
  assert.equal(imageDuration({ attemptId: 'a' }, attempt), '1分23秒');
  assert.equal(imageDuration({ attemptId: 'other' }, attempt), '');
  assert.equal(imageDuration({}, attempt), '');
  assert.equal(imageDuration({ generationDurationMs: null }), '');
  assert.equal(imageDuration({ generationDurationMs: -1 }), '');
  assert.equal(imageDuration({ generationDurationMs: NaN }), '');
  assert.equal(imageDuration({ attemptId: 'a' }, { ...attempt, completedAt: 'invalid' }), '');
  assert.equal(imageDuration({ attemptId: 'a' }, { ...attempt, completedAt: '2026-10-04T00:00:00Z' }), '');
});

test('已完成后显示当前图片用时，翻页和任务记录清理后仍准确，补齐时间不摘下图片', t => {
  const { container, state, store } = setup(t);
  addHistory(state, store);
  state.results[0].generationDurationMs = 83000;
  state.results[1].generationDurationMs = 1000000;
  state.results[2].generationDurationMs = 45000;
  store.setTag('tag-1', state);
  const card = container.querySelector('.stia-card');
  assert.equal(card.querySelector('.stia-card__done').textContent, '✓ 已完成· 用时 45秒');
  assert.equal(card.querySelector('.stia-card__done').firstChild.className, 'stia-success');
  previousPage(card);
  assert.equal(card.querySelector('.stia-card__duration').textContent, '· 用时 16分40秒');
  state.attempts = [];
  store.setTag('tag-1', state);
  assert.equal(card.querySelector('.stia-card__duration').textContent, '· 用时 16分40秒');
  previousPage(card);
  assert.equal(card.querySelector('.stia-card__duration').textContent, '· 用时 1分23秒');
  delete state.results[0].generationDurationMs;
  store.setTag('tag-1', state);
  assert.equal(card.querySelector('.stia-card__duration'), null);
  const image = card.querySelector('img');
  state.results[0].generationDurationMs = 61000;
  store.setTag('tag-1', state);
  assert.equal(card.querySelector('.stia-card__duration').textContent, '· 用时 1分1秒');
  assert.equal(card.querySelector('img'), image);
});

for (const first of ['old', 'new']) {
  test(`并行请求 ${first} 先回图时立即显示，另一条仍可取消和重 roll`, t => {
    const { container, state, store, generated } = setup(t);
    const older = { attemptId: 'old', status: 'generating', createdAt: '2026-10-02T00:00:00Z', model: 'old-model', parameters: { size: '768x1152' } };
    const newer = { attemptId: 'new', status: 'generating', parallel: true, createdAt: '2026-10-02T00:00:01Z', model: 'new-model', parameters: { size: '1024x1024' } };
    state.attempts = [newer, older];
    state.results = [];
    state.tag.latestResultId = null;
    store.setTag('tag-1', state);
    const card = container.querySelector('.stia-card');
    assert.match(card.textContent, /2 个生成任务并行/);
    assert.equal(card.querySelectorAll('.stia-card__task').length, 2);
    const winner = first === 'old' ? older : newer;
    const loser = first === 'old' ? newer : older;
    winner.status = 'succeeded';
    state.tag.latestResultId = `result-${first}`;
    state.results.push({ resultId: `result-${first}`, attemptId: winner.attemptId, status: 'available', prompt: 'winner' });
    store.setTag('tag-1', state);
    const image = card.querySelector('img');
    assert.equal(image.getAttribute('src'), `/images/result-${first}.png`);
    assert.match(card.textContent, /仍有 1 个任务在生成/);
    assert.equal(card.querySelectorAll('.stia-card__task').length, 1);
    [...card.querySelectorAll('button')].find(item => item.textContent.includes('并行重 roll')).click();
    assert.equal(generated.length, 1);
    loser.statusMessage = '迟到图片仍在等待';
    store.setTag('tag-1', state);
    assert.equal(card.querySelector('img'), image, '其他并行任务更新不应摘下已返回的图片');
    loser.status = 'succeeded';
    state.tag.latestResultId = `result-${loser.attemptId}`;
    state.results.push({ resultId: state.tag.latestResultId, attemptId: loser.attemptId, status: 'available', prompt: 'late image' });
    store.setTag('tag-1', state);
    assert.equal(card.querySelector('img').getAttribute('src'), `/images/result-${loser.attemptId}.png`);
    assert.match(card.textContent, /历史 2 张/);
    assert.equal(card.querySelector('.stia-card__pending'), null);
    assert.equal(card.querySelector('.stia-card__size').textContent, loser.parameters.size.replace('x', '×'));
  });
}

function setup(t, html = '<p>正文之前</p><draw>cat by a window</draw><p>正文之后</p>', extraActions = {}) {
  const dom = new JSDOM('<!DOCTYPE html><div class="mes"><div class="mes_text"></div></div>', {
    url: 'http://localhost',
  });
  const globals = ['window', 'document', 'Node', 'NodeFilter', 'CSS', 'HTMLElement', 'Element', 'Range'];
  const previous = new Map(globals.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const key of globals) globalThis[key] = key === 'window' ? dom.window : dom.window[key];
  globalThis.CSS = { escape: value => String(value).replace(/[^\w-]/g, ch => `\\${ch}`) };
  t.after(() => {
    dom.window.close();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  });
  const tag = { tagId: 'tag-1', prompt: 'cat by a window', ratio: 'portrait', ordinal: 0, count: 1 };
  const store = createStore();
  const state = {
    tag: { latestResultId: 'result-1' },
    attempts: [{ attemptId: 'attempt-1', status: 'succeeded', model: 'test-model', parameters: { size: '768x1152' } }],
    results: [{ resultId: 'result-1', status: 'available', prompt: tag.prompt }],
  };
  store.setTag(tag.tagId, state);
  const generated = [];
  const adjusted = [];
  const renderer = createMessageRenderer({
    compat: { messageElement: () => dom.window.document.querySelector('.mes') },
    api: { fileUrl: id => `/images/${id}.png` },
    store,
    actions: {
      generate: (...args) => generated.push(args),
      adjustRegenerate: (...args) => adjusted.push(args),
      cancel() {}, openGallery() {}, remove() {},
      ...extraActions,
    },
  });
  const container = dom.window.document.querySelector('.mes_text');
  container.innerHTML = html;
  renderer.mount('0', [tag]);
  return { dom, container, renderer, tag, state, store, generated, adjusted };
}

for (const mode of ['completed', 'failed', 'idle', 'generating', 'recovering']) {
  test('找回和导入按钮可见性与点击分流：' + mode, t => {
    let eligible = true;
    const recovered = [], imported = [];
    const { container, state, store, generated } = setup(t, '<draw>cat by a window</draw>', {
      canRecover: () => eligible, canImportOriginal: () => eligible,
      recover: tag => recovered.push(tag), importOriginal: tag => imported.push(tag),
    });
    if (mode !== 'completed') {
      state.results = [];
      state.tag.latestResultId = null;
      state.attempts = mode === 'idle' ? [] : [{
        attemptId: 'attempt', status: mode === 'failed' ? 'failed' : 'generating',
        ...(mode === 'recovering' ? { recoveryTaskId: 'imgtask_test' } : {}),
      }];
    } else {
      state.results[0].recoveredFromTask = true;
      state.results[0].transferTiming = { waitMs: 2000, receiveMs: 10000, saveMs: 1000, receiveBytes: 100000 };
    }
    store.setTag('tag-1', state);
    const buttons = () => [...container.querySelectorAll('button')];
    const find = text => buttons().find(button => button.textContent.includes(text));
    if (mode === 'recovering') {
      assert.equal(find('找回流港图片'), undefined);
      assert.equal(find('导入原图'), undefined);
      assert.match(container.textContent, /正在找回图片/);
      return;
    }
    find('找回流港图片').click();
    find('导入原图').click();
    assert.equal(recovered.length, 1);
    assert.equal(imported.length, 1);
    assert.equal(generated.length, 0, '找回或导入不能触发生图');
    if (mode === 'completed') {
      assert.match(container.textContent, /找回：等回包 2 秒/);
      assert.doesNotMatch(container.textContent, /用时/);
    }
    eligible = false;
    store.setTag('tag-1', state);
    assert.equal(find('找回流港图片'), undefined);
    assert.equal(find('导入原图'), undefined);
  });
}

test('慢收图的阶段用时在卡片显示，翻页更新且保持已挂载图片', t => {
  const { container, state, store } = setup(t);
  addHistory(state, store);
  const latest = state.results.at(-1);
  latest.generationDurationMs = 250000;
  latest.transferTiming = { waitMs: 118000, receiveMs: 131000,
    receiveBytes: 6.2 * 1048576, saveMs: 1000 };
  store.setTag('tag-1', state);
  const card = container.querySelector('.stia-card');
  const image = card.querySelector('img');
  assert.match(card.querySelector('.stia-card__duration').textContent, /等回包 118 秒 · 收图 131 秒.*保存 1 秒/);
  store.setTag('tag-1', structuredClone(state));
  assert.equal(card.querySelector('img'), image);
  previousPage(card);
  assert.doesNotMatch(card.textContent, /收图 131 秒/);
});

test('快速收图只在用时提示里保留阶段统计，不增加卡片正文', t => {
  const { container, state, store } = setup(t);
  state.results[0].generationDurationMs = 120000;
  state.results[0].transferTiming = { waitMs: 118000, receiveMs: 1000,
    receiveBytes: 100000, saveMs: 1000 };
  store.setTag('tag-1', state);
  const duration = container.querySelector('.stia-card__duration');
  assert.doesNotMatch(duration.textContent, /等回包/);
  assert.match(duration.title, /等回包 118 秒/);
});

test('其他卡片状态、轮询和无关设置变化不修改已完成卡片的 DOM', t => {
  const { dom, container, state, store } = setup(t);
  const card = container.querySelector('.stia-card');
  const image = card.querySelector('img');
  const observer = new dom.window.MutationObserver(() => {});
  observer.observe(card, { childList: true, attributes: true, characterData: true, subtree: true });
  for (let index = 0; index < 10; index += 1) {
    store.setTag('other-tag', { attempts: [{ status: 'generating', updatedAt: index }] });
    store.setTag('tag-1', JSON.parse(JSON.stringify(state)));
  }
  store.set({ settings: { ...store.state.settings, autoGenerate: true, themeMode: 'dark' } });
  assert.equal(card.querySelector('img'), image);
  assert.deepEqual(observer.takeRecords(), [], '相同画面不应发生任何 DOM 或 src 写入');
  observer.disconnect();
});

test('一张卡片状态改变时只读取并刷新对应卡片', t => {
  const { container, renderer, state, store } = setup(t,
    '<draw>cat by a window</draw><draw>dog on a porch</draw>');
  const second = { tagId: 'tag-2', prompt: 'dog on a porch', ratio: 'square', ordinal: 1, count: 1 };
  store.setTag(second.tagId, { tag: {}, attempts: [], results: [] });
  renderer.mount('0', [{ tagId: 'tag-1', prompt: 'cat by a window', ratio: 'portrait', ordinal: 0, count: 1 }, second]);
  assert.equal(container.querySelectorAll('.stia-card').length, 2);
  let secondReads = 0;
  const originalGet = store.state.tagStates.get.bind(store.state.tagStates);
  store.state.tagStates.get = id => {
    if (id === second.tagId) secondReads += 1;
    return originalGet(id);
  };
  store.setTag('tag-1', { ...state, tag: { ...state.tag, status: 'succeeded' } });
  assert.equal(secondReads, 0);
  store.set({ settings: { ...store.state.settings, themeMode: 'dark' } });
  assert.ok(secondReads > 0, '全局设置仍应刷新所有卡片');
});

test('历史张数和重绘按钮变化只更新文字控件，图片留在原位置且不重写 src', t => {
  const { dom, container, state, store } = setup(t);
  const card = container.querySelector('.stia-card');
  const media = card.querySelector('.stia-card__media');
  const image = card.querySelector('img');
  const details = card.querySelector('details');
  details.open = true;
  const observer = new dom.window.MutationObserver(() => {});
  observer.observe(card, { childList: true, attributes: true, subtree: true });
  state.results.push({ resultId: 'older-result', status: 'available', prompt: 'older prompt' });
  store.setTag('tag-1', state);
  store.set({ settings: { ...store.state.settings, enablePromptOverrideRegenerate: true } });
  assert.match(card.textContent, /历史 2 张/);
  assert.match(card.textContent, /调整后重绘/);
  assert.equal(card.querySelector('img'), image);
  assert.equal(card.querySelector('.stia-card__media'), media);
  assert.equal(image.isConnected, true);
  assert.equal(card.querySelector('details').open, true, '展开的提示词不应自动收起');
  const records = observer.takeRecords();
  assert.equal(records.some(record => [...record.removedNodes].includes(media) || [...record.removedNodes].includes(image)), false);
  assert.equal(records.some(record => record.target === image && record.attributeName === 'src'), false);
  observer.disconnect();
});

for (const [name, html] of [
  ['存活的 draw 元素', '<p>正文之前</p><draw>cat by a window</draw><p>正文之后</p>'],
  ['字面 draw 文本', '<p>正文之前</p><p>&lt;draw&gt;cat by a window&lt;/draw&gt;</p><p>正文之后</p>'],
  ['消毒后只剩提示词', '<p>正文之前</p><p>cat by a window</p><p>正文之后</p>'],
  ['没有可定位原文的楼底 fallback', '<p>正文之前</p><p>正文之后</p>'],
]) {
  test(`楼层重建后复用原卡片与图片：${name}`, t => {
    const { container, renderer, tag } = setup(t, html);
    const card = container.querySelector('.stia-card');
    const image = card.querySelector('img');
    container.innerHTML = html;
    renderer.mount('0', [{ ...tag }]);
    assert.equal(container.querySelector('.stia-card'), card);
    assert.equal(card.querySelector('img'), image);
    assert.equal(container.querySelectorAll('.stia-card').length, 1);
    assert.equal(container.querySelector('draw'), null);
    assert.ok(container.textContent.includes('正文之前') && container.textContent.includes('正文之后'));
  });
}

test('fallback 回到正文锚点时也复用原卡片和图片', t => {
  const { container, renderer, tag } = setup(t, '<p>正文之前</p>');
  const card = container.querySelector('.stia-card');
  const image = card.querySelector('img');
  container.insertAdjacentHTML('afterbegin', '<draw>cat by a window</draw>');
  renderer.mount('0', [tag]);
  assert.equal(container.querySelector('.stia-card'), card);
  assert.equal(card.querySelector('img'), image);
  assert.equal(container.querySelector('.stia-card-list'), null);
});

test('fallback 没有找到新锚点时不反复摘下图片或新建列表', t => {
  const { dom, container, renderer, tag } = setup(t, '<p>正文之前</p>');
  const list = container.querySelector('.stia-card-list');
  const observer = new dom.window.MutationObserver(() => {});
  observer.observe(container, { childList: true, attributes: true, characterData: true, subtree: true });
  for (let index = 0; index < 5; index += 1) renderer.mount('0', [{ ...tag }]);
  assert.equal(container.querySelector('.stia-card-list'), list);
  assert.deepEqual(observer.takeRecords(), [], '无变化的 fallback 重挂载不应产生 DOM 变动');
  observer.disconnect();
});

test('整个消息元素替换后仍复用原卡片和图片', t => {
  const { dom, renderer, tag } = setup(t);
  const oldMessage = dom.window.document.querySelector('.mes');
  const card = oldMessage.querySelector('.stia-card');
  const image = card.querySelector('img');
  const replacement = dom.window.document.createElement('div');
  replacement.className = 'mes';
  replacement.innerHTML = '<div class="mes_text"><draw>cat by a window</draw></div>';
  oldMessage.replaceWith(replacement);
  renderer.mount('0', [tag]);
  assert.equal(replacement.querySelector('.stia-card'), card);
  assert.equal(card.querySelector('img'), image);
});

test('卡片脱离 DOM 期间状态变化，重新挂载时展示最新结果与标签参数', t => {
  const { container, renderer, tag, state, store, generated } = setup(t);
  const card = container.querySelector('.stia-card');
  const oldImage = card.querySelector('img');
  container.innerHTML = '<draw>cat by a window</draw>';
  state.tag.latestResultId = 'result-2';
  state.results.push({ resultId: 'result-2', status: 'available', prompt: 'new prompt' });
  store.setTag('tag-1', state);
  const updatedTag = { ...tag, ratio: 'landscape', count: 2 };
  renderer.mount('0', [updatedTag]);
  assert.equal(container.querySelector('.stia-card'), card);
  assert.notEqual(card.querySelector('img'), oldImage);
  assert.equal(card.querySelector('img').getAttribute('src'), '/images/result-2.png');
  [...card.querySelectorAll('button')].find(button => button.textContent.includes('重新生成')).click();
  assert.equal(generated[0][0], updatedTag);
});

test('重新生成仍展示动画，取消后恢复原图片节点，成功后切换到新图', t => {
  const { container, state, store } = setup(t);
  const card = container.querySelector('.stia-card');
  const oldImage = card.querySelector('img');
  state.attempts.unshift({ attemptId: 'attempt-2', status: 'generating', requestMode: 'manual' });
  store.setTag('tag-1', state);
  assert.match(card.textContent, /正在重新生成/);
  assert.ok(card.querySelector('.stia-card__shimmer'));
  assert.equal(card.querySelector('img'), null);
  const shimmer = card.querySelector('.stia-card__shimmer');
  store.setTag('tag-1', JSON.parse(JSON.stringify(state)));
  assert.equal(card.querySelector('.stia-card__shimmer'), shimmer, '重复状态轮询不重启动画');
  state.attempts[0].status = 'cancelled';
  store.setTag('tag-1', state);
  assert.equal(card.querySelector('img'), oldImage);
  state.attempts[0].status = 'succeeded';
  state.tag.latestResultId = 'result-2';
  state.results.push({ resultId: 'result-2', status: 'available', prompt: 'second prompt' });
  store.setTag('tag-1', state);
  assert.equal(card.querySelector('img').getAttribute('src'), '/images/result-2.png');
  assert.match(card.textContent, /历史 2 张/);
});

test('同一图片元数据更新后，查看原图与调整后重绘使用最新快照且不累积事件', t => {
  const { dom, container, state, store, adjusted } = setup(t);
  store.set({ settings: { ...store.state.settings, enablePromptOverrideRegenerate: true } });
  const card = container.querySelector('.stia-card');
  const image = card.querySelector('img');
  state.results[0] = { ...state.results[0], prompt: 'updated prompt', negativePrompt: 'updated negative', provider: 'novelai' };
  for (let index = 0; index < 3; index += 1) store.setTag('tag-1', JSON.parse(JSON.stringify(state)));
  assert.equal(card.querySelector('img'), image);
  assert.equal(image.alt, 'updated prompt');
  [...card.querySelectorAll('button')].find(button => button.textContent.includes('调整后重绘')).click();
  assert.equal(adjusted.length, 1);
  assert.equal(adjusted[0][1].negativePrompt, 'updated negative');
  assert.equal(adjusted[0][1].provider, 'novelai');
  image.click();
  assert.equal(dom.window.document.querySelector('.stia-image-viewer__prompt pre').textContent, 'updated prompt');
  assert.equal(dom.window.document.querySelectorAll('.stia-image-viewer').length, 1);
  dom.window.document.querySelector('.stia-image-viewer__close').click();
});

test('负面词不触发重绘，provider 改变画质说明时只更新信息区且回调不过期', t => {
  const { dom, container, state, store, adjusted } = setup(t);
  store.set({ settings: { ...store.state.settings, enablePromptOverrideRegenerate: true } });
  const card = container.querySelector('.stia-card');
  const observer = new dom.window.MutationObserver(() => {});
  observer.observe(card, { childList: true, attributes: true, characterData: true, subtree: true });
  const updated = JSON.parse(JSON.stringify(state));
  updated.results[0].negativePrompt = 'latest negative';
  store.setTag('tag-1', updated);
  assert.deepEqual(observer.takeRecords(), []);
  const image = card.querySelector('img');
  updated.results[0].provider = 'novelai';
  store.setTag('tag-1', updated);
  assert.match(card.querySelector('.stia-card__meta--quality').textContent, /不适用/);
  assert.equal(card.querySelector('img'), image);
  const records = observer.takeRecords();
  assert.equal(records.some(record => record.target === image || [...record.removedNodes].includes(image)), false);
  [...card.querySelectorAll('button')].find(button => button.textContent.includes('调整后重绘')).click();
  assert.equal(adjusted[0][1].negativePrompt, 'latest negative');
  assert.equal(adjusted[0][1].provider, 'novelai');
  observer.disconnect();
});

test('同楼多个标签重建后各自复用原卡片，不丢图、不重复且顺序正确', t => {
  const { container, renderer, tag, state, store } = setup(t);
  const second = { ...tag, tagId: 'tag-2', prompt: 'dog in a garden', ordinal: 1 };
  store.setTag('tag-2', {
    ...state,
    tag: { latestResultId: 'dog-result' },
    results: [{ resultId: 'dog-result', status: 'available', prompt: second.prompt }],
  });
  const html = '<p>正文之前</p><draw>cat by a window</draw><p>中间正文</p><draw>dog in a garden</draw><p>正文之后</p>';
  container.innerHTML = html;
  renderer.mount('0', [tag, second]);
  const cards = [...container.querySelectorAll('.stia-card')];
  const images = cards.map(card => card.querySelector('img'));
  container.innerHTML = html;
  renderer.mount('0', [tag, second]);
  assert.deepEqual([...container.querySelectorAll('.stia-card')], cards);
  assert.deepEqual([...container.querySelectorAll('.stia-card img')], images);
  assert.deepEqual([...container.children].map(node => node.matches('.stia-card') ? node.dataset.tagId : node.textContent),
    ['正文之前', 'tag-1', '中间正文', 'tag-2', '正文之后']);
});

test('移除卡片时清掉已脱离 DOM 的缓存，删除结果后也不再显示缓存图片', t => {
  const { container, renderer, tag, state, store } = setup(t);
  const oldCard = container.querySelector('.stia-card');
  container.innerHTML = '<draw>cat by a window</draw>';
  renderer.removeCard('tag-1');
  renderer.mount('0', [tag]);
  assert.notEqual(container.querySelector('.stia-card'), oldCard);
  state.results = [];
  state.tag.latestResultId = null;
  store.setTag('tag-1', state);
  assert.equal(container.querySelector('img'), null);
});

test('图片元数据来自回图快照，尺寸在历史旁边，信息更新不摘下图片', t => {
  const { container, state, store } = setup(t);
  const card = container.querySelector('.stia-card');
  const image = card.querySelector('img');
  state.results[0] = { ...state.results[0], attemptId: 'pruned-attempt',
    presetNameSnapshot: '备用 API', apiModel: 'gpt-image-2.5-sunburst',
    parameters: { size: '1536x1024', quality: 'xhigh' } };
  store.setTag('tag-1', state);
  assert.equal(card.querySelector('.stia-card__media .stia-card__size'), null);
  assert.equal(card.querySelector('.stia-card__history .stia-card__size').textContent, '1536×1024');
  assert.match(card.querySelector('.stia-card__metadata').textContent, /备用 API/);
  assert.match(card.querySelector('.stia-card__metadata').textContent, /xhigh/);
  assert.match(card.querySelector('.stia-card__metadata').textContent, /gpt-image-2.5-sunburst/);
  const updated = structuredClone(state);
  updated.results[0].presetNameSnapshot = '原预设快照';
  updated.results[0].parameters.quality = null;
  store.setTag('tag-1', updated);
  assert.equal(card.querySelector('img'), image);
  assert.match(card.querySelector('.stia-card__metadata').textContent, /原预设快照/);
  assert.match(card.querySelector('.stia-card__meta--quality').textContent, /未发送/);
});

function addHistory(state, store, total = 3) {
  state.attempts = [];
  state.results = Array.from({ length: total }, (_, index) => ({
    resultId: `page-${index + 1}`, attemptId: `attempt-${index + 1}`, status: 'available',
    prompt: `prompt ${index + 1}`, negativePrompt: `negative ${index + 1}`,
    presetNameSnapshot: `preset ${index + 1}`, apiModel: `model ${index + 1}`,
    parameters: { size: `${512 + index * 256}x768`, quality: index === 0 ? 'hd' : 'xhigh' },
  }));
  state.tag.resultIds = state.results.map(item => item.resultId);
  state.tag.latestResultId = state.tag.resultIds.at(-1);
  store.setTag('tag-1', state);
}

function currentPage(card) { return card.querySelector('.stia-card__page-count')?.textContent; }
function previousPage(card) { card.querySelector('.stia-card__page-previous').click(); }
function nextPage(card) { card.querySelector('.stia-card__page-next').click(); }

test('同卡片上一张下一张同步图片、参数、提示词和查看原图，边界禁用且不改保存记录', t => {
  const { dom, container, state, store, adjusted } = setup(t);
  store.set({ settings: { ...store.state.settings, enablePromptOverrideRegenerate: true } });
  const card = container.querySelector('.stia-card');
  assert.equal(card.querySelector('.stia-card__pagination'), null, '只有一张图不增加控件');
  addHistory(state, store);
  const savedTag = structuredClone(state.tag);
  assert.equal(currentPage(card), '3 / 3');
  assert.equal(card.querySelector('.stia-card__page-next').disabled, true);
  card.querySelector('.stia-card__page-previous').focus();
  previousPage(card);
  assert.equal(document.activeElement, card.querySelector('.stia-card__page-previous'), '键盘翻页后保留控制焦点');
  assert.equal(currentPage(card), '2 / 3');
  assert.equal(card.querySelector('img').getAttribute('src'), '/images/page-2.png');
  assert.match(card.querySelector('.stia-card__metadata').textContent, /preset 2/);
  assert.match(card.querySelector('.stia-card__metadata').textContent, /model 2/);
  assert.equal(card.querySelector('.stia-card__size').textContent, '768×768');
  assert.equal(card.querySelector('.stia-prompt pre').textContent, 'prompt 2');
  previousPage(card);
  assert.equal(currentPage(card), '1 / 3');
  assert.equal(document.activeElement, card.querySelector('.stia-card__page-count'));
  assert.equal(card.querySelector('.stia-card__page-previous').disabled, true);
  assert.match(card.querySelector('.stia-card__meta--quality').textContent, /hd/);
  previousPage(card);
  assert.equal(currentPage(card), '1 / 3');
  [...card.querySelectorAll('button')].find(button => button.textContent.includes('调整后重绘')).click();
  assert.equal(adjusted[0][1].prompt, 'prompt 1');
  assert.equal(adjusted[0][1].negativePrompt, 'negative 1');
  assert.equal(adjusted[0][1].result.resultId, 'page-1');
  card.querySelector('img').click();
  assert.equal(dom.window.document.querySelector('.stia-image-viewer__image').getAttribute('src'), '/images/page-1.png');
  assert.equal(dom.window.document.querySelector('.stia-image-viewer__prompt pre').textContent, 'prompt 1');
  dom.window.document.querySelector('.stia-image-viewer__close').click();
  nextPage(card);
  nextPage(card);
  nextPage(card);
  assert.equal(currentPage(card), '3 / 3');
  assert.deepEqual(state.tag, savedTag, '翻页不能写 latestResultId 或改变历史顺序');
});

test('查看旧图期间保留选择，新回图只更新页数；回到最新后恢复跟随', t => {
  const { dom, container, state, store } = setup(t);
  addHistory(state, store);
  const card = container.querySelector('.stia-card');
  previousPage(card);
  const image = card.querySelector('img');
  const observer = new dom.window.MutationObserver(() => {});
  observer.observe(card, { childList: true, attributes: true, characterData: true, subtree: true });
  store.setTag('tag-1', structuredClone(state));
  store.setTag('another-tag', { results: [] });
  assert.deepEqual(observer.takeRecords(), []);
  state.results.push({ ...state.results[2], resultId: 'page-4', prompt: 'new image' });
  state.tag.resultIds.push('page-4');
  state.tag.latestResultId = 'page-4';
  store.setTag('tag-1', state);
  assert.equal(currentPage(card), '2 / 4');
  assert.equal(card.querySelector('img'), image);
  assert.equal(card.querySelector('img').getAttribute('src'), '/images/page-2.png');
  nextPage(card);
  nextPage(card);
  assert.equal(currentPage(card), '4 / 4');
  state.results.push({ ...state.results[3], resultId: 'page-5' });
  state.tag.resultIds.push('page-5');
  state.tag.latestResultId = 'page-5';
  store.setTag('tag-1', state);
  assert.equal(currentPage(card), '5 / 5');
  assert.equal(card.querySelector('img').getAttribute('src'), '/images/page-5.png');
  observer.disconnect();
});

test('历史图片删除与清理后不会留下空白页，乱序响应仍按标签历史顺序翻页', t => {
  const { container, state, store } = setup(t);
  addHistory(state, store);
  const card = container.querySelector('.stia-card');
  state.results.reverse();
  store.setTag('tag-1', state);
  previousPage(card);
  assert.equal(card.querySelector('img').getAttribute('src'), '/images/page-2.png');
  state.results = state.results.filter(item => item.resultId !== 'page-2');
  state.tag.resultIds = state.tag.resultIds.filter(id => id !== 'page-2');
  store.setTag('tag-1', state);
  assert.equal(currentPage(card), '2 / 2');
  assert.equal(card.querySelector('img').getAttribute('src'), '/images/page-3.png');
  state.results = state.results.filter(item => item.resultId === 'page-1');
  state.tag.resultIds = ['page-1'];
  store.setTag('tag-1', state);
  assert.equal(card.querySelector('.stia-card__pagination'), null);
  assert.equal(card.querySelector('img').getAttribute('src'), '/images/page-1.png');
  state.results = [];
  state.tag.resultIds = [];
  store.setTag('tag-1', state);
  assert.equal(card.querySelector('img'), null);
  assert.equal(card.querySelector('.stia-card__pagination'), null);
});

test('同层多个卡片独立翻页，正文重建复用卡片时保留正在查看的旧图', t => {
  const { container, renderer, tag, state, store } = setup(t);
  addHistory(state, store);
  const second = { ...tag, tagId: 'tag-2', prompt: 'second prompt', ordinal: 1 };
  const secondState = structuredClone(state);
  store.setTag(second.tagId, secondState);
  const html = '<draw>cat by a window</draw><p>中间正文</p><draw>second prompt</draw>';
  container.innerHTML = html;
  renderer.mount('0', [tag, second]);
  const cards = [...container.querySelectorAll('.stia-card')];
  previousPage(cards[0]);
  assert.equal(currentPage(cards[0]), '2 / 3');
  assert.equal(currentPage(cards[1]), '3 / 3');
  const selectedImage = cards[0].querySelector('img');
  container.innerHTML = html;
  renderer.mount('0', [tag, second]);
  assert.equal(container.querySelector('.stia-card'), cards[0]);
  assert.equal(cards[0].querySelector('img'), selectedImage);
  assert.equal(currentPage(cards[0]), '2 / 3');
  assert.equal(currentPage(cards[1]), '3 / 3');
});

test('并行任务运行时查看旧图不隐藏图片和取消控件，进度更新也不跳页', t => {
  const { container, state, store } = setup(t);
  addHistory(state, store, 2);
  state.attempts = [
    { attemptId: 'attempt-2', status: 'succeeded', parallel: true, createdAt: '2026-10-04T00:00:02Z' },
    { attemptId: 'running', status: 'generating', createdAt: '2026-10-04T00:00:01Z' },
    { attemptId: 'attempt-1', status: 'succeeded', createdAt: '2026-10-04T00:00:00Z' },
  ];
  store.setTag('tag-1', state);
  const card = container.querySelector('.stia-card');
  previousPage(card);
  const image = card.querySelector('img');
  assert.equal(currentPage(card), '1 / 2');
  assert.equal(image.getAttribute('src'), '/images/page-1.png');
  assert.equal(card.querySelectorAll('.stia-card__task').length, 1);
  state.attempts[1].statusMessage = 'still waiting';
  store.setTag('tag-1', state);
  assert.equal(card.querySelector('img'), image);
  assert.equal(currentPage(card), '1 / 2');
  assert.match(card.textContent, /still waiting/);
});

test('旧 Latent 下载失败卡片仅在可见时自动补取一次，主按钮不重新生图', t => {
  const previous = globalThis.IntersectionObserver;
  t.after(() => { globalThis.IntersectionObserver = previous; });
  const observers = [];
  globalThis.IntersectionObserver = class {
    constructor(callback) { this.callback = callback; observers.push(this); }
    observe(target) { this.target = target; }
    disconnect() {}
    show() { this.callback([{ isIntersecting: true, target: this.target }]); }
  };
  let enabled = false;
  const { container, state, store, generated } = setup(t, '<draw>cat by a window</draw>', {
    canResumeLatent: attempt => enabled && attempt.presetId === 'saved',
  });
  state.results = [];
  state.tag.latestResultId = null;
  state.attempts = [{ attemptId: 'prev', presetId: 'saved', status: 'failed', latentArtworkId: 'art-1',
    errorMessage: 'Latent · 下载原图：未收到完整响应。可用「找回 Latent 图片」只读原任务，或从私人作品库下载后导入。' }];
  store.setTag('tag-1', state);
  assert.equal(observers.length, 0);
  enabled = true;
  store.setTag('tag-1', state);
  assert.equal(generated.length, 0);
  assert.match(container.textContent, /已出图，取图未完成/);
  const observer = observers.at(-1);
  observer.show();
  observer.show();
  store.setTag('tag-1', state);
  assert.equal(generated.length, 1);
  container.querySelector('.stia-card__act-main').click();
  assert.equal(generated.length, 2);
  for (const [, , overrides] of generated) {
    assert.equal(overrides.recoveryTaskId, 'art:art-1');
    assert.equal(overrides.presetId, 'saved');
    assert.equal(overrides.requireIdle, true);
  }
  state.results = [{ resultId: 'result-1', status: 'available', latentPreview: true, parameters: { size: '928x1536' } }];
  state.tag.latestResultId = 'result-1';
  store.setTag('tag-1', state);
  assert.match(container.textContent, /已完成 · 预览图/);
  assert.doesNotMatch(container.textContent, /928×1536/);
});
