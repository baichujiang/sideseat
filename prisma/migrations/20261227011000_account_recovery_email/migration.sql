-- Legacy email and emailVerifiedAt can come from school verification alone.
-- Preserve the existing login alias. Require independent proof before password recovery.
ALTER TABLE "User"
  ADD COLUMN "recoveryEmail" TEXT,
  ADD COLUMN "recoveryEmailVerifiedAt" TIMESTAMP(3),
  ADD CONSTRAINT "User_recoveryEmail_proof" CHECK (
    ("recoveryEmail" IS NULL) = ("recoveryEmailVerifiedAt" IS NULL)
  );
CREATE UNIQUE INDEX "User_recoveryEmail_key" ON "User"("recoveryEmail");
