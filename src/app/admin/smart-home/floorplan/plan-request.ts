/** 访客的模型、网络和照片使用同一只读入口。即便同一浏览器已登录也不携带所有者会话。 */
export function planRequest(token: string | undefined, query: string, signal: AbortSignal) {
  if (token === undefined) return fetch('/api/smart-home?' + query, { cache: 'no-store', signal });
  return fetch('/api/public/floorplan?' + query, {
    headers: { Authorization: 'Floorplan ' + token },
    signal, credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer', redirect: 'error',
  });
}
