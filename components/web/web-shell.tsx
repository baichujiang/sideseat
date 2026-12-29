"use client";
import Link from "next/link";
import type { Route } from "next";
import { usePathname } from "next/navigation";
import { createContext, useContext, useEffect, useLayoutEffect, useState, type ReactNode } from "react";
import {
  ArrowUpRight,
  CalendarDays,
  CircleCheck,
  ChevronRight,
  HelpCircle,
  LogOut,
  MessagesSquare,
  Plus,
  Smartphone,
  UserRound,
  UsersRound,
} from "lucide-react";
import { announceWorkspaceChange, closeStaleWorkspace, observeWorkspace, type WorkspaceStatus } from "@/lib/auth/workspace-change";
import { setAccessToken } from "@/lib/auth/client-access-token";
import { checkWebPush, releaseWebPush } from "@/lib/push/web-lease-client";
import type { Language } from "@/app/support/public-page";
import { useAuthLanguage } from "./auth-language";
import { useWebResource } from "@/lib/web/client";
import { Avatar } from "./ui";
import { WebBrand } from "./web-brand";
export type WebUser = {
  webSessionId: string;
  id: string;
  username: string;
  nickname: string | null;
  avatarUrl: string | null;
  school: string | null;
  verifiedStudent: boolean;
  onboardingComplete: boolean;
};
const UserContext = createContext<WebUser | null>(null);
export function useWebUser() {
  return useContext(UserContext)!;
}
const LogoutContext = createContext<{
  logout: () => Promise<void>;
  busy: boolean;
  failed: boolean;
} | null>(null);

export function AccountLogout({ language }: { language: Language }) {
  const { t } = useAuthLanguage(language);
  const { logout, busy, failed } = useContext(LogoutContext)!;
  return (
    <div className="min-[651px]:hidden">
      <div className="sw-line" />
      <button type="button" className="sw-button" disabled={busy} onClick={logout}>
        <LogOut size={15} />{t("退出登录", "Sign out", "Abmelden")}
      </button>
      {failed && <p role="alert">{t("退出未确认，请联网后重试。", "Sign-out not confirmed. Reconnect and try again.", "Abmeldung nicht bestätigt. Prüfe deine Verbindung und versuche es erneut.")}</p>}
    </div>
  );
}

const navigation = [
  {
    href: "/web/together",
    name: "同行",
    caption: "找到一起的人",
    icon: UsersRound,
  },
  {
    href: "/web/plans",
    name: "计划",
    caption: "让见面发生",
    icon: CircleCheck,
  },
  {
    href: "/web/calendar",
    name: "日历",
    caption: "留一点时间给生活",
    icon: CalendarDays,
  },
  {
    href: "/web/messages",
    name: "消息",
    caption: "从一声招呼开始",
    icon: MessagesSquare,
  },
  { href: "/web/me", name: "我", caption: "你的校园名片", icon: UserRound },
];
export function WebShell({
  language,
  user,
  children,
}: {
  language: Language;
  user: WebUser;
  children: ReactNode;
}) {
  return <WorkspaceBoundary key={user.webSessionId} language={language} user={user}>{children}</WorkspaceBoundary>;
}

type WorkspaceProps = { user: WebUser; children: ReactNode };
function WorkspaceBoundary({ language, user, children }: WorkspaceProps & { language: Language }) {
  const { t } = useAuthLanguage(language);
  const [status, setStatus] = useState<WorkspaceStatus>("open");
  useLayoutEffect(() => observeWorkspace(user.id, user.webSessionId, setStatus),
    [user.id, user.webSessionId]);
  if (status === "closed") return (
    <main className="sw-workspace-closed" data-testid="workspace-closed" role="alert" lang={language}>
      <h1>{t("登录状态已变更", "Your sign-in has changed", "Deine Anmeldung hat sich geändert")}</h1>
      <p>{t("为保护隐私，本页已关闭。重新打开后请确认当前账号。", "This page closed to protect your privacy. Check the current account when you reopen it.", "Zum Schutz deiner Daten wurde diese Seite geschlossen. Prüfe beim erneuten Öffnen dein Konto.")}</p>
      <button type="button" className="sw-button" onClick={() => window.location.replace("/web/login")}>
        {t("重新打开 SideSeat", "Reopen SideSeat", "SideSeat erneut öffnen")}
      </button>
    </main>
  );
  return <>
    <SignedInWorkspace user={user}>{children}</SignedInWorkspace>
    {status !== "open" && (
      <dialog className="sw-workspace-closed" data-testid="workspace-verification" lang={language}
        aria-labelledby="workspace-check-title" onCancel={event => event.preventDefault()}
        ref={node => { if (node && !node.open) node.showModal(); }}>
        <h1 id="workspace-check-title" aria-live="polite">
          {status === "checking"
            ? t("正在确认登录状态…", "Checking your sign-in…", "Anmeldung wird geprüft…")
            : t("暂时无法确认登录状态", "We couldn’t verify your sign-in", "Anmeldung konnte nicht geprüft werden")}
        </h1>
        <p>{t("本页已暂时隐藏。请保持页面打开，恢复连接后重试。", "This page is temporarily hidden. Keep it open and retry once you’re connected.", "Diese Seite ist vorübergehend ausgeblendet. Lass sie geöffnet und versuche es erneut, sobald du wieder online bist.")}</p>
        <button type="button" className="sw-button" disabled={status === "checking"} onClick={closeStaleWorkspace}>
          {t("重试", "Retry", "Erneut versuchen")}
        </button>
      </dialog>
    )}
  </>;
}

// WebKit and Node can use different locale punctuation or even different
// calendar days. Leave the initial markup identical until the browser is ready.
function WorkspaceDate() {
  const [label, setLabel] = useState("");
  useEffect(() => {
    const format = new Intl.DateTimeFormat("zh-CN", { month: "long", day: "numeric", weekday: "long" });
    let timer: number;
    function update() {
      window.clearTimeout(timer);
      const now = new Date();
      setLabel(format.format(now));
      const midnight = new Date(now);
      midnight.setHours(24, 0, 0, 0);
      timer = window.setTimeout(update, midnight.getTime() - now.getTime());
    }
    update();
    document.addEventListener("visibilitychange", update);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", update);
    };
  }, []);
  return <span>{label}</span>;
}

function SignedInWorkspace({ user, children }: WorkspaceProps) {
  const pathname = usePathname();
  const unread = useWebResource<{
    unreadTotal: number;
  }>(user.onboardingComplete ? "/api/v1/inbox" : null, 30000);
  const [loggingOut, setLoggingOut] = useState(false);
  const [logoutFailed, setLogoutFailed] = useState(false);

  useEffect(() => {
    if (!user.onboardingComplete || !user.webSessionId) return;
    let lastRenewal = 0;
    const renew = () => {
      // The visible settings card checks and displays a more detailed status.
      if (document.hidden || document.getElementById("web-push") || Date.now() - lastRenewal < 86_400_000) return;
      void checkWebPush(user).then(result => {
        if (result === "on") lastRenewal = Date.now();
      }).catch(() => {});
    };
    renew();
    document.addEventListener("visibilitychange", renew);
    window.addEventListener("online", renew);
    return () => {
      document.removeEventListener("visibilitychange", renew);
      window.removeEventListener("online", renew);
    };
  }, [user]);

  async function logout() {
    if (loggingOut) return;
    setLoggingOut(true);
    setLogoutFailed(false);
    try {
      await releaseWebPush(user);
      const signOut = () => fetch("/api/auth/logout", {
        method: "POST",
        signal: AbortSignal.timeout(8000),
        credentials: "include",
        headers: { Accept: "application/json", "X-SideSeat-User-Id": user.id, "X-SideSeat-Web-Session": user.webSessionId },
      });
      // One network retry is safe because both attempts pin the rendered session.
      const response = await signOut().catch(signOut);
      if (response.status === 409) return closeStaleWorkspace();
      if (!response.ok) throw new Error("Sign-out unconfirmed");
      setAccessToken(null);
      announceWorkspaceChange();
      window.location.replace("/web/login");
      if (typeof BroadcastChannel !== "undefined") {
        const channel = new BroadcastChannel("sideseat-web-push");
        channel.postMessage("signed-out");
        channel.close();
      }
    } catch {
      setLogoutFailed(true);
      window.dispatchEvent(new Event("sideseat:push-check"));
    } finally {
      setLoggingOut(false);
    }
  }
  return (
    <UserContext.Provider value={user}>
      <div className="sw-app" key={user.webSessionId} data-sideseat-session={user.webSessionId}>
        <aside className="sw-sidebar">
          <Link
            href="/web/together"
            className="sw-brand"
            aria-label="SideSeat 首页"
          >
            <WebBrand />
          </Link>
          <p className="sw-sidebar-tagline">校园很大，刚好同路。</p>
          <nav className="sw-navigation" aria-label="主导航">
            {navigation.map((item) => (
              <Link
                key={item.href}
                href={item.href as Route}
                className={pathname.startsWith(item.href) ? "is-active" : ""}
                aria-current={
                  pathname.startsWith(item.href) ? "page" : undefined
                }
              >
                <item.icon size={21} strokeWidth={1.7} />
                <span>
                  {item.name}
                  <small>{item.caption}</small>
                </span>
                {item.name === "消息" && (unread.data?.unreadTotal ?? 0) > 0 ? (
                  <b className="sw-count">{unread.data!.unreadTotal}</b>
                ) : null}
              </Link>
            ))}
          </nav>
          <Link
            href="/web/plans?create=1"
            onClick={() =>
              window.dispatchEvent(new Event("sideseat:create-plan"))
            }
            className="sw-button sw-primary sw-new-plan"
          >
            <Plus size={18} />
            发起一个计划
          </Link>
          <div className="sw-sidebar-note">
            <span className="sw-orbit" aria-hidden>
              ✳
            </span>
            <p>
              好时光，
              <br />
              从「一起」开始。
            </p>
            <span>MAKE ROOM FOR REAL LIFE</span>
          </div>
          <div className="sw-sidebar-bottom">
            <a href="sideseat://home">
              <Smartphone size={17} />在 iPhone 上继续
              <ArrowUpRight size={14} />
            </a>
            <Link href="/support">
              <HelpCircle size={17} />
              帮助与反馈
              <ArrowUpRight size={14} />
            </Link>
          </div>
          <div className="sw-account">
            <Link href="/web/me">
              <Avatar
                name={user.nickname || user.username}
                url={user.avatarUrl}
              />
              <span>
                <strong>{user.nickname || user.username}</strong>
                <small>
                  {user.school || "我的校园"}
                  {user.verifiedStudent ? " · 已认证" : ""}
                </small>
              </span>
            </Link>
            <button
              type="button"
              className="sw-icon-button"
              aria-label="退出登录"
              disabled={loggingOut}
              onClick={() => void logout()}
            >
              <LogOut size={17} />
            </button>
          </div>
          {logoutFailed && <p role="alert">退出未确认，请联网后重试。</p>}
        </aside>
        <div className="sw-workspace">
          <div className="sw-topbar">
            <div className="sw-breadcrumb">
              你的校园生活
              <ChevronRight size={13} />
              <span>
                {navigation.find((item) => pathname.startsWith(item.href))
                  ?.name ?? "计划详情"}
              </span>
            </div>
            <div className="sw-topbar-right">
              <span className="sw-live-dot" />与 iPhone 共用账号
              <span className="sw-topbar-divider" />
              <WorkspaceDate />
            </div>
          </div>
          <main className="sw-main" id="web-main">
            <LogoutContext.Provider value={{ logout, busy: loggingOut, failed: logoutFailed }}>
              {children}
            </LogoutContext.Provider>
          </main>
          <footer className="sw-footer">
            <span>让每一段校园时光，都有人同行。</span>
            <div>
              <Link href="/privacy">隐私</Link>
              <Link href="/support">支持</Link>
              <span>© SideSeat</span>
            </div>
          </footer>
        </div>
        <nav className="sw-mobile-nav" aria-label="移动端导航">
          {navigation.map((item) => (
            <Link
              key={item.href}
              href={item.href as Route}
              className={pathname.startsWith(item.href) ? "is-active" : ""}
            >
              <item.icon size={21} />
              <span>{item.name}</span>
            </Link>
          ))}
        </nav>
      </div>
    </UserContext.Provider>
  );
}
