// 用本机 FFmpeg 充当 RTMP 接收端，整个测试无需平台推流码。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { ffmpegPath, root } from '../src/config.mjs';

const host = '127.0.0.1';
const children = [];

async function freePort() {
  const server = createServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject).listen(0, host, resolve);
  });
  const { port } = server.address();
  await new Promise(resolve => server.close(resolve));
  return port;
}

function launch(command, args, env = process.env) {
  const child = spawn(command, args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
  const state = { child, stdout: '', stderr: '' };
  state.closed = new Promise(resolve => child.once('close', resolve));
  child.on('error', error => { state.error = error; });
  for (const key of ['stdout', 'stderr']) {
    child[key].setEncoding('utf8').on('data', chunk => {
      state[key] = (state[key] + chunk).slice(-65536);
    });
  }
  children.push(state);
  return state;
}

async function until(predicate, message, timeout = 15000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    for (const { child, error } of children) {
      if (error) throw error;
      if (child.exitCode !== null || child.signalCode) throw new Error('子进程提前退出');
    }
    if (await predicate()) return;
    await sleep(100);
  }
  throw new Error(message);
}

const dataDir = await mkdtemp(join(tmpdir(), 'live-rtmp-'));
try {
  const port = await freePort();
  let rtmpPort = await freePort();
  while (rtmpPort === port) rtmpPort = await freePort();
  const destination = `rtmp://${host}:${rtmpPort}/live/test`;
  const api = `http://${host}:${port}/api/streams`;
  const listen = () => launch(ffmpegPath, [
    '-hide_banner', '-nostdin', '-listen', '1', '-i', destination,
    '-map', '0:v:0', '-map', '0:a:0', '-c', 'copy', '-flush_packets', '1', '-f', 'framecrc', 'pipe:1',
  ]);
  const receiver = listen();
  launch(process.execPath, [join(root, 'src/server.mjs')], {
    ...process.env, PORT: String(port), DATA_DIR: dataDir, FFMPEG_PATH: ffmpegPath,
  });

  async function request(path = '', body) {
    const response = await fetch(api + path, {
      method: body ? 'POST' : 'GET',
      headers: body ? { 'Content-Type': 'application/json' } : {},
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(8000),
    });
    const result = await response.json();
    assert.ok(!JSON.stringify(result).includes('/live/test'), '响应或日志中发现推流路径');
    assert.ok(response.ok, `HTTP ${response.status} ${JSON.stringify(result)}`);
    return result;
  }

  await until(() => request().catch(error => {
    if (error.cause?.code !== 'ECONNREFUSED') throw error;
  }), '服务启动超时');
  const { stream } = await request('', {
    name: '集成测试', source: { type: 'test' }, profile: '360p', destination,
  });
  assert.ok(stream.id);

  // framecrc 的流头记录编解码器，后面的每行对应一个实际收到的数据包。
  await until(() => /^0,.*\n/m.test(receiver.stdout) && /^1,.*\n/m.test(receiver.stdout),
    '未收到完整的 RTMP 音视频流');
  assert.match(receiver.stdout, /^#codec_id\s+0:\s*h264\b/m);
  assert.match(receiver.stdout, /^#codec_id\s+1:\s*aac\b/m);

  // 模拟对端突然掉线，等服务确认断流后在原端口恢复接收。
  receiver.child.kill('SIGKILL');
  await receiver.closed;
  children.splice(children.indexOf(receiver), 1);
  await until(async () => (await request('/' + stream.id)).stream.retries > 0, '服务未发现 RTMP 断流');
  const resumed = listen();
  await until(() => /^0,.*\n/m.test(resumed.stdout) && /^1,.*\n/m.test(resumed.stdout),
    '重试后未能恢复推流');
  assert.equal((await request('/' + stream.id)).stream.status, 'running');
  console.log('断流重试通过，接收端重启后已恢复音视频。');

  await request(`/${stream.id}/stop`, {});
  const { streams } = await request();
  assert.equal(streams.find(item => item.id === stream.id)?.status, 'stopped');
  console.log('RTMP 验证通过，已收到 H.264 视频包和 AAC 音频包，推流任务已停止。');
} catch (error) {
  for (const { stderr } of children) if (stderr) console.error(stderr.slice(-2500));
  throw error;
} finally {
  for (const { child, closed } of children.reverse()) {
    if (child.pid && child.exitCode === null && !child.signalCode) {
      child.kill('SIGTERM');
      const timer = setTimeout(() => child.kill('SIGKILL'), 4000);
      await closed;
      clearTimeout(timer);
    }
  }
  await rm(dataDir, { recursive: true, force: true });
}
