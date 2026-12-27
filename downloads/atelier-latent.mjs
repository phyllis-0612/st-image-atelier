// Optional standalone SillyTavern plugin. No generation route, credentials on
// disk, arbitrary destinations, redirects or forwarding of browser headers.
export const info = {
  id: 'atelier-latent', name: '画笺 · Latent 取图助手',
  description: '只读下载当前用户指定的 Latent 作品',
};

const limit = 30 * 1024 * 1024;

export function init(router) {
  router.get('/health', (_req, res) => res.json({ id: info.id }));
  router.post('/read', async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    const { artworkId, apiKey } = req.body || {};
    if (typeof artworkId !== 'string' || !/^[a-z0-9_-]{1,160}$/i.test(artworkId)
      || typeof apiKey !== 'string' || !/^[!-~]{1,512}$/.test(apiKey)) {
      return res.sendStatus(400);
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 90_000);
    res.once('close', () => controller.abort());
    try {
      const image = await fetch('https://latent.moe/api/media/' + artworkId + '?size=original', {
        headers: { Authorization: 'Bearer ' + apiKey },
        signal: controller.signal, redirect: 'error',
      });
      if (!image.ok) return res.sendStatus(image.status);
      if (!image.body) return res.sendStatus(502);
      if (Number(image.headers.get('content-length')) > limit) return res.sendStatus(413);
      const chunks = [];
      let total = 0;
      for await (const chunk of image.body) {
        total += chunk.length;
        if (total > limit) return res.sendStatus(413);
        chunks.push(chunk);
      }
      if (!total) return res.sendStatus(502);
      res.set('X-Content-Type-Options', 'nosniff');
      return res.type('application/octet-stream').send(Buffer.concat(chunks, total));
    } catch {
      if (!res.destroyed && !res.headersSent) res.sendStatus(controller.signal.aborted ? 504 : 502);
    } finally {
      clearTimeout(timer);
      controller.abort();
    }
  });
}
