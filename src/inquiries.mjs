import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ApiError } from './config.mjs';

const day = 86400000;
const intents = ['了解报价', '预约试驾', '车型咨询'];
const pageSize = 20;

function validate(body) {
  const { method, intent, consent } = body;
  if (consent !== true) throw new ApiError(400, '请先同意本次咨询的联系授权');
  if (!intents.includes(intent) || !['phone', 'wechat'].includes(method)
      || typeof body.contact !== 'string' || Object.keys(body).length !== 4)
    throw new ApiError(400, '请检查咨询内容和联系方式');
  let contact = body.contact.trim();
  if (method === 'phone') {
    contact = contact.replace(/[ -]/g, '').replace(/^\+86/, '');
    if (!/^1[3-9]\d{9}$/.test(contact)) throw new ApiError(400, '请填写 11 位中国大陆手机号');
  } else if (!/^[a-zA-Z][a-zA-Z0-9_-]{5,19}$/.test(contact)) {
    throw new ApiError(400, '请填写 6 至 20 位、以字母开头的微信号');
  }
  return { method, intent, contact };
}

function summary({ contact, method, id, createdAt, intent, contacted }) {
  const masked = method === 'phone' ? contact.slice(0, 3) + '****' + contact.slice(-4)
    : contact.slice(0, 2) + '***' + contact.slice(-2);
  return { id, createdAt, method, masked, intent, contacted };
}

// 单进程的小型收件箱。密钥和密文都在私有数据目录内，和视频、静态站点分开。
async function openInbox(dir) {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const stat = await lstat(dir);
  if (!stat.isDirectory() || stat.uid !== process.geteuid() || stat.mode & 0o077)
    throw new Error('咨询目录权限无效');
  async function read(path) {
    try {
      const info = await lstat(path);
      if (!info.isFile() || info.nlink !== 1 || info.uid !== process.geteuid() || info.mode & 0o077)
        throw new Error('咨询存储文件权限无效');
      return await readFile(path);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  const path = join(dir, 'inbox.bin'), keyPath = join(dir, 'inbox.key');
  // 进程在原子替换前退出时，尚未确认的临时文件不能成为新数据源。
  await unlink(path + '.tmp').catch(error => { if (error.code !== 'ENOENT') throw error; });
  const encrypted = await read(path);
  let key = await read(keyPath);
  if (!key && !encrypted) {
    key = randomBytes(32);
    await writeFile(keyPath, key, { mode: 0o600, flag: 'wx', flush: true });
  }
  if (key?.length !== 32) throw new Error('咨询密钥不可用');
  let rows = [];
  if (encrypted) {
    const cipher = createDecipheriv('aes-256-gcm', key, encrypted.subarray(0, 12), { authTagLength: 16 });
    cipher.setAuthTag(encrypted.subarray(12, 28));
    rows = JSON.parse(Buffer.concat([cipher.update(encrypted.subarray(28)), cipher.final()]).toString());
  }
  return {
    get rows() { return rows; },
    async save(next) {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      const body = Buffer.concat([cipher.update(JSON.stringify(next)), cipher.final()]);
      const temp = path + '.tmp';
      await writeFile(temp, Buffer.concat([iv, cipher.getAuthTag(), body]),
        { mode: 0o600, flag: 'wx', flush: true });
      await rename(temp, path);
      rows = next;
    },
  };
}

export function createInquiries(dataDir, now = Date.now) {
  const dir = join(dataDir, 'inquiries');
  const attempts = [];
  let inbox, queue = Promise.resolve();

  // 对提交、去重、删除和过期清理排序，写入成功才确认提交。
  function transaction(work) {
    const result = queue.then(async () => {
      inbox ??= await openInbox(dir);
      const cutoff = now() - 30 * day;
      if (inbox.rows.some(r => r.createdAt <= cutoff))
        await inbox.save(inbox.rows.filter(r => r.createdAt > cutoff));
      return work(inbox);
    });
    queue = result.catch(() => {});
    return result.catch(error => {
      if (error instanceof ApiError) throw error;
      inbox = undefined;
      throw new ApiError(503, '咨询服务暂时不可用，请稍后再试');
    });
  }
  function sweep() {
    transaction(() => {}).catch(() => console.error('无法清理过期咨询，请检查私有数据目录'));
  }
  sweep();
  const cleanup = setInterval(sweep, 60000).unref();
  return {
    close() { clearInterval(cleanup); return queue; },
    async submit(body, ip) {
      const input = validate(body);
      const time = now();
      while (attempts.length && time - attempts[0].time >= 60000) attempts.shift();
      if (attempts.length >= 60 || attempts.filter(a => a.ip === ip).length >= 5)
        throw new ApiError(429, '提交过于频繁，请稍后再试');
      attempts.push({ ip, time });
      return transaction(async store => {
        const duplicate = store.rows.some(row => row.method === input.method && row.intent === input.intent
          && row.contact.toLowerCase() === input.contact.toLowerCase() && time - row.createdAt < day);
        if (!duplicate) {
          if (store.rows.length >= 2000) throw new ApiError(503, '咨询收件箱已满，请稍后再试');
          const item = { ...input, id: randomUUID(), createdAt: time, contacted: false, consent: true };
          await store.save([item, ...store.rows]);
        }
        return { ok: true };
      });
    },
    list(page) {
      if (!Number.isSafeInteger(page) || page < 1 || page > 10000) throw new ApiError(400, '页码无效');
      return transaction(({ rows }) => ({
        items: rows.slice((page - 1) * pageSize, page * pageSize).map(summary),
        page, pageSize, total: rows.length,
      }));
    },
    item(id, method, body) {
      return transaction(async store => {
        const row = store.rows.find(r => r.id === id);
        if (!row) throw new ApiError(404, '这条咨询已删除或已过期');
        if (method === 'GET') return { contact: row.contact };
        if (method === 'DELETE') await store.save(store.rows.filter(r => r !== row));
        else if (method === 'PATCH' && typeof body?.contacted === 'boolean' && Object.keys(body).length === 1)
          await store.save(store.rows.map(r => r === row ? { ...r, contacted: body.contacted } : r));
        else throw new ApiError(400, '无效的跟进状态');
        return { ok: true };
      });
    },
  };
}
