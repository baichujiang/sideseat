-- Actor IDs are absent from legacy receipts and cannot be reconstructed.
-- Leave them valid until expiry. Old writers may omit ownerKey during rollout.
CREATE TABLE "ApiIdempotencyOwner" (
  "key" TEXT PRIMARY KEY,
  "userId" TEXT NOT NULL UNIQUE REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

ALTER TABLE "ApiIdempotencyRecord" ADD COLUMN "ownerKey" TEXT
  REFERENCES "ApiIdempotencyOwner"("key") ON DELETE CASCADE ON UPDATE CASCADE;
CREATE INDEX "ApiIdempotencyRecord_ownerKey_idx" ON "ApiIdempotencyRecord"("ownerKey");
