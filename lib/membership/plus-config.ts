import "server-only";

import { storeKitKey } from "./apple-credentials.mjs";

export const PLUS_PRODUCT_ID = "app.sideseat.plus.monthly";

export function plusAppId() {
  const raw = process.env.STOREKIT_APPLE_APP_ID?.trim() ?? "";
  if (!/^[1-9]\d*$/.test(raw)) return undefined;
  const value = Number(raw);
  return Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

export function plusSalesEnabled() {
  return process.env.STOREKIT_PLUS_SALES_ENABLED === "1" &&
    plusAppId() !== undefined && storeKitKey() !== null;
}

// Apple uses the sandbox for App Review too. Register only dedicated reviewer
// and tester accounts. Ordinary users must always present a Production receipt.
export function isPlusSandboxAccount(userId: string) {
  return Boolean(userId) && (process.env.STOREKIT_PLUS_SANDBOX_USER_IDS ?? "")
    .split(",").some(id => id.trim() === userId);
}

export class PlusPurchaseError extends Error {
  constructor(public readonly status: 409 | 422 | 503) {
    super(status === 409
      ? "This purchase belongs to a different SideSeat account."
      : status === 422 ? "This App Store purchase couldn’t be verified."
      : "Apple purchase verification is temporarily unavailable. Please try again.");
  }
}
