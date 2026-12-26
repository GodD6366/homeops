import { useEffect, useState } from "react";
import {
  IconCircleCheck as CheckCircle,
  IconRotateCcw as RotateCcw,
  IconShield as Shield,
  IconShieldAlert as ShieldAlert,
  IconTriangleAlert as TriangleAlert,
} from "../../components/v5/KubaiIcons";
import { Button } from "../../components/ui/Primitives";
import { CapsuleSeg, ConfirmDialog, UniFiCheckbox } from "../../components/v5/UniFiPrimitives";
import { ROLLBACK_TIMEOUT_OPTIONS } from "./gatewayApi";
import type {
  GatewayConfirmSpec,
  GatewayPendingTransaction,
  GatewayProbeResult,
} from "./gatewayTypes";

/**
 * 顶部回滚保护暂态确认横幅（复用 HomeLab OS 原版 u5 卡片与语义色）。
 */
export function GatewayPendingBanner({
  tx,
  probe,
  nowMs,
  busy,
  onConfirm,
  onRollback,
}: {
  tx: GatewayPendingTransaction;
  probe: GatewayProbeResult | null;
  nowMs: number;
  busy: boolean;
  onConfirm: () => void;
  onRollback: () => void;
}) {
  const remainingSec = Math.max(0, Math.ceil((tx.expiresAt - nowMs) / 1000));
  const progressPct = tx.timeoutSec > 0 ? Math.max(0, Math.min(100, (remainingSec / tx.timeoutSec) * 100)) : 0;
  const unreachable = probe !== null && !probe.reachable;

  return (
    <section
      aria-live="polite"
      className={`flex flex-col gap-3 rounded-[var(--u5-r-panel)] border p-4 ${
        unreachable
          ? "border-[var(--u5-bad)]/45 bg-[var(--u5-bad-soft)]"
          : "border-[var(--u5-warn)]/45 bg-[var(--u5-warn-soft)]"
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2 text-[length:var(--u5-fs-md)] font-semibold text-[var(--u5-ink)]">
          <ShieldAlert size={16} className={unreachable ? "shrink-0 text-[var(--u5-bad)]" : "shrink-0 text-[var(--u5-warn)]"} />
          <span className="truncate">回滚保护生效中：{tx.summary}</span>
        </div>
        <span
          className={`u5-badge u5-mono ${
            unreachable
              ? "bg-[var(--u5-surface)] text-[var(--u5-bad)]"
              : "bg-[var(--u5-surface)] text-[var(--u5-warn)]"
          }`}
        >
          {probe
            ? probe.reachable
              ? `路由器在线 · ${probe.latencyMs ?? 0} ms · 剩余 ${remainingSec}s`
              : `路由器失联 · 约 ${remainingSec}s 后自动回滚`
            : `正在探测连通性 · 剩余 ${remainingSec}s`}
        </span>
      </div>

      <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--u5-ink)]/10" aria-hidden="true">
        <div
          className={`h-full rounded-full transition-[width] duration-500 ${
            unreachable ? "bg-[var(--u5-bad)]" : "bg-[var(--u5-warn)]"
          }`}
          style={{ width: `${progressPct}%` }}
        />
      </div>

      <p className="text-[length:var(--u5-fs-sm)] leading-relaxed text-[var(--u5-ink-2)]">
        {unreachable ? (
          <strong className="text-[var(--u5-bad)]">
            检测到 OpenWrt 暂时无法访问！请勿关闭页面，路由器将在倒计时结束后自动回滚至变更前配置（快照 {tx.snapshotId}）。
          </strong>
        ) : (
          "变更已暂态生效。请核验网络连通正常后点击「确认保留变更」固化提交，否则超时后路由器将自动回滚。"
        )}
      </p>

      {tx.diff.length > 0 && (
        <ul className="flex max-h-40 flex-col gap-1 overflow-y-auto rounded-[var(--u5-r-sm)] border border-[var(--u5-hairline)] bg-[var(--u5-surface)]/80 p-2.5 text-[length:var(--u5-fs-xs)]">
          {tx.diff.slice(0, 8).map((item, idx) => (
            <li key={idx} className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
              <span className="font-medium text-[var(--u5-ink)]">
                {item.target} · {item.field}
              </span>
              <span className="u5-mono text-[var(--u5-ink-3)] line-through">{item.before}</span>
              <span className="text-[var(--u5-ink-3)]">→</span>
              <span className="u5-mono font-medium text-[var(--u5-blue)]">{item.after}</span>
            </li>
          ))}
        </ul>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="primary"
          disabled={busy || unreachable}
          onClick={onConfirm}
        >
          <CheckCircle size={14} />
          <span>确认保留变更</span>
        </Button>
        <Button
          variant="danger"
          disabled={busy}
          onClick={onRollback}
        >
          <RotateCcw size={14} />
          <span>立即回滚</span>
        </Button>
      </div>
    </section>
  );
}

/**
 * 统一网关高危写操作确认弹窗（直接复用上游 ConfirmDialog / CapsuleSeg / UniFiCheckbox）。
 */
export function GatewayConfirmModal({
  spec,
  onClose,
}: {
  spec: GatewayConfirmSpec | null;
  onClose: () => void;
}) {
  const [reason, setReason] = useState("");
  const [timeoutSec, setTimeoutSec] = useState<string>("60");
  const [phrase, setPhrase] = useState("");
  const [ack, setAck] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [err, setErr] = useState("");

  useEffect(() => {
    if (!spec) return;
    setReason(spec.defaultReason);
    setTimeoutSec("60");
    setPhrase("");
    setAck(false);
    setSubmitting(false);
    setErr("");
  }, [spec]);

  const handleConfirm = async () => {
    if (!spec || submitting) return;
    const trimmedReason = reason.trim();
    if (!trimmedReason) {
      setErr("请填写本次变更说明（将写入操作审计日志）");
      return;
    }
    if (spec.requirePhrase && phrase.trim() !== spec.requirePhrase) {
      setErr(`请输入准确确认短语：${spec.requirePhrase}`);
      return;
    }
    if (spec.requireAcknowledgeText && !ack) {
      setErr("请先勾选高危风险确认框");
      return;
    }
    setSubmitting(true);
    setErr("");
    try {
      await spec.onExecute({ reason: trimmedReason, timeoutSec: Number(timeoutSec) || 60 });
      onClose();
    } catch (e) {
      setErr(e instanceof Error ? e.message : "操作执行失败");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <ConfirmDialog
      open={spec !== null}
      title={spec?.title ?? ""}
      description={spec?.description}
      icon={
        spec?.danger ? (
          <div className="flex h-8 w-8 items-center justify-center rounded-[var(--u5-r-sm)] bg-[var(--u5-bad-soft)] text-[var(--u5-bad)]">
            <ShieldAlert size={16} variant="fill" />
          </div>
        ) : (
          <div className="flex h-8 w-8 items-center justify-center rounded-[var(--u5-r-sm)] bg-[var(--u5-selected)] text-[var(--u5-blue)]">
            <Shield size={16} variant="fill" />
          </div>
        )
      }
      confirmLabel={submitting ? "正在提交…" : (spec?.confirmLabel ?? "确认执行")}
      cancelLabel="取消"
      danger={spec?.danger ?? false}
      busy={submitting}
      maxWidth={520}
      onConfirm={() => void handleConfirm()}
      onCancel={() => {
        if (!submitting) onClose();
      }}
    >
      {spec && (
        <div className="flex flex-col gap-3">
          {spec.warnings.length > 0 && (
            <div className="flex flex-col gap-1 rounded-[var(--u5-r-sm)] border border-[var(--u5-warn)]/35 bg-[var(--u5-warn-soft)] px-3 py-2 text-[length:var(--u5-fs-sm)] text-[var(--u5-warn)]">
              {spec.warnings.map((w, idx) => (
                <div key={idx} className="flex items-start gap-1.5">
                  <TriangleAlert size={14} className="mt-0.5 shrink-0" />
                  <span>{w}</span>
                </div>
              ))}
            </div>
          )}

          {spec.previewLines.length > 0 && (
            <ul className="flex max-h-40 flex-col gap-1 overflow-y-auto rounded-[var(--u5-r-sm)] border border-[var(--u5-hairline)] bg-[var(--u5-subtle)]/50 px-3 py-2 text-[length:var(--u5-fs-xs)] text-[var(--u5-ink-2)]">
              {spec.previewLines.map((line, idx) => (
                <li key={idx} className="u5-mono break-all">
                  {line}
                </li>
              ))}
            </ul>
          )}

          <div className="flex flex-col gap-1">
            <label htmlFor="gw-confirm-reason" className="text-[length:var(--u5-fs-sm)] font-medium text-[var(--u5-ink-2)]">
              变更说明（写入操作审计日志）*
            </label>
            <input
              id="gw-confirm-reason"
              type="text"
              maxLength={300}
              value={reason}
              onChange={(e) => {
                setReason(e.target.value);
                if (err) setErr("");
              }}
              className="u5-input"
              placeholder="简述本次调整原因"
            />
          </div>

          {spec.supportsRollbackTimeout && (
            <div className="flex flex-col gap-1.5">
              <span className="text-[length:var(--u5-fs-sm)] font-medium text-[var(--u5-ink-2)]">
                连接异常超时自动回滚时间
              </span>
              <CapsuleSeg
                value={timeoutSec}
                onChange={setTimeoutSec}
                options={ROLLBACK_TIMEOUT_OPTIONS.map((sec) => ({ id: String(sec), label: `${sec}s` }))}
                className="w-full [&_button]:flex-1"
              />
              <span className="text-[length:var(--u5-fs-xs)] text-[var(--u5-ink-3)]">
                暂态应用后若超时未确认或路由器失联，OpenWrt 将自动还原至变更前配置。
              </span>
            </div>
          )}

          {spec.requireAcknowledgeText && (
            <div
              onClick={() => {
                setAck((prev) => !prev);
                if (err) setErr("");
              }}
              className="flex cursor-pointer items-start gap-2.5 rounded-[var(--u5-r-sm)] border border-[var(--u5-bad)]/30 bg-[var(--u5-bad-soft)]/60 p-2.5 text-[length:var(--u5-fs-sm)] text-[var(--u5-ink)]"
            >
              <UniFiCheckbox
                checked={ack}
                onChange={(next) => {
                  setAck(next);
                  if (err) setErr("");
                }}
                ariaLabel={spec.requireAcknowledgeText}
              />
              <span className="leading-snug">{spec.requireAcknowledgeText}</span>
            </div>
          )}

          {spec.requirePhrase && (
            <div className="flex flex-col gap-1">
              <label htmlFor="gw-confirm-phrase" className="text-[length:var(--u5-fs-sm)] font-medium text-[var(--u5-bad)]">
                请输入 <code className="u5-mono font-semibold">{spec.requirePhrase}</code> 确认执行 *
              </label>
              <input
                id="gw-confirm-phrase"
                type="text"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                placeholder={spec.requirePhrase}
                value={phrase}
                onChange={(e) => {
                  setPhrase(e.target.value);
                  if (err) setErr("");
                }}
                className="u5-input u5-mono"
              />
            </div>
          )}

          {err && (
            <div role="alert" className="rounded-[var(--u5-r-sm)] bg-[var(--u5-bad-soft)] px-3 py-2 text-[length:var(--u5-fs-sm)] font-medium text-[var(--u5-bad)]">
              {err}
            </div>
          )}
        </div>
      )}
    </ConfirmDialog>
  );
}
