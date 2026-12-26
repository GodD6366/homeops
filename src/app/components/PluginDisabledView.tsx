import Link from 'next/link';
import { Puzzle } from 'lucide-react';

import AdminConsoleShell from '@/app/components/AdminConsoleShell';
import { FEATURE_DEFINITIONS, isFeatureAvailable } from '@/app/server/features/manifest';
import type { FeatureKey } from '@/app/server/features/manifest';

interface PluginDisabledViewProps {
  featureKey: FeatureKey;
  isOwner: boolean;
}

export default function PluginDisabledView({ featureKey, isOwner }: PluginDisabledViewProps) {
  const definition = FEATURE_DEFINITIONS[featureKey];
  const available = isFeatureAvailable(featureKey);
  const kindLabel = definition.kind === 'plugin' ? '插件' : '模块';

  return (
    <AdminConsoleShell
      eyebrow={`HOMEOPS / ${definition.kind === 'plugin' ? 'PLUGIN' : 'MODULE'} DISABLED`}
      title={definition.label}
      description={definition.description}
    >
      <div className="u5-panel mx-auto flex w-full max-w-[560px] flex-col gap-3 p-4">
        <div className="flex items-start gap-3">
          <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-[var(--u5-r-sm)] bg-[var(--u5-warn-soft)] text-[var(--u5-warn)]">
            <Puzzle size={16} aria-hidden="true" />
          </div>
          <div className="flex min-w-0 flex-1 flex-col gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="u5-sec-title">
                当前{kindLabel}处于{available ? '停用状态' : '环境变量禁用状态'}
              </h2>
              <span className="u5-badge bg-[var(--u5-warn-soft)] text-[var(--u5-warn)]">
                {available ? '已停用' : '环境禁用'}
              </span>
            </div>
            <p className="text-[12px] leading-relaxed text-[var(--u5-ink-2)]">
              {available
                ? `停用${kindLabel}后已暂停相关页面、API、可调用能力与后台任务，既有配置与历史数据均完整保留，随时可重新启用。`
                : `该${kindLabel}已被环境变量 FEATURE_${featureKey.toUpperCase()}_AVAILABLE=false 硬禁用，需修改部署环境配置后重启生效。`}
            </p>
            {definition.notes && (
              <div className="u5-tile-soft px-3 py-2 text-[11px] leading-relaxed text-[var(--u5-ink-3)]">
                {definition.notes}
              </div>
            )}
            <div className="flex flex-wrap items-center gap-2 pt-1">
              {isOwner && (
                <Link href="/admin/features" className="u5-btn u5-btn-primary">
                  前往模块与插件管理
                </Link>
              )}
              <Link href="/homepage" className="u5-btn u5-btn-secondary">
                返回首页
              </Link>
            </div>
          </div>
        </div>
      </div>
    </AdminConsoleShell>
  );
}
