import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { promisify } from 'node:util';

const derive = promisify(scrypt);
const params = { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 };
const prefix = `scrypt$${params.N}$${params.r}$${params.p}$`;
const sessionSeconds = 8 * 3600;
const failureWindow = 10 * 60_000;

async function checkDirectory(path) {
  const dir = await lstat(dirname(path));
  if (!dir.isDirectory() || dir.uid !== process.geteuid() || (dir.mode & 0o777) !== 0o700)
    throw new Error('管理员配置目录须由运行用户持有，权限为 700，不能使用符号链接');
}

function strong(password, username) {
  return typeof password === 'string' && password.length >= 16 && password.length <= 128
    && password === password.trim() && !/[\p{Cc}\p{Cs}\uFFFD]/u.test(password)
    && new Set(password).size >= 8 && !password.toLowerCase().includes(username.toLowerCase())
    && [/[a-z]/, /[A-Z]/, /\d/, /[^a-zA-Z0-9]/].filter(re => re.test(password)).length >= 3;
}

export async function initializeAdmin(path) {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await checkDirectory(path);
  const username = 'admin';
  let password;
  do { password = randomBytes(24).toString('base64url'); } while (!strong(password, username));
  await writeFile(path, JSON.stringify({ username, password }, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
}

function decodeHash(value) {
  if (typeof value === 'string' && value.startsWith(prefix)) {
    const fields = value.slice(prefix.length).split('$');
    const [salt, key] = fields.map(text => Buffer.from(text, 'base64url'));
    if (fields.length === 2 && salt.length === 16 && key.length === 32
        && salt.toString('base64url') === fields[0] && key.toString('base64url') === fields[1])
      return { salt, key };
  }
  throw new Error('管理员密码摘要格式错误，请重新导出');
}

// 明文仅在读取本地配置时使用。对外导出和运行中的鉴权器仅保留加盐摘要。
export async function readAdminHash(path) {
  await checkDirectory(path);
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  let config;
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.nlink !== 1 || stat.uid !== process.geteuid()
        || ![0o400, 0o600].includes(stat.mode & 0o777))
      throw new Error('管理员配置须为运行用户持有的独立文件，权限为 600 或 400');
    if (stat.size > 4096) throw new Error('管理员配置文件过大');
    try { config = JSON.parse(await file.readFile('utf8')); }
    catch { throw new Error('管理员配置读取失败，请检查 JSON 格式'); }
  } finally {
    await file.close();
  }
  const { username, password, passwordHash } = config ?? {};
  if (typeof username !== 'string' || !/^[\w.@-]{1,64}$/.test(username) || Object.keys(config).length !== 2)
    throw new Error('管理员配置须包含有效的 username 和 password 或 passwordHash');
  if (passwordHash !== undefined) {
    decodeHash(passwordHash);
    return { username, passwordHash };
  }
  if (!strong(password, username))
    throw new Error('请使用 16 至 128 位强密码，混用大小写字母、数字和符号中的至少三类，避免包含账号');
  const salt = randomBytes(16);
  const key = await derive(password, salt, 32, params);
  return { username, passwordHash: prefix + salt.toString('base64url') + '$' + key.toString('base64url') };
}

function loginPage(error) {
  return `<!doctype html>
<html lang="zh-CN"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>登录直播工作台 · Live Studio</title>
<style>
*{box-sizing:border-box}body{margin:0;font:14px/1.5 -apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif;color:#1d2027;background:radial-gradient(ellipse at 50% 0,#ffefe8,transparent 55%),#f5f6f8}
main{min-height:100vh;min-height:100svh;display:grid;place-items:center;padding:24px 16px}
section{width:min(100%,400px);padding:clamp(26px,7vw,40px);background:white;border:1px solid #e5e7ec;border-radius:22px;box-shadow:0 16px 48px #3f2a1a0c}
header{display:flex;align-items:center;gap:10px;font:700 21px Arial,sans-serif;letter-spacing:-.8px}
h1{font-size:24px;margin:32px 0 24px;letter-spacing:-.5px}label{display:block;font-weight:500;margin:18px 0 8px}
input,button{font:inherit;font-size:16px;width:100%;height:46px;border:1px solid #dfe2e7;border-radius:10px;padding:0 14px}
input:focus{outline:none;border-color:#ff815f;box-shadow:0 0 0 3px #fd562617}
button{margin-top:26px;cursor:pointer;background:#e8461b;color:white;border:0;font-weight:600}button:hover{background:#ce3a13}
p{margin:16px 0 0;color:#b42a10}a{display:block;margin:22px auto 0;width:fit-content;color:#656c79;text-decoration:none}a:hover{text-decoration:underline}
</style></head>
<body><main><section>
<header><svg width="36" height="36" viewBox="0 0 40 40" aria-hidden="true"><rect width="40" height="40" rx="12" fill="#ff572e"/><path d="M8 17v6m6-11v16m6-21v26m6-19v12m6-9v6" stroke="white" stroke-width="3.5" stroke-linecap="round"/></svg>Live Studio</header>
<h1>登录直播工作台</h1>
<form method="post" action="/admin/login">
<label for="username">管理员账号</label>
<input id="username" name="username" autocomplete="username" autocapitalize="none" spellcheck="false" maxlength="64" required>
<label for="password">密码</label>
<input type="password" id="password" name="password" autocomplete="current-password" maxlength="128" required>
${error ? '<p role="alert">' + error + '</p>' : ''}
<button type="submit">登录</button></form>
<a href="/">← 返回直播间</a>
</section></main></body></html>`;
}

function finish(res, status, message, form = false) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
  res.setHeader('Content-Type', (form ? 'text/html' : 'application/json') + '; charset=utf-8');
  res.writeHead(status);
  res.end(form ? loginPage(message) : message ? JSON.stringify({ error: message }) : '');
  return false;
}

async function readForm(req) {
  if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/x-www-form-urlencoded')
    return 415;
  if (Number(req.headers['content-length']) > 2048) return 413;
  const chunks = [];
  let length = 0;
  const timer = setTimeout(() => req.destroy(), 10_000).unref();
  try {
    for await (const chunk of req.iterator({ destroyOnReturn: false })) {
      length += chunk.length;
      if (length > 2048) return 413;
      chunks.push(chunk);
    }
  } finally {
    clearTimeout(timer);
  }
  const form = new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
  const username = form.get('username'), password = form.get('password');
  if (form.size !== 2 || !username || !password || username.length > 64 || password.length > 128) return 400;
  return { username, password };
}

const userDigest = user => createHash('sha256').update(user).digest();

export async function createAdminAuth(configPath, { secure = true } = {}) {
  const { username, passwordHash } = await readAdminHash(configPath);
  const expected = userDigest(username);
  const { key, salt } = decodeHash(passwordHash);
  const sessions = new Map(), attempts = new Map();
  let inFlight = 0;

  function redirect(res, token) {
    res.setHeader('Set-Cookie', `live_admin=${token}; Path=/admin/; Max-Age=${token ? sessionSeconds : 0}; HttpOnly; SameSite=Strict${secure ? '; Secure' : ''}`);
    res.setHeader('Location', '/admin/');
    return finish(res, 303);
  }

  return async function authorize(req, res) {
    const path = req.url.split('?')[0];
    const token = req.headers.cookie?.match(/(?:^|;\s*)live_admin=([\w-]{43})(?=;|$)/)?.[1];
    const active = sessions.get(token) > Date.now();
    if (!active) sessions.delete(token);
    if (req.method === 'POST' && path === '/admin/logout' && active) {
      sessions.delete(token);
      return redirect(res, '');
    }
    if (req.method !== 'POST' || path !== '/admin/login') {
      if (active) return true;
      if (path === '/admin/' && ['GET', 'HEAD'].includes(req.method)) return finish(res, 200, '', true);
      return finish(res, 401, '请先登录');
    }

    const form = await readForm(req);
    if (typeof form === 'number') return finish(res, form, '请检查账号和密码后重试', true);
    // 网关总是以可信来源地址重写 X-Real-IP。限制并行的 scrypt 运算及失败记录的总数。
    const ip = req.headers['x-real-ip'] || req.socket.remoteAddress;
    const now = Date.now();
    for (const [id, record] of attempts) if (record.until <= now) attempts.delete(id);
    const record = attempts.get(ip) ?? { count: 0, until: now + failureWindow };
    if (record.count >= 5 || inFlight >= 2 || (!attempts.has(ip) && attempts.size >= 1024)) {
      res.setHeader('Retry-After', record.count >= 5 ? Math.ceil((record.until - now) / 1000) : 5);
      return finish(res, 429, '登录请求过于频繁，请稍后重试', true);
    }
    attempts.set(ip, record);
    record.count++;
    inFlight++;
    try {
      const candidate = await derive(form.password, salt, 32, params);
      const validPassword = timingSafeEqual(candidate, key);
      const validUser = timingSafeEqual(userDigest(form.username), expected);
      if (!validUser || !validPassword) return finish(res, 401, '账号或密码错误', true);
    } finally {
      inFlight--;
    }
    attempts.delete(ip);
    sessions.delete(token);
    if (sessions.size >= 64) sessions.delete(sessions.keys().next().value);
    const next = randomBytes(32).toString('base64url');
    sessions.set(next, Date.now() + sessionSeconds * 1000);
    return redirect(res, next);
  };
}
