// 在嵌入页捕获 fetch 引用之前安装。没有网络回退，CSP 也禁止连接。
window.fetch = async (input, init) => {
  const request = new Request(input, init);
  const { pathname } = new URL(request.url);
  const body = request.body ? await request.json() : {};
  const data = window.parent.demoRequest(pathname, request.method, body);
  if (data === undefined) {
    const message = '此操作需要自托管的 HomeOps 实例';
    return Response.json({ success: false, data: { message }, message }, { status: 403 });
  }
  if (pathname === '/api/netdash/device-limits') return Response.json(data);
  return Response.json({ success: true, code: 0, data });
};
