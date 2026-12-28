import { matchesWorkspaceSession } from "@/lib/auth/session";
import { isDatabaseUnreachable, warnDatabaseUnreachableThrottled } from "@/lib/db/prisma-errors";

// A foreground tab only needs to know whether its rendered login still applies.
export async function HEAD(request: Request) {
  const headers = { "Cache-Control": "private, no-store" };
  try {
    const matches = await matchesWorkspaceSession(request.headers.get("x-sideseat-page-session") ?? "");
    return new Response(null, { status: matches ? 204 : 409, headers });
  } catch (cause) {
    if (!isDatabaseUnreachable(cause)) throw cause;
    warnDatabaseUnreachableThrottled("workspace");
    return new Response(null, { status: 503, headers });
  }
}
