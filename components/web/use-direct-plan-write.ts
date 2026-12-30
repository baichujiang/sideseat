"use client";

import { useEffect, useRef, useState } from "react";
import { closeStaleWorkspace } from "@/lib/auth/workspace-change";
import { messageOf, WebApiError, webRequest } from "@/lib/web/client";
import { FormRetries } from "@/lib/web/form-retries";
import { useWebUser } from "./web-shell";

/** Only an explicit retry of this open form can reuse an uncertain write. */
export function useDirectPlanWrite() {
  const user = useWebUser();
  const [session] = useState(user.webSessionId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const active = useRef<AbortController | null>(null);
  const [retries] = useState(() => new FormRetries());
  useEffect(() => () => active.current?.abort(), []);

  const sameSession = () => user.webSessionId === session &&
    document.querySelector("[data-sideseat-session]")?.getAttribute("data-sideseat-session") === session;

  async function submit(path: string, body: unknown) {
    if (active.current) return;
    if (!sameSession()) return closeStaleWorkspace();
    const signature = JSON.stringify([user.id, session, path, body]);
    const key = retries.key(signature);
    if (!key) {
      setError("重试期限已过，请先在聊天中核对计划。");
      return;
    }
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    setError("");
    try {
      await webRequest(path, "POST", body, controller.signal, key);
      if (controller.signal.aborted || !sameSession()) return;
      retries.clear();
      return "saved";
    } catch (cause) {
      if (controller.signal.aborted || !sameSession()) return;
      if (!(cause instanceof WebApiError) || cause.status >= 500 || cause.status === 408 || cause.code === "REQUEST_IN_PROGRESS") {
        setError("还没收到确认。请核对计划，重试原操作不会重复提交。");
        return;
      }
      if (cause.status === 401) return closeStaleWorkspace();
      if (cause.status === 409 || cause.status === 404) {
        setError("计划状态已变化，请核对后再操作。");
        return "changed";
      }
      setError(messageOf(cause));
    } finally {
      if (!controller.signal.aborted) {
        active.current = null;
        setBusy(false);
      }
    }
  }

  return { busy, error, setError, submit };
}
