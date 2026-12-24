import { isIP } from 'node:net';
import { createAdminAuth } from './admin-auth.mjs';
import { ApiError } from './config.mjs';

// 仅接受明确配置的 HTTPS 站点，或者没有反代的本机预览。
export async function createSite({ configPath, internalToken, studio, origin }) {
  if (!internalToken) throw new Error('缺少工作台内部凭据');
  const secure = Boolean(origin);
  if (secure && (!URL.canParse(origin) || new URL(origin).protocol !== 'https:'
      || new URL(origin).origin !== origin)) {
    throw new Error('PUBLIC_ORIGIN 必须为完整 HTTPS 来源，不含路径或结尾斜线');
  }
  const authorize = await createAdminAuth(configPath, { secure });

  async function handle(req, res) {
    const { headers, method } = req;
    const { host } = headers;
    const path = req.url.split('?')[0];
    const read = method === 'GET' || method === 'HEAD';
    const expected = secure ? origin : 'http://' + host;
    const deny = () => { throw new ApiError(403, '请求来源不受信任'); };
    if (secure) {
      // 本机反代必须覆盖 Host 及来源地址，不接受来自客户端的转发链。
      if ('https://' + host !== origin || headers['x-forwarded-proto'] !== 'https'
          || !isIP(headers['x-real-ip'])) deny();
      res.setHeader('Strict-Transport-Security', 'max-age=86400');
    } else {
      const port = req.socket.localPort === 80 ? '' : ':' + req.socket.localPort;
      if (host !== 'localhost' + port && host !== '127.0.0.1' + port) deny();
      headers['x-real-ip'] = req.socket.remoteAddress;
    }
    if ((!read || headers.origin !== undefined) && headers.origin !== expected) deny();
    const entrance = ['/', '/admin', '/admin/'].includes(path);
    if (['cross-site', 'same-site'].includes(headers['sec-fetch-site'])
        && !(read && entrance && headers['sec-fetch-mode'] === 'navigate')) deny();
    if (!path.startsWith('/') || path.startsWith('//') || path.includes('\\')) deny();
    if (path === '/admin') {
      res.writeHead(308, { Location: '/admin/' });
      res.end();
      return true;
    }
    if (!path.startsWith('/admin/')) return false;

    // 先检查会话，再去掉 /admin。所有工作台静态文件、API、预览和上传共用鉴权。
    if (await authorize(req, res)) {
      req.url = req.url.slice('/admin'.length);
      studio.handle(req, res);
    }
    return true;
  }
  return { internalToken, handle, inquiries: studio.inquiries };
}
