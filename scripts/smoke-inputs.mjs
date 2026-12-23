// 只用本机临时目录和回环地址，验证文件和实时输入都能产出可解码的 HLS。
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createSocket } from 'node:dgram';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { ffmpegPath, root } from '../src/config.mjs';
import { createApp } from '../src/server.mjs';

const input = ['-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=25'];
const flags = ['-nostdin', '-hide_banner', '-loglevel', 'error'];
const dataDir = await mkdtemp(join(tmpdir(), 'live-inputs-'));
let app, base;

async function request(path, method = 'GET', body) {
  const binary = Buffer.isBuffer(body);
  const response = await fetch(base + path, {
    method, body: binary ? body : JSON.stringify(body),
    headers: { 'Content-Type': binary ? 'application/octet-stream' : 'application/json' },
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) throw new Error(`${path} HTTP ${response.status} ${await response.text()}`);
  return response;
}

async function checkOutput(id, expectSound) {
  const playlist = `/hls/${id}/index.m3u8`;
  for (let i = 0; i < 75; i++) {
    await sleep(200);
    const response = await fetch(base + playlist, { signal: AbortSignal.timeout(3000) });
    if (response.status === 404) continue;
    assert.ok(response.ok, `HLS HTTP ${response.status}`);
    const segment = (await response.text()).match(/^segment-\d+\.ts$/m)?.[0];
    if (!segment) continue;
    const ts = await request(`/hls/${id}/${segment}`);
    // 解码而非仅检查容器头。素材仅有 15 帧，第二秒仍有画面才算循环成功。
    const crc = execFileSync(ffmpegPath, [
      ...flags, '-xerror', '-f', 'mpegts', '-i', 'pipe:0', '-map', '0:v:0',
      '-map', '0:a:0', '-c:a', 'pcm_s16le', '-f', 'framecrc', 'pipe:1',
    ], { input: Buffer.from(await ts.arrayBuffer()), encoding: 'utf8', timeout: 5000 });
    assert.ok(crc.match(/^0,/gm)?.length > 25, '视频不足一秒');
    const audio = [...crc.matchAll(/^1,.*?0x([0-9a-f]+)/gm)];
    assert.ok(audio.length, '缺少音频帧');
    assert.equal(audio.some(match => parseInt(match[1], 16) !== 0), expectSound, '音频内容异常');
    const preview = await request(`/api/streams/${id}/preview.jpg`);
    assert.equal(Buffer.from(await preview.arrayBuffer()).readUInt16BE(), 0xffd8);
    return;
  }
  const state = await request(`/api/streams/${id}`);
  throw new Error(`等待 HLS 分片超时，任务状态 ${await state.text()}`);
}

async function run(source) {
  const result = await request('/api/streams', 'POST', {
    name: `测试 ${source.type}`, source, profile: '360p', destination: null,
  });
  const { stream: { id } } = await result.json();
  let sender;
  try {
    if (source.type === 'udp') {
      const collision = await fetch(base + '/api/streams', {
        method: 'POST', headers: { 'Content-Type':'application/json' },
        body: JSON.stringify({ name: '同端口冲突', source }),
      });
      assert.equal(collision.status, 409);
      sender = spawn(process.execPath, [join(root, 'scripts/demo-avatar.mjs'), String(source.port)],
        { stdio: ['ignore', 'ignore', 'inherit'] });
      await once(sender, 'spawn');
    }
    await checkOutput(id, source.type === 'udp');
    const deleting = await fetch(base + '/api/streams/' + id, { method: 'DELETE' });
    assert.equal(deleting.status, 409, '不应删除运行中的任务');
    await request(`/api/streams/${id}/stop`, 'POST', {});
    await request(`/api/streams/${id}`, 'DELETE');
  } finally {
    if (sender?.pid && sender.exitCode === null && !sender.signalCode) {
      sender.kill('SIGTERM');
      await once(sender, 'close');
    }
  }
}

try {
  app = await createApp({ dataDir });
  await app.listen(0);
  base = `http://127.0.0.1:${app.server.address().port}`;
  const crossOrigin = await fetch(base + '/api/streams', {
    method: 'POST', headers: { Origin: 'https://example.org', 'Content-Type':'application/json' },
    body: JSON.stringify({ name:'跨站请求', source:{ type:'test' } }),
  });
  assert.equal(crossOrigin.status, 403);
  assert.deepEqual((await (await request('/api/streams')).json()).streams, []);
  const fixture = join(dataDir, 'silent.mp4');
  execFileSync(ffmpegPath, [...flags, ...input, '-frames:v', '15', '-an', '-c:v', 'libx264', fixture],
    { timeout: 5000 });
  const upload = await request('/api/media/' + encodeURIComponent('无声.mp4'), 'PUT', await readFile(fixture));
  const { file } = await upload.json();
  const duplicate = await fetch(base + '/api/media/' + encodeURIComponent(file.name), {
    method:'PUT', body:await readFile(fixture),
  });
  assert.equal(duplicate.status, 409, '不得覆盖同名文件');
  await run({ type: 'file', file: file.name, loop: true });
  console.log('文件推流通过，已验证上传、循环播放、补静音和预览图。');
  const created = await request('/api/streams', 'POST', {
    name: '单次短片', source: { type:'file', file:file.name, loop:false }, profile:'360p', orientation:'portrait',
  });
  const { stream } = await created.json();
  assert.equal(stream.output.width, 360);
  const path = '/api/streams/' + stream.id;
  let state;
  for (let i = 0; i < 50; i++) {
    state = (await (await request(path)).json()).stream.status;
    if (state === 'completed') break;
    await sleep(150);
  }
  assert.equal(state, 'completed');
  const url = '/hls/' + stream.id + '/index.m3u8';
  assert.match(await (await request(url)).text(), /#EXT-X-ENDLIST/);
  await request(path, 'DELETE');
  assert.equal((await fetch(base + url)).status, 404);
  console.log('单次播放通过，短片自然结束后仍可读取 HLS 尾段。');

  const socket = createSocket('udp4');
  socket.bind(0, '127.0.0.1');
  await once(socket, 'listening');
  const { port } = socket.address();
  await new Promise(resolve => socket.close(resolve));
  await run({ type: 'udp', port });
  console.log('实时推流通过，已验证本机 MPEG-TS 输入、非静音音轨和预览图。');
} finally {
  try {
    await app?.close();
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
}
