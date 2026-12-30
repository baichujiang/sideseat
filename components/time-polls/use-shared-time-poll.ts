"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { PollRequestError, requestPollData } from "./poll-request";
import type { GuestCreation } from "@/lib/time-polls/guest-credentials";
import type { SharedTimePoll } from "@/lib/time-polls/browser-types";
import { choiceDraft, choiceDraftMatches, readChoiceDraft, restoreChoiceDraft, type ChoiceDraft } from "@/lib/time-polls/choice-draft";

type Draft = { version: 1; slotIds: number[]; availabilityEdited?: boolean; awaitingReceipt?: boolean } & Partial<ChoiceDraft>;
type DraftEdits = { times: boolean; choices: ChoiceDraft | null };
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
function readDraft(key: string, raw = draftStorage(key).getItem(key)) {
  if (!raw) return null;
  const value = JSON.parse(raw) as Partial<Draft>;
  if (value.version !== 1 || !Array.isArray(value.slotIds) || !value.slotIds.every(Number.isInteger)) return null;
  return {
    key, raw, awaitingReceipt: value.awaitingReceipt === true,
    slotIds: [...new Set(value.slotIds)].sort((a, b) => a - b),
    // Older drafts had no flag and always represented a time edit, including [].
    times: value.availabilityEdited !== false,
    choices: readChoiceDraft(value),
  };
}
type StoredDraft = NonNullable<ReturnType<typeof readDraft>>;
function restoredTimes(draft: StoredDraft, data: SharedTimePoll) {
  const valid = new Set(data.slots.map(slot => slot.id));
  return draft.slotIds.filter(id => valid.has(id));
}
function received(draft: StoredDraft, data: SharedTimePoll) {
  if (!draft.awaitingReceipt || !data.viewerId) return false;
  if (draft.times && (!data.didRespond || draft.slotIds.join(",") !== data.mySlotIds.join(","))) return false;
  return !draft.choices || (data.preferenceSubmitted && choiceDraftMatches(data.collaboration?.options ?? [], ownOptions(data), draft.choices));
}
function removeExactDraft(draft: StoredDraft) {
  const store = draftStorage(draft.key);
  if (store.getItem(draft.key) === draft.raw) store.removeItem(draft.key);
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
    fromStatus: string | undefined; fromSelected: boolean | undefined; fromRevision: string | undefined;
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
  const options = poll?.collaboration?.options ?? [];
  const savedOptions = !poll || switchingParticipant ? [] : ownOptions(poll);
  const changes = choiceDraft(options, optionIds, savedOptions);
  const preferencesDirty = changes.optionKinds.length > 0;
  const preferencesSaved = !!poll?.collaboration && !switchingParticipant && !saving && !hasChanges && !preferencesDirty && (poll.preferenceSubmitted || poll.didRespond || poll.invitations.some(person => person.isMe) || ownOptions(poll).length > 0);
  const saved = !switchingParticipant && !saving && !!poll?.didRespond && !hasChanges;
  const running = useRef(false), acting = useRef(false);
  const revision = useRef(0), refreshRequest = useRef(0);
  const identity = useRef<string | null>(null);
  const activeDraft = useRef<StoredDraft | null>(null);
  const dirty = useRef<DraftEdits>({ times: false, choices: null });
  dirty.current = { times: hasChanges, choices: preferencesDirty ? changes : null };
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
  const storeDraft = (key: string, draft: Draft) => {
    const previous = activeDraft.current;
    // Equal choices can still be a new edit in another tab. Give each
    // write its own identity and only mark the snapshot this tab owns.
    const raw = JSON.stringify({ ...draft, editId: crypto.randomUUID() });
    activeDraft.current = readDraft(key, raw);
    const store = draftStorage(key);
    if (draft.awaitingReceipt) {
      const current = store.getItem(key);
      if (current && (previous?.key !== key || previous.raw !== current)) return;
    }
    store.setItem(key, raw);
    if (draft.awaitingReceipt && previous?.key === draftKey(token, pendingViewer)) removeExactDraft(previous);
  };
  const finishDraft = (key: string, data?: SharedTimePoll) => {
    const draft = activeDraft.current;
    if (draft?.key !== key || (data && !received(draft, data))) return;
    activeDraft.current = null;
    removeExactDraft(draft);
  };
  const adopt = useCallback((data: SharedTimePoll, preserveDraft: boolean) => {
    const key = draftKey(token, switchingRef.current ? pendingViewer : data.viewerId ?? pendingViewer);
    const confirmed = activeDraft.current?.key === key && received(activeDraft.current, data);
    if (confirmed) { setSubmissionFailed(false); setError(""); }
    const keep = !confirmed && key === identity.current && preserveDraft && (dirty.current.times || dirty.current.choices);
    if (identity.current && key !== identity.current) resetParticipantFeedback();
    identity.current = key; setPoll(data); setRefreshError("");
    // A reply may have reached the server even when its receipt was lost.
    // Keep retry and error together only for an unresolved, current invitation.
    setFailedReply(previous => {
      if (!previous || previous.key !== key || previous.version !== data.invitationVersion
        || previous.fromRevision !== data.myReplyRevision
        || (data.phase !== "INVITING" && data.phase !== "CONFIRMED")) return null;
      // The same version can change from invited to accepted in another tab.
      // An old decline must not become an unconfirmed release of that place.
      const mine = data.invitations.find(person => person.isMe);
      return mine?.status !== previous.status && mine?.status === previous.fromStatus
        && mine?.selected === previous.fromSelected ? previous : null;
    });
    // Keep only the edited part. A preference-only draft must not turn
    // another device's newly submitted slots into an explicit "none".
    const times = switchingRef.current ? [] : data.mySlotIds;
    const saved = switchingRef.current ? [] : ownOptions(data);
    const available = data.collaboration?.options ?? [];
    if (keep) {
      if (!dirty.current.times) { setSelected(times); setEdited(false); setRestoredDraft(false); }
      setOptionIds(restoreChoiceDraft(available, saved, dirty.current.choices));
      return;
    }
    let draft: ReturnType<typeof readDraft> = null;
    try {
      draft = readDraft(key);
      if (draft && received(draft, data)) { removeExactDraft(draft); draft = null; }
      setStorageFailed(false);
    }
    catch { storageError(); }
    activeDraft.current = draft;
    // While handing the device to another guest, the cookie still belongs
    // to the previous participant. Only the pending guest's draft may
    // populate this form, including after reload or storage failure.
    dirty.current = { times: draft?.times ?? false, choices: draft?.choices ?? null };
    setSelected(draft?.times ? restoredTimes(draft, data) : times);
    setOptionIds(restoreChoiceDraft(available, saved, dirty.current.choices));
    setEdited(dirty.current.times); setRestoredDraft(dirty.current.times);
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
          adopt(data, true);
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
        const guest = await joinForWrite(displayName);
        if (!guest) return false;
        if (identity.current !== key) return false;
        current = guest;
        if (!current.viewerId) throw new Error("The participant could not be created.");
        key = draftKey(token, current.viewerId);
        identity.current = key; setPoll(current); changeSwitching(false); setResumed(guest.resumed === true);
      }
      try { storeDraft(key, { version: 1, slotIds: slots, awaitingReceipt: true }); } catch { storageError(); }
      const data = await call("/response", "PUT", { participantId: current.viewerId, displayName: current.myDisplayName, slotIds: slots });
      if (identity.current !== key) return false;
      setPoll(data); setRefreshError("");
      if (submittedRevision === revision.current) { setSelected(data.mySlotIds); setEdited(false); setRestoredDraft(false); }
      try { finishDraft(key, data); setStorageFailed(false); } catch { storageError(); }
      return true;
    } catch (cause) { if (identity.current === key && revision.current === submittedRevision) { setSubmissionFailed(true); setError((cause as Error).message); } return false; }
    finally { running.current = false; setSaving(false); }
  };
  const saveSelection = (slots: number[]) => {
    if (!poll || (running.current && (!poll.viewerId || switchingParticipant))) return;
    revision.current += 1;
    const next = [...new Set(slots)].sort((a, b) => a - b);
    const changed = running.current || switchingParticipant || restoredDraft || !poll.didRespond || next.join(",") !== poll.mySlotIds.join(",");
    dirty.current.times = changed;
    setSelected(next); setEdited(true); setSubmissionFailed(false); setError("");
    try {
      const key = draftKey(token, switchingParticipant ? pendingViewer : poll.viewerId ?? pendingViewer);
      if (!changed && !preferencesDirty) finishDraft(key);
      else storeDraft(key, { version: 1, slotIds: next, availabilityEdited: changed, ...changes });
      setStorageFailed(false);
    } catch { storageError(); }
  };
  const saveOptionSelection = (ids: string[]) => {
    if (!poll?.collaboration || running.current) return;
    revision.current += 1;
    const next = [...new Set(ids)].sort();
    const choices = choiceDraft(options, next, savedOptions);
    setOptionIds(next); setSubmissionFailed(false); setError(""); dirty.current.choices = choices;
    const key = draftKey(token, switchingParticipant ? pendingViewer : poll.viewerId ?? pendingViewer);
    try { storeDraft(key, { version: 1, slotIds: selected, availabilityEdited: hasChanges, ...choices }); setStorageFailed(false); }
    catch { storageError(); }
  };
  const submitPreferences = async (displayName = "") => {
    if (!poll?.collaboration || poll.phase !== "COLLECTING" || acting.current || running.current) return false;
    running.current = true; setSaving(true); setSubmissionFailed(false); setError(""); refreshRequest.current += 1;
    const submittedRevision = revision.current, slots = [...selected];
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
      }
      // Submit only edited groups, even if another device's changes have
      // not reached this page yet.
      const withTimes = hasChanges && current.collaboration?.time;
      try { storeDraft(key, { version: 1, slotIds: slots, availabilityEdited: !!withTimes, awaitingReceipt: true, ...changes }); }
      catch { storageError(); }
      const data = await call("/preferences", "POST", {
        participantId: current.viewerId, ...changes, ...(withTimes ? { slotIds: slots } : {}),
      });
      if (identity.current !== key) return false;
      setPoll(data); setRefreshError("");
      if (submittedRevision === revision.current) {
        setSelected(data.mySlotIds); setOptionIds(ownOptions(data)); setEdited(false); setRestoredDraft(false);
        try { finishDraft(key, data); setStorageFailed(false); } catch { storageError(); }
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
    let fromRevision = poll?.myReplyRevision;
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
        fromRevision = guest.myReplyRevision;
        requestBody = { ...body, participantId: guest.viewerId };
      }
      if (suffix === "/invitation-response") requestBody = { ...requestBody, expectedReplyRevision: fromRevision };
      const data = await call(suffix, method, requestBody);
      if (identity.current !== actingKey) return false;
      if (suffix === "/options" && dirty.current.choices) {
        const added = data.collaboration?.options.find(option => option.value === body.value && option.kind === body.kind && option.isMine);
        if (added && dirty.current.choices.optionKinds.includes(added.kind)) {
          const next = { ...dirty.current.choices, optionIds: [...new Set([...dirty.current.choices.optionIds, added.id])].sort() };
          dirty.current.choices = next;
          try { storeDraft(draftKey(token, data.viewerId ?? pendingViewer), { version: 1, slotIds: selected, availabilityEdited: hasChanges, ...next }); } catch { storageError(); }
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
          if (cause instanceof PollRequestError && cause.status === 409) {
            // A conflict needs a fresh choice, never replay a stale release.
            setError(message);
            try {
              const latest = await call();
              if (identity.current === actingKey) adopt(latest, true);
            } catch { /* Leave the conflict visible until a later refresh. */ }
            return false;
          }
          setFailedReply({ key: actingKey, version: body.version, status: body.status, message,
            fromStatus: source?.status, fromSelected: source?.selected, fromRevision });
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
      && failedReply.fromRevision === poll?.myReplyRevision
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
      let draft: ReturnType<typeof readDraft> = null;
      try { if (poll) draft = readDraft(identity.current); } catch { storageError(); }
      activeDraft.current = draft;
      dirty.current = { times: draft?.times ?? false, choices: draft?.choices ?? null };
      setSelected(draft?.times && poll ? restoredTimes(draft, poll) : []);
      setOptionIds(restoreChoiceDraft(poll?.collaboration?.options ?? [], [], dirty.current.choices));
      setEdited(dirty.current.times); setRestoredDraft(dirty.current.times);
    },
    join: (displayName: string) => act("/participant", "POST", joinBody(displayName)),
    rename: (displayName: string) => act("/participant", "PATCH", { participantId: poll?.viewerId, displayName }),
    suggestActivity: (title: string, location: string, displayName = "") => act("/activities", "POST", { participantId: poll?.viewerId, title, location }, displayName),
    suggestOption: (kind: "ACTIVITY" | "LOCATION", value: string, displayName = "") => act("/options", "POST", { participantId: poll?.viewerId, kind, value }, displayName),
    setActivityInterest: (ideaId: string, interested: boolean, displayName = "") => act("/activities/interest", "PUT", { participantId: poll?.viewerId, ideaId, interested }, displayName),
  };
}
