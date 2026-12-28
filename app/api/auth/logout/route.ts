import { NextResponse } from "next/server";

import { destroySession } from "@/lib/auth/session";
import { error } from "@/lib/http";

export async function POST(request: Request) {
  const userId = request.headers.get("x-sideseat-user-id") ?? undefined;
  const sessionId = request.headers.get("x-sideseat-web-session") ?? undefined;
  if ((userId !== undefined && !sessionId) || !await destroySession(userId, sessionId)) {
    return error("Your account has changed. Refresh the page.", 409, "STATE_CONFLICT");
  }
  const accept = request.headers.get("accept") ?? "";
  if (accept.includes("application/json")) {
    return NextResponse.json({ success: true });
  }
  return NextResponse.redirect(new URL("/login", process.env.NEXT_PUBLIC_APP_URL ?? "http://localhost:3000"));
}
