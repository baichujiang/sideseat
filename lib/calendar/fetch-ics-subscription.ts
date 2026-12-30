import { assertPublicHttpUrlForIcsFetch, normalizeCalendarSubscriptionUrl } from "@/lib/calendar/subscription-url";

const MAX_BYTES = 2 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 15_000;

export async function fetchIcsSubscriptionText(rawUrl: string): Promise<string> {
  const normalized = normalizeCalendarSubscriptionUrl(rawUrl);
  const u = assertPublicHttpUrlForIcsFetch(normalized);
  const target = u.toString();

  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(target, {
      method: "GET",
      redirect: "follow",
      signal: ac.signal,
      headers: {
        Accept: "text/calendar, text/plain;q=0.9, */*;q=0.1",
        "User-Agent": "ClassLink-ICS-Subscription/1.0",
      },
      cache: "no-store",
    });
    if (!res.ok) {
      throw new Error(`Feed returned HTTP ${res.status}.`);
    }
    const len = res.headers.get("content-length");
    if (len && Number(len) > MAX_BYTES) {
      throw new Error("Calendar feed is too large.");
    }
    const buf = await res.arrayBuffer();
    if (buf.byteLength > MAX_BYTES) {
      throw new Error("Calendar feed is too large.");
    }
    const text = new TextDecoder("utf-8", { fatal: false }).decode(buf);
    // A disconnected publisher can return HTTP 200 and half a calendar.
    // Never let that look like an authoritative empty or partial schedule.
    const stack: string[] = [];
    let completed = false;
    for (const line of text.split(/\r\n?|\n/)) {
      const marker = /^(BEGIN|END):([A-Z0-9-]+)\s*$/i.exec(line);
      if (!marker) continue;
      const name = marker[2].toUpperCase();
      if (marker[1].toUpperCase() === "BEGIN") {
        if (!stack.length && name !== "VCALENDAR") throw new Error("Missing calendar envelope.");
        stack.push(name);
      } else {
        if (stack.pop() !== name) throw new Error("Incomplete calendar component.");
        if (!stack.length) completed = true;
      }
    }
    if (!completed || stack.length) throw new Error("Incomplete iCalendar feed.");
    return text;
  } finally {
    clearTimeout(t);
  }
}
