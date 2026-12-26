import { z } from "zod";

export const expenseKeys = ["server", "email", "ai", "marketing", "support", "labour", "other"] as const;
const amount = z.number().int().min(0).max(999_999_999_99);
const period = z.strictObject({
  month: z.string().regex(/^20\d\d-(0[1-9]|1[0-2])$/),
  proceeds: amount.min(-999_999_999_99),
  received: amount.nullable(),
  server: amount, email: amount, ai: amount, marketing: amount, support: amount, labour: amount, other: amount,
});
export type ProfitMonth = z.infer<typeof period>;

// Only integer euro cents cross the file boundary. Do not mix currencies, order amounts or bank deposits.
export const profitFile = z.strictObject({
  format: z.literal("sideseat-eur-cents-v1"),
  periods: z.array(period).max(1200).refine(rows => new Set(rows.map(r => r.month)).size === rows.length),
});

export function euroCents(raw: string, signed = false) {
  const value = raw.trim();
  if (!/^-?\d{1,9}([,.]\d{1,2})?$/.test(value) || (!signed && value.startsWith("-"))) return null;
  const [whole, fraction = ""] = value.replace("-", "").split(/[,.]/);
  return (value.startsWith("-") ? -1 : 1) * (Number(whole) * 100 + Number(fraction.padEnd(2, "0")));
}

export function profitFor(row: ProfitMonth) {
  const costs = expenseKeys.reduce((total, key) => total + row[key], 0);
  return { costs, profit: row.proceeds - costs };
}

export function positiveQuarter(periods: ProfitMonth[]) {
  const rows = [...periods].sort((a, b) => b.month.localeCompare(a.month)).slice(0, 3);
  const numberOf = (month: string) => {
    const [year, value] = month.split("-").map(Number);
    return year * 12 + value;
  };
  return rows.length === 3 && rows.every((row, i) =>
    profitFor(row).profit > 0 && numberOf(row.month) === numberOf(rows[0].month) - i);
}
