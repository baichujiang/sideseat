/** One visible message per watcher. An explicit reconnect can restart the
 * short retry window, but a refresh of unchanged history cannot. */
export function watchDirectRead(
  isVisible: () => boolean,
  send: (signal: AbortSignal) => Promise<"done" | "retry">,
) {
  const request = new AbortController();
  const delays = [1500, 3500];
  let failures = 0;
  let timer: number | undefined;
  let pending = false;
  let finished = false;

  async function check() {
    if (request.signal.aborted || finished || pending || failures > delays.length || timer !== undefined ||
        document.visibilityState !== "visible" || !isVisible()) return;
    pending = true;
    const result = await send(request.signal);
    if (request.signal.aborted) return;
    pending = false;
    if (result === "done") {
      finished = true;
      return;
    }
    const delay = delays[failures++];
    if (delay === undefined) return;
    timer = window.setTimeout(() => {
      timer = undefined;
      void check();
    }, delay);
  }

  function online() {
    if (finished) return;
    window.clearTimeout(timer);
    timer = undefined;
    failures = 0;
    void check();
  }

  window.addEventListener("online", online);
  document.addEventListener("visibilitychange", check);
  return {
    check,
    dispose() {
      request.abort();
      window.clearTimeout(timer);
      window.removeEventListener("online", online);
      document.removeEventListener("visibilitychange", check);
    },
  };
}
