"use client";

import { Flag } from "lucide-react";
import { useState, type FormEvent } from "react";
import { messageOf, refreshWebData, webRequest } from "@/lib/web/client";
import { ErrorNotice, Field, Modal } from "./ui";

type Target =
  | { kind: "message"; messageId: string; connectionId: string; reportedUserId: string }
  | { kind: "plan"; token: string }
  | { kind: "opportunity"; id: string }
  | { kind: "explore"; id: string };

export const blockNotice = "屏蔽会结束双方的互动，也可能取消共同计划。可以在隐私设置中解除屏蔽，已结束的计划不会自动恢复。";

export function SafetyActions({ target, onBlocked }: {
  target: Target; onBlocked?: () => void;
}) {
  const [dialog, setDialog] = useState<"report" | "sent" | "block" | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const message = target.kind === "message";
  const plan = target.kind === "plan";
  const label = message ? "举报这条消息" : plan ? "举报或屏蔽发起人" : "举报或屏蔽";
  function close() {
    if (busy) return;
    setError("");
    setDialog(null);
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const block = dialog === "block";
    const form = new FormData(event.currentTarget);
    const reason = form.get("reason");
    const details = String(form.get("details") ?? "").trim();
    const action = block ? { action: "BLOCK" } : { action: "REPORT", reason, details };
    setBusy(true);
    setError("");
    try {
      if (target.kind === "message") {
        await webRequest("/api/reports", "POST", {
          messageId: target.messageId, connectionId: target.connectionId,
          reportedUserId: target.reportedUserId, reason, details,
        });
      } else if (target.kind === "plan") {
        await webRequest(`/api/v1/time-polls/${encodeURIComponent(target.token)}/safety`, "POST", action);
      } else {
        // Contact only prepares an owner-private DRAFT. No greeting or
        // notification is sent. Resolve it only on an explicit submission.
        const opportunity = target.kind === "explore"
          ? await webRequest<{ id: string }>(`/api/v1/explore/intents/${target.id}/contact`, "POST", {})
          : target;
        await webRequest(`/api/v1/me/mutual-opportunities/${opportunity.id}/safety`, "POST", action);
      }
      if (block) {
        if (plan) {
          // Drop the old detail subscription and any prefetched calendar data.
          window.location.replace("/web/plans");
          return;
        }
        setDialog(null);
        refreshWebData();
        onBlocked?.();
      } else setDialog("sent");
    } catch (cause) {
      setError(messageOf(cause));
    } finally { setBusy(false); }
  }
  return <>
    <button type="button" className={message || plan ? "sw-text-button" : "sw-icon-button"}
      title={label} aria-label={label} onClick={() => setDialog("report")}>
      <Flag size={message ? 12 : 16} aria-hidden />{message ? "举报" : plan ? label : null}
    </button>
    {dialog ? <Modal title={dialog === "block" ? "屏蔽这位同学？" : dialog === "sent" ? "已提交举报" : label} onClose={close}>
      {dialog === "sent" ? <>
        <p role="status">举报已送交审核。对方不会收到举报通知。</p>
        <div className="sw-form-actions">
          <button type="button" className="sw-button sw-primary" onClick={close}>完成</button>
        </div>
      </> : <form onSubmit={submit}>
        {dialog === "block" ? <p>{blockNotice}</p> : <>
          <Field label="举报原因">
            <select name="reason" required defaultValue="">
              <option value="" disabled>请选择原因</option>
              <option value="HARASSMENT">骚扰或威胁</option>
              <option value="REPEATED_UNWANTED_CONTACT">反复打扰</option>
              <option value="OFFENSIVE_LANGUAGE">侮辱或歧视</option>
              <option value="SPAM">广告或诈骗</option>
              <option value="FAKE_IDENTITY">冒充他人</option>
              <option value="OTHER">其他</option>
            </select>
          </Field>
          <Field label="补充说明（选填）" hint="最多 500 字。请勿填写私人链接、密码或联系方式。">
            <textarea name="details" maxLength={500} rows={3} />
          </Field>
        </>}
        <ErrorNotice message={error} />
        <div className="sw-form-actions">
          {!message && dialog === "report" ? <button className="sw-button" type="button" disabled={busy}
            onClick={() => { setError(""); setDialog("block"); }}>屏蔽这位同学</button> : null}
          <button className="sw-button" type="button" disabled={busy} onClick={close}>取消</button>
          <button className={dialog === "block" ? "sw-button sw-danger" : "sw-button sw-primary"} disabled={busy}>
            {busy ? "提交中…" : dialog === "block" ? "确认屏蔽" : "提交举报"}
          </button>
        </div>
      </form>}
    </Modal> : null}
  </>;
}
