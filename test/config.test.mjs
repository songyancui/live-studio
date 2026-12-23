import test from 'node:test';
import assert from 'node:assert/strict';
import { normalize, validateFileName, validateTarget } from '../src/config.mjs';

const input = { name: ' 视频任务 ', source: { type: 'test' } };

test('默认本机预览，横竖屏切换不修改预设', () => {
  const portrait = normalize(input);
  assert.equal(portrait.orientation, 'portrait');
  assert.equal(portrait.name, '视频任务');
  assert.equal(portrait.destination, null);
  assert.equal(portrait.output.height, 1280);
  assert.equal(normalize({ ...input, orientation: 'landscape' }).output.width, 1280);
  assert.equal(normalize(input).output.width, 720);
});

test('只接收显式支持的输入源、格式和端口', () => {
  for (const data of [
    null, { ...input, name: ' ' }, { ...input, profile:'__proto__' },
    { ...input, orientation:'square' }, { ...input, source: { type:'http' } },
    { ...input, source: { type:'file', file:'a.mp4', loop:'no' } },
    ...[80, 65536, -1, 1333.4, '23000'].map(port => ({ ...input, source:{ type:'udp', port } })),
  ]) assert.throws(() => normalize(data), { status: 400 });
  assert.deepEqual(normalize({ ...input, source:{ type:'udp', port:23000, host:'example.org' } }).source,
    { type:'udp', port:23000 });
});

test('素材只允许单个目录内的文件名，保留中文、空格和多点后缀', () => {
  for (const name of ['../bad.mp4', 'a/b.mp4', 'file.m3u8', '.hidden.ts', 'a\0.mp4', 'a\\b.mp4', '-']) {
    assert.throws(() => validateFileName(name), { status: 400 });
  }
  assert.equal(validateFileName('演示 .1.MP4'), '演示 .1.MP4');
});

test('推流地址限制协议、禁用用户名和密码、保留签名参数', () => {
  for (const address of ['file:/a', 7, '', 'rtmp://', 'http://site/test', 'rtmp://a/', 'rtmp://a/b#c',
    'rtmp://a:0/play', 'rtmp://a/b\n-c', 'rtmp://user:pw@site/live/id']) {
    assert.throws(() => validateTarget(address), { status: 400 });
  }
  const signed = 'rtmps://example.org/live/test?name=a%20b&flag=1';
  assert.equal(validateTarget(signed), signed);
});
