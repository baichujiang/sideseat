-- A return after a lapse can share an original transaction ID. Use Apple's
-- signed PURCHASE / RENEWAL classification instead of inferring from IDs.
ALTER TABLE "StoreKitPlusTransaction" ADD COLUMN "transactionReason" TEXT;
CREATE INDEX "StoreKitPlusTransaction_environment_purchaseDate_idx"
  ON "StoreKitPlusTransaction"("environment", "purchaseDate");
