import { redirect } from "next/navigation";
import { headers } from "next/headers";
import { getSessionUser, getWebSessionId } from "@/lib/auth/session";
import { WebShell } from "@/components/web/web-shell";
import { RecoveryTransitionNotice } from "@/components/web/recovery-transition";
import { authPage } from "../auth-page";
export const dynamic = "force-dynamic";
export default async function WorkspaceLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const user = await getSessionUser();
  if (!user || user.isGuest) {
    const target =
      (await headers()).get("x-sideseat-web-return-to") ?? "/web/together";
    redirect(`/web/login?returnTo=${encodeURIComponent(target)}`);
  }
  const [{ language }, webSessionId] = await Promise.all([
    authPage({ searchParams: Promise.resolve({}) }),
    getWebSessionId(user.id),
  ]);
  return (
    <WebShell
      language={language}
      user={{
        id: user.id,
        webSessionId,
        username: user.username,
        nickname: user.nickname,
        avatarUrl: user.avatarUrl,
        school: user.school,
        verifiedStudent: user.verifiedStudent,
        onboardingComplete: user.onboardingComplete,
      }}
    >
      {!user.recoveryEmail && !user.recoveryEmailVerifiedAt &&
        <RecoveryTransitionNotice key={user.id} userId={user.id} language={language} />}
      {children}
    </WebShell>
  );
}
