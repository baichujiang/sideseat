-- Opening a second conversation must not suppress or overwrite the first receipt.
CREATE TABLE "LegacyReadSnapshot" (
  "userId" TEXT NOT NULL,
  "loginId" TEXT NOT NULL,
  "connectionId" TEXT NOT NULL,
  "messageId" TEXT,
  "expiresAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "LegacyReadSnapshot_pkey" PRIMARY KEY ("userId", "loginId", "connectionId"),
  CONSTRAINT "LegacyReadSnapshot_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "LegacyReadSnapshot_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "Connection"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "LegacyReadSnapshot_expiresAt_idx" ON "LegacyReadSnapshot"("expiresAt");
CREATE INDEX "LegacyReadSnapshot_connectionId_idx" ON "LegacyReadSnapshot"("connectionId");
