import { bindRenderedWebSession } from "@/lib/auth/rendered-web-session";
import { authHeaderInit } from "@/lib/auth/client-access-token";

/** Same-origin API fetch with refresh cookie + optional in-memory Bearer access token. */
export function apiFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const headers = new Headers(init?.headers);
  if (typeof input === "string") bindRenderedWebSession(headers, input, init?.method ?? "GET");
  if (!headers.has("X-SideSeat-Page-Session")) {
    new Headers(authHeaderInit()).forEach((value, key) => headers.set(key, value));
  }
  return fetch(input, {
    ...init,
    credentials: init?.credentials ?? "include",
    headers,
  });
}
