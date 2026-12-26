import { tr } from "../../i18n/index.ts";
import { fmtBytes, isValidNum } from "../../lib/format";
import { IconRefresh as RotateCw } from "../../components/v5/KubaiIcons";
import { Button, StatusPulseDot } from "../../components/ui/Primitives";
import { CapsuleSeg } from "../../components/v5/UniFiPrimitives";
import {
  buildDiskKey,
  diskHealthMeta,
  diskTempTone,
  formatBytesPerSec,
  formatPowerOnHours,
  isDiskStandby,
  tonePillClass,
  toneTextClass,
  type DriveHostSnapshot,
  type StorageDiskInfo,
} from "./infraDriveApi";

interface SmartAttrRow {
  key: string;
  name: string;
  meta?: string;
  value: string;
  tone?: "default" | "ok" | "warn" | "bad" | "muted";
}

function buildSmartRows(disk: StorageDiskInfo): SmartAttrRow[] {
  const { health } = disk;
  const rows: SmartAttrRow[] = [];

  const smartAssessment =
    health.smartPassed === true
      ? tr("通过 (PASSED)")
      : health.smartPassed === false
        ? tr("未通过 (FAILED)")
        : health.smartSupported
          ? tr("状态未知")
          : tr("未读取");

  const sourceLabel =
    health.smartSource === "smartctl"
      ? "smartctl"
      : health.smartSource === "sysfs"
        ? "sysfs"
        : tr("无数据源");

  rows.push({
    key: "assessment",
    name: tr("SMART 健康评估"),
    meta: health.summary ? `${sourceLabel} · ${health.summary}` : sourceLabel,
    value: smartAssessment,
    tone:
      health.status === "critical"
        ? "bad"
        : health.status === "warning"
          ? "warn"
          : health.status === "healthy"
            ? "ok"
            : "muted",
  });

  const tempTone = diskTempTone(health.tempC);
  rows.push({
    key: "temp",
    name: tr("磁盘温度"),
    meta: tr("参考范围：<50°C 正常 · 50–59°C 偏高 · ≥60°C 告警"),
    value: isValidNum(health.tempC) && health.tempC > 0 ? `${Math.round(health.tempC)} °C` : "—",
    tone: tempTone === "muted" ? "muted" : tempTone,
  });

  rows.push({
    key: "power-on",
    name: tr("累计通电时间"),
    meta: isValidNum(health.powerCycles) ? tr("累计通电循环 {0} 次", health.powerCycles.toLocaleString("zh-CN")) : undefined,
    value: formatPowerOnHours(health.powerOnHours),
    tone: health.powerOnHours !== null ? "default" : "muted",
  });

  rows.push({
    key: "wear",
    name: tr("寿命消耗 / 磨损度"),
    meta:
      isValidNum(health.wearPct)
        ? tr("预估剩余寿命 {0}%", Math.max(0, 100 - Math.round(health.wearPct)))
        : tr("仅支持报告磨损度的 NVMe / SSD"),
    value: isValidNum(health.wearPct) ? `${Math.round(health.wearPct)}%` : "—",
    tone:
      !isValidNum(health.wearPct)
        ? "muted"
        : health.wearPct >= 90
          ? "bad"
          : health.wearPct >= 75
            ? "warn"
            : "ok",
  });

  rows.push({
    key: "reallocated",
    name: tr("重映射扇区 (Reallocated Sectors)"),
    meta: tr("非零值表示已发生坏道替换，需持续关注"),
    value: isValidNum(health.reallocatedSectors) ? health.reallocatedSectors.toLocaleString("zh-CN") : "—",
    tone:
      !isValidNum(health.reallocatedSectors)
        ? "muted"
        : health.reallocatedSectors > 0
          ? "warn"
          : "ok",
  });

  rows.push({
    key: "pending",
    name: tr("待映射扇区 (Current Pending)"),
    meta: tr("等待重新验证或替换的不稳定扇区计数"),
    value: isValidNum(health.pendingSectors) ? health.pendingSectors.toLocaleString("zh-CN") : "—",
    tone:
      !isValidNum(health.pendingSectors)
        ? "muted"
        : health.pendingSectors > 0
          ? "warn"
          : "ok",
  });

  rows.push({
    key: "uncorrectable",
    name: tr("不可纠正错误 (Uncorrectable Errors)"),
    meta: tr("读写纠错失败计数或介质错误数"),
    value: isValidNum(health.uncorrectableErrors) ? health.uncorrectableErrors.toLocaleString("zh-CN") : "—",
    tone:
      !isValidNum(health.uncorrectableErrors)
        ? "muted"
        : health.uncorrectableErrors > 0
          ? "bad"
          : "ok",
  });

  const hasIo = disk.readBytesPerSec !== null || disk.writeBytesPerSec !== null;
  rows.push({
    key: "io",
    name: tr("实时吞吐与 IOPS"),
    meta:
      disk.readIops !== null && disk.writeIops !== null
        ? tr("IOPS 读 {0} / 写 {1} · 队列繁忙度 {2}%", disk.readIops, disk.writeIops, disk.ioUtilPct ?? 0)
        : tr("当前主机未返回 /proc/diskstats 采样"),
    value: hasIo
      ? `R ${formatBytesPerSec(disk.readBytesPerSec)} · W ${formatBytesPerSec(disk.writeBytesPerSec)}`
      : "—",
    tone: hasIo ? "default" : "muted",
  });

  rows.push({
    key: "device-meta",
    name: tr("设备标识与容量"),
    meta: [
      disk.path,
      disk.mediaType,
      disk.transport ? disk.transport.toUpperCase() : "",
      disk.vendor,
      disk.serial ? `SN ${disk.serial}` : "",
    ]
      .filter(Boolean)
      .join(" · "),
    value: disk.sizeBytes > 0 ? fmtBytes(disk.sizeBytes) : "—",
    tone: "default",
  });

  return rows;
}

function rowValueToneClass(tone: SmartAttrRow["tone"]): string {
  switch (tone) {
    case "ok":
      return "text-[var(--u5-ok)]";
    case "warn":
      return "text-[var(--u5-warn)]";
    case "bad":
      return "text-[var(--u5-bad)]";
    case "muted":
      return "text-[var(--u5-ink-3)]";
    default:
      return "text-[var(--u5-ink)]";
  }
}

export function InfraSmartSection({
  host,
  selectedDiskKey,
  onSelectDisk,
  loading,
  onRefresh,
}: {
  host: DriveHostSnapshot;
  selectedDiskKey: string | null;
  onSelectDisk: (diskKey: string) => void;
  loading: boolean;
  onRefresh: () => void;
}) {
  if (!host.online) {
    return null;
  }

  if (host.disks.length === 0) {
    return (
      <div className="tool-empty">
        {host.notes.length > 0
          ? host.notes[0]
          : tr("当前主机未返回物理磁盘 SMART 数据（仅支持具备 lsblk / smartctl 只读权限的 Linux 或飞牛 NAS 节点）")}
      </div>
    );
  }

  const activeDisk =
    host.disks.find((d) => buildDiskKey(host.hostId, d.path) === selectedDiskKey) ?? host.disks[0];
  const activeKey = buildDiskKey(host.hostId, activeDisk.path);
  const activeHealth = diskHealthMeta(activeDisk.health.status);
  const standby = isDiskStandby(activeDisk);
  const rows = buildSmartRows(activeDisk);
  const useCapsule = host.disks.length <= 5;

  return (
    <div className="tool-stack">
      <div className="tool-bar">
        {useCapsule ? (
          <CapsuleSeg
            ariaLabel={tr("选择物理磁盘")}
            value={activeKey}
            onChange={onSelectDisk}
            options={host.disks.map((d) => ({
              id: buildDiskKey(host.hostId, d.path),
              label: `${d.name} · ${d.mediaType}`,
            }))}
          />
        ) : (
          <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label={tr("选择物理磁盘")}>
            {host.disks.map((d) => {
              const key = buildDiskKey(host.hostId, d.path);
              const selected = key === activeKey;
              const hTone = diskHealthMeta(d.health.status).tone;
              const level = hTone === "bad" ? "critical" : hTone === "warn" ? "warn" : undefined;
              return (
                <button
                  key={key}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => onSelectDisk(key)}
                  className="tool-chip"
                >
                  {level && <span className="tool-level" data-level={level} aria-hidden="true" />}
                  <span className="tool-mono">{d.name}</span>
                  <span className="text-[var(--u5-ink-3)]">{d.mediaType}</span>
                </button>
              );
            })}
          </div>
        )}

        <Button
          variant="ghost"
          className="ml-auto tool-touch"
          disabled={loading}
          onClick={onRefresh}
          aria-label={tr("重新读取 SMART")}
        >
          <RotateCw size={13} className={loading ? "animate-spin" : ""} />
        </Button>
      </div>

      {/* 选中磁盘摘要条（延续原版简洁信息条风格） */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--u5-r-sm)] border border-[var(--u5-hairline)] bg-[var(--u5-subtle)]/55 px-3 py-2.5 text-[length:var(--u5-fs-sm)]">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <StatusPulseDot
            tone={
              activeHealth.tone === "bad"
                ? "red"
                : activeHealth.tone === "warn"
                  ? "amber"
                  : activeHealth.tone === "ok"
                    ? "green"
                    : "muted"
            }
            pulse={false}
            size="xs"
          />
          <span className="truncate font-semibold text-[var(--u5-ink)]">{activeDisk.model || activeDisk.name}</span>
          <span className="tool-mono text-[var(--u5-ink-3)]">{activeDisk.path}</span>
          <span className="rounded-full bg-[var(--u5-surface)] px-2 py-0.5 text-[length:var(--u5-fs-xs)] font-medium text-[var(--u5-ink-2)]">
            {activeDisk.mediaType}
            {activeDisk.transport ? ` · ${activeDisk.transport.toUpperCase()}` : ""}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {standby && (
            <span className="rounded-full bg-[var(--u5-subtle)] px-2 py-0.5 text-[length:var(--u5-fs-xs)] text-[var(--u5-ink-3)]">
              {tr("休眠待机")}
            </span>
          )}
          <span className={`rounded-full px-2 py-0.5 text-[length:var(--u5-fs-xs)] font-semibold ${tonePillClass(activeHealth.tone)}`}>
            {activeHealth.label}
          </span>
        </div>
      </div>

      {activeDisk.health.smartSource !== "smartctl" && (
        <div className="tool-note" data-tone="warn" role="status">
          {activeDisk.health.summary || tr("未读取到完整 SMART 属性（可能需要 smartmontools 或免密 sudo smartctl 权限）")}
        </div>
      )}

      {/* 原版 SMART 属性行列表 */}
      <div className="tool-list bg-[var(--u5-surface)]">
        {rows.map((row) => (
          <div key={row.key} className="tool-row">
            <div className="main">
              <div
                className={`text-[length:var(--u5-fs-base)] font-medium [overflow-wrap:anywhere] ${
                  row.tone === "bad" ? "text-[var(--u5-bad)]" : "text-[var(--u5-ink)]"
                }`}
              >
                {row.name}
              </div>
              {row.meta && <div className="meta [overflow-wrap:anywhere]">{row.meta}</div>}
            </div>
            <span className={`tool-mono shrink-0 text-right text-[length:var(--u5-fs-sm)] font-medium ${rowValueToneClass(row.tone)}`}>
              {row.value}
            </span>
          </div>
        ))}
      </div>

      {/* 分区与挂载点明细（如有） */}
      {activeDisk.partitions.length > 0 && (
        <div className="flex flex-col gap-1.5">
          <div className="text-[length:var(--u5-fs-xs)] font-medium text-[var(--u5-ink-3)]">
            {tr("分区与挂载点（{0}）", activeDisk.partitions.length)}
          </div>
          <div className="tool-list bg-[var(--u5-surface)]">
            {activeDisk.partitions.map((part) => (
              <div key={`${activeDisk.path}:${part.name}`} className="tool-row">
                <div className="main">
                  <div className="tool-mono text-[length:var(--u5-fs-base)] text-[var(--u5-ink)]">
                    /dev/{part.name}
                  </div>
                  <div className="meta [overflow-wrap:anywhere]">
                    {[part.fsType || tr("未识别文件系统"), part.mountPoint || tr("未直接挂载（可能属于 RAID / LVM）")].join(" · ")}
                  </div>
                </div>
                <span className="tool-mono shrink-0 text-right text-[length:var(--u5-fs-sm)] text-[var(--u5-ink-2)]">
                  {part.sizeBytes > 0 ? fmtBytes(part.sizeBytes) : "—"}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* 多盘快速对比总览（多于 1 块盘时展示，便于一眼定位高温或异常盘） */}
      {host.disks.length > 1 && (
        <div className="flex flex-col gap-1.5">
          <div className="text-[length:var(--u5-fs-xs)] font-medium text-[var(--u5-ink-3)]">
            {tr("本机全部磁盘健康一览（{0}）", host.disks.length)}
          </div>
          <div className="tool-list bg-[var(--u5-surface)]">
            {host.disks.map((d) => {
              const key = buildDiskKey(host.hostId, d.path);
              const selected = key === activeKey;
              const hMeta = diskHealthMeta(d.health.status);
              const tTone = diskTempTone(d.health.tempC);
              return (
                <button
                  key={key}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => onSelectDisk(key)}
                  className="tool-row tool-touch"
                >
                  <div className="main">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[length:var(--u5-fs-base)] font-medium text-[var(--u5-ink)]">
                        {d.model || d.name}
                      </span>
                      <span className="tool-mono text-[length:var(--u5-fs-xs)] text-[var(--u5-ink-3)]">
                        {d.path}
                      </span>
                      <span className="text-[length:var(--u5-fs-xs)] text-[var(--u5-ink-3)]">
                        {d.mediaType} · {d.sizeBytes > 0 ? fmtBytes(d.sizeBytes) : "—"}
                      </span>
                    </div>
                    <div className="meta [overflow-wrap:anywhere]">
                      {d.health.summary}
                      {d.health.powerOnHours !== null ? ` · ${formatPowerOnHours(d.health.powerOnHours)}` : ""}
                    </div>
                  </div>
                  <div className="flex shrink-0 flex-col items-end gap-0.5 text-right">
                    <span className={`tool-mono text-[length:var(--u5-fs-sm)] font-semibold ${toneTextClass(tTone)}`}>
                      {isValidNum(d.health.tempC) && d.health.tempC > 0 ? `${Math.round(d.health.tempC)}°C` : "—"}
                    </span>
                    <span className={`text-[length:var(--u5-fs-xs)] font-medium ${toneTextClass(hMeta.tone)}`}>
                      {hMeta.label}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
