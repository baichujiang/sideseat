"use client";

import type { ReactNode } from "react";
import { useRouter } from "next/navigation";

import { announceWorkspaceChange } from "@/lib/auth/workspace-change";
import { setAccessToken } from "@/lib/auth/client-access-token";
import { releaseWebPush } from "@/lib/push/web-lease-client";

/**
 * Clears HttpOnly refresh cookie (via API) and in-memory access JWT, then opens `/login`.
 */
export function LogoutForm({ children, className, account }: {
  children: ReactNode;
  className?: string;
  account?: { id: string; webSessionId: string };
}) {
  const router = useRouter();

  return (
    <form
      className={className}
      onSubmit={async (e) => {
        e.preventDefault();
        if (!account?.webSessionId) return window.location.reload();
        await releaseWebPush(account);
        const response = await fetch("/api/auth/logout", {
          method: "POST",
          credentials: "include",
          headers: { Accept: "application/json", "X-SideSeat-User-Id": account.id, "X-SideSeat-Web-Session": account.webSessionId },
          signal: AbortSignal.timeout(8000),
        }).catch(() => null);
        if (!response?.ok) return window.location.reload();
        setAccessToken(null);
        announceWorkspaceChange();
        router.replace("/login");
      }}
    >
      {children}
    </form>
  );
}
