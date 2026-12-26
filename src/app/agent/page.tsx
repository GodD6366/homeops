import { headers } from 'next/headers';
import { redirect } from 'next/navigation';

import AgentInterface from '@/app/agent/AgentInterface';
import AdminConsoleShell from '@/app/components/AdminConsoleShell';
import { getSessionAuthContext } from '@/app/server/auth/guard.server';
import { getCapabilityRegistry } from '@/app/server/capabilities';
import { MCP_PROTOCOL_VERSION } from '@/app/server/capabilities/mcp.server';
import { toApiTokenSummaryDto, type ApiTokenSummaryDto } from '@/app/server/mcp-token.server';
import { getRepositories } from '@/app/server/repositories';

export const dynamic = 'force-dynamic';

export default async function AgentPage() {
  const requestHeaders = await headers();
  const ctx = await getSessionAuthContext(requestHeaders);
  if (!ctx.authenticated) redirect('/login');

  const protocol = requestHeaders.get('x-forwarded-proto')?.split(',')[0]?.trim() || 'https';
  const host = requestHeaders.get('x-forwarded-host') || requestHeaders.get('host');
  const origin = host ? `${protocol}://${host}` : (process.env.HOMEOPS_API_URL || 'https://<HOST>');
  const canManageToken = ctx.isOwner || ctx.scopes.includes('admin:tokens') || ctx.scopes.includes('*');
  const canIssueFullAccess = ctx.isOwner || ctx.scopes.includes('*');
  const registry = getCapabilityRegistry();

  let initialTokens: ApiTokenSummaryDto[] = [];
  if (canManageToken) {
    try {
      const records = await getRepositories().apiToken.listActive();
      initialTokens = records.map(toApiTokenSummaryDto);
    } catch (error) {
      console.error('读取活跃 API Token 列表失败:', error);
    }
  }

  return (
    <AdminConsoleShell
      eyebrow="CONNECT / MCP ACCESS"
      title="MCP 接入"
      description="统一 Streamable HTTP 端点，支持 MCP 2026-07-28 与旧版客户端及 homeops CLI"
    >
      <AgentInterface
        origin={origin}
        mcpProtocolVersion={MCP_PROTOCOL_VERSION}
        toolCount={registry.list().length}
        canManageToken={canManageToken}
        canIssueFullAccess={canIssueFullAccess}
        callerScopes={ctx.scopes}
        initialTokens={initialTokens}
      />
    </AdminConsoleShell>
  );
}
