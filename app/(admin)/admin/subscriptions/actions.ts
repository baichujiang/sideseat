"use server";

import { getSessionUser } from "@/lib/auth/session";
import { canViewSubscriptions, lookupSubscription } from "@/lib/membership/plus-report";

export async function checkOrder(_previous: unknown, form: FormData) {
  const user = await getSessionUser();
  if (!user || !canViewSubscriptions(user)) return { error: "需要管理员权限。" } as const;
  try {
    return await lookupSubscription(user, String(form.get("environment")), String(form.get("transaction") ?? "").trim());
  } catch {
    return { error: "暂时无法查单，请稍后重试。" } as const;
  }
}
