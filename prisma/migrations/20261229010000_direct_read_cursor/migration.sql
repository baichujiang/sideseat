-- Retain the ordering key when a message is later removed.
ALTER TABLE "Connection"
  ADD COLUMN "readByAMessageId" TEXT,
  ADD COLUMN "readByBMessageId" TEXT;
