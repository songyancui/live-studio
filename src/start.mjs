import { once } from 'node:events';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { root } from './config.mjs';
import { createSite } from './site.mjs';
import { createApp } from './server.mjs';
import { createRoom } from './room.mjs';

const host = '127.0.0.1';
const configPath = resolve(process.env.ADMIN_CONFIG || join(root, 'config/admin.json'));
const protectedSite = process.argv.includes('--site') || process.env.PUBLIC_ORIGIN
  || process.env.ADMIN_CONFIG || existsSync(configPath);
const internalToken = protectedSite ? randomBytes(32).toString('base64url') : undefined;
const studio = await createApp({ internalToken });
let room, closing = false;

async function close() {
  if (closing) return;
  closing = true;
  if (room?.listening) {
    room.close();
    room.closeAllConnections();
  }
  await studio.close();
}

try {
  await studio.listen(Number(process.env.PORT || 8787));
  const upstreamPort = studio.server.address().port;
  const site = protectedSite ? await createSite({
    configPath, internalToken, studio, origin: process.env.PUBLIC_ORIGIN,
  }) : undefined;
  room = createRoom({ upstreamPort, site });
  room.listen(Number(process.env.ROOM_PORT || 8788), host);
  await once(room, 'listening');
  if (process.env.LIVE_FILE) {
    // 只接受素材库内的文件名。自动启动始终是本地 HLS，避免意外外推。
    const result = await fetch('http://' + host + ':' + upstreamPort + '/api/streams', {
        method: 'POST', headers: { 'Content-Type': 'application/json',
          ...(internalToken ? { 'x-studio-internal': internalToken } : {}) },
      body: JSON.stringify({
        name: process.env.ROOM_TITLE?.slice(0, 60) || '竖屏直播', source: { type:'file', file:process.env.LIVE_FILE, loop:true },
        profile:'1080p', orientation:'portrait', destination:null,
      }),
    });
    if (!result.ok) throw new Error((await result.json()).error);
  }
  const url = process.env.PUBLIC_ORIGIN || 'http://' + host + ':' + room.address().port;
  console.log('推流工作台', site ? url + '/admin/' : 'http://' + host + ':' + upstreamPort);
  console.log('观众直播间', url + '/');
  process.once('SIGINT', close);
  process.once('SIGTERM', close);
} catch (error) {
  await close();
  console.error(error.code === 'EADDRINUSE' ? '端口已占用，请检查已运行的服务或调整 PORT / ROOM_PORT' : error.message);
  process.exitCode = 1;
}
