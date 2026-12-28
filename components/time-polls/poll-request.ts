import { pollConnectionError } from "../../lib/time-polls/poll-language";

// Engine-specific network errors (including WebKit's "Load failed") should
// never reach the UI. A cancelled operation is distinct from a network loss.
function transportError(cause: unknown): never {
  if (cause && typeof cause === "object" && "name" in cause && cause.name === "AbortError") throw cause;
  throw new Error(pollConnectionError);
}

export async function requestPollData<T>(
  path: string, init: RequestInit, fallback = "The plan could not be loaded or saved.",
): Promise<T> {
  const response = await fetch(path, init).catch(transportError);
  const result = await response.json().catch((cause: unknown) => {
    if (cause instanceof SyntaxError) throw new Error(fallback);
    return transportError(cause);
  });
  // Keep the original application error so capacity, closed invitations,
  // invalid recovery links etc. still receive their own localized guidance.
  if (!response.ok) throw new Error(result?.error?.message ?? fallback);
  if (!result?.data) throw new Error(fallback);
  return result.data as T;
}
