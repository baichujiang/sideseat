"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { requestPollData } from "./poll-request";
import type { GuestCreation } from "@/lib/time-polls/guest-credentials";
import type { SharedTimePoll } from "@/lib/time-polls/browser-types";

type Draft = { version: 1; slotIds: number[]; optionIds?: string[]; availabilityEdited?: boolean };
const ownOptions = (poll: SharedTimePoll) => (poll.collaboration?.options ?? []).filter(option => option.interestedBy.some(person => person.isMe)).map(option => option.id).sort();
const pendingViewer = "__pending_guest__";
const switchingKey = (token: string) => `sideseat:switching-participant:v1:${encodeURIComponent(token)}`;
const draftKey = (token: string, viewerId: string) => `sideseat:availability-draft:v1:${encodeURIComponent(token)}:${encodeURIComponent(viewerId)}`;
// A pending guest has no server identity. Keep their draft and handoff flag
// in this tab, so another tab cannot load or delete them when it joins.
const draftStorage = (key: string) => key.endsWith(":" + pendingViewer) ? sessionStorage : localStorage;
const changedGuest = "The participant changed. Nothing was sent. Reload and select Create another response to continue your own draft.";
// Filter against the current poll only when restoring a draft. An old
// acknowledgement may predate a new option added in another tab.
function readDraft(key: string, poll?: SharedTimePoll): Draft | null {
  const raw = draftStorage(key).getItem(key);
  if (!raw) return null;
  const value = JSON.parse(raw) as Partial<Draft>;
  if (value.version !== 1 || !Array.isArray(value.slotIds) || !value.slotIds.every(Number.isInteger)) return null;
  const valid = poll && new Set(poll.slots.map(slot => slot.id));
  const validOptions = poll && new Set(poll.collaboration?.options.map(option => option.id));
  return { version: 1, slotIds: [...new Set(value.slotIds)].filter(id => !valid || valid.has(id)).sort((a, b) => a - b),
    ...(Array.isArray(value.optionIds) && value.optionIds.every(id => typeof id === "string") ? { optionIds: [...new Set(value.optionIds)].filter(id => !validOptions || validOptions.has(id)).sort() } : {}),
    ...(typeof value.availabilityEdited === "boolean" ? { availabilityEdited: value.availabilityEdited } : {}) };
}

export function useSharedTimePoll(token: string) {
  const [poll, setPoll] = useState<SharedTimePoll | null>(null);
  const [selected, setSelected] = useState<number[]>([]);
  const [optionIds, setOptionIds] = useState<string[]>([]);
  const [edited, setEdited] = useState(false);
  const [restoredDraft, setRestoredDraft] = useState(false);
  const [storageFailed, setStorageFailed] = useState(false);
  const [actionError, setError] = useState("");
  const [refreshError, setRefreshError] = useState("");
  const [failedReply, setFailedReply] = useState<{
    status: string; version: number; key: string | null; message: string;
    fromStatus: string | undefined; fromSelected: boolean | undefined;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [submissionFailed, setSubmissionFailed] = useState(false);
  const [editingName, setEditingName] = useState(false);
  const [switchingParticipant, setSwitchingParticipant] = useState(false);
  const switchingRef = useRef(false);
  const creation = useRef<GuestCreation | null>(null);
  const handoffAttempted = useRef(false);
  const changeSwitching = useCallback((value: boolean, previousGuestId?: string | null) => {
    switchingRef.current = value;
    handoffAttempted.current = false;
    setSwitchingParticipant(value);
    creation.current = value && previousGuestId ? { id: crypto.randomUUID(), previousGuestId } : null;
    try {
      if (creation.current) sessionStorage.setItem(switchingKey(token), JSON.stringify(creation.current));
      else sessionStorage.removeItem(switchingKey(token));
    } catch { setStorageFailed(true); setError("This device could not keep your draft. Keep this page open until you submit."); }
  }, [token]);
  const [resumed, setResumed] = useState(false);
  const [recovery, setRecovery] = useState<{ key: string; link: string; copied: boolean } | null>(null);
  const recoveryAttempt = useRef(0);
  const resetParticipantFeedback = useCallback(() => {
    recoveryAttempt.current += 1;
    setRecovery(null);
    setSubmissionFailed(false);
    setFailedReply(null);
    setRefreshError("");
    setError("");
  }, []);
  const ownRecovery = !switchingParticipant && poll?.viewerId && recovery?.key === draftKey(token, poll.viewerId)
    ? recovery : null;
  const recoveryRequest = useRef<Promise<SharedTimePoll & { resumed?: boolean }> | null>(null);
  const [editingAvailability, setEditingAvailability] = useState(false);
  const hasChanges = !!poll && (switchingParticipant || !poll.viewerId ? edited || restoredDraft : restoredDraft || (!poll.didRespond && edited) || selected.join(",") !== poll.mySlotIds.join(","));
  const preferencesDirty = !!poll?.collaboration && optionIds.join(",") !== (switchingParticipant ? "" : ownOptions(poll).join(","));
  const preferencesSaved = !!poll?.collaboration && !switchingParticipant && !saving && !hasChanges && !preferencesDirty && (poll.preferenceSubmitted || poll.didRespond || poll.invitations.some(person => person.isMe) || ownOptions(poll).length > 0);
  const saved = !switchingParticipant && !saving && !!poll?.didRespond && !hasChanges;
  const running = useRef(false), acting = useRef(false);
  const revision = useRef(0), refreshRequest = useRef(0);
  const identity = useRef<string | null>(null);
  const dirty = useRef(false);
  dirty.current = hasChanges || preferencesDirty;
  const pauseRefresh = useRef(false);
  pauseRefresh.current = busy || saving || editingName || (switchingParticipant && !!poll) || editingAvailability;
  const base = `/api/public/time-polls/${encodeURIComponent(token)}`;
  const call = useCallback(async (suffix = "", method = "GET", body?: unknown) => {
    return requestPollData<SharedTimePoll & { resumed?: boolean }>(base + suffix, {
      method, credentials: "same-origin", cache: "no-store",
      ...(body ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}),
    });
  }, [base]);
  const storageError = () => { setStorageFailed(true); setError("This device could not keep your draft. Keep this page open until you submit."); };
  const adopt = useCallback((data: SharedTimePoll, preserveDraft: boolean) => {
    const key = draftKey(token, switchingRef.current ? pendingViewer : data.viewerId ?? pendingViewer);
    const keep = key === identity.current && preserveDraft && dirty.current;
    if (identity.current && key !== identity.current) resetParticipantFeedback();
    identity.current = key; setPoll(data); setRefreshError("");
    // A reply may have reached the server even when its receipt was lost.
    // Keep retry and error together only for an unresolved, current invitation.
    setFailedReply(previous => {
      if (!previous || previous.key !== key || previous.version !== data.invitationVersion
        || (data.phase !== "INVITING" && data.phase !== "CONFIRMED")) return null;
      // The same version can change from invited to accepted in another tab.
      // An old decline must not become an unconfirmed release of that place.
      const mine = data.invitations.find(person => person.isMe);
      return mine?.status !== previous.status && mine?.status === previous.fromStatus
        && mine?.selected === previous.fromSelected ? previous : null;
    });
    if (keep) return;
    let draft: Draft | null = null;
    try { if (key) draft = readDraft(key, data); setStorageFailed(false); }
    catch { storageError(); }
    // While handing the device to another guest, the cookie still belongs
    // to the previous participant. Only the pending guest's draft may
    // populate this form, including after reload or storage failure.
    setSelected(draft?.slotIds ?? (switchingRef.current ? [] : data.mySlotIds));
    setOptionIds(draft?.optionIds ?? (switchingRef.current ? [] : ownOptions(data)));
    const isDirty = !!draft && (draft.availabilityEdited ?? true);
    setEdited(isDirty);
    dirty.current = isDirty; setRestoredDraft(isDirty);
  }, [token, resetParticipantFeedback]);

  useEffect(() => {
    let alive = true;
    try {
      const raw = sessionStorage.getItem(switchingKey(token));
      if (raw) {
        switchingRef.current = true;
        setSwitchingParticipant(true);
        // Earlier pages stored just a handoff flag. Give it a new ID only
        // once we know the authenticated participant on that page.
        const operation = JSON.parse(raw) as Partial<GuestCreation> | 1;
        if (operation !== 1 && typeof operation?.id === "string" && typeof operation.previousGuestId === "string") {
          creation.current = { id: operation.id, previousGuestId: operation.previousGuestId };
        }
      }
    } catch { storageError(); }
    const refresh = async () => {
      if (pauseRefresh.current || running.current) return;
      const current = revision.current, request = ++refreshRequest.current;
      try {
        const data = await call();
        if (alive && request === refreshRequest.current && !pauseRefresh.current && !running.current) {
          if (switchingRef.current && !creation.current) changeSwitching(!!data.viewerId, data.viewerId);
          const key = draftKey(token, switchingRef.current ? pendingViewer : data.viewerId ?? pendingViewer);
          if (identity.current && identity.current !== key) {
            // A background refresh must not silently change who this form is editing.
            setFailedReply(null);
            setRefreshError(identity.current === draftKey(token, pendingViewer)
              ? changedGuest : "Your participant session changed. Reload this page before editing.");
            return;
          }
          adopt(data, dirty.current || current !== revision.current);
        }
      } catch (cause) { if (alive && request === refreshRequest.current && !running.current && current === revision.current) setRefreshError((cause as Error).message); }
    };
    const restoreFromLink = () => {
      const recovery = new URLSearchParams(window.location.hash.slice(1)).get("recover");
      if (recovery !== null) {
        resetParticipantFeedback();
        changeSwitching(false);
        window.history.replaceState(null, "", window.location.pathname + window.location.search);
        revision.current += 1; refreshRequest.current += 1;
        recoveryRequest.current = call("/participant/recovery", "POST", { credential: recovery });
      }
      if (!recoveryRequest.current) return false;
      const request = recoveryRequest.current;
      setBusy(true);
      void request.then(data => {
        if (alive && recoveryRequest.current === request) { adopt(data, false); setResumed(true); }
      }).catch(async cause => {
        if (!alive) return;
        try { const data = await call(); if (alive) adopt(data, false); } catch { /* Keep the recovery failure visible. */ }
        if (alive) setError((cause as Error).message);
      }).finally(() => { if (alive && recoveryRequest.current === request) { recoveryRequest.current = null; setBusy(false); } });
      return true;
    };
    if (!restoreFromLink()) void refresh();
    const hashChanged = () => { if (new URLSearchParams(window.location.hash.slice(1)).has("recover")) restoreFromLink(); };
    window.addEventListener("hashchange", hashChanged);
    const timer = window.setInterval(() => { if (document.visibilityState === "visible") void refresh(); }, 15000);
    const visible = () => { if (document.visibilityState === "visible") void refresh(); };
    document.addEventListener("visibilitychange", visible);
    return () => { alive = false; refreshRequest.current += 1; window.clearInterval(timer); document.removeEventListener("visibilitychange", visible); window.removeEventListener("hashchange", hashChanged); };
  }, [call, adopt, changeSwitching, resetParticipantFeedback, token]);

  useEffect(() => {
    if ((!hasChanges && !preferencesDirty) || !storageFailed) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [hasChanges, preferencesDirty, storageFailed]);

  const joinBody = (displayName: string) => {
    // Keep this even if editing the draft clears the visible submission error.
    if (switchingParticipant) handoffAttempted.current = true;
    return {
      displayName: displayName.trim(), newParticipant: switchingParticipant,
      ...(switchingParticipant && creation.current ? { creation: creation.current } : {}),
    };
  };

  // Another tab can obtain a guest cookie between the first read and this POST.
  // A resumed identity may be read, but cannot authorize this anonymous draft.
  const joinForWrite = async (displayName: string) => {
    const expected = identity.current;
    const guest = await call("/participant", "POST", joinBody(displayName));
    if (identity.current !== expected) return null;
    if (guest.resumed) {
      setFailedReply(null);
      setError(changedGuest);
      return null;
    }
    return guest;
  };

  const submit = async (displayName = "") => {
    if (!poll || poll.phase !== "COLLECTING" || !hasChanges || acting.current || running.current) return false;
    running.current = true; setSaving(true); setSubmissionFailed(false); setError("");
    refreshRequest.current += 1;
    const submittedRevision = revision.current, slots = [...selected];
    let key = draftKey(token, switchingParticipant ? pendingViewer : poll.viewerId ?? pendingViewer);
    try {
      let current = poll;
      if (!current.viewerId || switchingParticipant) {
        if (!displayName.trim()) return false;
        const pendingKey = draftKey(token, pendingViewer);
        const guest = await joinForWrite(displayName);
        if (!guest) return false;
        if (identity.current !== key) return false;
        current = guest;
        if (!current.viewerId) throw new Error("The participant could not be created.");
        key = draftKey(token, current.viewerId);
        identity.current = key; setPoll(current); changeSwitching(false); setResumed(guest.resumed === true);
        try { localStorage.setItem(key, JSON.stringify({ version: 1, slotIds: slots } satisfies Draft)); sessionStorage.removeItem(pendingKey); } catch { storageError(); }
      }
      const data = await call("/response", "PUT", { participantId: current.viewerId, displayName: current.myDisplayName, slotIds: slots });
      if (identity.current !== key) return false;
      setPoll(data); setRefreshError("");
      if (submittedRevision === revision.current) { setSelected(data.mySlotIds); setEdited(false); setRestoredDraft(false); }
      // An older acknowledgement must not remove edits made while it was in flight.
      try {
        const draft = readDraft(key);
        if (draft?.slotIds.join(",") === slots.join(",")) { localStorage.removeItem(key); setRestoredDraft(false); setEdited(false); }
        setStorageFailed(false);
      } catch { storageError(); }
      return true;
    } catch (cause) { if (identity.current === key) { setSubmissionFailed(true); setError((cause as Error).message); } return false; }
    finally { running.current = false; setSaving(false); }
  };
  const saveSelection = (slots: number[]) => {
    if (!poll || (running.current && (!poll.viewerId || switchingParticipant))) return;
    revision.current += 1;
    const next = [...new Set(slots)].sort((a, b) => a - b);
    dirty.current = true;
    setSelected(next); setEdited(true); setSubmissionFailed(false); setError("");
    try {
      const key = draftKey(token, switchingParticipant ? pendingViewer : poll.viewerId ?? pendingViewer);
      if (!running.current && !switchingParticipant && !restoredDraft && !preferencesDirty && poll.didRespond && next.join(",") === poll.mySlotIds.join(",")) draftStorage(key).removeItem(key);
      else draftStorage(key).setItem(key, JSON.stringify({ version: 1, slotIds: next, optionIds, availabilityEdited: true } satisfies Draft));
      setStorageFailed(false);
    } catch { storageError(); }
  };
  const saveOptionSelection = (ids: string[]) => {
    if (!poll?.collaboration || running.current) return;
    revision.current += 1;
    const next = [...new Set(ids)].sort();
    setOptionIds(next); setSubmissionFailed(false); setError(""); dirty.current = true;
    const key = draftKey(token, switchingParticipant ? pendingViewer : poll.viewerId ?? pendingViewer);
    try { draftStorage(key).setItem(key, JSON.stringify({ version: 1, slotIds: selected, optionIds: next, availabilityEdited: edited || restoredDraft } satisfies Draft)); setStorageFailed(false); }
    catch { storageError(); }
  };
  const submitPreferences = async (displayName = "") => {
    if (!poll?.collaboration || poll.phase !== "COLLECTING" || acting.current || running.current) return false;
    running.current = true; setSaving(true); setSubmissionFailed(false); setError(""); refreshRequest.current += 1;
    const submittedRevision = revision.current, slots = [...selected], choices = [...optionIds];
    const draft: Draft = { version: 1, slotIds: slots, optionIds: choices, availabilityEdited: hasChanges };
    let key = draftKey(token, switchingParticipant ? pendingViewer : poll.viewerId ?? pendingViewer);
    try {
      let current = poll;
      if (!current.viewerId || switchingParticipant) {
        if (!displayName.trim()) return false;
        const guest = await joinForWrite(displayName);
        if (!guest) return false;
        if (!guest.viewerId) throw new Error("The participant could not be created.");
        if (identity.current !== key) return false;
        current = guest; key = draftKey(token, guest.viewerId); identity.current = key;
        setPoll(guest); changeSwitching(false); setResumed(guest.resumed === true);
        try { localStorage.setItem(key, JSON.stringify(draft)); sessionStorage.removeItem(draftKey(token, pendingViewer)); } catch { storageError(); }
      }
      const data = await call("/preferences", "POST", { participantId: current.viewerId, optionIds: choices, ...(hasChanges && current.collaboration?.time ? { slotIds: slots } : {}) });
      if (identity.current !== key) return false;
      setPoll(data); setRefreshError("");
      if (submittedRevision === revision.current) {
        setSelected(data.mySlotIds); setOptionIds(ownOptions(data)); setEdited(false); setRestoredDraft(false);
        // The same participant can keep editing in a second tab while this
        // reply is in flight. No availability response and an explicit "none"
        // both have zero slots, so compare the response state as well.
        try {
          const stored = readDraft(key);
          if (stored && stored.slotIds.join(",") === data.mySlotIds.join(",")
            && (stored.optionIds ?? []).join(",") === ownOptions(data).join(",")
            && (stored.availabilityEdited === false || data.didRespond)) {
            localStorage.removeItem(key);
          }
          setStorageFailed(false);
        } catch { storageError(); }
      }
      return true;
    } catch (cause) { if (identity.current === key) { setSubmissionFailed(true); setError((cause as Error).message); } return false; }
    finally { running.current = false; setSaving(false); }
  };
  const act = async (suffix: string, method: string, body: Record<string, unknown>, displayName = "") => {
    if (acting.current || running.current) return false;
    acting.current = true;
    setFailedReply(null);
    let actingKey = identity.current;
    let source = poll?.invitations.find(person => person.isMe);
    revision.current += 1; refreshRequest.current += 1; setBusy(true); setError("");
    try {
      let requestBody = body;
      if (suffix !== "/participant" && (!poll?.viewerId || switchingParticipant)) {
        if (!displayName.trim()) return false;
        const guest = await joinForWrite(displayName);
        if (!guest) return false;
        if (!guest.viewerId) throw new Error("The participant could not be created.");
        if (identity.current !== actingKey) return false;
        const pendingKey = draftKey(token, pendingViewer), guestKey = draftKey(token, guest.viewerId);
        try { const draft = sessionStorage.getItem(pendingKey); if (draft) { localStorage.setItem(guestKey, draft); sessionStorage.removeItem(pendingKey); } } catch { storageError(); }
        changeSwitching(false); adopt(guest, false); actingKey = identity.current; setResumed(guest.resumed === true);
        source = guest.invitations.find(person => person.isMe);
        requestBody = { ...body, participantId: guest.viewerId };
      }
      const data = await call(suffix, method, requestBody);
      if (identity.current !== actingKey) return false;
      if (suffix === "/options" && dirty.current) {
        const added = data.collaboration?.options.find(option => option.value === body.value && option.kind === body.kind && option.isMine);
        if (added) {
          const next = [...new Set([...optionIds, added.id])].sort(); setOptionIds(next);
          try { localStorage.setItem(draftKey(token, data.viewerId ?? pendingViewer), JSON.stringify({ version: 1, slotIds: selected, optionIds: next, availabilityEdited: edited || restoredDraft } satisfies Draft)); } catch { storageError(); }
        }
      }
      changeSwitching(false); adopt(data, true); setEditingName(false);
      if (suffix === "/participant" && method === "POST") setResumed(data.resumed === true);
      return true;
    }
    catch (cause) {
      if (identity.current === actingKey) {
        const message = (cause as Error).message;
        if (suffix === "/invitation-response" && typeof body.version === "number" && typeof body.status === "string") {
          setFailedReply({ key: actingKey, version: body.version, status: body.status, message,
            fromStatus: source?.status, fromSelected: source?.selected });
        } else setError(message);
      }
      return false;
    }
    finally { acting.current = false; setBusy(false); }
  };
  const copyRecoveryLink = async () => {
    if (!poll?.viewerId || switchingRef.current || busy || saving) return;
    const viewer = poll.viewerId, key = draftKey(token, viewer);
    const attempt = ++recoveryAttempt.current;
    const isCurrent = () => attempt === recoveryAttempt.current && identity.current === key;
    setBusy(true); setError(""); setRecovery(null);
    let link: string;
    try {
      const { recoveryUrl } = await requestPollData<{ recoveryUrl: string }>(
        `${base}/participant/recovery?participantId=${encodeURIComponent(viewer)}`,
        { cache: "no-store", credentials: "same-origin" }, "Your recovery link could not be opened.",
      );
      if (!isCurrent()) return;
      link = recoveryUrl;
    } catch (cause) {
      if (isCurrent()) setError((cause as Error).message);
      return;
    } finally { if (isCurrent()) setBusy(false); }
    // A clipboard prompt may finish after a handoff, even after switching back.
    let copied = false;
    try { await navigator.clipboard.writeText(link); copied = true; }
    catch { /* Offer manual copy only to the same participant. */ }
    if (isCurrent()) setRecovery({ key, link, copied });
  };
  const reply = (status: string, displayName = "") => act("/invitation-response", "PUT", { participantId: poll?.viewerId, status, version: poll?.invitationVersion }, displayName);
  return { poll, selected, optionIds, preferencesDirty, preferencesSaved, saveOptionSelection, submitPreferences, error: actionError || failedReply?.message || refreshError, busy, saving, saved, hasChanges, submissionFailed, restoredDraft, editingName, setEditingName, switchingParticipant, resumed, recoveryLink: ownRecovery?.link, recoveryCopied: ownRecovery?.copied, copyRecoveryLink, setEditingAvailability, saveSelection, submit, reply,
    retryReply: !actionError && failedReply && failedReply.version === poll?.invitationVersion && failedReply.key === identity.current
      ? (displayName: string) => reply(failedReply.status, displayName) : null,
    cancelNameEditing: async () => {
      if (acting.current || running.current || busy) return;
      setEditingName(false); setError("");
      if (!switchingParticipant) return;
      const request = ++refreshRequest.current;
      let current = poll;
      // The cookie can change even when the response body never arrived.
      // Keep the draft and operation until we know whose form to reopen.
      if (handoffAttempted.current) {
        acting.current = true; setBusy(true);
        try {
          current = await call();
          if (request !== refreshRequest.current || !switchingRef.current) return;
        } catch (cause) {
          if (request === refreshRequest.current) setError((cause as Error).message);
          return;
        } finally {
          acting.current = false;
          if (request === refreshRequest.current) setBusy(false);
        }
      }
      resetParticipantFeedback();
      changeSwitching(false);
      try { sessionStorage.removeItem(draftKey(token, pendingViewer)); } catch { storageError(); }
      if (current) adopt(current, false);
    },
    startSwitchingParticipant: () => {
      refreshRequest.current += 1;
      resetParticipantFeedback();
      changeSwitching(true, poll?.viewerId); setResumed(false);
      identity.current = draftKey(token, pendingViewer);
      let draft: Draft | null = null;
      try { if (poll) draft = readDraft(identity.current, poll); } catch { storageError(); }
      setSelected(draft?.slotIds ?? []); setOptionIds(draft?.optionIds ?? []);
      const availabilityDirty = !!draft && (draft.availabilityEdited ?? true);
      setEdited(availabilityDirty); setRestoredDraft(availabilityDirty); dirty.current = !!draft;
    },
    join: (displayName: string) => act("/participant", "POST", joinBody(displayName)),
    rename: (displayName: string) => act("/participant", "PATCH", { participantId: poll?.viewerId, displayName }),
    suggestActivity: (title: string, location: string, displayName = "") => act("/activities", "POST", { participantId: poll?.viewerId, title, location }, displayName),
    suggestOption: (kind: "ACTIVITY" | "LOCATION", value: string, displayName = "") => act("/options", "POST", { participantId: poll?.viewerId, kind, value }, displayName),
    setActivityInterest: (ideaId: string, interested: boolean, displayName = "") => act("/activities/interest", "PUT", { participantId: poll?.viewerId, ideaId, interested }, displayName),
  };
}
