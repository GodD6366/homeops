export async function register() {
  if (
    process.env.NEXT_RUNTIME === 'nodejs'
    && process.env.NEXT_PHASE !== 'phase-production-build'
  ) {
    const { initializeDatabase } = await import('./app/server/database');
    await initializeDatabase();

    const { loadPrivateSite } = await import('./app/server/smart-home/private-site');
    await loadPrivateSite();

    const { ensureFeatureFlags, isFeatureEnabled } = await import('./app/server/features/features.server');
    await ensureFeatureFlags();

    const { applyAppConfigEnvOverrides } = await import('./app/server/app-config.server');
    await applyAppConfigEnvOverrides();

    // 明文模式高风险警告（持续显示）
    const { getEncryptionState } = await import('./app/server/security/config-encryption.server');
    const encryptionState = getEncryptionState();
    if (!encryptionState.hasKey) {
      console.warn(
        encryptionState.plaintextMode
          ? '[高风险] 未配置 CONFIG_ENCRYPTION_KEY 且 ALLOW_PLAINTEXT_SECRETS=true：敏感配置以明文存储。'
          : '[高风险] 未配置 CONFIG_ENCRYPTION_KEY：敏感配置无法加密存储。',
      );
    }

    // 后台任务统一在此注册（禁止 import-time 启动）；禁用模块不产生外部副作用。
    const parseBool = (value: string | undefined, fallback = true) =>
      value === undefined ? fallback : !['0', 'false', 'no', 'off'].includes(value.trim().toLowerCase());

    // 开发进程可能连接线上 PostgreSQL，默认禁止备份、通知、探测与恢复等后台副作用。
    // Dokploy 的 production 运行默认开启，也可用 APP_BACKGROUND_JOBS_ENABLED 显式覆盖。
    const backgroundJobsEnabled = parseBool(
      process.env.APP_BACKGROUND_JOBS_ENABLED,
      process.env.NODE_ENV === 'production',
    );

    // 定期清理当前进程内的限流桶，不访问外部系统。
    const { pruneRateLimitBuckets } = await import('./app/server/rate-limit.server');
    const cleanupTimer = setInterval(pruneRateLimitBuckets, 5 * 60_000);
    cleanupTimer.unref();

    if (!backgroundJobsEnabled) {
      console.info('[runtime] 后台任务已禁用（开发模式默认值），仅提供交互式 Web/API 请求。');
      return;
    }

    const { startSmartHomeWorker } = await import('./app/server/smart-home/dashboard');
    startSmartHomeWorker();

    // 每轮自行检查模块开关，支持运行中启用；禁用时不会请求数据源。
    const { ensureAiUsageAutoSwitchWorker } = await import('./app/server/ai-usage-management.server');
    ensureAiUsageAutoSwitchWorker();

    // 历史快照：把页面用到的历史口径全部落本地库（上游按 Key 明细约 90 天保留期）。
    // 首次运行会回填可回填窗口，此后按增量窗口运行。
    if (parseBool(process.env.AI_USAGE_DAILY_SNAPSHOT_ENABLED)) {
      const { ensureAiUsageSnapshotWorker } = await import('./app/server/ai-usage-snapshot.server');
      ensureAiUsageSnapshotWorker();
    }

    if (await isFeatureEnabled('backup')) {
      const { ensureBackupScheduler } = await import('./app/server/backup/backup-scheduler.server');
      ensureBackupScheduler();
    }

    // 后台任务统一经独立插件目录按 feature 开关启停与 gating。
    const { ensurePluginBackgroundTasks } = await import('./plugins/bootstrap');
    await ensurePluginBackgroundTasks();
    // 调度器每轮检查模块与用户计划开关，允许运行中启用测速。
    const { ensureNetDashSpeedtestScheduler } = await import('./app/server/netdash-speedtest.server');
    ensureNetDashSpeedtestScheduler();
    if (await isFeatureEnabled('netdash')) {
      if (parseBool(process.env.NETDASH_PROBES_ENABLED)) {
        const { ensureNetworkServiceProbeScheduler } = await import('./app/server/netdash-service-probe.server');
        ensureNetworkServiceProbeScheduler();
      }
      if (parseBool(process.env.NETDASH_SAMPLING_ENABLED)) {
        const { ensureNetDashMetricScheduler } = await import('./app/server/netdash-metrics.server');
        ensureNetDashMetricScheduler();
      }
      const { ensureNetDashRecoveryScheduler } = await import('./app/server/netdash-recovery.server');
      ensureNetDashRecoveryScheduler();
    }
  }
}
