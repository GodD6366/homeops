/** 指针锁只用于全屏游戏，主动释放（详情、预览、卸载）和用户按 Esc 解锁分开处理。 */
export function gameMouse(canvas: HTMLCanvasElement, signal: AbortSignal, exit: () => void) {
  let full = false, suspended = false, pending = false, owned = false, entering = false;
  const locked = () => document.pointerLockElement === canvas;
  function release() {
    owned = false;
    if (locked()) document.exitPointerLock();
  }
  function request() {
    if (pending || suspended || locked() || !canvas.requestPointerLock ||
        !matchMedia('(any-pointer: fine)').matches) return;
    pending = true;
    try {
      // 旧浏览器仅触发 pointerlockchange / pointerlockerror。
      canvas.requestPointerLock()?.catch(() => { pending = false; });
    } catch {
      pending = false;
    }
  }
  document.addEventListener('pointerlockerror', () => { pending = false; }, { signal });
  document.addEventListener('pointerlockchange', () => {
    pending = false;
    if (locked()) {
      const panel = canvas.parentElement;
      if (suspended || (!full && !entering && document.fullscreenElement !== panel && panel?.popover !== 'manual')) return release();
      owned = true;
    } else if (owned) {
      owned = false;
      // 部分浏览器吞掉 Escape，只向页面发送解锁事件。
      if (full && !suspended) exit();
    }
  }, { signal });
  // 退出全屏后，延迟完成的指针锁请求也要立即归还。
  signal.addEventListener('abort', () => {
    release();
    if (pending) {
      const cleanup = () => {
        document.removeEventListener('pointerlockchange', cleanup);
        document.removeEventListener('pointerlockerror', cleanup);
        release();
      };
      document.addEventListener('pointerlockchange', cleanup);
      document.addEventListener('pointerlockerror', cleanup);
    }
  });
  return {
    locked,
    get full() { return full; },
    async enter(toggle: () => Promise<void>) {
      // 全屏会消耗本次点击的用户激活，两个请求必须在同一个点击回调里依次发出。
      entering = true;
      request();
      try {
        await toggle();
      } finally {
        entering = false;
        const panel = canvas.parentElement;
        if (!panel || (document.fullscreenElement !== panel && panel.popover !== 'manual')) release();
      }
    },
    setFull(value: boolean) {
      if (full === value) return;
      full = value;
      if (full) request();
      else release();
    },
    suspend(value: boolean) {
      suspended = value;
      if (value) release();
      else if (full) request();
    },
  };
}
