import { paintPoster } from './poster.mjs';

const $ = id => document.getElementById(id);
// 工作台可单独运行在根目录，也可经同源网关挂在 /admin/ 下。
const studioBase = new URL('./', import.meta.url);
const studioUrl = path => new URL(path, studioBase).href;
const viaGateway = studioBase.pathname === '/admin/';
const hlsAction = viaGateway ? '直播' : '预览';
if (viaGateway) {
  $('logout').hidden = false;
  $('inquiries').hidden = false;
  $('hlsTarget').textContent = '直播间 HLS';
  $('start').lastElementChild.textContent = '开始直播';
} else {
  $('audience').port = 8788;
}

const paths = {
  chat:'M7 18l-4 3V6a3 3 0 0 1 3-3h12a3 3 0 0 1 3 3v9a3 3 0 0 1-3 3zM8 9h8m-8 4h5',
  layers:'M12 3 2 8l10 5 10-5zM2 12l10 5 10-5M2 16l10 5 10-5',
  book:'M12 6Q7 3 2 5v14q5-2 10 1 5-3 10-1V5q-5-2-10 1v14',
  plus:'M5 12h14M12 5v14', x:'M6 6l12 12M6 18 18 6',
  monitor:'M4 3.5h16q2 0 2 2v10q0 2-2 2H4q-2 0-2-2v-10q0-2 2-2M12 18v3m-4 0h8',
  resolution:'M3 8V4h5m8 0h5v4m0 8v4h-5m-8 0H3v-4M7 9h10v6H7z',
  pulse:'M2 12h5l3-9 4 18 3-9h5',
  bars:'M4 20v-3m5 3v-8m6 8V8m5 12V4',
  drop:'M4 5h12v10H4zM8 19h12V9M8 8l4 4m-4 0 4-4',
  tune:'M3 7h3m6 0h9M6 7a3 3 0 1 0 6 0 3 3 0 1 0-6 0Zm-3 10h9m6 0h3m-9 0a3 3 0 1 0 6 0 3 3 0 1 0-6 0Z',
  reset:'M3 4v6h6M3.5 9a9 9 0 1 1 .3 7',
  signal:'M3 10v4m4-8v12m5-15v18m5-14v10m4-7v4',
  file:'M5 3h14q2 0 2 2v14q0 2-2 2H5q-2 0-2-2V5q0-2 2-2M7 3v18m10-18v18M3 9h4m-4 6h4M17 9h4m-4 6h4M7 12h10',
  radio:'M10 12a2 2 0 1 0 4 0 2 2 0 1 0-4 0ZM7.8 7.7a6 6 0 0 0 0 8.6m8.4-8.6a6 6 0 0 1 0 8.6M5 5a10 10 0 0 0 0 14M19 5a10 10 0 0 1 0 14',
  stream:'M12 16V3M7 8l5-5 5 5M4 13v6q0 2 2 2h12q2 0 2-2v-6',
  upload:'M12 16V3M7 8l5-5 5 5M4 18v3h16v-3',
  play:'M6 4a1 1 0 0 1 1.5-.9l13 8a1 1 0 0 1 0 1.8l-13 8A1 1 0 0 1 6 20Z',
  stop:'M5 5h14v14H5z',
  copy:'M9 9h12v12H9zM15 5V3H3v12h2',
  expand:'M3 9V4h5m8 0h5v5m0 6v5h-5m-8 0H3v-5',
  terminal:'M3 5h18v14H3zM7 9l3 3-3 3m6 0h4',
  trash:'M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15m-9 5v6m4-6v6',
};
function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(svg.namespaceURI, 'path');
  path.setAttribute('d', paths[name]);
  if (['play', 'stop'].includes(name)) path.setAttribute('fill', 'currentColor');
  svg.append(path);
  return svg;
}
for (const el of document.querySelectorAll('[data-icon]')) el.prepend(icon(el.dataset.icon));
paintPoster($('poster'));

const form = $('config');
const fields = form.elements;
const labels = {starting:'启动中', running:'推流中', retrying:'重试中', stopped:'已停止', stopping:'停止中', failed:'启动失败', completed:'已结束'};
let health, jobs = [], selected = null, busy = false, offline = true, initialized = false;
let returningToLogin = false;
let logKey, taskKey, toastTimer, refreshId = 0;
const cleared = new Map();
const current = () => jobs.find(job => job.id === selected);
const hlsUrl = () => studioUrl('hls/' + selected + '/index.m3u8');
const status = job => job.status === 'running' && job.target === 'HLS' ? hlsAction + '中' : labels[job.status];
const el = (tag, value, cls = '') => {
  const item = document.createElement(tag);
  item.textContent = value;
  item.className = cls;
  return item;
};
function showText(id, text) {
  $(id).textContent = text;
  $(id).hidden = !text;
}
function toast(message) {
  showText('toast', message);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => showText('toast', ''), 3000);
}
async function api(path, method = 'GET', data) {
  const file = data instanceof File;
  const response = await fetch(studioUrl('api/' + path), {
    method, body: file ? data : JSON.stringify(data),
    headers: data ? { 'Content-Type': file ? 'application/octet-stream' : 'application/json' } : {},
    signal: AbortSignal.timeout(file ? 300000 : 15000),
  });
  if (viaGateway && response.status === 401) {
    // 状态和任务列表会并行轮询，只发起一次登录跳转。
    if (!returningToLogin) {
      returningToLogin = true;
      location.replace('/admin/');
    }
    throw new Error('登录已过期，请重新登录。');
  }
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || '请求失败');
  return result;
}

function setHealth(info) {
  health = info;
  if (!viaGateway && info?.roomPort) $('audience').port = info.roomPort;
  offline = !info;
  $('health').className = info?.ffmpeg ? 'ready' : 'failed';
  $('health').lastElementChild.textContent = !info ? '服务离线' : !info.ffmpeg ? '缺少 FFmpeg' : 'FFmpeg ' + info.ffmpeg;
  showText('notice', !info ? '无法连接推流服务，正在重试。请检查网络和服务状态。' :
    info.ffmpeg ? '' : '未检测到 FFmpeg，请设置 FFMPEG_PATH 后重启服务。');
}

function renderLogs(job) {
  const events = [...(job?.events || [])];
  if (health) {
    events.push({ time: health.bootedAt, level: health.ffmpeg ? 'success' : 'error',
      message: health.ffmpeg ? 'FFmpeg ' + health.ffmpeg + ' 已就绪' : '未检测到 FFmpeg' });
    events.push({ time: health.bootedAt, level: 'info', message: '推流服务已启动，最多可同时运行 ' + health.limit + ' 个任务' });
  }
  const visible = events.filter(e => e.time > (cleared.get(selected) || 0));
  const key = JSON.stringify(visible);
  if (key === logKey) return;
  logKey = key;
  const levels = {info:'INFO', warning:'WARN', error:'ERROR', success:'OK'};
  $('logs').replaceChildren(...visible.map(e => {
    const row = el('div', '', 'log');
    row.append(el('time', new Date(e.time).toTimeString().slice(0,8)),
      el('span', levels[e.level], 'level ' + e.level), el('span', e.message));
    return row;
  }));
  if (!visible.length) $('logs').append(el('p', '暂无日志', 'empty'));
}
function stopPlayer() {
  if ($('player').hidden) return;
  $('player').pause();
  $('player').removeAttribute('src');
  $('player').load();
  $('player').hidden = true;
  $('screen').classList.remove('playing');
}

function render() {
  const job = current();
  const src = fields.source.value;
  const local = fields.target.value === 'local';
  const profile = health?.profiles[$('profile').value];
  const portrait = $('orientation').value === 'portrait';
  $('count').textContent = jobs.length;
  $('new').hidden = !job;
  $('fields').disabled = !!job || busy;
  $('fileOptions').hidden = src !== 'file';
  $('media').required = src === 'file';
  $('media').disabled = src !== 'file';
  $('port').disabled = src !== 'udp';
  $('udpOptions').hidden = src !== 'udp';
  $('urlOptions').hidden = local;
  $('hlsHint').hidden = !local || !!job?.active;
  $('url').required = !local && !job;
  $('url').placeholder = job ? job.target + ' · 推流地址已隐藏' : 'rtmp(s)://服务器/路径/推流码';
  $('urlHint').hidden = !!job;
  $('upload').hidden = !!job;
  const start = $('start');
  const action = job?.status === 'stopping' ? '正在停止…' :
    (!job ? '开始' : job.active ? '停止' : '重新') + (local ? hlsAction : '推流');
  if (start.dataset.action !== action) {
    start.replaceChildren(icon(job?.active ? 'stop' : 'play'), el('span', action));
    start.classList.toggle('stop', !!job?.active);
    start.dataset.action = action;
  }
  start.disabled = busy || !health?.ffmpeg || job?.status === 'stopping';
  $('reset').disabled = busy;
  $('new').disabled = $('tasks').disabled = busy;
  if (profile) {
    const { width, height, fps, bitrateKbps } = profile;
    $('dimensions').textContent = (portrait ? [height,width] : [width,height]).join(' × ');
    $('bitrate').textContent = bitrateKbps.toLocaleString('en-US');
    $('codec').lastChild.textContent = ' ' + fps + ' FPS';
  }
  const running = job?.status === 'running';
  $('fps').textContent = running && job.metrics.fps ? job.metrics.fps.toFixed(1) : '--';
  $('dropped').textContent = running ? job.metrics.dropped : '--';
  $('status').className = job?.status || '';
  $('status').lastElementChild.textContent = job ? status(job) : '待机';
  $('timer').textContent = [3600,60,1].map((unit, i) =>
    String(Math.floor((job?.metrics.elapsed || 0) / unit) % (i ? 60 : Infinity)).padStart(2,'0')).join(':');
  $('sourceName').textContent = src === 'udp' ? '实时输入 · UDP ' + $('port').value :
    src === 'file' ? $('media').value || '视频文件' : '测试信号';
  showText('waiting', job?.status === 'starting' ? src === 'udp' ? '等待 UDP 音视频输入…' : '正在启动编码…' :
    job?.status === 'retrying' ? '正在重试连接…' : '');
  const completed = job?.status === 'completed';
  const hasPreview = job?.previewAt && (running || completed) && !offline;
  if (hasPreview) {
    const url = studioUrl('api/streams/' + job.id + '/preview.jpg?t=' + job.previewAt);
    if ($('preview').getAttribute('src') !== url) $('preview').src = url;
  }
  $('poster').hidden = !!hasPreview;
  $('preview').hidden = !hasPreview;
  const hls = local && !offline && (completed || (running && job.metrics.elapsed > 2.3));
  $('copy').hidden = !hls;
  if (!hls) stopPlayer();
  $('audio').hidden = !hls || !$('player').canPlayType('application/vnd.apple.mpegurl');
  $('audio').textContent = $('player').hidden ? '有声播放' : '返回监看';
  renderLogs(job);
}

function selectJob(job, duplicate = false) {
  stopPlayer();
  selected = duplicate ? null : job?.id || null;
  $('taskDialog').close();
  showText('error', '');
  form.reset();
  $('url').value = '';
  $('name').value = job ? (job.name + (duplicate ? ' 副本' : '')).slice(0,60) : '直播任务 ' + String(jobs.length + 1).padStart(2,'0');
  if (job) {
    fields.source.value = job.source.type;
    fields.target.value = job.target === 'HLS' ? 'local' : 'rtmp';
    $('profile').value = job.profile;
    $('orientation').value = job.orientation;
    if (job.source.type === 'file') {
      const file = job.source.file;
      if (![...$('media').options].some(x => x.value === file)) $('media').add(new Option(file, file));
      $('media').value = file;
      $('loop').checked = job.source.loop;
    }
    if (job.source.type === 'udp') $('port').value = job.source.port;
  }
  $('reset').replaceChildren(icon(selected ? 'copy' : 'reset'), selected ? '复制配置' : '重置');
  render();
}

function renderTasks() {
  const key = JSON.stringify([health?.limit, ...jobs.map(j => [j.id, j.status])]);
  if (key === taskKey) return;
  taskKey = key;
  const list = $('taskList');
  list.replaceChildren();
  const running = jobs.filter(j => j.active).length;
  $('limits').textContent = '运行中 ' + running + ' / ' + (health?.limit ?? '—');
  if (!jobs.length) list.append(el('p', '暂无任务', 'empty'));
  for (const job of jobs) {
    const row = el('div', '', 'line task');
    const info = el('button', '', 'taskInfo');
    info.append(el('b', job.name), el('small', job.target + ' · ' + job.profile + ' · ' + status(job), job.active ? 'live' : ''));
    info.onclick = () => selectJob(job);
    const choose = el('button', '查看', 'outline');
    choose.onclick = info.onclick;
    row.append(info, choose);
    if (!job.active) {
      const del = el('button', '', 'link secondary');
      del.title = '删除任务';
      del.append(icon('trash'));
      del.onclick = async () => {
        if (!confirm('删除任务“' + job.name + '”？已上传的素材将保留。')) return;
        try {
          await api('streams/' + job.id, 'DELETE');
          if (selected === job.id) selectJob(null);
          await refresh();
        } catch (err) { alert(err.message); }
      };
      row.append(del);
    }
    list.append(row);
  }
}

if (viaGateway) {
  const dialog = $('inquiryDialog');
  const list = $('inquiryList');
  const dates = new Intl.DateTimeFormat('zh-CN', {
    month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit', hourCycle:'h23',
  });
  let page = 1, revision = 0, conceal;

  function clearInquiries() {
    ++revision;
    conceal?.();
    list.replaceChildren();
    $('inquiryBody').scrollTop = 0;
    $('inquiryPager').hidden = true;
    $('inquiryTotal').textContent = '';
    showText('inquiryState', '');
    showText('inquiryError', '');
  }

  function inquiryRow(item) {
    const row = el('li', '', 'inquiry');
    const path = 'inquiries/' + encodeURIComponent(item.id);
    const info = el('div', '', 'inquiryInfo');
    const state = el('span', '', 'inquiryStatus');
    info.append(el('b', item.intent), state, el('time', dates.format(item.createdAt)));
    const contact = el('div', '', 'inquiryContact');
    const value = el('bdi', item.masked);
    const view = el('button', '查看', 'link');
    contact.append(el('small', item.method === 'phone' ? '手机号' : '微信号'), value, view);
    const actions = el('div', '', 'inquiryActions');
    const mark = el('button', '', 'outline');
    const remove = el('button', '', 'link secondary');
    remove.append(icon('trash'));
    remove.title = '删除咨询';
    remove.setAttribute('aria-label', '删除咨询');
    actions.append(mark, remove);
    row.append(info, contact, actions);

    function updateStatus() {
      state.textContent = item.contacted ? '已联系' : '待联系';
      state.className = 'inquiryStatus ' + (item.contacted ? 'success' : 'warning');
      mark.textContent = item.contacted ? '改为待联系' : '标记已联系';
    }
    updateStatus();

    // 每次查看只保留一个明文值。收起时使未完成的请求失效，防止迟到的响应重新显示。
    function mask() {
      value.textContent = item.masked;
      view.textContent = '查看';
      view.setAttribute('aria-expanded', 'false');
      conceal = null;
    }
    view.setAttribute('aria-expanded', 'false');
    view.onclick = async () => {
      const open = view.getAttribute('aria-expanded') === 'true';
      conceal?.();
      if (open) return;
      showText('inquiryError', '');
      const hide = () => mask();
      conceal = hide;
      view.textContent = '收起';
      view.setAttribute('aria-expanded', 'true');
      value.textContent = '读取中…';
      try {
        const { contact } = await api(path);
        if (conceal === hide && dialog.open && !document.hidden) value.textContent = contact;
      } catch {
        if (conceal !== hide) return;
        mask();
        showText('inquiryError', '无法查看联系方式，请刷新后重试。');
      }
    };

    async function change(deleting) {
      conceal?.();
      if (deleting && !confirm('删除这条看车咨询和联系方式？删除后无法恢复。')) return;
      mark.disabled = remove.disabled = view.disabled = true;
      showText('inquiryError', '');
      try {
        if (deleting) {
          await api(path, 'DELETE');
          if (dialog.open && row.isConnected) await loadInquiries(page);
        } else {
          await api(path, 'PATCH', { contacted: !item.contacted });
          item.contacted = !item.contacted;
          updateStatus();
        }
      } catch {
        if (dialog.open && row.isConnected) showText('inquiryError', '操作未完成，请刷新后重试。');
      } finally {
        mark.disabled = remove.disabled = view.disabled = false;
      }
    }
    mark.onclick = () => change(false);
    remove.onclick = () => change(true);
    return row;
  }

  async function loadInquiries(target) {
    clearInquiries();
    const request = revision;
    $('refreshInquiries').disabled = true;
    showText('inquiryState', '正在加载咨询…');
    try {
      const result = await api('inquiries?page=' + target);
      if (request !== revision || !dialog.open) return;
      const { items, total, pageSize } = result;
      const pages = Math.max(1, Math.ceil(total / pageSize));
      if (target > pages) return loadInquiries(pages);
      page = result.page;
      list.replaceChildren(...items.map(inquiryRow));
      showText('inquiryState', total ? '' : '暂无看车咨询');
      $('inquiryTotal').textContent = '共 ' + total + ' 条';
      $('inquiryPager').hidden = pages <= 1;
      $('inquiryPage').textContent = page + ' / ' + pages;
      $('prevInquiries').disabled = page <= 1;
      $('nextInquiries').disabled = page >= pages;
    } catch {
      if (request === revision) showText('inquiryState', '咨询加载失败，请点击刷新重试。');
    } finally {
      if (request === revision) $('refreshInquiries').disabled = false;
    }
  }

  $('inquiries').onclick = () => { dialog.showModal(); loadInquiries(1); };
  $('refreshInquiries').onclick = () => loadInquiries(page);
  $('prevInquiries').onclick = () => loadInquiries(page - 1);
  $('nextInquiries').onclick = () => loadInquiries(page + 1);
  dialog.onclose = clearInquiries;
  document.addEventListener('visibilitychange', () => { if (document.hidden) conceal?.(); });
  window.addEventListener('pagehide', () => { if (dialog.open) dialog.close(); clearInquiries(); });
}

async function loadMedia(chosen) {
  const { files } = await api('media');
  const select = $('media');
  select.replaceChildren(new Option('选择已上传的视频', ''));
  files.forEach(({ name }) => select.add(new Option(name, name)));
  select.value = chosen || '';
}

async function refresh() {
  if (busy) return;
  const id = ++refreshId;
  try {
    const [{ streams }, info] = await Promise.all([api('streams'), api('health')]);
    if (id !== refreshId || busy) return;
    jobs = streams;
    if (health && info.bootedAt !== health.bootedAt) cleared.clear();
    setHealth(info);
    if (!initialized) {
      initialized = true;
      await loadMedia();
      selectJob(jobs.find(j => j.active) || jobs[0]);
    } else if (selected && !current()) selectJob(null);
    if ($('taskDialog').open) renderTasks();
  } catch {
    if (id === refreshId && !busy) setHealth(null);
  }
  render();
}
form.addEventListener('change', render);
form.addEventListener('submit', async e => {
  e.preventDefault();
  if (busy || !health?.ffmpeg) return;
  showText('error','');
  const job = current();
  const source = {type:fields.source.value};
  if (source.type === 'udp') source.port = Number($('port').value);
  if (source.type === 'file') Object.assign(source, {file:$('media').value, loop:$('loop').checked});
  const data = {
    name:$('name').value, source, orientation:$('orientation').value, profile:$('profile').value,
    destination:fields.target.value === 'local' ? null : $('url').value.trim(),
  };
  busy = true;
  ++refreshId;
  render();
  try {
    const { stream } = job ? await api('streams/' + selected + (job.active ? '/stop' : '/start'), 'POST') :
      await api('streams', 'POST', data);
    jobs = [stream, ...jobs.filter(j => j.id !== stream.id)];
    selectJob(stream);
  } catch (err) { showText('error', err.message); }
  finally { busy = false; render(); }
});
$('upload').onclick = () => $('fileInput').click();
$('fileInput').onchange = async () => {
  const file = $('fileInput').files[0];
  if (!file) return;
  $('fileInput').value = '';
  showText('error','');
  busy = true;
  render();
  $('upload').textContent = '上传中…';
  try {
    await api('media/' + encodeURIComponent(file.name), 'PUT', file);
    await loadMedia(file.name);
    toast('素材已上传');
  } catch (err) { showText('error', err.message); }
  finally {
    busy = false;
    $('upload').replaceChildren(icon('upload'), '上传');
    render();
  }
};
$('reset').onclick = () => selectJob(current(), !!current());
$('create').onclick = $('new').onclick = () => selectJob(null);
$('tasks').onclick = () => { renderTasks(); $('taskDialog').showModal(); };
$('help').onclick = () => $('guide').showModal();
for (const close of document.querySelectorAll('[data-close]')) close.onclick = () => close.closest('dialog').close();
$('clear').onclick = () => { cleared.set(selected, Date.now()); renderLogs(current()); };
$('copy').onclick = async () => {
  try { await navigator.clipboard.writeText(hlsUrl()); toast('已复制工作台 HLS 监看地址'); }
  catch { prompt('工作台 HLS 监看地址', hlsUrl()); }
};
$('audio').onclick = async () => {
  if (!$('player').hidden) { stopPlayer(); render(); return; }
  $('player').src = hlsUrl();
  $('player').hidden = false;
  $('screen').classList.add('playing');
  try { await $('player').play(); }
  catch { stopPlayer(); toast(viaGateway ? '播放失败，请检查直播状态或刷新工作台' : '播放失败，可复制 HLS 地址到 VLC 播放'); }
  render();
};
$('fullscreen').onclick = async () => {
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else await $('screen').requestFullscreen();
  } catch { toast('当前浏览器不支持全屏监看'); }
};
await refresh();
setInterval(() => { if (!document.hidden) refresh(); }, 1000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
