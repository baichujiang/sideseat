BEGIN;

-- No proof associates a pre-migration endpoint with a specific login.
-- Leave it unbound until an explicit, authenticated opt-in or lease cleanup.
ALTER TABLE "PushSubscription" ADD COLUMN "sessionId" TEXT;
ALTER TABLE "PushSubscription" ADD CONSTRAINT "PushSubscription_sessionId_fkey"
    FOREIGN KEY ("sessionId") REFERENCES "Session"("id") ON DELETE CASCADE ON UPDATE CASCADE;
CREATE INDEX "PushSubscription_sessionId_idx" ON "PushSubscription"("sessionId");
CREATE INDEX "PushSubscription_leaseExpiresAt_idx" ON "PushSubscription"("leaseExpiresAt");
CREATE INDEX "NativePushDevice_leaseExpiresAt_idx" ON "NativePushDevice"("leaseExpiresAt");

-- Keep replay protection after the address has been removed. The binding
-- and session digests have no further purpose once a generation is revoked.
ALTER TABLE "NativePushRegistration" ALTER COLUMN "bindingHash" DROP NOT NULL;

CREATE FUNCTION "compactNativePushRegistration"() RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE
    binding TEXT := encode(sha256(convert_to(OLD."token" || ':' || OLD."revocationHash", 'UTF8')), 'hex');
    stamp TIMESTAMP := CURRENT_TIMESTAMP AT TIME ZONE 'UTC';
BEGIN
    UPDATE "NativePushRegistration"
       SET "bindingHash" = NULL, "sessionHash" = NULL,
           "revokedAt" = COALESCE("revokedAt", stamp), "updatedAt" = stamp
     WHERE "id" = COALESCE(OLD."installationHash", binding) AND "bindingHash" = binding;
    -- Keyed clients predate the generation ledger.
    IF OLD."installationHash" IS NULL AND NOT FOUND THEN
        INSERT INTO "NativePushRegistration" ("id", "generation", "revokedAt", "updatedAt")
        VALUES (binding, 0, stamp, stamp) ON CONFLICT ("id") DO NOTHING;
    END IF;
    RETURN OLD;
END;
$$;

CREATE TRIGGER "compactNativePushRegistrationAfterDelete"
    AFTER DELETE ON "NativePushDevice" FOR EACH ROW
    WHEN (OLD."revocationHash" IS NOT NULL)
    EXECUTE FUNCTION "compactNativePushRegistration"();

WITH bindings AS (
    SELECT "installationHash",
           encode(sha256(convert_to("token" || ':' || "revocationHash", 'UTF8')), 'hex') AS binding
    FROM "NativePushDevice" WHERE "revocationHash" IS NOT NULL
)
UPDATE "NativePushRegistration" AS r
   SET "bindingHash" = NULL, "sessionHash" = NULL,
       "revokedAt" = COALESCE(r."revokedAt", CURRENT_TIMESTAMP AT TIME ZONE 'UTC'),
       "updatedAt" = CURRENT_TIMESTAMP AT TIME ZONE 'UTC'
 WHERE r."revokedAt" IS NOT NULL OR NOT EXISTS (
     SELECT 1 FROM bindings b
      WHERE r."id" = COALESCE(b."installationHash", b.binding) AND r."bindingHash" = b.binding
 );

COMMIT;
