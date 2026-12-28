import { cookies } from "next/headers";
import { pageLanguage } from "@/app/support/public-page";
import { safeReturnPath } from "@/lib/nav/back";

export type AuthPageProps = { searchParams: Promise<{ lang?: string | string[]; returnTo?: string }> };

export async function authPage({ searchParams }: AuthPageProps) {
  const params = await searchParams;
  const lang = params.lang ?? (await cookies()).get("sideseat-web-auth-lang")?.value;
  const language = await pageLanguage({ searchParams: Promise.resolve({ lang }) });
  const candidate = safeReturnPath(params.returnTo, "");
  const path = new URL(candidate, "https://www.sideseat.de").pathname;
  const returnTo = candidate.startsWith("/web/") && path.startsWith("/web/")
    && !path.startsWith("/web/login") && !path.startsWith("/web/signup") ? candidate : undefined;
  return { language, returnTo };
}
