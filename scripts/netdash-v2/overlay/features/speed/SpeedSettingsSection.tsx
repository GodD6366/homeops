import { ConsoleLoading } from "../../components/ConsoleLoading";
import { tr } from "../../i18n/index.ts";
import React, { useEffect, useId, useMemo, useState } from "react";
import {
  IconBell as Bell,
  IconChevronDown as ChevronDown,
  IconCircleAlert as CircleAlert,
  IconCircleCheck as CircleCheck,
  IconClock as Clock,
  IconSliders as Sliders,
} from "../../components/v5/KubaiIcons";
import { UniFiCheckbox, UniFiSelect } from "../../components/v5/UniFiPrimitives";
import {
  PROXY_SOURCE_OPTIONS,
  SCHEDULE_INTERVAL_PRESETS,
  formatIntervalLabel,
  formatScheduleDateTime,
  type SpeedtestConfig,
  type SpeedtestHelperStatus,
  type SpeedtestProxyContext,
  type SpeedtestProxySource,
  type SpeedtestRuntimeState,
} from "./homeopsSpeedApi";

interface ConfigDraft {
  scheduleEnabled: boolean;
  scheduleIntervalMinutes: string;
  preferredServerId: string;
  preferredRegionsText: string;
  minDownloadMbps: string;
  minUploadMbps: string;
  maxLatencyMs: string;
  alertEnabled: boolean;
  alertCooldownMinutes: string;
  alertOnManual: boolean;
  historyLimit: string;
  proxyGroup: string;
  proxySource: SpeedtestProxySource;
  proxyStreams: string;
}

function configToDraft(config: SpeedtestConfig): ConfigDraft {
  return {
    scheduleEnabled: config.scheduleEnabled,
    scheduleIntervalMinutes: String(config.scheduleIntervalMinutes),
    preferredServerId: config.preferredServerId,
    preferredRegionsText: config.preferredRegions.join(", "),
    minDownloadMbps: config.minDownloadMbps === null ? "" : String(config.minDownloadMbps),
    minUploadMbps: config.minUploadMbps === null ? "" : String(config.minUploadMbps),
    maxLatencyMs: config.maxLatencyMs === null ? "" : String(config.maxLatencyMs),
    alertEnabled: config.alertEnabled,
    alertCooldownMinutes: String(config.alertCooldownMinutes),
    alertOnManual: config.alertOnManual,
    historyLimit: String(config.historyLimit),
    proxyGroup: config.proxyGroup,
    proxySource: config.proxySource,
    proxyStreams: String(config.proxyStreams),
  };
}

function parseOptionalPositive(raw: string, label: string, max: number): { value: number | null; error?: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { value: null };
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed <= 0 || parsed > max) {
    return { value: null, error: tr("{0} 需为大于 0 且不超过 {1} 的数字", label, max) };
  }
  return { value: parsed };
}

function validateAndBuildPatch(draft: ConfigDraft): { patch?: Partial<SpeedtestConfig>; error?: string } {
  const interval = Number(draft.scheduleIntervalMinutes.trim());
  if (!Number.isFinite(interval) || !Number.isInteger(interval) || interval < 30 || interval > 10_080) {
    return { error: tr("定时测速间隔需在 30 至 10080 分钟之间") };
  }

  const serverId = draft.preferredServerId.trim();
  if (serverId && !/^\d{1,12}$/.test(serverId)) {
    return { error: tr("首选节点 ID 必须为 1-12 位纯数字") };
  }

  const minDown = parseOptionalPositive(draft.minDownloadMbps, tr("最低下行"), 100_000);
  if (minDown.error) return { error: minDown.error };
  const minUp = parseOptionalPositive(draft.minUploadMbps, tr("最低上行"), 100_000);
  if (minUp.error) return { error: minUp.error };
  const maxLat = parseOptionalPositive(draft.maxLatencyMs, tr("最高延迟"), 10_000);
  if (maxLat.error) return { error: maxLat.error };

  const cooldown = Number(draft.alertCooldownMinutes.trim());
  if (!Number.isFinite(cooldown) || !Number.isInteger(cooldown) || cooldown < 5 || cooldown > 10_080) {
    return { error: tr("告警冷却时间需在 5 至 10080 分钟之间") };
  }

  const historyLimit = Number(draft.historyLimit.trim());
  if (!Number.isFinite(historyLimit) || !Number.isInteger(historyLimit) || historyLimit < 20 || historyLimit > 500) {
    return { error: tr("历史保留条数需在 20 至 500 之间") };
  }

  const proxyStreams = Number(draft.proxyStreams.trim());
  if (!Number.isFinite(proxyStreams) || !Number.isInteger(proxyStreams) || proxyStreams < 1 || proxyStreams > 8) {
    return { error: tr("代理测速并发数需在 1 至 8 之间") };
  }

  const preferredRegions = draft.preferredRegionsText
    .split(/[,，\n]/)
    .map((item) => item.trim())
    .filter(Boolean)
    .slice(0, 8);

  return {
    patch: {
      scheduleEnabled: draft.scheduleEnabled,
      scheduleIntervalMinutes: interval,
      preferredServerId: serverId,
      preferredRegions,
      minDownloadMbps: minDown.value,
      minUploadMbps: minUp.value,
      maxLatencyMs: maxLat.value,
      alertEnabled: draft.alertEnabled,
      alertCooldownMinutes: cooldown,
      alertOnManual: draft.alertOnManual,
      historyLimit,
      proxyGroup: draft.proxyGroup.trim().slice(0, 80),
      proxySource: draft.proxySource,
      proxyStreams,
    },
  };
}

const STREAM_OPTIONS: Array<{ value: string; label: string }> = [1, 2, 3, 4, 5, 6, 7, 8].map((n) => ({
  value: String(n),
  label: tr("{0} 并发流", n),
}));

export function SpeedSettingsSection({
  config,
  runtime,
  helper,
  proxy,
  canEdit,
  loading,
  onSave,
}: {
  config: SpeedtestConfig | null;
  runtime: SpeedtestRuntimeState | null;
  helper: SpeedtestHelperStatus | null;
  proxy: SpeedtestProxyContext | null;
  canEdit: boolean;
  loading: boolean;
  onSave: (patch: Partial<SpeedtestConfig>) => Promise<{ ok: boolean; config?: SpeedtestConfig; message?: string; error?: string }>;
}) {
  const panelId = useId();
  const groupListId = useId();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<ConfigDraft | null>(() => (config ? configToDraft(config) : null));
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!config || dirty) return;
    setDraft(configToDraft(config));
  }, [config, dirty]);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), 3500);
    return () => window.clearTimeout(timer);
  }, [notice]);

  const updateDraft = (updater: (prev: ConfigDraft) => ConfigDraft) => {
    setDraft((prev) => (prev ? updater(prev) : prev));
    setDirty(true);
    setNotice(null);
    setErrorMsg(null);
  };

  const summaryText = useMemo(() => {
    if (loading && !config) return "…";
    if (!config) return tr("未接入");
    const parts: string[] = [];
    parts.push(
      config.scheduleEnabled
        ? tr("定时每 {0}", formatIntervalLabel(config.scheduleIntervalMinutes))
        : tr("定时关闭"),
    );
    const hasThresholds =
      config.minDownloadMbps !== null || config.minUploadMbps !== null || config.maxLatencyMs !== null;
    if (config.alertEnabled) {
      parts.push(hasThresholds ? tr("阈值告警已开") : tr("失败告警已开"));
    }
    return parts.join(" · ");
  }, [config, loading]);

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!draft || !canEdit || saving) return;
    const validated = validateAndBuildPatch(draft);
    if (validated.error || !validated.patch) {
      setErrorMsg(validated.error || tr("请检查输入参数"));
      setNotice(null);
      return;
    }
    setSaving(true);
    setErrorMsg(null);
    setNotice(null);
    const res = await onSave(validated.patch);
    setSaving(false);
    if (res.ok) {
      if (res.config) setDraft(configToDraft(res.config));
      setDirty(false);
      setNotice(res.message || tr("测速配置已保存"));
    } else {
      setErrorMsg(res.error || tr("保存配置失败"));
    }
  };

  const handleReset = () => {
    if (!config) return;
    setDraft(configToDraft(config));
    setDirty(false);
    setErrorMsg(null);
    setNotice(null);
  };

  const disabled = !canEdit || saving || !draft;

  return (
    <section
      className={`u5-m-card u5-speed-history md:!rounded-none md:!border-0 md:!border-t md:!border-[var(--u5-hairline)] md:!bg-transparent md:pt-1 md:!shadow-none ${
        open ? "!overflow-visible" : ""
      }`}
    >
      <button
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((v) => !v)}
        className="flex min-h-[48px] w-full items-center justify-between gap-3 px-4 py-2.5 text-left transition hover:bg-[var(--u5-hover)] md:px-1 md:hover:bg-transparent"
      >
        <span className="flex shrink-0 items-center gap-2">
          <Sliders size={15} className="text-[var(--u5-ink-3)]" />
          <span className="text-[length:var(--u5-fs-base)] font-medium text-[var(--u5-ink)]">
            {tr("定时测速与告警策略")}
          </span>
        </span>
        <span className="flex min-w-0 items-center gap-2.5">
          {!open && (
            <span className="u5-mono truncate text-[length:var(--u5-fs-xs)] text-[var(--u5-ink-3)]">
              {summaryText}
            </span>
          )}
          <ChevronDown
            size={15}
            className={`shrink-0 text-[var(--u5-ink-3)] transition-transform ${open ? "rotate-180" : ""}`}
          />
        </span>
      </button>

      {open && (
        <div
          id={panelId}
          className="flex flex-col gap-4 border-t border-[var(--u5-hairline)] px-4 pb-5 pt-3.5 md:border-t-0 md:px-0 md:pt-2"
        >
          {!draft ? (
            <div className="py-6 text-center text-[length:var(--u5-fs-sm)] text-[var(--u5-ink-3)]">
              {loading ? <ConsoleLoading label="正在读取测速配置" variant="settings" /> : tr("暂未获取到测速配置，请稍后重试")}
            </div>
          ) : (
            <form onSubmit={(e) => void handleSubmit(e)} className="flex flex-col gap-4">
              {/* 运行状态与引擎提示条 */}
              <div className="flex flex-wrap items-center gap-2 rounded-[var(--u5-r-panel)] bg-[var(--u5-subtle)] px-3 py-2.5 text-[length:var(--u5-fs-xs)] text-[var(--u5-ink-2)]">
                {helper && (
                  <span
                    className={`u5-badge ${
                      helper.available
                        ? "bg-[var(--u5-ok-soft)] text-[var(--u5-ok)]"
                        : "bg-[var(--u5-bad-soft)] text-[var(--u5-bad)]"
                    }`}
                  >
                    {helper.available ? <CircleCheck size={12} /> : <CircleAlert size={12} />}
                    {helper.available ? tr("内置引擎就绪") : tr("引擎二进制缺失")}
                  </span>
                )}
                {runtime && (
                  <>
                    <span className="inline-flex items-center gap-1">
                      <Clock size={12} className="text-[var(--u5-ink-3)]" />
                      {runtime.schedulerActive
                        ? tr("下次定时：{0}", formatScheduleDateTime(runtime.nextScheduledRunAt))
                        : tr("调度未启用")}
                    </span>
                    {runtime.lastScheduledRunAt && (
                      <span className="u5-mono text-[var(--u5-ink-3)]">
                        {tr("上次：{0}", formatScheduleDateTime(runtime.lastScheduledRunAt))}
                        {runtime.lastScheduledStatus === "error" ? ` (${tr("失败")})` : ""}
                      </span>
                    )}
                    {runtime.lastAlertAt && (
                      <span
                        className="inline-flex min-w-0 max-w-full items-center gap-1 truncate text-[var(--u5-warn)]"
                        title={runtime.lastAlertSummary ?? undefined}
                      >
                        <Bell size={12} className="shrink-0" />
                        <span className="truncate">
                          {tr("上次告警 {0}", formatScheduleDateTime(runtime.lastAlertAt))}
                          {runtime.lastAlertSummary ? ` · ${runtime.lastAlertSummary}` : ""}
                        </span>
                      </span>
                    )}
                  </>
                )}
              </div>

              {!canEdit && (
                <div
                  role="status"
                  className="rounded-[var(--u5-r-sm)] border border-[var(--u5-hairline)] bg-[var(--u5-subtle)] px-3 py-2 text-[length:var(--u5-fs-xs)] text-[var(--u5-ink-2)]"
                >
                  {tr("当前为只读权限，仅管理员可修改定时策略、阈值告警与发起测速。")}
                </div>
              )}

              {/* 分组 1：定时外网测速与节点偏好 */}
              <div className="flex flex-col gap-3 rounded-[var(--u5-r-panel)] border border-[var(--u5-hairline)] bg-[var(--u5-surface)] p-3.5">
                <div className="flex items-center justify-between gap-3">
                  <label className="flex cursor-pointer items-center gap-2 text-[length:var(--u5-fs-sm)] font-medium text-[var(--u5-ink)]">
                    <UniFiCheckbox
                      checked={draft.scheduleEnabled}
                      disabled={disabled}
                      ariaLabel={tr("启用定时外网测速")}
                      onChange={(checked) => updateDraft((prev) => ({ ...prev, scheduleEnabled: checked }))}
                    />
                    <span>{tr("启用定时外网测速")}</span>
                  </label>
                  <span className="u5-mono text-[length:var(--u5-fs-xs)] text-[var(--u5-ink-3)]">
                    {tr("仅测外网宽带")}
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  {SCHEDULE_INTERVAL_PRESETS.map((preset) => {
                    const active = Number(draft.scheduleIntervalMinutes) === preset.minutes;
                    return (
                      <button
                        key={preset.minutes}
                        type="button"
                        disabled={disabled}
                        aria-pressed={active}
                        onClick={() =>
                          updateDraft((prev) => ({ ...prev, scheduleIntervalMinutes: String(preset.minutes) }))
                        }
                        className="u5-btn u5-btn-secondary !h-7 !px-2.5 !text-[length:var(--u5-fs-xs)]"
                      >
                        {preset.label}
                      </button>
                    );
                  })}
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <label className="flex flex-col gap-1">
                    <span className="text-[length:var(--u5-fs-xs)] text-[var(--u5-ink-2)]">
                      {tr("执行间隔（分钟）")}
                    </span>
                    <input
                      type="number"
                      min={30}
                      max={10080}
                      step={1}
                      disabled={disabled}
                      value={draft.scheduleIntervalMinutes}
                      onChange={(e) =>
                        updateDraft((prev) => ({ ...prev, scheduleIntervalMinutes: e.target.value }))
                      }
                      className="u5-input u5-mono"
                    />
                  </label>
                  <label className="flex flex-col gap-1">
                    <span className="text-[length:var(--u5-fs-xs)] text-[var(--u5-ink-2)]">
                      {tr("首选节点 ID（可选）")}
                    </span>
                    <input
                      type="text"
                      inputMode="numeric"
                      disabled={disabled}
                      placeholder={tr("留空自动优选")}
                      value={draft.preferredServerId}
                      onChange={(e) =>
                        updateDraft((prev) => ({ ...prev, preferredServerId: e.target.value }))
                      }
                      className="u5-input u5-mono"
                    />
                  </label>
                  <label className="flex flex-col gap-1">
                    <span className="text-[length:var(--u5-fs-xs)] text-[var(--u5-ink-2)]">
                      {tr("优先地区关键字")}
                    </span>
                    <input
                      type="text"
                      disabled={disabled}
                      placeholder={tr("如：上海, 北京")}
                      value={draft.preferredRegionsText}
                      onChange={(e) =>
                        updateDraft((prev) => ({ ...prev, preferredRegionsText: e.target.value }))
                      }
                      className="u5-input"
                    />
                  </label>
                </div>
              </div>

              {/* 分组 2：达标阈值与 Bark 告警 */}
              <div className="flex flex-col gap-3 rounded-[var(--u5-r-panel)] border border-[var(--u5-hairline)] bg-[var(--u5-surface)] p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <label className="flex cursor-pointer items-center gap-2 text-[length:var(--u5-fs-sm)] font-medium text-[var(--u5-ink)]">
                    <UniFiCheckbox
                      checked={draft.alertEnabled}
                      disabled={disabled}
                      ariaLabel={tr("不达标或定时失败时发送 Bark 告警")}
                      onChange={(checked) => updateDraft((prev) => ({ ...prev, alertEnabled: checked }))}
                    />
                    <span>{tr("阈值告警（Bark 推送）")}</span>
                  </label>
                  <label className="flex cursor-pointer items-center gap-2 text-[length:var(--u5-fs-xs)] text-[var(--u5-ink-2)]">
                    <UniFiCheckbox
                      checked={draft.alertOnManual}
                      disabled={disabled || !draft.alertEnabled}
                      ariaLabel={tr("手动测速不达标也推送")}
                      onChange={(checked) => updateDraft((prev) => ({ ...prev, alertOnManual: checked }))}
                    />
                    <span>{tr("手动测速也告警")}</span>
                  </label>
                </div>

                <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                  <label className="flex flex-col gap-1">
                    <span className="text-[length:var(--u5-fs-xs)] text-[var(--u5-ink-2)]">
                      {tr("最低下行 (Mbps)")}
                    </span>
                    <input
                      type="number"
                      min={0}
                      step="any"
                      disabled={disabled}
                      placeholder={tr("不限")}
                      value={draft.minDownloadMbps}
                      onChange={(e) =>
                        updateDraft((prev) => ({ ...prev, minDownloadMbps: e.target.value }))
                      }
                      className="u5-input u5-mono"
                    />
                  </label>
                  <label className="flex flex-col gap-1">
                    <span className="text-[length:var(--u5-fs-xs)] text-[var(--u5-ink-2)]">
                      {tr("最低上行 (Mbps)")}
                    </span>
                    <input
                      type="number"
                      min={0}
                      step="any"
                      disabled={disabled}
                      placeholder={tr("不限")}
                      value={draft.minUploadMbps}
                      onChange={(e) =>
                        updateDraft((prev) => ({ ...prev, minUploadMbps: e.target.value }))
                      }
                      className="u5-input u5-mono"
                    />
                  </label>
                  <label className="flex flex-col gap-1">
                    <span className="text-[length:var(--u5-fs-xs)] text-[var(--u5-ink-2)]">
                      {tr("最高延迟 (ms)")}
                    </span>
                    <input
                      type="number"
                      min={0}
                      step="any"
                      disabled={disabled}
                      placeholder={tr("不限")}
                      value={draft.maxLatencyMs}
                      onChange={(e) =>
                        updateDraft((prev) => ({ ...prev, maxLatencyMs: e.target.value }))
                      }
                      className="u5-input u5-mono"
                    />
                  </label>
                  <label className="flex flex-col gap-1">
                    <span className="text-[length:var(--u5-fs-xs)] text-[var(--u5-ink-2)]">
                      {tr("冷却时间（分钟）")}
                    </span>
                    <input
                      type="number"
                      min={5}
                      max={10080}
                      step={1}
                      disabled={disabled || !draft.alertEnabled}
                      value={draft.alertCooldownMinutes}
                      onChange={(e) =>
                        updateDraft((prev) => ({ ...prev, alertCooldownMinutes: e.target.value }))
                      }
                      className="u5-input u5-mono"
                    />
                  </label>
                </div>
              </div>

              {/* 分组 3：代理测速策略组与历史上限 */}
              <div className="flex flex-col gap-3 rounded-[var(--u5-r-panel)] border border-[var(--u5-hairline)] bg-[var(--u5-surface)] p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[length:var(--u5-fs-sm)] font-medium text-[var(--u5-ink)]">
                    {tr("代理测速与历史保留")}
                  </span>
                  {proxy && (
                    <span className="text-[length:var(--u5-fs-xs)] text-[var(--u5-ink-3)]">
                      {!proxy.available
                        ? proxy.reason || tr("代理控制端未就绪")
                        : proxy.hasConfiguredGroup
                          ? tr("已匹配策略组「{0}」", proxy.configuredGroup)
                          : proxy.configuredGroup
                            ? tr("未在 Mihomo 中找到「{0}」", proxy.configuredGroup)
                            : tr("未指定测速组，默认直测当前出口")}
                    </span>
                  )}
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
                  <label className="flex flex-col gap-1 sm:col-span-1">
                    <span className="text-[length:var(--u5-fs-xs)] text-[var(--u5-ink-2)]">
                      {tr("Mihomo 测速组")}
                    </span>
                    <input
                      type="text"
                      list={groupListId}
                      disabled={disabled}
                      placeholder={tr("如：Speedtest")}
                      value={draft.proxyGroup}
                      onChange={(e) =>
                        updateDraft((prev) => ({ ...prev, proxyGroup: e.target.value }))
                      }
                      className="u5-input"
                    />
                    <datalist id={groupListId}>
                      {(proxy?.selectorGroups ?? []).map((grp) => (
                        <option key={grp} value={grp} />
                      ))}
                    </datalist>
                  </label>
                  <div className="flex flex-col gap-1">
                    <span className="text-[length:var(--u5-fs-xs)] text-[var(--u5-ink-2)]">
                      {tr("默认测速源")}
                    </span>
                    <UniFiSelect<SpeedtestProxySource>
                      ariaLabel={tr("默认代理测速源")}
                      disabled={disabled}
                      value={draft.proxySource}
                      options={[...PROXY_SOURCE_OPTIONS]}
                      onChange={(next) => updateDraft((prev) => ({ ...prev, proxySource: next }))}
                    />
                  </div>
                  <div className="flex flex-col gap-1">
                    <span className="text-[length:var(--u5-fs-xs)] text-[var(--u5-ink-2)]">
                      {tr("默认并发流")}
                    </span>
                    <UniFiSelect<string>
                      ariaLabel={tr("默认代理测速并发流")}
                      disabled={disabled}
                      value={draft.proxyStreams}
                      options={STREAM_OPTIONS}
                      onChange={(next) => updateDraft((prev) => ({ ...prev, proxyStreams: next }))}
                    />
                  </div>
                  <label className="flex flex-col gap-1">
                    <span className="text-[length:var(--u5-fs-xs)] text-[var(--u5-ink-2)]">
                      {tr("历史保留条数")}
                    </span>
                    <input
                      type="number"
                      min={20}
                      max={500}
                      step={1}
                      disabled={disabled}
                      value={draft.historyLimit}
                      onChange={(e) =>
                        updateDraft((prev) => ({ ...prev, historyLimit: e.target.value }))
                      }
                      className="u5-input u5-mono"
                    />
                  </label>
                </div>
              </div>

              {/* 底部反馈与提交栏 */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0 flex-1 text-[length:var(--u5-fs-xs)]">
                  {errorMsg ? (
                    <span role="alert" className="text-[var(--u5-bad)]">
                      {errorMsg}
                    </span>
                  ) : notice ? (
                    <span role="status" className="text-[var(--u5-ok)]">
                      {notice}
                    </span>
                  ) : dirty ? (
                    <span className="text-[var(--u5-ink-3)]">{tr("有未保存的更改")}</span>
                  ) : null}
                </div>
                {canEdit && (
                  <div className="flex shrink-0 items-center gap-2">
                    <button
                      type="button"
                      disabled={!dirty || saving}
                      onClick={handleReset}
                      className="u5-btn u5-btn-secondary"
                    >
                      {tr("重置")}
                    </button>
                    <button
                      type="submit"
                      disabled={saving || !dirty}
                      className="u5-btn u5-btn-primary"
                    >
                      {saving ? tr("保存中…") : tr("保存配置")}
                    </button>
                  </div>
                )}
              </div>
            </form>
          )}
        </div>
      )}
    </section>
  );
}
