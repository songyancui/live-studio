import { once } from 'node:events';
import { createApp } from './server.mjs';
import { createRoom } from './room.mjs';

const host = '127.0.0.1';
const studio = await createApp();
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
  room = createRoom({ upstreamPort });
  room.listen(Number(process.env.ROOM_PORT || 8788), host);
  await once(room, 'listening');
  if (process.env.LIVE_FILE) {
    // 只接受素材库内的文件名。自动启动始终是本地 HLS，避免意外外推。
    const result = await fetch('http://' + host + ':' + upstreamPort + '/api/streams', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: process.env.ROOM_TITLE?.slice(0, 60) || '竖屏直播', source: { type:'file', file:process.env.LIVE_FILE, loop:true },
        profile:'1080p', orientation:'portrait', destination:null,
      }),
    });
    if (!result.ok) throw new Error((await result.json()).error);
  }
  console.log('推流工作台 http://' + host + ':' + upstreamPort);
  console.log('观众直播间 http://' + host + ':' + room.address().port);
  process.once('SIGINT', close);
  process.once('SIGTERM', close);
} catch (error) {
  await close();
  console.error(error.code === 'EADDRINUSE' ? '端口已占用，请检查已运行的服务或调整 PORT / ROOM_PORT' : error.message);
  process.exitCode = 1;
}
