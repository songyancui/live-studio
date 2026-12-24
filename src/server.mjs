import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ApiError, root, profiles } from './config.mjs';
import { listMedia, upload, version } from './media.mjs';
import { Streams } from './streams.mjs';
import { createInquiries } from './inquiries.mjs';

const assets = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/styles.css', ['styles.css', 'text/css; charset=utf-8']],
  ['/app.mjs', ['app.mjs', 'text/javascript; charset=utf-8']],
  ['/poster.mjs', ['poster.mjs', 'text/javascript; charset=utf-8']],
  ['/logo.svg', ['logo.svg', 'image/svg+xml']],
]);

function send(res, status, data, type = 'application/json; charset=utf-8') {
  const body = Buffer.isBuffer(data) ? data : Buffer.from(JSON.stringify(data));
  res.writeHead(status, { 'Content-Type': type, 'Content-Length': body.length });
  res.end(body);
}

async function json(req) {
  if (req.headers['content-type']?.split(';')[0] !== 'application/json')
    throw new ApiError(415, '需要 application/json 请求');
  let body = '';
  req.setEncoding('utf8');
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 16384) throw new ApiError(413, '请求体过大');
  }
  try { return JSON.parse(body); }
  catch { throw new ApiError(400, '请检查 JSON 格式'); }
}

function localOnly(req) {
  const { host, origin } = req.headers;
  const port = req.socket.localPort;
  const suffix = port === 80 ? '' : ':' + port;
  if (!['localhost' + suffix, '127.0.0.1' + suffix].includes(host)
      || (origin && origin !== 'http://' + host)
      || req.headers['sec-fetch-site'] === 'cross-site')
    throw new ApiError(403, '只允许同源本机请求');
}

export async function createApp({
  internalToken,
  dataDir = resolve(process.env.DATA_DIR || join(root, '.data')),
  limit = Number(process.env.MAX_STREAMS || 3),
} = {}) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 50) throw new Error('MAX_STREAMS 应在 1 到 50 之间');
  const mediaDir = join(dataDir, 'media');
  await mkdir(mediaDir, { recursive: true, mode: 0o700 });
  const runDir = await mkdtemp(join(dataDir, 'session-'));
  const streams = new Streams(mediaDir, runDir, limit);
  const ffmpeg = await version();
  const inquiries = internalToken ? createInquiries(dataDir) : null;
  const bootedAt = Date.now();
  let uploading = false;

  async function route(req, res) {
    const path = req.url.split('?')[0];
    const { method } = req;
    if (method === 'GET' && assets.has(path)) {
      const [file, type] = assets.get(path);
      return send(res, 200, await readFile(join(root, 'public', file)), type);
    }
    if (path === '/api/health' && method === 'GET')
      return send(res, 200, { ffmpeg, profiles, limit, bootedAt, roomPort: Number(process.env.ROOM_PORT || 8788) });
    if (inquiries && path === '/api/inquiries' && method === 'GET') {
      const page = new URL(req.url, 'http://localhost').searchParams.get('page') ?? '1';
      return send(res, 200, await inquiries.list(Number(page)));
    }
    const inquiry = inquiries && path.match(/^\/api\/inquiries\/([a-f0-9-]{36})$/);
    if (inquiry && ['GET', 'PATCH', 'DELETE'].includes(method))
      return send(res, 200, await inquiries.item(inquiry[1], method, method === 'PATCH' ? await json(req) : null));
    if (path === '/api/media' && method === 'GET')
      return send(res, 200, { files: await listMedia(mediaDir) });
    if (path.startsWith('/api/media/') && method === 'PUT') {
      if (uploading) throw new ApiError(409, '请等待当前视频上传完成');
      let name;
      try { name = decodeURIComponent(path.slice('/api/media/'.length)); }
      catch { throw new ApiError(400, '文件名编码错误'); }
      uploading = true;
      try { return send(res, 201, { file: await upload(mediaDir, name, req) }); }
      finally { uploading = false; }
    }
    if (path === '/api/streams') {
      if (method === 'GET') return send(res, 200, { streams: streams.list() });
      if (method === 'POST') {
        if (!ffmpeg) throw new ApiError(503, '未检测到 FFmpeg，请设置 FFMPEG_PATH 后重启服务');
        const job = await streams.start(await json(req));
        return send(res, 201, { stream: job.snapshot() });
      }
    }
    const match = path.match(/^\/api\/streams\/([\da-f-]+)(?:\/(start|stop|preview\.jpg))?$/);
    if (match) {
      const [, id, action] = match;
      const job = streams.get(id);
      if (method === 'GET' && !action) return send(res, 200, { stream: job.snapshot() });
      if (method === 'GET' && action === 'preview.jpg' && job.preview)
        return send(res, 200, job.preview, 'image/jpeg');
      if (method === 'POST' && action === 'stop') {
        await job.stop();
        return send(res, 200, { stream: job.snapshot() });
      }
      if (method === 'POST' && action === 'start') {
        await streams.start(null, id);
        return send(res, 200, { stream: job.snapshot() });
      }
      if (method === 'DELETE' && !action) {
        streams.delete(id);
        return send(res, 200, { deleted: true });
      }
    }
    const hls = path.match(/^\/hls\/([\da-f-]+)\/(index\.m3u8|segment-\d+\.ts)$/);
    if (hls && method === 'GET') {
      const job = streams.get(hls[1]);
      const file = await readFile(join(job.hlsDir, hls[2]));
      return send(res, 200, file, hls[2].endsWith('.ts') ? 'video/mp2t' : 'application/vnd.apple.mpegurl');
    }
    throw new ApiError(404, '资源不存在或尚未生成');
  }

  // 站点入口完成登录检查后在进程内调用。回环端口另行校验内部凭据。
  function handle(req, res) {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'");
    res.setHeader('Referrer-Policy', 'same-origin');
    route(req, res).catch(err => {
      if (res.headersSent || res.destroyed) return;
      if (err instanceof ApiError) return send(res, err.status, { error: err.message });
      if (err.code === 'ENOENT') return send(res, 404, { error: '资源不存在或尚未生成' });
      send(res, 500, { error: '服务处理失败，请检查磁盘空间及读写权限' });
    });
  }

  const server = createServer((req, res) => {
    try { localOnly(req); }
    catch { return send(res, 403, { error: '只允许同源本机请求' }); }
    if (internalToken && req.headers['x-studio-internal'] !== internalToken)
      return send(res, 403, { error: '请使用站点管理入口' });
    handle(req, res);
  });

  return {
    server,
    inquiries,
    handle,
    listen(port) {
      return new Promise((resolve, reject) => {
        server.once('error', reject).listen(port, '127.0.0.1', () => {
          server.off('error', reject);
          resolve();
        });
      });
    },
    async close() {
      const closing = new Promise(resolve => server.close(resolve));
      server.closeAllConnections();
      await Promise.all([streams.close(), closing, inquiries?.close()]);
      await rm(runDir, { recursive: true, force: true });
    },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.env.PUBLIC_ORIGIN || process.env.ADMIN_CONFIG || existsSync(join(root, 'config/admin.json')))
    throw new Error('已启用管理员配置，请使用 npm run site 启动带鉴权的站点');
  const app = await createApp();
  try {
    await app.listen(Number(process.env.PORT || 8787));
    console.log('直播控制台 http://127.0.0.1:' + app.server.address().port);
    const shutdown = () => app.close().catch(() => { process.exitCode = 1; });
    process.once('SIGINT', shutdown);
    process.once('SIGTERM', shutdown);
  } catch (err) {
    await app.close();
    console.error(err.code === 'EADDRINUSE' ? '端口已被占用，请设置其他 PORT' : '启动失败 ' + err.code);
    process.exitCode = 1;
  }
}
