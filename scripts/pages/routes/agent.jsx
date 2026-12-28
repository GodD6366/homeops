import AdminConsoleShell from '@/app/components/AdminConsoleShell';
import AgentInterface from '@/app/agent/AgentInterface';
import { demo } from '../demo';

export default function AgentRoute() {
  const { fixture } = demo;
  return (
    <AdminConsoleShell
      eyebrow="CONNECT / MCP ACCESS"
      title="MCP 接入"
      description="统一 Streamable HTTP 端点，支持 MCP 2026-07-28 与旧版客户端及 homeops CLI"
    >
      <AgentInterface
        origin="https://homeops.example.invalid"
        mcpProtocolVersion={fixture.protocol}
        toolCount={fixture.capabilitiesCount}
        canManageToken
        canIssueFullAccess
        callerScopes={['*']}
        initialTokens={demo.settings.tokens}
      />
    </AdminConsoleShell>
  );
}
