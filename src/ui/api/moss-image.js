// Official MOSS uses the Images endpoint, but has its own parameter set and only returns one PNG URL.
export const MOSS_MODELS = [
  ['moss-image-sft-1.0', 'SFT · 通用'],
  ['moss-image-base-1.0', 'Base · 基础'],
  ['moss-image-turbo-2026-10-19', 'Turbo · 快速'],
  ['moss-image-realism-2026-10-27', 'Realism · 写实'],
  ['moss-image-ultrareal-2026-11-18', 'Ultrareal · 超写实'],
  ['moss-image-vintage-2026-10-21', 'Vintage · 复古'],
  ['moss-image-impressionism-2026-10-23', 'Impressionism · 印象派'],
  ['moss-image-sft-1.0-2026-10-09', 'SFT · 固定版本'],
  ['moss-image-base-1.0-2026-10-09', 'Base · 固定版本'],
];

export function isMossImage(model) {
  return /(?:^|\/)moss-image(?:-|$)/i.test(model || '');
}

export function isMossPreset(preset) {
  return preset?.mossRelay === true || isMossImage(preset?.selectedModel);
}

export function isOfficialMossUrl(baseUrl) {
  try {
    return new URL(baseUrl).hostname === 'api.moss.cn';
  } catch {
    return false;
  }
}

// Relays may rename the model and reject optional parameters, including response_format.
export const MOSS_RELAY_PRESET = {
  mossRelay: true,
  baseUrl: '',
  selectedModel: '',
  timeoutMs: 900_000,
  sendQuality: false,
  sendN: false,
  responseFormat: '',
  extraBody: {},
};

export const LATENT_PATH = '/api/novelai/ai/generate-image';
export const LATENT_PRESET = {
  ...MOSS_RELAY_PRESET,
  baseUrl: 'https://latent.moe',
  generationPath: LATENT_PATH,
  selectedModel: 'MOSS-Image',
  defaultSize: '928x1536',
  ratioMap: { portrait: '928x1536', landscape: '1536x928', square: '1024x1024' },
  extraBody: { num_inference_steps: 4 },
};

export function isLatentUrl(baseUrl) {
  try {
    const url = new URL(baseUrl);
    return url.origin === LATENT_PRESET.baseUrl && !url.username && !url.password;
  } catch {
    return false;
  }
}

export function latentSize(value) {
  const [width, height] = String(value || '').split(/[x×]/i).map(Number);
  if (!width || !height) return LATENT_PRESET.defaultSize;
  return width === height ? '1024x1024' : width > height ? '1536x928' : '928x1536';
}

export const MOSS_PRESET = {
  baseUrl: 'https://api.moss.cn/v1',
  selectedModel: MOSS_MODELS[0][0],
  timeoutMs: 900_000,
  sendQuality: false,
  sendN: false,
  responseFormat: 'url',
  extraBody: { n: 1 },
};

function checkText(value, label) {
  if (typeof value !== 'string') throw new Error('MOSS-Image ' + label + '必须是文本');
  const length = Array.from(value).length;
  if (length > 4000) throw new Error('MOSS-Image ' + label + '最多 4000 字符，当前 ' + length + ' 字符，请缩短后再生成');
}

export function checkMossPrompt(prompt) {
  checkText(prompt.trim(), '提示词');
}

export function checkMossSize(size) {
  if (!size || size === 'auto') return;
  const [width, height] = String(size).split('x').map(Number);
  if (!/^\d+x\d+$/.test(size) || [width, height].some(n => n < 256 || n > 2048 || n % 16)
    || width * height > 2097152) {
    throw new Error('MOSS-Image 尺寸每边须为 256–2048 之间的 16 的倍数，总像素不能超过 2097152');
  }
}

export function mossOptions(input = {}, official = true) {
  const result = official ? { n: 1 } : {};
  for (const [name, label, min, max] of [
    ['seed', '种子', 0, Number.MAX_SAFE_INTEGER],
    ['num_inference_steps', '步数', 1, 100],
    ['guidance_scale', '引导系数', 0, 10],
  ]) {
    const value = input[name];
    if (value === undefined) continue;
    if (!Number.isFinite(value) || value < min || value > max
      || (name !== 'guidance_scale' && !Number.isInteger(value))) {
      throw new Error('MOSS-Image ' + label + '应为 ' + min + '–' + max + (name === 'guidance_scale' ? '' : ' 的整数'));
    }
    result[name] = value;
  }
  if (input.negative_prompt) {
    if (official) checkText(input.negative_prompt, '负向提示词');
    result.negative_prompt = input.negative_prompt;
  }
  if (typeof input.prompt_enhance === 'boolean') result.prompt_enhance = input.prompt_enhance;
  if (typeof input.output_watermark?.enabled === 'boolean') {
    result.output_watermark = { enabled: input.output_watermark.enabled };
  }
  return result;
}

export function mossBody({ model, prompt, size, ...options }) {
  checkMossPrompt(prompt);
  checkMossSize(size);
  return { model, prompt, ...(size && size !== 'auto' ? { size } : {}),
    ...mossOptions(options), response_format: 'url' };
}
