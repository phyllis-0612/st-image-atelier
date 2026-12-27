import { DirectError, detectImageType } from './openai-direct.js';
import { unzipNovelAiImages } from './novelai-direct.js';
import { LATENT_PRESET, LATENT_PATH, isLatentUrl, latentSize } from './moss-image.js';
import { waitForRetry } from '../../shared/generation-retry.js';

const validId = value => typeof value === 'string' && /^[a-z0-9_-]{1,160}$/i.test(value);
const fail = (message, status = 400, code = 'UPSTREAM_HTTP_ERROR') =>
  new DirectError(code, message, status, false, 'Latent · ' + message);

export function latentRecoveryId(value) {
  const text = String(value || '').trim();
  if (text.startsWith('job:') && validId(text.slice(4))) return text;
  if (validId(text)) return 'art:' + text;
  if (text.startsWith('art:') && validId(text.slice(4))) return text;
  if (!isLatentUrl(text)) return '';
  const parts = new URL(text).pathname.split('/').filter(Boolean);
  const id = parts.at(-1);
  if (!validId(id) || parts.length < 2) return '';
  return (parts.at(-2) === 'generate' ? 'job:' : 'art:') + id;
}

const reasons = {
  401: '请检查 Latent API Key', 403: '请检查密钥和访问权限',
  402: '本周额度已用完或作品库已满', 409: '账号已有任务在生成，请等待完成',
  422: '请检查提示词、尺寸和步数', 429: '额度已用完或请求过于频繁',
  503: '队列已满或服务暂不可用', 507: '作品库已满',
};

const bridgeRoot = '/api/plugins/atelier-latent';

// Latent sends a single-file ZIP with no comment. A complete central directory
// can arrive before the connection closes, even split across several reads.
function completeZip(chunks, bytes) {
  if (bytes < 22) return false;
  const tail = new Uint8Array(22);
  for (let i = chunks.length - 1, left = 22; left > 0; --i) {
    const part = chunks[i].subarray(-left);
    left -= part.length;
    tail.set(part, left);
  }
  const view = new DataView(tail.buffer);
  return view.getUint32(0, true) === 0x06054b50 && view.getUint16(20, true) === 0
    && view.getUint16(10, true) === 1
    && view.getUint32(12, true) + view.getUint32(16, true) === bytes - 22;
}

// Bound both the handshake and body read. A generation POST is never replayed.
async function request(path, { apiKey, signal, body, key, timeout, maxBytes, onReceive,
  zip, onDownload, localHeaders, reminder, onTimeout }) {
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (signal?.aborted) throw signal.reason;
  signal?.addEventListener('abort', abort, { once: true });
  let timer;
  const arm = ms => {
    clearTimeout(timer);
    timer = setTimeout(abort, ms);
  };
  arm(timeout);
  const notice = reminder && setTimeout(() => {
    Promise.resolve().then(() => onTimeout?.(reminder)).catch(() => {});
  }, reminder);
  let receivedHeaders = false;
  try {
    const local = Boolean(localHeaders);
    const response = await fetch(local ? bridgeRoot + path : LATENT_PRESET.baseUrl + path, {
      method: body ? 'POST' : 'GET', signal: controller.signal,
      // The media endpoint can redirect to storage. Fetch strips Authorization on
      // cross-origin redirects. Never replay the key ourselves on a returned URL.
      redirect: maxBytes && !body && !local ? 'follow' : 'error',
      credentials: local ? 'same-origin' : 'omit', cache: 'no-store',
      headers: local ? localHeaders : { Authorization: 'Bearer ' + apiKey,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
        ...(key ? { 'Idempotency-Key': key } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    receivedHeaders = true;
    clearTimeout(notice);
    if (!response.ok) {
      const status = response.status;
      controller.abort();
      throw fail('HTTP ' + status + '，' + (reasons[status] || '请求未成功'), status);
    }
    if (!maxBytes) return await response.json();
    const limit = zip ? maxBytes + 65536 : maxBytes;
    const length = Number(response.headers.get('content-length'));
    if (length > limit) throw fail('图片超过酒馆大小限制', 413);
    const stall = zip ? 90_000 : timeout;
    arm(stall);
    if (zip) await onDownload();
    const reader = response.body?.getReader();
    const chunks = [];
    const started = Date.now();
    let bytes = 0;
    if (reader) {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        bytes += value.length;
        if (bytes > limit) {
          controller.abort();
          throw fail('原图超过酒馆大小限制', 413);
        }
        chunks.push(value);
        const receiveMs = Date.now() - started;
        if (receiveMs >= 1_800_000) throw fail('下载超过 30 分钟', 408);
        arm(stall);
        onReceive?.({ receiving: true, bytes, receiveMs, speed: bytes * 1000 / Math.max(1, receiveMs) });
        if (zip && completeZip(chunks, bytes)) break;
      }
    }
    let image = reader ? new Uint8Array(bytes) : new Uint8Array(await response.arrayBuffer());
    let offset = 0;
    for (const chunk of chunks) { image.set(chunk, offset); offset += chunk.length; }
    if (image.length > limit) throw fail('原图超过酒馆大小限制', 413);
    if (image.length < length && !response.headers.has('content-encoding')) throw fail('图片数据不完整', 502);
    if (zip && image[0] === 0x50 && image[1] === 0x4b) {
      try {
        [image] = await unzipNovelAiImages(image, maxBytes);
      } catch {
        throw fail('图片包不完整或无法解压', 502);
      }
    }
    if (image.length > maxBytes) throw fail('原图超过酒馆大小限制', 413);
    if (!detectImageType(image)) throw fail('未收到可识别的图片', 502);
    return [{ sourceType: 'bytes', value: image, generationIndex: 0 }];
  } catch (error) {
    if (signal?.aborted || error instanceof DirectError) throw error;
    const detail = controller.signal.aborted ? '连接超时'
      : receivedHeaders ? '接收数据中断' : '浏览器未能读取响应';
    throw fail(detail, 0, 'DIRECT_FETCH_BLOCKED');
  } finally {
    clearTimeout(notice);
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
    controller.abort();
  }
}

async function download(artworkId, options, progress) {
  if (options.localHeaders) {
    await progress('Latent · 酒馆正在读取原图…');
    return request('/read', { ...options, body: { artworkId, apiKey: options.apiKey } });
  }
  const media = '/api/media/' + artworkId;
  // Private artworks can take a moment to propagate. Keep every retry read-only.
  const routes = [
    { path: media + '?size=original', label: '已出图，正在下载原图' },
    { path: media, label: '正在重新读取原图', delay: 1200 },
    { path: '/media/' + artworkId, label: '正在尝试备用原图地址' },
    { path: media + '?size=preview', label: '原图未取到，正在读取预览图', preview: true },
  ];
  const errors = [];
  for (const { path, label, delay, preview } of routes) {
    if (options.signal?.aborted) throw options.signal.reason;
    await progress('Latent · ' + label + '…');
    if (delay) await waitForRetry(delay, options.signal);
    try {
      const sources = await request(path, options);
      if (preview) sources[0].latentPreview = true;
      return sources;
    } catch (error) {
      if (options.signal?.aborted || [401, 429].includes(error.status)) throw error;
      errors.push(error.details || '取图失败');
      if (preview) {
        throw fail('原图：' + [...new Set(errors.slice(0, -1))].join('、')
          + '；预览图：' + errors.at(-1), error.status, error.code);
      }
    }
  }
}

export async function generateLatentImage({
  preset, apiKey, prompt, size, settings, signal, submissionKey, recoveryId,
  onPolling = () => {}, onTimeout, onReceive, onIds = () => {}, tavernHeaders,
}) {
  if (!apiKey) throw new DirectError('API_KEY_MISSING');
  if (!isLatentUrl(preset.baseUrl)) throw fail('地址不匹配');
  const input = String(prompt ?? '').trim();
  const { seed, num_inference_steps: steps = 4 } = preset.extraBody || {};
  const recovery = recoveryId ? latentRecoveryId(recoveryId) : '';
  if (recoveryId && !recovery) throw fail('找回时请填写作品链接、作品 ID 或 job:任务号');
  if (!recovery) {
    if (!input || Array.from(input).length > 2000) throw fail('提示词须为 1–2000 字符');
    if (!Number.isInteger(steps) || steps < 4 || steps > 8) throw fail('步数须为 4–8 的整数');
    if (seed != null && (!Number.isSafeInteger(seed) || seed < 0)) throw fail('种子须为非负安全整数');
  }
  const [w, h] = latentSize(size || preset.defaultSize).split('x').map(Number);
  const resolution = w === h ? 'square' : w > h ? 'landscape' : 'portrait';
  const options = { apiKey, signal, timeout: 20_000 };
  const maxBytes = settings.maxImageBytes || 30 * 1024 * 1024;
  const timeout = Number(preset.timeoutMs) || 900_000;
  const keepWaiting = settings.keepWaitingOnTimeout !== false;
  // Explicit opt-in: never send a direct-mode key to an unconfigured server.
  const bridge = preset.latentBridge === true;
  const localHeaders = bridge ? tavernHeaders?.() : undefined;
  if (bridge) {
    await onPolling('Latent · 正在检查酒馆取图助手…');
    try {
      if (!localHeaders || (await request('/health', { signal, localHeaders, timeout: 6000 }))?.id !== 'atelier-latent') {
        throw fail('取图助手未就绪');
      }
    } catch (error) {
      if (signal?.aborted) throw error;
      throw fail('未连接酒馆取图助手，未提交任务。请检查安装，或关闭「酒馆代取」后再生成');
    }
  }
  let jobId = recovery.startsWith('job:') ? recovery.slice(4) : '';
  let artworkId = recovery.startsWith('art:') ? recovery.slice(4) : '';
  let stage = '检查队列';
  try {
    let job;
    if (!recovery) {
      await onPolling('Latent · 正在检查绘图队列…');
      const status = await request(LATENT_PATH + '/status', options);
      if (Number(status?.workersOnline) === 0) throw fail('暂无在线绘图节点，未提交任务');
      if (!bridge) {
        // Browser CORS permits this POST, but not the authenticated /api/media GET.
        // Choose before submitting. Never switch endpoints after a possible charge.
        stage = '直收图片';
        await onPolling('Latent · 正在等待绘制并返回原图…');
        return await request('/api/novelai/ai/generate-image', {
          ...options, zip: true, maxBytes, onReceive, onTimeout,
          timeout: keepWaiting ? Math.max(timeout, 1_800_000) : timeout,
          reminder: keepWaiting ? timeout : 0,
          onDownload: async () => {
            await onIds({ status: 'downloading' });
            await onPolling('Latent · 正在接收图片包…');
          },
          body: { input, model: 'nai-diffusion-4-5-full',
            parameters: { width: w, height: h, steps, sampler: 'k_euler', ...(seed != null ? { seed } : {}) } },
        });
      }
      stage = '提交任务';
      await onPolling('Latent · 正在提交任务…');
      job = await request(LATENT_PATH, {
        ...options, timeout: 45_000, key: submissionKey,
        body: { prompt: input, resolution, steps, ...(seed != null ? { seed } : {}) },
      });
      if (!validId(job?.id)) throw fail('未收到有效任务号');
      jobId = job.id;
      await onIds({ latentJobId: jobId });
    }
    const started = Date.now();
    const deadline = started + (keepWaiting ? Math.max(timeout, 1_800_000) : timeout);
    let reminded = false;
    let failures = 0;
    stage = '查询任务';
    while (!artworkId) {
      if (job?.id && job.id !== jobId) throw fail('任务号与原任务不符');
      if (['failed', 'cancelled', 'canceled', 'expired'].includes(job?.status)) {
        throw fail('任务已失败、取消或过期，请查看站点记录');
      }
      if (validId(job?.artworkId)) {
        artworkId = job.artworkId;
        break;
      }
      if (Date.now() >= deadline) throw fail('等待超时', 408);
      if (!reminded && Date.now() - started >= timeout) {
        reminded = true;
        await onTimeout?.(timeout);
      }
      if (job) {
        const position = Number(job.queuePosition);
        const message = job.status === 'queued' ? '排队中' + (position > 0 ? ' · 第 ' + position + ' 位' : '')
          : job.status === 'succeeded' ? '已完成，等待作品编号' : '正在绘制';
        await onPolling('Latent · ' + message + ' · 已等 ' + Math.round((Date.now() - started) / 1000) + ' 秒');
        await waitForRetry(Math.min(3000, Math.max(0, deadline - Date.now())), signal);
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw fail('等待超时', 408);
      try {
        job = await request(LATENT_PATH + '/' + jobId, { ...options, timeout: Math.min(options.timeout, remaining) });
        if (!job?.status && !job?.artworkId) throw fail('任务状态格式不兼容');
        failures = 0;
      } catch (error) {
        if (signal?.aborted || (error.status && error.status < 500) || ++failures > 2) throw error;
        await onPolling('Latent · 正在重查原任务，不会重复生图…');
        await waitForRetry(1500 * failures, signal);
        job = null;
      }
    }
    await onIds({ latentArtworkId: artworkId, ...(jobId ? { latentJobId: jobId } : {}) });
    stage = '下载原图';
    return await download(artworkId, { ...options, localHeaders, timeout: bridge ? 95_000 : 45_000, maxBytes, onReceive }, onPolling);
  } catch (error) {
    if (signal?.aborted) throw error;
    if (artworkId && !bridge && error.code === 'DIRECT_FETCH_BLOCKED') {
      throw fail('浏览器无法读取私人作品。请安装取图助手并开启「酒馆代取」，再点「重新取图」，无需重画。', 0, error.code);
    }
    const hint = artworkId ? '。作品已生成，点「重新取图」只下载，不重新生图。'
      : jobId ? '。请先查看原任务，避免重复提交。'
      : stage === '提交任务' || stage === '直收图片' && (!error.status || error.status >= 500)
        ? '。请先查看私人作品库，避免重复提交。' : '';
    throw fail(stage + '：' + (error.details || error.message) + hint, error.status, error.code);
  }
}
