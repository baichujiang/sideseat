-- Additive migration. Existing Plus grants already use the effective expiration.
ALTER TABLE "UserMembership"
    ADD COLUMN "giftExpiresAt" TIMESTAMP(3),
    ADD COLUMN "subscriptionExpiresAt" TIMESTAMP(3),
    ADD COLUMN "subscriptionEnvironment" TEXT;

CREATE TABLE "StoreKitPlusAccount" (
    "userId" TEXT PRIMARY KEY REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "appAccountToken" UUID NOT NULL UNIQUE
);

CREATE TABLE "StoreKitPlusSubscription" (
    "environment" TEXT NOT NULL CHECK ("environment" IN ('Production', 'Sandbox')),
    "originalTransactionId" TEXT NOT NULL,
    "appAccountToken" UUID NOT NULL REFERENCES "StoreKitPlusAccount"("appAccountToken") ON DELETE CASCADE ON UPDATE CASCADE,
    PRIMARY KEY ("environment", "originalTransactionId")
);
CREATE INDEX "StoreKitPlusSubscription_appAccountToken_idx" ON "StoreKitPlusSubscription"("appAccountToken");

CREATE TABLE "StoreKitPlusTransaction" (
    "environment" TEXT NOT NULL,
    "transactionId" TEXT NOT NULL,
    "originalTransactionId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "purchaseDate" TIMESTAMP(3) NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "revokedAt" TIMESTAMP(3),
    "signedAt" TIMESTAMP(3) NOT NULL,
    "priceMilliunits" INTEGER,
    "currency" TEXT,
    "storefront" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    PRIMARY KEY ("environment", "transactionId"),
    FOREIGN KEY ("environment", "originalTransactionId") REFERENCES "StoreKitPlusSubscription"("environment", "originalTransactionId") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "StoreKitPlusTransaction_environment_originalTransactionId_ex_idx" ON "StoreKitPlusTransaction"("environment", "originalTransactionId", "expiresAt");
