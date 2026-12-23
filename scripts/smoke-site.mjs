// 用回环地址模拟 HTTPS 网关，不读取现有账号、素材和推流任务。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { chmod, mkdtemp, readFile, rm } from 'node:fs/promises';
import { request } from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { initializeAdmin } from '../src/admin-auth.mjs';

const host = '127.0.0.1';
const site = new URL('https://live.example.test');
const temp = await mkdtemp(resolve(tmpdir(), 'live-site-'));
const config = join(temp, 'admin.json');
let child, closed, roomPort;

async function freePort() {
  const server = createServer().listen(0, host);
  await once(server, 'listening');
  const { port } = server.address();
  await new Promise(resolve => server.close(resolve));
  return port;
}

// 不跟随跳转，不自动携带 Cookie。断言和错误消息只使用路由和状态码。
async function check(path, status, {
  method = 'GET', cookie, origin = site.origin, form, port = roomPort,
} = {}) {
  const headers = port === roomPort
    ? { Host: site.host, 'X-Real-IP': host, 'X-Forwarded-Proto': 'https' }
    : { Host: host + ':' + port };
  if (cookie) headers.Cookie = cookie;
  let body;
  if (method !== 'GET') {
    headers.Origin = origin;
    headers['Content-Type'] = form ? 'application/x-www-form-urlencoded'
      : method === 'PUT' ? 'application/octet-stream' : 'application/json';
    body = form ? new URLSearchParams(form).toString() : '{}';
    headers['Content-Length'] = Buffer.byteLength(body);
  }
  const req = request({ host, port, path, method, headers, agent: false, signal: AbortSignal.timeout(5000) });
  const received = once(req, 'response');
  req.end(body);
  const [res] = await received;
  res.setEncoding('utf8');
  let text = '';
  for await (const chunk of res) text += chunk;
  assert.ok([status].flat().includes(res.statusCode), `${method} ${path} 返回 HTTP ${res.statusCode}，预期 ${status}`);
  return { headers: res.headers, text };
}

async function waitForSite() {
  for (let n = 0; n < 100; n++) {
    assert.ok(child.exitCode === null && !child.signalCode, '公网服务提前退出');
    try { return await check('/', 200); }
    catch (error) { if (error.code !== 'ECONNREFUSED') throw error; }
    await sleep(100);
  }
  assert.fail('等待公网服务启动超时');
}

try {
  await chmod(temp, 0o700);
  await initializeAdmin(config);
  const form = JSON.parse(await readFile(config, 'utf8'));
  const port = await freePort();
  do { roomPort = await freePort(); } while (roomPort === port);
  child = spawn(process.execPath, [fileURLToPath(new URL('../src/start.mjs', import.meta.url)), '--site'], {
    stdio: 'ignore',
    env: {
      PATH: process.env.PATH, PORT: String(port), ROOM_PORT: String(roomPort),
      DATA_DIR: join(temp, 'data'), ADMIN_CONFIG: config, PUBLIC_ORIGIN: site.origin, LIVE_FILE: '',
    },
  });
  closed = new Promise(resolve => child.once('close', resolve));
  await once(child, 'spawn');
  assert.ok((await waitForSite()).text.includes('<video'), '首页应为观众直播间');
  assert.ok(/"live"\s*:\s*false/.test((await check('/api/room', 200)).text), '观众端应处于未开播状态');
  assert.ok((await check('/admin', 308)).headers.location === '/admin/', '管理入口跳转错误');
  const login = await check('/admin/', 200);
  assert.ok(login.text.includes('action="/admin/login"') && login.text.includes('type="password"'), '缺少登录表单');
  for (const path of ['/admin/api/health', '/admin/api/media', '/admin/api/streams', '/admin/app.mjs']) {
    await check(path, 401);
  }
  await check('/admin/api/media/test.mp4', 401, { method: 'PUT' });
  await check('/admin/api/streams', 401, { method: 'POST' });
  await check('/admin/api/streams', 403, { method: 'POST', origin: 'https://other.example.test' });
  await check('/admin/login', 401, { method: 'POST', form: { ...form, password: 'incorrect' } });
  const result = await check('/admin/login', 303, { method: 'POST', form });
  const [cookie, ...attributes] = (result.headers['set-cookie']?.[0] || '').split(/;\s*/);
  assert.ok(/^[\w-]+=.+/.test(cookie), '未签发会话');
  for (const flag of ['Secure', 'HttpOnly', 'SameSite=Strict', 'Path=/admin/']) {
    assert.ok(attributes.includes(flag), '缺少会话属性 ' + flag);
  }
  assert.ok((await check('/admin/', 200, { cookie })).text.includes('app.mjs'), '登录后未进入工作台');
  await check('/admin/app.mjs', 200, { cookie });
  const health = await check('/admin/api/health', 200, { cookie });
  assert.ok(health.headers['content-type']?.startsWith('application/json') && health.text.includes('"profiles"'));
  await check('/admin/api/media', 200, { cookie });
  await check('/admin/api/streams', 200, { cookie });
  const denied = [403, 404, 405];
  await check('/api/media/test.mp4', denied, { method: 'PUT' });
  await check('/api/streams', denied, { method: 'POST' });
  for (const path of ['/api/streams', '/api/media', '/api/health', '/admin.json']) await check(path, denied);
  await check('/admin/admin.json', denied, { cookie });
  await check('/api/streams', 403, { port });
  await check('/admin/logout', 303, { method: 'POST', cookie });
  await check('/admin/api/health', 401, { cookie });
  console.log('公网模式验证通过，已检查公开直播间、管理登录和退出、会话属性及接口隔离。');
} finally {
  try {
    if (child?.pid && child.exitCode === null && !child.signalCode) {
      child.kill('SIGTERM');
      const timer = setTimeout(() => child.kill('SIGKILL'), 4000).unref();
      await closed;
      clearTimeout(timer);
    }
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}
