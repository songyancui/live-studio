import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createInquiries } from '../src/inquiries.mjs';

const day = 86400000;
const ip = '192.0.2.1';
const sample = () => ({
  method: 'wechat', contact: 'Test_' + randomUUID().slice(0, 8), intent: '了解报价', consent: true,
});

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'live-inquiries-'));
  const clock = { time: Date.now() };
  const open = () => createInquiries(root, () => clock.time);
  let store = open();
  t.after(async () => {
    await store.close();
    await rm(root, { recursive: true, force: true });
  });
  return {
    dir: join(root, 'inquiries'), clock,
    get store() { return store; },
    async restart() {
      await store.close();
      store = open();
    },
  };
}

test('并发提交同一微信号时忽略大小写，同意向 24 小时内只保留一条', async t => {
  const { store, clock } = await fixture(t);
  const row = sample();
  const duplicate = { ...row, contact: row.contact.toUpperCase() };
  const replies = await Promise.all([row, duplicate, row].map(data => store.submit(data, ip)));
  for (const reply of replies) assert.deepEqual(reply, { ok: true });
  assert.equal((await store.list(1)).total, 1);
  await store.submit({ ...row, intent: '车型咨询' }, ip);
  assert.equal((await store.list(1)).total, 2);
  clock.time += day - 1;
  await store.submit(duplicate, ip);
  assert.equal((await store.list(1)).total, 2);
  clock.time++;
  await store.submit(row, ip);
  assert.equal((await store.list(1)).total, 3);
});

test('手机号去除区号和分隔符后去重，非法表单不会落库', async t => {
  const { store } = await fixture(t);
  const phone = { ...sample(), method: 'phone', contact: '+86 130-0000-0000' };
  for (const invalid of [{ consent: false }, { consent: 'true' }, { contact: '123' },
    { method: 'email' }, { intent: 'unknown' }, { extra: true }]) {
    await assert.rejects(store.submit({ ...phone, ...invalid }, ip), { status: 400 });
  }
  await store.submit(phone, ip);
  await store.submit({ ...phone, contact: phone.contact.slice(4).replaceAll('-', '') }, ip);
  const { total, items } = await store.list(1);
  assert.equal(total, 1);
  assert.ok(items[0].masked === '130****0000' && !('contact' in items[0]));
});

test('私有目录不落明文，重启可恢复跟进状态，删除后不会再出现', async t => {
  const db = await fixture(t);
  const row = sample();
  await db.store.submit(row, ip);
  const [item] = (await db.store.list(1)).items;
  assert.ok(!JSON.stringify(item).includes(row.contact));
  await assert.rejects(db.store.item(item.id, 'PATCH', { contacted: 1 }), { status: 400 });
  await db.store.item(item.id, 'PATCH', { contacted: true });
  assert.equal((await stat(db.dir)).mode & 0o077, 0);
  const files = await readdir(db.dir);
  assert.ok(files.length > 0);
  for (const file of files) {
    const path = join(db.dir, file);
    assert.equal((await stat(path)).mode & 0o077, 0);
    assert.ok(!(await readFile(path)).includes(row.contact), '咨询数据不应以明文保存');
  }
  await db.restart();
  assert.equal((await db.store.list(1)).items[0].contacted, true);
  assert.ok((await db.store.item(item.id, 'GET')).contact === row.contact);
  await db.store.item(item.id, 'DELETE');
  await db.restart();
  await assert.rejects(db.store.item(item.id, 'GET'), { status: 404 });
  assert.equal((await db.store.list(1)).total, 0);
});

test('满 30 天的咨询会清理，未过期的咨询保留', async t => {
  const db = await fixture(t);
  await db.store.submit(sample(), ip);
  const [old] = (await db.store.list(1)).items;
  db.clock.time += 30 * day - 1;
  await db.store.submit(sample(), ip);
  assert.equal((await db.store.list(1)).total, 2);
  db.clock.time++;
  await assert.rejects(db.store.item(old.id, 'GET'), { status: 404 });
  // 回拨时钟检查过期数据已从磁盘清除。
  db.clock.time--;
  await db.restart();
  assert.equal((await db.store.list(1)).total, 1);
  await assert.rejects(db.store.item(old.id, 'GET'), { status: 404 });
});

test('重复提交也计入每分钟单地址及全局限额，到期可继续提交', async t => {
  const { store, clock } = await fixture(t);
  const row = sample();
  for (let i = 0; i < 5; i++) await store.submit(row, ip);
  await assert.rejects(store.submit(row, ip), { status: 429 });
  for (let n = 2; n < 57; n++) await store.submit(row, '192.0.2.' + n);
  clock.time += 59999;
  await assert.rejects(store.submit(row, '192.0.2.99'), { status: 429 });
  clock.time++;
  await store.submit(sample(), ip);
  assert.equal((await store.list(1)).total, 2);
});
