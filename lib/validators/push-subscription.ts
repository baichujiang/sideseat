import { z } from "zod";

// Never let an authenticated client choose an arbitrary outbound destination.
// Check the original authority too, so different URL parsers cannot disagree
// about user info, escapes, backslashes, or an unusual port.
export function isSupportedWebPushDestination(
  { endpoint, p256dh, auth }: { endpoint: string; p256dh: string; auth: string },
) {
  if (!/^[A-Za-z0-9_-]{16,128}={0,2}$/.test(p256dh) || !/^[A-Za-z0-9_-]{16,64}={0,2}$/.test(auth)) return false;
  if (endpoint.length > 2048 || !/^https:\/\/[a-z0-9.-]+(?::443)?\/[^\\#\s]+$/i.test(endpoint)
    || !URL.canParse(endpoint)) return false;
  const { hostname, username, password, port, pathname } = new URL(endpoint);
  if (username || password || port || pathname === "/" || hostname.length > 253) return false;
  if (hostname.split(".").some(label => !label || label.length > 63 || label.startsWith("-") || label.endsWith("-"))) return false;
  return hostname === "fcm.googleapis.com" || hostname === "web.push.apple.com"
    || hostname.endsWith(".push.services.mozilla.com") || hostname.endsWith(".notify.windows.com");
}

export const pushSubscribeSchema = z.object({
  endpoint: z.string().url(),
  keys: z.object({
    p256dh: z.string().min(1),
    auth: z.string().min(1),
  }),
  userAgent: z.string().max(512).optional(),
});

export type PushSubscribeInput = z.infer<typeof pushSubscribeSchema>;

export const pushUnsubscribeSchema = z.object({
  endpoint: z.string().url(),
});
