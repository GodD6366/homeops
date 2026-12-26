'use client';

/**
 * 内联脚本：服务端输出可执行的 <script>，客户端水合时不重复执行。
 * 客户端渲染普通 <script> 会被 React 视为无效并给出开发警告，
 * 因此水合时把 type 降级为 text/plain（脚本已在 HTML 解析阶段执行过），
 * 并用 suppressHydrationWarning 接受 DOM 上的原始 type。
 */
export function InlineScript({ html }: { html: string }) {
  return (
    <script
      type={typeof window === 'undefined' ? 'text/javascript' : 'text/plain'}
      suppressHydrationWarning
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}
