-- Measure existing leases from the last successful registration. Do not
-- give abandoned devices another month just because the server upgraded.
ALTER TABLE "PushSubscription"
  ADD COLUMN "leaseExpiresAt" TIMESTAMP(3) NOT NULL DEFAULT (CURRENT_TIMESTAMP + '30 days'::interval);
ALTER TABLE "NativePushDevice"
  ADD COLUMN "leaseExpiresAt" TIMESTAMP(3) NOT NULL DEFAULT (CURRENT_TIMESTAMP + '30 days'::interval),
  ADD COLUMN "installationHash" TEXT,
  ADD COLUMN "sessionFamilyId" TEXT;
UPDATE "NativePushDevice" SET "leaseExpiresAt" = "updatedAt" + '30 days'::interval;
UPDATE "PushSubscription" SET "leaseExpiresAt" = "updatedAt" + '30 days'::interval;

CREATE UNIQUE INDEX "NativePushDevice_installationHash_key" ON "NativePushDevice"("installationHash");

CREATE TABLE "NativePushRegistration" (
  "id" TEXT NOT NULL,
  "generation" INTEGER NOT NULL,
  "bindingHash" TEXT NOT NULL,
  "sessionHash" TEXT,
  "revokedAt" TIMESTAMP(3),
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "NativePushRegistration_pkey" PRIMARY KEY ("id")
);
