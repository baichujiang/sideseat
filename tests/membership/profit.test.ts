import test from "node:test";
import assert from "node:assert/strict";
import { euroCents, positiveQuarter, profitFile, profitFor, type ProfitMonth } from "../../lib/membership/profit";

const row = (month: string): ProfitMonth => ({
  month, proceeds: 800, received: 12345, server: 100, email: 50, ai: 100, marketing: 50,
  support: 100, labour: 100, other: 50,
});

test("Parse euro values exactly and reject ambiguous amounts", () => {
  assert.equal(euroCents("2,99"), 299);
  assert.equal(euroCents(" -0.5 ", true), -50);
  assert.equal(euroCents("0"), 0);
  for (const invalid of ["-1", "1.222", "10e2", "1,002", "", "2,3.4", "1 000"]) assert.equal(euroCents(invalid), null);
});

test("Proceeds are already net. Bank deposits do not determine profit.", () => {
  assert.deepEqual(profitFor(row("2027-01")), { costs: 550, profit: 250 });
  assert.equal(profitFor({ ...row("2027-01"), proceeds: -20, received: null }).profit, -570);
  const rows = ["2027-01", "2026-11", "2026-12"].map(row);
  assert(positiveQuarter(rows));
  assert(!positiveQuarter(rows.slice(1)));
  assert(!positiveQuarter([...rows, row("2027-03")]));
  assert(!positiveQuarter([...rows, { ...row("2027-02"), proceeds: 550 }]));
});

test("Only unique, valid months and explicit costs in the expected file format", () => {
  const file = (periods: unknown[]) => profitFile.safeParse({ format: "sideseat-eur-cents-v1", periods }).success;
  const original = row("2027-01");
  assert(file([original]));
  for (const invalid of [row("2027-13"), { ...original, server: -1 }, { ...original, labour: undefined },
    { ...original, proceeds: 0.1 }, { ...original, emailAddress: "private" }]) assert(!file([invalid]));
  assert(!file([original, original]));
});
