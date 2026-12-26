import type { Metadata } from "next";
import { cookies, headers } from "next/headers";
import { SharedTimePoll } from "@/components/time-polls/shared-time-poll";
import { POLL_LOCALE_COOKIE } from "@/lib/time-polls/browser-types";
import { pollLanguage } from "@/lib/time-polls/poll-language";

async function getLanguage() {
  return pollLanguage((await cookies()).get(POLL_LOCALE_COOKIE)?.value, (await headers()).get("accept-language"));
}

export async function generateMetadata(): Promise<Metadata> {
  const title = { "zh-CN": "恢复我的填写", de: "Antwort wiederherstellen", en: "Recover your response" }[await getLanguage()];
  return { title: title + " · SideSeat", robots: { index: false, follow: false }, referrer: "no-referrer" };
}
export default async function GuestRecoveryPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  return <SharedTimePoll key={token} token={token} language={await getLanguage()} recoveryPage />;
}
