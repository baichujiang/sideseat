"use client";

import { useState } from "react";
import { euroCents, expenseKeys, positiveQuarter, profitFile, profitFor, type ProfitMonth } from "@/lib/membership/profit";

const expenses = ["服务器和存储", "邮件", "AI", "获客", "客服", "其他人工", "其他成本"];
const format = new Intl.NumberFormat("de-DE", { style: "currency", currency: "EUR" });
function euros(value: number) { return format.format(value / 100); }
const field = "mt-1 block w-full min-w-0 rounded-lg border border-slate-300 p-2 text-base";
const button = "rounded-lg border border-slate-300 px-4 py-2 font-semibold hover:bg-slate-100";

export function ProfitLedger() {
  const [rows, setRows] = useState<ProfitMonth[]>([]);
  const [issue, setIssue] = useState("");
  const [editing, setEditing] = useState<ProfitMonth | null>(null);
  const [revision, setRevision] = useState(0);
  function edit(row: ProfitMonth | null) {
    setIssue("");
    setEditing(row);
    setRevision(n => n + 1);
  }
  function save(form: FormData) {
    const read = (key: string) => String(form.get(key) ?? "").trim();
    const month = read("month");
    if (month !== editing?.month && rows.some(r => r.month === month)) {
      setIssue("这个月已有记录，请从表格中选择该月修改。");
      return;
    }
    const candidate = {
      month, proceeds: euroCents(read("proceeds"), true),
      received: read("received") ? euroCents(read("received")) : null,
      ...Object.fromEntries(expenseKeys.map(key => [key, euroCents(read(key))])),
    };
    const next = profitFile.safeParse({ format: "sideseat-eur-cents-v1", periods: [
      ...rows.filter(r => r.month !== month), candidate,
    ] });
    if (!next.success || (read("received") && candidate.received === null)) {
      setIssue("请检查月份和金额。无需千位符，最多两位小数。只有净收益可为负数。");
      return;
    }
    setRows(next.data.periods);
    edit(null);
  }
  async function load(file: File) {
    try {
      if (file.size > 512_000) throw Error();
      const data = profitFile.parse(JSON.parse(await file.text()));
      if (rows.length && !window.confirm("导入会替换当前页的记录。已导出需要保留的记录吗？")) return;
      setRows(data.periods);
      edit(null);
    } catch { setIssue("无法导入。请使用本页导出的欧元台账文件，检查月份、重复记录和金额。"); }
  }
  function download() {
    const data = JSON.stringify({ format: "sideseat-eur-cents-v1", periods: rows }, null, 2);
    const url = URL.createObjectURL(new Blob([data], { type: "application/json" }));
    const anchor = document.createElement("a");
    anchor.download = "sideseat-eur.json";
    anchor.href = url;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  function value(key: Exclude<keyof ProfitMonth, "month">) {
    const amount = editing?.[key];
    return amount == null ? "" : (amount / 100).toFixed(2);
  }
  return <section className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 text-sm sm:p-6">
    <h2 className="text-lg font-semibold">每月损益核对</h2>
    <p className="leading-6 text-slate-600">按同一结算期间填写欧元金额。采用 Apple 财务报告已调整平台费用、税费与退款的净收益。银行实收单独记录，不重复计入利润。各项成本只计一次，未发生填 0。</p>
    <p className="font-medium text-amber-900">只在本页计算。离开前请导出，刷新页面会清空记录。</p>
    <div className="flex flex-wrap items-center gap-3">
      <button type="button" className={button} disabled={!rows.length} onClick={download}>导出台账</button>
      <label className="min-w-0">导入本机台账<input type="file" accept=".json,application/json" className="mt-1 block max-w-full" onChange={event => {
        const file = event.target.files?.[0];
        event.target.value = "";
        if (file) void load(file);
      }} /></label>
    </div>
    {!!rows.length && <div className="overflow-auto">
      <table className="w-full whitespace-nowrap text-left tabular-nums">
        <thead><tr>{["月份", "苹果净收益", "经营成本", "利润", "银行实收"].map(text => <th key={text} className="py-2 pr-4">{text}</th>)}</tr></thead>
        <tbody>{[...rows].sort((a,b) => b.month.localeCompare(a.month)).map(row => {
          const totals = profitFor(row);
          return <tr key={row.month} className="border-t border-slate-100">
            <th className="py-2 pr-4"><button className="text-teal-800 underline" onClick={() => edit(row)}>{row.month}</button></th>
            <td className="pr-4">{euros(row.proceeds)}</td><td className="pr-4">{euros(totals.costs)}</td>
            <td className={"pr-4 font-semibold " + (totals.profit > 0 ? "text-teal-800" : "text-rose-800")}>{euros(totals.profit)}</td>
            <td>{row.received === null ? "未核对" : euros(row.received)}</td>
          </tr>;
        })}</tbody>
      </table>
      <p className="mt-2 text-slate-600" role="status">{positiveQuarter(rows) ? "最近录入的三个连续月份利润均为正，请对照原始账单复核。" : "尚无最近三个月连续盈利的记录。"}</p>
    </div>}
    <form key={revision} autoComplete="off" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3" onSubmit={event => {
      event.preventDefault();
      save(new FormData(event.currentTarget));
    }}>
      <label>结算月份<input className={field} type="month" name="month" required readOnly={!!editing} defaultValue={editing?.month} /></label>
      <label>苹果净收益<input className={field} name="proceeds" required defaultValue={value("proceeds")} /></label>
      <label>银行实收（可选）<input className={field} inputMode="decimal" name="received" defaultValue={value("received")} /></label>
      {expenseKeys.map((key,i) => <label key={key}>{expenses[i]}<input className={field} name={key} required inputMode="decimal" defaultValue={value(key)} /></label>)}
      {issue && <p role="alert" className="col-span-full text-rose-700">{issue}</p>}
      <div className="col-span-full flex gap-3">
        <button type="submit" className="rounded-lg bg-teal-800 px-4 py-3 font-semibold text-white">{editing ? "更新当月记录" : "加入台账"}</button>
        {editing && <button type="button" className={button} onClick={() => edit(null)}>取消修改</button>}
      </div>
    </form>
  </section>;
}
