// 独立的控制台和观众端，两个端口均由系统随机分配。
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { createRoom } from '../src/room.mjs';
import { createApp } from '../src/server.mjs';

const host = '127.0.0.1';
const stop = new AbortController();
const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(35000)]);
const dataDir = await mkdtemp(join(tmpdir(), 'live-room-'));
let app, room, admin, audience;

async function request(base, path, body, origin = base) {
  const url = new URL(path, base);
  assert.equal(url.origin, base, '播放地址必须保留在观众端');
  return fetch(url, {
    signal, redirect: 'error', method: body ? 'POST' : 'GET',
    headers: body ? { Origin: origin, 'Content-Type': 'application/json' } : {},
    body: JSON.stringify(body),
  });
}

async function json(base, path, body) {
  const res = await request(base, path, body);
  assert.ok(res.ok, `${path} HTTP ${res.status}`);
  return res.json();
}

function checkPublicData(data) {
  assert.doesNotMatch(JSON.stringify(data), /"(?:loop|source|file|destination|target|metrics|output|events)":/,
    '观众接口泄露了推流任务内部字段');
}

async function checkShowroom() {
  const home = await request(audience, '/');
  const policy = home.headers.get('content-security-policy').split('; ');
  assert.ok(policy.includes("frame-src 'self'") && policy.includes("frame-ancestors 'none'"));
  assert.ok(!policy.some(rule => rule.includes('wasm-unsafe-eval')));
  const html = await home.text();
  assert.match(html, /<button id="carKey"[^>]*小钥匙/);
  assert.equal(html.match(/<video\b/g)?.length, 1, '直播和悬浮窗应复用播放器');
  assert.doesNotMatch(html, /<iframe\b|model\.glb|viewer\.js/, '进入直播间不应预加载展厅');

  const { showroom } = await json(audience, '/api/room');
  assert.equal(showroom, existsSync(new URL('../room/showroom/assets/model.glb.gz', import.meta.url)));
  const page = await request(audience, '/showroom/');
  if (!showroom) {
    assert.equal(page.status, 404);
    await page.body.cancel();
    console.log('未初始化展厅子模块，已验证不提供看车入口。');
    return;
  }
  assert.equal(page.status, 200);
  const viewerPolicy = page.headers.get('content-security-policy').split('; ');
  for (const rule of ["frame-ancestors 'self'", "frame-src 'none'", "script-src 'self' 'wasm-unsafe-eval'",
    "style-src 'self' 'unsafe-inline'", "img-src 'self' blob: data:", "connect-src 'self' blob: data:"]) {
    assert.ok(viewerPolicy.includes(rule), '展示页缺少 CSP 限制 ' + rule);
  }
  assert.match(await page.text(), /viewer\.js/);
  for (const [file, type] of [['viewer.js', 'text/javascript'], ['poster.png', 'image/png']]) {
    const res = await fetch(audience + '/showroom/' + file, { method: 'HEAD', signal, redirect: 'error' });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type').split(';')[0], type);
    assert.ok(Number(res.headers.get('content-length')) > 0);
  }
  for (const file of ['model.glb.gz', 'studio.hdr.gz']) {
    const path = '/showroom/' + file;
    const res = await request(audience, path);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'application/gzip');
    assert.equal(res.headers.get('content-encoding'), null);
    // 完整解压并核对文件头与长度，只在内存中保留头部。
    let bytes = 0;
    const header = Buffer.alloc(12);
    for await (const chunk of res.body.pipeThrough(new DecompressionStream('gzip'))) {
      if (bytes < header.length) header.set(chunk.subarray(0, header.length - bytes), bytes);
      bytes += chunk.length;
    }
    if (file === 'model.glb.gz') {
      assert.equal(header.toString('ascii', 0, 4), 'glTF');
      assert.equal(header.readUInt32LE(4), 2);
      assert.equal(header.readUInt32LE(8), bytes);
    } else assert.equal(header.toString('ascii', 0, 10), '#?RADIANCE');
    const etag = res.headers.get('etag');
    assert.ok(etag);
    const cached = await fetch(audience + path, { signal, redirect: 'error', headers: { 'If-None-Match': etag } });
    assert.equal(cached.status, 304);
  }
  for (const path of ['/showroom/index.html', '/showroom/viewer.js.map', '/showroom/model.glb', '/showroom/..%2froom.mjs']) {
    const res = await request(audience, path);
    assert.equal(res.status, 404, '展示页未限制资源路径 ' + path);
    await res.body.cancel();
  }
}

async function waitForLive(live) {
  for (let i = 0; i < 75; i++) {
    const state = await json(audience, '/api/room');
    checkPublicData(state);
    if (state.live === live) return state;
    await sleep(200, null, { signal });
  }
  assert.fail(live ? '等待开播超时' : '等待下播超时');
}

async function checkMedia(playlist) {
  const url = new URL(playlist, audience);
  // 编码开始到首个分片落盘还需要约一个 GOP。
  for (let i = 0; i < 40; i++) {
    const res = await request(audience, url);
    const text = await res.text();
    if (res.ok) {
      assert.match(text, /^#EXTM3U/);
      const segment = text.split(/\r?\n/).find(line => /^[^#].*\.ts(?:\?|$)/.test(line));
      if (segment) {
        const ts = await request(audience, new URL(segment, url));
        assert.ok(ts.ok, `分片 HTTP ${ts.status}`);
        const bytes = new Uint8Array(await ts.arrayBuffer());
        assert.ok(bytes.length > 188 && bytes[0] === 0x47 && bytes[188] === 0x47, '无效的 MPEG-TS');
        const preview = await request(audience, '/api/preview.jpg');
        assert.ok(preview.ok, `预览图 HTTP ${preview.status}`);
        assert.equal(Buffer.from(await preview.arrayBuffer()).readUInt16BE(), 0xffd8);
        return;
      }
    }
    await sleep(200, null, { signal });
  }
  assert.fail('未收到观众端 HLS 分片');
}

// 按行解析 SSE，保留跨网络分块的 UTF-8 字符和不完整行。
async function* events() {
  const res = await request(audience, '/api/events');
  assert.ok(res.ok);
  assert.match(res.headers.get('content-type'), /^text\/event-stream/);
  let pending = '';
  for await (const chunk of res.body.pipeThrough(new TextDecoderStream())) {
    const lines = (pending + chunk).split('\n');
    pending = lines.pop();
    for (const line of lines) {
      if (!line.startsWith('data:')) continue;
      const event = JSON.parse(line.slice(5));
      checkPublicData(event);
      yield event;
    }
  }
}

async function next(viewer, type, matches = () => true) {
  for (;;) {
    const { done, value } = await viewer.next();
    assert.ok(!done, `等待 ${type} 时 SSE 连接意外结束`);
    if (value.type === type && matches(value)) return value;
  }
}

const viewers = [events(), events()];
try {
  app = await createApp({ dataDir });
  await app.listen(0);
  const upstreamPort = app.server.address().port;
  admin = `http://${host}:${upstreamPort}`;
  room = createRoom({ upstreamPort });
  room.listen(0, host);
  await once(room, 'listening', { signal });
  audience = `http://${host}:${room.address().port}`;
  await checkShowroom();

  const { stream } = await json(admin, '/api/streams', {
    name: '测试', source: { type: 'test' }, profile: '360p',
  });
  const state = await waitForLive(true);
  assert.equal(state.id, stream.id);
  assert.equal(state.startedAt, stream.startedAt);
  assert.deepEqual([state.width, state.height, state.fps], [360, 640, 25]);
  assert.ok(state.playlist);
  await checkMedia(state.playlist);

  const stopPath = `/api/streams/${stream.id}/stop`;
  for (const [path, body] of [['/api/streams'], [stopPath, {}]]) {
    const res = await request(audience, path, body);
    assert.ok([403, 404, 405].includes(res.status), `观众端未隔离 ${path}`);
    await res.body?.cancel();
  }
  const cross = await request(audience, '/api/like', {}, admin);
  assert.equal(cross.status, 403, '观众端应拒绝跨源请求');
  await cross.body?.cancel();

  for (const [index, viewer] of viewers.entries()) {
    const init = await next(viewer, 'init');
    assert.equal(init.id, stream.id);
    assert.equal(init.viewers, index + 1);
    assert.equal(init.likes, 0);
    assert.deepEqual(init.messages, []);
  }
  await next(viewers[0], 'viewers', event => event.viewers === 2);
  const chat = { name: '观众甲', text: '画面和声音都正常！' };
  const { message } = await json(audience, '/api/chat', chat);
  assert.ok(message.id && message.time);
  assert.deepEqual([message.name, message.text], [chat.name, chat.text]);
  const { likes } = await json(audience, '/api/like', {});
  assert.equal(likes, 1);
  for (const viewer of viewers) {
    assert.deepEqual((await next(viewer, 'message')).message, message);
    assert.equal((await next(viewer, 'likes')).likes, likes);
  }
  await json(admin, stopPath, {});
  await waitForLive(false);
  for (const viewer of viewers) assert.equal((await next(viewer, 'init')).id, null);
  console.log('直播间验证通过，已检查展厅可用状态、HLS、预览图、接口隔离、双端在线人数、评论、点赞和下播。');
} finally {
  stop.abort();
  await Promise.allSettled(viewers.map(viewer => viewer.return()));
  try {
    if (room?.listening) {
      const closed = once(room, 'close');
      room.close();
      room.closeAllConnections();
      await closed;
    }
  } finally {
    try { await app?.close(); }
    finally { await rm(dataDir, { recursive: true, force: true }); }
  }
}
