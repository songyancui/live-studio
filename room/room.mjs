const $ = id => document.getElementById(id);
const paths = {
  back:'M15 5l-7 7 7 7',
  down:'M6 9l6 6 6-6', plus:'M5 12h14M12 5v14', check:'M4 13l5 5L20 6',
  x:'M6 6l12 12M6 18 18 6',
  people:'M3 20v-1a6 6 0 0 1 12 0v1M5 7a4 4 0 1 0 8 0 4 4 0 1 0-8 0M16 4a4 4 0 0 1 0 7m1 2q5 1 5 7',
  more:'M5 12h.02m7 0h.02m7 0h.02',
  person:'M3 21a9 8 0 0 1 18 0M8 7a4 4 0 1 0 8 0 4 4 0 1 0-8 0',
  chat:'M6 4h12q3 0 3 3v8q0 3-3 3h-6l-5 4v-4H6q-3 0-3-3V7q0-3 3-3M7 9h10M7 13h5',
  clean:'M3 3l18 18M9 5q8-1 13 7l-3 4M6 6l-4 6q6 9 15 6m-8-9a4 4 0 0 0 6 6',
  restore:'M2 12Q12-2 22 12 12 26 2 12ZM9 12a3 3 0 1 0 6 0 3 3 0 1 0-6 0',
  sound:'M3 9h4l5-5v16l-5-5H3zM16 8a6 6 0 0 1 0 8M19 5a10 10 0 0 1 0 14',
  silent:'M3 9h4l5-5v16l-5-5H3zM16 9l6 6m-6 0 6-6',
  full:'M3 9V4h5m8 0h5v5m0 6v5h-5m-8 0H3v-5',
  small:'M3 9h6V3m6 0v6h6m0 6h-6v6M9 21v-6H3',
  heart:'M12 21l-8-8C-2 6 7-1 12 6c5-7 14 0 8 7z',
  share:'M3 19c3-5 6-6 11-6v5l8-8-8-7v5C7 8 3 13 3 19Z',
  host:'M8 8h8v8H8zM5 5a10 10 0 0 0 0 14M19 5a10 10 0 0 1 0 14',
  notice:'M3 9h5l11-5v16L8 15H3zM8 9v6M5 15l1 5h3l-1-5M22 10v4',
  emoji:'M2 12a10 10 0 1 0 20 0 10 10 0 1 0-20 0M8 14q4 6 8 0M9 9h.01M15 9h.01',
  copy:'M9 9h12v12H9zM15 5V3H3v12h2',
};
function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', 'icon');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(svg.namespaceURI, 'path');
  path.setAttribute('d', paths[name]);
  svg.append(path);
  return svg;
}
for (const item of document.querySelectorAll('[data-icon]')) {
  const svg = icon(item.dataset.icon);
  if (item.tagName === 'I') item.replaceWith(svg);
  else item.prepend(svg);
}
function control(id, image, text) {
  $(id).replaceChildren(icon(image));
  $(id).title = text;
  $(id).setAttribute('aria-label', text);
}
const prefs = {
  get(key) { try { return localStorage.getItem('room:' + key); } catch { return null; } },
  set(key, value) { try { localStorage.setItem('room:' + key, String(value)); } catch {} },
};
let toastTimer;
function toast(message) {
  $('toast').textContent = message;
  $('toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $('toast').hidden = true; }, 2400);
}
const video = $('video');
const player = $('player');
const state = $('state');
let room = null, hls, reloadTimer, syncInFlight = false, connected = false;
let revision = 0, retry = 0;
video.muted = true;
function message(text, loading = false) {
  state.hidden = !text;
  state.firstElementChild.hidden = !loading;
  state.lastElementChild.textContent = text;
}

const ambient = $('ambient').getContext('2d', { alpha:false });
function paintAmbient() {
  if (!document.hidden && showroom.hidden && room?.live && video.readyState >= 2) {
    ambient.drawImage(video, 0, 0, 36, 64);
  }
}
function paintVolume() {
  const muted = video.muted || video.volume === 0;
  for (const id of ['sound', 'miniSound']) {
    control(id, muted ? 'silent' : 'sound', muted ? '开启声音' : '静音');
  }
}
function unload() {
  revision++;
  clearTimeout(reloadTimer);
  reloadTimer = null;
  hls?.destroy();
  hls = null;
  video.removeAttribute('src');
  video.removeAttribute('poster');
  video.load();
}
async function joinLive(version) {
  if (version !== revision || !room?.live || document.hidden) return;
  try { await video.play(); }
  catch (error) {
    if (version !== revision || error.name === 'AbortError') return;
    if (error.name === 'NotAllowedError') {
      if (!video.muted) {
        video.muted = true;
        return joinLive(version);
      }
      message('轻触画面连接直播');
    } else reconnect();
  }
}
function reconnect() {
  if (!room?.live || reloadTimer) return;
  message('正在恢复直播…', true);
  reloadTimer = setTimeout(() => {
    reloadTimer = null;
    if (room?.live) connectStream();
  }, Math.min(6000, 1200 * ++retry));
}
function connectStream() {
  unload();
  message('正在连接直播…', true);
  const version = revision;
  video.poster = '/api/preview.jpg?start=' + room.startedAt;
  if (video.canPlayType('application/vnd.apple.mpegurl')) {
    video.src = room.playlist;
    joinLive(version);
  } else if (window.Hls?.isSupported()) {
    hls = new window.Hls({ liveSyncDurationCount: 2, liveMaxLatencyDurationCount: 4, backBufferLength: 8 });
    hls.on(window.Hls.Events.MANIFEST_PARSED, () => joinLive(version));
    hls.on(window.Hls.Events.ERROR, (_, data) => { if (data.fatal && revision === version) reconnect(); });
    hls.loadSource(room.playlist);
    hls.attachMedia(video);
  } else {
    message('当前浏览器不支持 HLS，请尝试 Safari 或 Chrome');
  }
}
function renderRoom(info) {
  $('carKey').hidden = !info.live || info.showroom === false;
  const change = !room || info.id !== room.id || info.startedAt !== room.startedAt;
  room = info;
  if (!change) return;
  $('title').textContent = info.title || '直播间';
  $('channel').textContent = info.channel || 'Live Studio';
  document.title = $('title').textContent + ' · Live Studio';
  $('live').hidden = $('miniLive').hidden = !info.live;
  $('like').disabled = $('sound').disabled = $('miniSound').disabled = !info.live;
  $('cover').hidden = true;
  $('barrage').replaceChildren();
  paintFollow();
  paintComposer();
  if (info.live) {
    $('cover').src = '/api/preview.jpg?cover=' + info.startedAt;
    connectStream();
  } else {
    unload();
    ambient.clearRect(0, 0, 36, 64);
    message('主播暂未开播');
  }
}
async function sync() {
  if (syncInFlight) return;
  syncInFlight = true;
  try {
    const result = await fetch('/api/room', { signal:AbortSignal.timeout(6000) });
    if (!result.ok) throw new Error();
    renderRoom(await result.json());
  } catch {
    if (!room?.live) message('正在重新连接直播间…', true);
  } finally { syncInFlight = false; }
}
$('cover').onload = () => { $('cover').hidden = !room?.live; };
video.onplaying = () => {
  retry = 0;
  clearTimeout(reloadTimer);
  reloadTimer = null;
  message('');
  paintAmbient();
};
video.onwaiting = () => { if (room?.live) message('连接中…', true); };
video.onerror = reconnect;
video.onvolumechange = paintVolume;
setInterval(paintAmbient, 1200);
$('sound').onclick = $('miniSound').onclick = () => {
  if (!video.volume) video.volume = .7;
  video.muted = !video.muted;
  paintVolume();
  if (video.paused) joinLive(revision);
};
function panel(id, trigger, open) {
  $(id).hidden = !open;
  $(trigger).setAttribute('aria-expanded', open);
}
for (const [id, trigger] of [['menu','more'], ['reactions','gifts']]) {
  $(trigger).onclick = () => panel(id, trigger, $(id).hidden);
  document.addEventListener('click', e => {
    if (!$(trigger).contains(e.target)) panel(id, trigger, false);
  });
}
function clean(active) {
  player.classList.toggle('clear', active);
  $('restore').hidden = !active;
}
$('clean').onclick = () => clean(true);
$('restore').onclick = () => clean(false);
function paintFull() {
  const active = !!document.fullscreenElement || $('room').classList.contains('expanded');
  $('full').replaceChildren(icon(active ? 'small' : 'full'), active ? '退出全屏' : '全屏');
}
$('full').onclick = async () => {
  if (document.fullscreenElement) return document.exitFullscreen();
  if (!$('room').classList.contains('expanded') && document.fullscreenEnabled && $('room').requestFullscreen) {
    try { await $('room').requestFullscreen(); return; } catch {}
  }
  $('room').classList.toggle('expanded');
  paintFull();
};
document.addEventListener('fullscreenchange', paintFull);

// 用同页历史记录支持手机侧滑返回。仅在点小钥匙后才加载模型，
// 返回时释放渲染页面，直播、音量和聊天连接一直由父页持有。
const stage = $('room');
const showroom = $('showroom');
const mini = $('miniReturn');
let drag = null, moved = false;
function resetMiniPosition() {
  drag = null;
  stage.classList.remove('dragging');
  player.style.removeProperty('left');
  player.style.removeProperty('top');
}
function renderShowroom(open) {
  if (open === !showroom.hidden) return;
  showroom.hidden = !open;
  stage.classList.toggle('showing-car', open);
  resetMiniPosition();
  if (!open) {
    showroom.querySelector('iframe')?.remove();
    paintAmbient();
    $('carKey').focus({ preventScroll:true });
    return;
  }
  clean(false);
  const frame = document.createElement('iframe');
  frame.title = '理想 MEGA Home 3D 展厅';
  frame.src = '/showroom/';
  frame.onload = () => {
    const doc = frame.contentDocument;
    if (!doc?.querySelector('canvas')) {
      toast('展厅暂时无法加载，请返回直播后重试');
      return;
    }
    doc.getElementById('retry').onclick = () => frame.contentWindow.location.reload();
    doc.addEventListener('keydown', e => {
      if (e.key === 'Escape' && !doc.querySelector('dialog[open]')) returnToLive();
    });
  };
  showroom.append(frame);
  $('backToLive').focus({ preventScroll:true });
}
function returnToLive() {
  if (showroom.hidden) return;
  renderShowroom(false);
  if (history.state?.showroom) history.back();
}
$('carKey').onclick = () => {
  history.pushState({ showroom:true }, '', '#showroom');
  renderShowroom(true);
};
window.addEventListener('popstate', e => renderShowroom(!!e.state?.showroom));
if (history.state?.showroom) renderShowroom(true);
$('backToLive').onclick = returnToLive;
mini.onclick = e => {
  if (!moved || e.detail === 0) returnToLive();
};
mini.onpointerdown = e => {
  if (!e.isPrimary || e.button !== 0) return;
  moved = false;
  const bounds = player.getBoundingClientRect();
  drag = { id:e.pointerId, x:e.clientX, y:e.clientY, left:bounds.left, top:bounds.top,
    maxX:stage.clientWidth - bounds.width - 8, maxY:stage.clientHeight - bounds.height - 8 };
  mini.setPointerCapture(e.pointerId);
};
mini.onpointermove = e => {
  if (drag?.id !== e.pointerId) return;
  const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
  if (!moved && Math.hypot(dx, dy) < 5) return;
  moved = true;
  stage.classList.add('dragging');
  player.style.left = Math.max(8, Math.min(drag.maxX, drag.left + dx)) + 'px';
  player.style.top = Math.max(8, Math.min(drag.maxY, drag.top + dy)) + 'px';
};
mini.onlostpointercapture = () => {
  drag = null;
  stage.classList.remove('dragging');
};
window.addEventListener('resize', resetMiniPosition);
document.addEventListener('keydown', event => {
  if (document.querySelector('dialog[open]') || event.isComposing) return;
  if (!showroom.hidden) {
    if (event.key === 'Escape') returnToLive();
    return;
  }
  if (event.key === 'Escape') {
    clean(false);
    panel('menu','more',false);
    panel('reactions','gifts',false);
    showEmojis(false);
    if ($('room').classList.contains('expanded')) $('full').click();
  }
  if (event.target !== document.body || event.metaKey || event.ctrlKey || event.altKey) return;
  if (event.key === 'm') $('sound').click();
  if (event.key === 'f') $('full').click();
});

// 双击画面点赞。对话框、聊天区和工具按钮都不参与手势。
let lastTouch = 0;
player.addEventListener('click', e => {
  if (!showroom.hidden || e.target !== player || !room?.live) return;
  if (video.paused) { joinLive(revision); return; }
  if (player.classList.contains('clear')) { clean(false); return; }
  const now = performance.now();
  if (lastTouch && now - lastTouch < 340) {
    sendLike(e.clientX, e.clientY);
    lastTouch = 0;
  } else lastTouch = now;
});

// 昵称、关注与弹幕偏好仅保存在观众的浏览器中。
let name = prefs.get('nick') || '观众' + (1000 + Math.floor(Math.random() * 9000));
prefs.set('nick', name);
$('nick').textContent = name;
$('identity').onclick = () => {
  $('edit').value = name;
  $('profile').showModal();
  $('edit').select();
};
$('nameForm').onsubmit = e => {
  e.preventDefault();
  const value = $('edit').value.trim();
  if (!value) { $('edit').focus(); return; }
  name = value;
  $('nick').textContent = name;
  prefs.set('nick', name);
  $('profile').close();
};
function paintFollow() {
  const followed = prefs.get('follow:' + room.channel) === 'true';
  $('follow').setAttribute('aria-pressed', followed);
  $('follow').replaceChildren(icon(followed ? 'check' : 'plus'), followed ? '已关注' : '关注');
}
$('follow').onclick = () => {
  if (!room) return;
  const active = $('follow').getAttribute('aria-pressed') !== 'true';
  prefs.set('follow:' + room.channel, active);
  paintFollow();
  toast(active ? '已在本机关注该频道' : '已取消关注');
};
$('share').onclick = () => {
  if (['127.0.0.1','localhost'].includes(location.hostname))
    $('shareHint').textContent = '当前为本机直播，此地址仅能在这台电脑上打开。';
  $('roomUrl').value = location.origin + '/';
  $('shareBox').showModal();
};
$('copyUrl').onclick = async () => {
  try {
    await navigator.clipboard.writeText($('roomUrl').value);
    $('shareBox').close();
    toast('已复制观看地址');
  } catch { $('roomUrl').select(); }
};
for (const button of document.querySelectorAll('[data-close]')) button.onclick = () => button.closest('dialog').close();

let danmu = prefs.get('danmu') !== 'false';
function paintDanmu() {
  $('danmu').setAttribute('aria-pressed', danmu);
  $('danmu').title = danmu ? '关闭弹幕' : '开启弹幕';
  $('danmu').setAttribute('aria-label', $('danmu').title);
  if (!danmu) $('barrage').replaceChildren();
}
paintDanmu();
$('danmu').onclick = () => {
  danmu = !danmu;
  prefs.set('danmu', danmu);
  paintDanmu();
  toast(danmu ? '弹幕已开启' : '弹幕已关闭');
};
let lane = 0;
function floatText(text) {
  if (!showroom.hidden || !danmu || video.paused || document.hidden || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const span = document.createElement('span');
  span.textContent = text;
  span.style.top = 20 + 12 * (lane++ % 4) + '%';
  span.style.setProperty('--distance', player.clientWidth + 'px');
  span.onanimationend = () => span.remove();
  $('barrage').append(span);
  setTimeout(() => span.remove(), 11000);
}
const colors = ['#a8befc','#b8b2ff','#e8a2c2','#8cd9c3','#edbb89'];
function addChat(item, instant = false) {
  const feed = $('feed');
  const scroll = instant || feed.scrollHeight - feed.scrollTop - feed.clientHeight < 40;
  const row = document.createElement('p');
  const user = document.createElement('b');
  row.className = 'comment';
  user.textContent = item.name;
  user.style.color = colors[[...item.name].reduce((sum,c) => sum + c.codePointAt(0), 0) % colors.length];
  row.title = new Date(item.time).toLocaleTimeString();
  row.append(user, document.createTextNode(item.text));
  feed.append(row);
  while (feed.childElementCount > 50) feed.firstChild.remove();

  if (scroll) feed.scrollTop = feed.scrollHeight;
  else $('newMessage').hidden = false;
  if (!instant) floatText(item.text);
}
$('newMessage').onclick = () => { $('feed').scrollTop = $('feed').scrollHeight; };
$('feed').onscroll = ({target}) => {
  if (target.scrollHeight - target.scrollTop - target.clientHeight < 40) $('newMessage').hidden = true;
};
function paintComposer() {
  const input = $('message');
  input.disabled = !(room?.live && connected);
  $('send').hidden = $('send').disabled = input.disabled || !input.value.trim();
  $('gifts').disabled = input.disabled;
  $('emoji').disabled = input.disabled;
  $('length').hidden = input.value.length < 80;
  $('length').textContent = input.value.length + '/120';
}
$('message').oninput = paintComposer;
$('message').onkeydown = e => {
  if (e.key === 'Enter' && e.isComposing) e.preventDefault();
};
function showEmojis(open) {
  $('emojis').hidden = !open;
  $('emoji').setAttribute('aria-expanded', open);
}
$('emoji').onclick = () => showEmojis($('emojis').hidden);
document.addEventListener('click', e => {
  if (!$('emojis').contains(e.target) && !$('emoji').contains(e.target)) showEmojis(false);
});
for (const char of ['😀','😁','😂','🥰','😍','🤩','😎','🤔','🥳','😮','👏','👍','❤️','🔥','🚗','✨','🌹','🎉']) {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = char;
  button.onclick = () => {
    const input = $('message');
    if (input.value.length + char.length <= 120) input.setRangeText(char, input.selectionStart, input.selectionEnd, 'end');
    paintComposer();
    showEmojis(false);
    input.focus();
  };
  $('emojis').append(button);
}
async function post(path, data) {
  const response = await fetch('/api/' + path,{
    method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data),signal:AbortSignal.timeout(6000),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || '发送失败');
  return result;
}
$('composer').onsubmit = async event => {
  event.preventDefault();
  const input = $('message');
  const text = input.value.trim().replace(/[\r\n\t]+/g, ' ');
  if (!text || input.disabled) return;
  input.value = '';
  paintComposer();
  input.focus();
  try { await post('chat', { name, text }); }
  catch (err) {
    if (!input.value) input.value = text;
    paintComposer();
    toast(err.message);
  }
};
async function sendLike(x, y) {
  if (!room?.live) return;
  try {
    const { likes } = await post('like', {});
    $('like').classList.add('active');
    $('likes').textContent = Math.max(likes, Number($('likes').textContent));
    const heart = icon('heart');
    if (x != null) {
      const bounds = player.getBoundingClientRect();
      heart.style.left = x - bounds.left - 16 + 'px';
      heart.style.top = y - bounds.top - 16 + 'px';
    }
    heart.style.setProperty('--dx', (Math.random() - .65) * 85 + 'px');
    heart.style.setProperty('--turn', (Math.random() - .5) * 60 + 'deg');
    $('hearts').append(heart);
    setTimeout(() => heart.remove(), 1800);
  } catch (err) { toast(err.message); }
}
$('like').onclick = () => sendLike();
for (const [emoji,text] of [['🌹','鲜花'],['👏','鼓掌'],['🫶','比心'],['🎉','喝彩']]) {
  const button = document.createElement('button');
  const badge = document.createElement('span');
  badge.textContent = emoji;
  button.append(badge,text);
  button.onclick = async () => {
    try { await post('chat', { name, text:emoji + ' ' + text }); }
    catch (error) { toast(error.message); }
  };
  $('reactions').lastElementChild.append(button);
}
function welcome() {
  const entry = document.createElement('p');
  entry.className = 'comment join';
  const visitor = document.createElement('b');
  visitor.textContent = name;
  entry.append(visitor, '进入直播间');
  const greeting = document.createElement('p');
  greeting.className = 'comment notice';
  greeting.append(icon('notice'), '欢迎来到直播间，和大家聊聊吧');
  $('feed').replaceChildren(greeting, entry);
}

const events = new EventSource('/api/events');
events.onmessage = event => {
  const data = JSON.parse(event.data);
  if (data.type === 'init') {
    connected = true;
    if (data.id) welcome();
    else $('feed').replaceChildren();
    $('newMessage').hidden = true;
    $('like').classList.remove('active');
    for (const item of data.messages) addChat(item, true);
    paintComposer();
    sync();
  }
  if ('viewers' in data) {
    $('online').classList.add('ready');
    $('online').lastElementChild.textContent = data.viewers + ' 人在线';
  }
  if ('likes' in data) $('likes').textContent = data.likes;
  if (data.type === 'message') addChat(data.message);
};
events.onerror = () => {
  connected = false;
  $('online').classList.remove('ready');
  $('online').lastElementChild.textContent = '重连中';
  paintComposer();
};
paintVolume();
sync();
setInterval(sync, 5000);
// 切到后台超过四个两秒分片后，旧缓冲区可能已从直播窗口滑出。
// 返回时重新订阅当前流，避免媒体时钟仍在走但画面没有更新。
const liveWindowMs = 8000;
let hiddenSince = document.hidden ? Date.now() : null;
document.addEventListener('visibilitychange', async () => {
  if (document.hidden) {
    hiddenSince = Date.now();
    return;
  }
  const stale = hiddenSince !== null && Date.now() - hiddenSince >= liveWindowMs;
  hiddenSince = null;
  const previous = revision;
  await sync();
  if (document.hidden || !room?.live || previous !== revision) return;
  if (stale || video.ended || video.error) connectStream();
  else if (video.paused) joinLive(revision);
});
