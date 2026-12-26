"use client";

import { useActionState } from "react";
import { checkOrder } from "./actions";

const control = "block w-full mt-2 rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-base";
const date = new Intl.DateTimeFormat("zh-CN", { timeZone: "Europe/Berlin", dateStyle: "medium", timeStyle: "short" });

export function OrderForm() {
  const [result, action, pending] = useActionState(checkOrder, null);
  return (
    <form action={action} className="space-y-4">
      <div className="flex flex-wrap items-end gap-3 text-sm">
        <label className="w-full sm:w-40">环境
          <select name="environment" className={control}><option value="Production">正式</option><option value="Sandbox">沙盒</option></select>
        </label>
        <label className="min-w-0 flex-auto">Apple 交易编号
          <input required autoComplete="off" inputMode="numeric" name="transaction" pattern="[0-9]{1,40}" maxLength={40}
            className={control} placeholder="输入完整交易编号" />
        </label>
        <button type="submit" className="w-full rounded-xl bg-teal-800 px-5 py-3 font-semibold text-white disabled:opacity-60 sm:w-auto"
          disabled={pending}>{pending ? "查询中…" : "查询订单"}</button>
      </div>
      <div role="status" className="text-sm leading-6">
        {!pending && result && ("error" in result ? <p className="text-amber-800">{result.error}</p> :
          <div className="rounded-xl bg-slate-50 p-4">
            <p className="font-semibold">{result.environment === "Sandbox" ? "沙盒" : "正式"} · 尾号 {result.suffix} · {result.status}</p>
            <p>{result.reason === "RENEWAL" ? "续订" : "购买"}于 {date.format(new Date(result.purchased))}，原到期时间 {date.format(new Date(result.expires))}（柏林时间）</p>
          </div>)}
      </div>
    </form>
  );
}
