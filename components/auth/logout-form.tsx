"use client";

import type { ReactNode } from "react";
import { useRouter } from "next/navigation";

import { setAccessToken } from "@/lib/auth/client-access-token";
import { releaseWebPush } from "@/lib/push/web-lease-client";

/**
 * Clears HttpOnly refresh cookie (via API) and in-memory access JWT, then opens `/login`.
 */
export function LogoutForm({ children, className }: { children: ReactNode; className?: string }) {
  const router = useRouter();

  return (
    <form
      className={className}
      onSubmit={async (e) => {
        e.preventDefault();
        await releaseWebPush();
        await fetch("/api/auth/logout", {
          method: "POST",
          credentials: "include",
          headers: { Accept: "application/json" },
        });
        setAccessToken(null);
        router.replace("/login");
      }}
    >
      {children}
    </form>
  );
}
