import Link from "next/link";
import { redirect } from "next/navigation";
import { getSessionUser } from "@/lib/auth/session";
import { canViewSubscriptions, subscriptionReport } from "@/lib/membership/plus-report";
import { ProfitLedger } from "./profit-ledger";
import { OrderForm } from "./order-form";

export const dynamic = "force-dynamic";
export const metadata = { title: "Plus 订阅与转化", robots: { index: false, follow: false } };

const panel = "rounded-2xl border border-slate-200 bg-white p-5 sm:p-6";
const caption = "text-sm leading-6 text-slate-600";
function percent(part: number, total: number) {
  return total ? (part / total * 100).toFixed(1) + "%" : "—";
}

export default async function SubscriptionsPage({ searchParams }: { searchParams: Promise<{ days?: string }> }) {
  const user = await getSessionUser();
  if (!user || user.isGuest) redirect("/login?returnTo=%2Fadmin%2Fsubscriptions");
  if (!canViewSubscriptions(user)) return (
    <main className="mx-auto max-w-lg p-8">
      <h1 className="text-2xl font-semibold">需要管理员权限</h1>
      <Link href="/ios" className="mt-6 inline-block underline">返回 SideSeat</Link>
    </main>
  );
  const days = (await searchParams).days === "30" ? 30 : 90;
  const { cohort, ledger, gifted, selling, maturity } = await subscriptionReport(user, days);
  const stages = [
    ["首次分享", cohort.shared], ["首次约成", cohort.confirmed], ["查看下周草稿", cohort.previewed],
    ["正式付费", cohort.paid], ["再次约成", cohort.repeated], ["自动续订", cohort.renewed],
  ] as const;
  const metrics = [
    ["正式付费订单", ledger.charged],
    ["欧元订单金额", new Intl.NumberFormat("de-DE", { style: "currency", currency: "EUR" }).format(ledger.euroMilliunits / 1000)],
    ["退款或撤销", ledger.revoked + " · " + percent(ledger.revoked, ledger.charged)],
    ["当前权益异常", ledger.mismatches],
  ] as const;
  return (
    <main className="min-h-screen bg-slate-50 px-4 py-8 text-slate-900 sm:px-8">
      <div className="mx-auto max-w-5xl space-y-5">
        <header className="flex flex-wrap items-end justify-between gap-5">
          <div>
            <Link href="/admin/invitations" className="text-sm font-semibold text-teal-800">← SideSeat 管理后台</Link>
            <h1 className="mt-2 text-3xl font-semibold">Plus 订阅与转化</h1>
            <p className={caption}>新购入口{selling ? "开启" : "关闭"} · 只读数据</p>
          </div>
          <nav aria-label="统计周期" className="flex rounded-xl border border-slate-200 bg-white p-1">
            {[30, 90].map(value => <Link key={value} href={value === 30 ? "/admin/subscriptions?days=30" : "/admin/subscriptions"}
              className={"rounded-lg px-4 py-2 text-sm font-medium " + (days === value ? "bg-teal-800 text-white" : "text-slate-700")}
              aria-current={days === value ? "page" : undefined}>近 {value} 天</Link>)}
          </nav>
        </header>
        <section className={panel} aria-label="订单概览">
          <dl className="grid grid-cols-2 gap-6 md:grid-cols-4">
            {metrics.map(([label, amount]) => <div key={label}>
              <dt className={caption}>{label}</dt>
              <dd className={"mt-2 break-words text-xl font-semibold tabular-nums sm:text-2xl " +
                (label === "当前权益异常" && ledger.mismatches ? "text-red-700" : "")}>{amount}</dd>
            </div>)}
          </dl>
          <p className={"mt-5 border-t border-slate-100 pt-4 " + caption}>
            仅计所选期间的正式正价交易，含续订。欧元金额剔除已撤销订单，另有 {ledger.otherCurrency} 笔其他币种及 {ledger.unknownPrice} 笔价格信息不全。
            结算以 Apple 财务报告为准。沙盒交易 {ledger.sandbox} 笔，赠期兑换 {gifted} 次，均单独统计。
          </p>
        </section>
        <section className={panel}>
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="text-lg font-semibold">同一批组织者的转化</h2>
            <p className={caption}>人数 · 占首次分享人数比例</p>
          </div>
          <ol className="my-5 space-y-4">
            {stages.map(([label, count]) => <li key={label} className="grid grid-cols-[7rem_1fr_2rem_4rem] items-center gap-2 text-sm tabular-nums">
              <span>{label}</span>
              <div className="h-2.5 overflow-hidden rounded-full bg-slate-100" aria-hidden="true">
                <div className="h-full rounded-full bg-teal-700" style={{ width: (cohort.shared ? 100 * count / cohort.shared : 0) + "%" }} />
              </div>
              <strong className="text-right">{count}</strong>
              <span className="text-right text-slate-600">{percent(count, cohort.shared)}</span>
            </li>)}
          </ol>
          <dl className="mt-6 grid gap-4 border-t border-slate-100 pt-4 sm:grid-cols-3">
            {([
              ["免费复用率", cohort.freeRepeated, cohort.free],
              ["14 天内约成第二场", cohort.repeated14, cohort.eligible14],
              ["30 天内首次付费", cohort.paid30, cohort.eligible30],
            ] as const).map(([label, count, total]) => <div key={label}>
              <dt className={caption}>{label}</dt>
              <dd className="font-medium tabular-nums">{percent(count, total)} · {count} / {total} 人</dd>
            </div>)}
          </dl>
          <p className={"mt-2 " + caption}>
            按首次记录的分享时间入组，排除内部测试和指定沙盒账号。发送给其他人或其他已识别参与者打开链接才算分享。
            正式发布后至少一名受邀者接受当前安排才算约成。按顺序统计，排除取消、退款和撤销。
            免费复用率只看无付费及赠期的组织者中，约成后再次约成的比例。
            14 天指标只统计本期内首次分享且已观察满 14 天的人。
            30 天首次付费率统计本期观察满 30 天的人，首次分享时间为
            {" "}{maturity.from.toISOString().slice(0, 16).replace("T", " ")} 至 {maturity.to.toISOString().slice(0, 16).replace("T", " ")} UTC。
            {!cohort.eligible30 && "暂无观察满 30 天的样本。"}
            两项指标均从首次分享起算，无需按顺序完成以上步骤。
          </p>
        </section>
        <section className={panel}>
          <h2 className="mb-4 text-lg font-semibold">查单与权益核对</h2>
          <OrderForm />
        </section>
        <ProfitLedger />
      </div>
    </main>
  );
}
