import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { open, readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { pathToFileURL } from 'node:url';
import { ApiError, root } from './config.mjs';

const assets = new Map([
  ['/', ['room/index.html', 'text/html; charset=utf-8']],
  ['/room.css', ['room/room.css', 'text/css; charset=utf-8']],
  ['/room.mjs', ['room/room.mjs', 'text/javascript; charset=utf-8']],
  ['/hls.min.js', ['node_modules/hls.js/dist/hls.light.min.js', 'text/javascript; charset=utf-8']],
  ['/logo.svg', ['public/logo.svg', 'image/svg+xml']],
  ['/showroom/', ['room/showroom/index.html', 'text/html; charset=utf-8']],
  ['/showroom/consult.mjs', ['room/showroom/consult.mjs', 'text/javascript; charset=utf-8']],
  ['/showroom/consult.css', ['room/showroom/consult.css', 'text/css; charset=utf-8']],
  ['/showroom/viewer.js', ['room/showroom/assets/viewer.js', 'text/javascript; charset=utf-8']],
  ['/showroom/model.glb.gz', ['room/showroom/assets/model.glb.gz', 'application/gzip']],
  ['/showroom/studio.hdr.gz', ['room/showroom/assets/studio.hdr.gz', 'application/gzip']],
  ['/showroom/poster.png', ['room/showroom/assets/poster.png', 'image/png']],
]);
// 不带子模块的普通克隆也能直接开播。
const showroom = [...assets].filter(([path]) => path.startsWith('/showroom/'))
  .every(([, [file]]) => existsSync(join(root, file)));
const sharedCsp = "default-src 'self'; worker-src 'self' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; object-src 'none'; base-uri 'none'";
const roomCsp = sharedCsp + "; media-src 'self' blob:; frame-src 'self'; frame-ancestors 'none'";
const showroomCsp = sharedCsp + "; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self' blob: data:; frame-src 'none'; frame-ancestors 'self'";
const offline = { live: false, id: null, startedAt: null, width: 0, height: 0, fps: 0, playlist: null };
const roomPort = Number(process.env.ROOM_PORT || 8788);

function send(res, status, data, type = 'application/json; charset=utf-8') {
  const body = Buffer.isBuffer(data) ? data : Buffer.from(JSON.stringify(data));
  res.writeHead(status, { 'Content-Type': type, 'Content-Length': body.length });
  res.end(body);
}

// 展示页自己解压模型和环境贴图，原样发送 .gz 文件，不设置 HTTP Content-Encoding。
async function showroomAsset(req, res, file, type) {
  const handle = await open(join(root, file), 'r');
  try {
    const { size, mtimeMs } = await handle.stat();
    const etag = `W/"${size}-${mtimeMs}"`;
    res.setHeader('Cache-Control', 'private, max-age=300, must-revalidate');
    res.setHeader('ETag', etag);
    if (req.headers['if-none-match'] === etag) return res.writeHead(304).end();
    res.writeHead(200, { 'Content-Type': type, 'Content-Length': size });
    if (req.method === 'HEAD') return res.end();
    await pipeline(handle.createReadStream(), res);
  } finally {
    await handle.close();
  }
}

// 原生播放器可能先请求分片开头的几个字节。
function segment(req, res, body) {
  res.setHeader('Accept-Ranges', 'bytes');
  const range = req.headers.range?.match(/^bytes=(\d*)-(\d*)$/);
  if (!range || !(range[1] || range[2])) return send(res, 200, body, 'video/mp2t');
  const start = range[1] ? Number(range[1]) : Math.max(0, body.length - Number(range[2]));
  const end = range[1] && range[2] ? Math.min(body.length - 1, Number(range[2])) : body.length - 1;
  if (start > end) {
    res.writeHead(416, { 'Content-Range': 'bytes */' + body.length });
    return res.end();
  }
  res.setHeader('Content-Range', `bytes ${start}-${end}/${body.length}`);
  return send(res, 206, body.subarray(start, end + 1), 'video/mp2t');
}

async function json(req) {
  if (req.headers['content-type']?.split(';')[0] !== 'application/json')
    throw new ApiError(415, '需要 application/json 请求');
  let body = '';
  req.setEncoding('utf8');
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 2048) throw new ApiError(413, '请求体过大');
  }
  const value = JSON.parse(body);
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new ApiError(400, '请求格式错误');
  return value;
}

function field(input, label, max) {
  const value = typeof input === 'string' ? input.trim() : '';
  if (!value || [...value].length > max || /[\p{Cc}\p{Cs}\u2028\u2029]/u.test(value))
    throw new ApiError(400, label + '须为 1 至 ' + max + ' 个字符');
  return value;
}

export function createRoom({ upstreamPort = Number(process.env.PORT || 8787), port = roomPort, site } = {}) {
  if (![port, upstreamPort].every(n => Number.isInteger(n) && n >= 0 && n <= 65535)
      || !upstreamPort || port === upstreamPort) throw new Error('请设置不同的有效 PORT 和 ROOM_PORT');
  const upstream = path => fetch('http://127.0.0.1:' + upstreamPort + path, {
    headers: site ? { 'x-studio-internal': site.internalToken } : {},
    redirect: 'error', signal: AbortSignal.timeout(2500),
  });
  const clients = new Set();
  const title = process.env.ROOM_TITLE || '直播现场';
  const channel = process.env.ROOM_CHANNEL || 'Live Studio';
  let room = offline, manifest, pending, checkedAt = 0;
  let likes = 0, messages = [], chats = [], taps = [];
  const init = () => ({ type: 'init', id: room.id, viewers: clients.size, likes, messages });
  const frame = data => 'data: ' + JSON.stringify(data) + '\n\n';

  function broadcast(data, except) {
    const chunk = data ? frame(data) : ': ping\n\n';
    for (const res of clients) {
      if (res.writableLength > 65536) res.destroy();
      else if (res !== except) res.write(chunk);
    }
  }

  // 只选择有可播放分片的任务。新任务等待首帧时，仍展示先前可用的直播。
  async function discover() {
    const response = await upstream('/api/streams');
    const { streams } = await response.json();
    const candidates = streams.filter(s => s.status === 'running' && s.target === 'HLS'
      && /^[\w-]{1,128}$/.test(s.id)).sort((a, b) => b.startedAt - a.startedAt);
    for (const { id, startedAt, output } of candidates) {
      const playlist = '/hls/' + id + '/index.m3u8';
      const result = await upstream(playlist);
      const text = await result.text();
      if (!result.ok || !text.startsWith('#EXTM3U') || !/^segment-\d+\.ts$/m.test(text)) continue;
      const { width, height, fps } = output;
      return { room: { live: true, id, startedAt, width, height, fps, playlist }, manifest: Buffer.from(text) };
    }
    return { room: offline };
  }

  function refresh() {
    if (Date.now() - checkedAt < 500) return;
    pending ??= discover().catch(() => ({ room: offline })).then(next => {
      const changed = room.id !== next.room.id || room.startedAt !== next.room.startedAt;
      room = next.room;
      manifest = next.manifest;
      if (changed) {
        likes = 0;
        messages = []; chats = []; taps = [];
        broadcast(init());
      }
      checkedAt = Date.now();
      pending = null;
    });
    return pending;
  }

  function subscribe(res) {
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'X-Accel-Buffering': 'no' });
    clients.add(res);
    res.write(frame(init()));
    broadcast({ type: 'viewers', viewers: clients.size }, res);
    res.once('close', () => {
      clients.delete(res);
      broadcast({ type: 'viewers', viewers: clients.size });
    });
  }

  function interact(path, body, res) {
    if (!room.live) throw new ApiError(409, '直播尚未开始');
    const time = Date.now();
    const chat = path === '/api/chat';
    const recent = chat ? chats : taps;
    while (recent[0] <= time - (chat ? 5000 : 1000)) recent.shift();
    if (recent.length >= (chat ? 5 : 20)) throw new ApiError(429, '操作太频繁，请稍后再试');
    if (!chat) {
      if (Object.keys(body).length) throw new ApiError(400, '点赞请求须为空对象');
      recent.push(time);
      broadcast({ type: 'likes', likes: ++likes });
      return send(res, 200, { likes });
    }
    const name = field(body.name, '昵称', 20);
    const text = field(body.text, '评论', 120);
    recent.push(time);
    const message = { id: randomUUID(), name, text, time };
    messages.push(message);
    if (messages.length > 50) messages.shift();
    broadcast({ type: 'message', message });
    send(res, 200, { message });
  }

  async function route(req, res) {
    const { host, origin } = req.headers;
    const suffix = req.socket.localPort === 80 ? '' : ':' + req.socket.localPort;
    if (site) {
      if (await site.handle(req, res)) return;
    } else if (!['127.0.0.1' + suffix, 'localhost' + suffix].includes(host)
        || (origin && origin !== 'http://' + host)
      || (['cross-site', 'same-site'].includes(req.headers['sec-fetch-site'])
        && !(req.method === 'GET' && req.url === '/' && req.headers['sec-fetch-mode'] === 'navigate')))
      throw new ApiError(403, '只允许同源本机请求');
    const path = req.url.split('?')[0];
    const read = req.method === 'GET' || req.method === 'HEAD';
    if (read && assets.has(path)) {
      if (!showroom && path.startsWith('/showroom/')) throw new ApiError(404, '未安装 3D 展厅资源');
      const [file, type] = assets.get(path);
      if (path === '/showroom/') res.setHeader('Content-Security-Policy', showroomCsp);
      else if (file.startsWith('room/showroom/assets/')) return showroomAsset(req, res, file, type);
      let content = await readFile(join(root, file));
      if (path === '/showroom/' && site?.inquiries)
        content = Buffer.from(content.toString().replace('<body>', '<body data-inquiries>'));
      return send(res, 200, content, type);
    }
    if (site?.inquiries && showroom && path === '/api/inquiries' && req.method === 'POST') {
      if (req.url !== path) throw new ApiError(400, '咨询接口不接受网址参数');
      return send(res, 200, await site.inquiries.submit(await json(req), req.headers['x-real-ip']));
    }
    if (req.method === 'POST' && (path === '/api/chat' || path === '/api/like')) {
      const body = await json(req);
      await refresh();
      return interact(path, body, res);
    }
    const hls = path.match(/^\/hls\/([\w-]{1,128})\/(index\.m3u8|segment-\d+\.ts)$/);
    if (read && (hls || ['/api/room', '/api/events', '/api/preview.jpg'].includes(path))) {
      await refresh();
      if (res.destroyed) return;
      if (path === '/api/room') return send(res, 200, { ...room, title, channel, showroom });
      if (path === '/api/events' && req.method === 'GET') return subscribe(res);
      if (room.live && path === room.playlist) return send(res, 200, manifest, 'application/vnd.apple.mpegurl');
      if (room.live && (path === '/api/preview.jpg' || hls?.[1] === room.id)) {
        const { id, startedAt } = room;
        const response = await upstream(hls ? path : '/api/streams/' + room.id + '/preview.jpg');
        const body = Buffer.from(await response.arrayBuffer());
        if (response.ok && id === room.id && startedAt === room.startedAt)
          return hls ? segment(req, res, body) : send(res, 200, body, 'image/jpeg');
      }
    }
    throw new ApiError(404, '资源不存在或尚未生成');
  }

  const server = createServer((req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', roomCsp);
    route(req, res).catch(error => {
      if (res.destroyed || res.headersSent) return;
      if (error instanceof ApiError) return send(res, error.status, { error: error.message });
      if (error instanceof SyntaxError) return send(res, 400, { error: '请检查 JSON 格式' });
      if (error.code === 'ENOENT') return send(res, 404, { error: '资源不存在' });
      send(res, 502, { error: '暂时无法获取直播内容' });
    });
  });
  const poll = setInterval(() => { if (clients.size) refresh(); }, 1000).unref();
  const heartbeat = setInterval(() => broadcast(), 15000).unref();
  server.once('close', () => { clearInterval(poll); clearInterval(heartbeat); });
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const server = createRoom();
  server.once('error', error => {
    console.error(error.code === 'EADDRINUSE' ? '观众端端口已占用，请更改 ROOM_PORT' : '启动失败 ' + error.code);
    process.exitCode = 1;
  });
  server.listen(roomPort, '127.0.0.1', () => {
    console.log('直播间 http://127.0.0.1:' + server.address().port);
  });
}
