// 只有启用管理鉴权的站点才会注入该标记。
if (document.body.hasAttribute('data-inquiries')) setupConsultation();

function setupConsultation() {
  const byId = id => document.getElementById('consult' + id);
  const dialog = byId(''), trigger = byId('Open'), form = byId('Form');
  const contact = byId('Contact'), { channel, consent, intent } = form.elements;
  const send = byId('Send'), error = byId('Error'), done = byId('Done');
  let pending;

  function tell(text = '', field) {
    error.textContent = text;
    error.hidden = !text;
    contact.removeAttribute('aria-invalid');
    if (field === contact) contact.setAttribute('aria-invalid', 'true');
    field?.focus();
  }
  function pickMethod() {
    const phone = channel.value === 'phone';
    contact.value = '';
    contact.type = contact.inputMode = phone ? 'tel' : 'text';
    contact.setAttribute('aria-label', phone ? '手机号' : '微信号');
    contact.placeholder = phone ? '请输入 11 位手机号' : '请输入微信号';
    tell();
  }
  function busy(value) {
    for (const el of form.elements) el.disabled = value;
    send.textContent = value ? '正在提交…' : '提交咨询';
  }
  function reset() {
    window.frameElement?.classList.remove('consulting');
    pending?.abort();
    pending = null;
    busy(false);
    form.reset();
    pickMethod();
    form.hidden = false;
    done.hidden = true;
    byId('Title').textContent = '购车咨询';
  }
  trigger.hidden = false;
  trigger.onclick = () => {
    reset();
    dialog.showModal();
    trigger.dataset.opened = '';
    window.frameElement?.classList.add('consulting');
    dialog.scrollTop = 0;
  };
  byId('Close').onclick = byId('Return').onclick = () => dialog.close();
  dialog.onclick = e => { if (e.target === dialog) dialog.close(); };
  dialog.onclose = reset;
  window.addEventListener('pagehide', reset);
  channel.onchange = () => { pickMethod(); contact.focus(); };
  form.oninput = () => tell();
  form.onsubmit = async event => {
    event.preventDefault();
    if (pending) return;
    const phone = channel.value === 'phone';
    const value = phone ? contact.value.replace(/[ -]/g, '').replace(/^\+86/, '') : contact.value.trim();
    if (phone && !/^1[3-9]\d{9}$/.test(value)) return tell('请填写 11 位中国大陆手机号', contact);
    if (!phone && !/^[a-zA-Z][a-zA-Z0-9_-]{5,19}$/.test(value))
      return tell('微信号需以字母开头，长度为 6 至 20 位', contact);
    if (!consent.checked) return tell('请先勾选联系授权', consent);

    const data = { method: channel.value, contact: value, intent: intent.value, consent: true };
    const request = new AbortController();
    pending = request;
    const timer = setTimeout(() => request.abort(), 12000);
    busy(true);
    try {
      const response = await fetch('/api/inquiries', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data), signal: request.signal, redirect: 'error',
      });
      const result = await response.json();
      if (pending !== request || !dialog.open) return;
      if (!response.ok || !result.ok) {
        return tell(response.status === 429 ? '提交过于频繁，请稍后再试' : '未能提交，请检查填写内容或稍后再试');
      }
      contact.value = '';
      form.hidden = true;
      done.hidden = false;
      byId('Title').textContent = '咨询已提交';
      byId('Return').focus();
    } catch {
      if (pending === request) tell('暂时无法确认提交结果，请检查网络后重试');
    } finally {
      clearTimeout(timer);
      if (pending === request) { pending = null; busy(false); }
    }
  };
}
