import { buildInstallBundleScript } from '@/app/server/homeops-installer/bundle.server';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/**
 * GET /api/v1/public/install-homeops.sh —— HOMEOPS 外部一键安装脚本（公开，无凭据）。
 * 每次请求从仓库当前 skill/CLI 源文件重新打包，保证脚本与部署版本始终一致。
 *
 * 用法：
 *   curl -fsSL https://<HOST>/api/v1/public/install-homeops.sh | bash -s -- \
 *     --api-url https://<HOST> --token <admin:tokens Bearer Token>
 */
export async function GET(): Promise<Response> {
  const bundle = await buildInstallBundleScript();
  return new Response(bundle.script, {
    headers: {
      'Content-Type': 'text/x-shellscript; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Homeops-Bundle-Version': bundle.version,
      'X-Homeops-Bundle-Files': String(bundle.fileCount),
      'X-Homeops-Bundle-Revision': bundle.revision,
    },
  });
}
