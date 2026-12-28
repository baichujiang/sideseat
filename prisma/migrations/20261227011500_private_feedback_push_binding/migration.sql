-- No existing author granted consent to share their message.
CREATE TYPE "FeedbackAudience" AS ENUM ('SUPPORT_ONLY');
ALTER TABLE "ProductFeedback" ADD COLUMN "audience" "FeedbackAudience" NOT NULL DEFAULT 'SUPPORT_ONLY';
ALTER TABLE "NativePushDevice" ADD COLUMN "revocationHash" TEXT;
CREATE UNIQUE INDEX "NativePushDevice_revocationHash_key" ON "NativePushDevice"("revocationHash");
