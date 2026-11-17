-- Additive only: existing user accounts deliberately remain unbound (NULL).
ALTER TABLE "GlAccount" ADD COLUMN "semanticKey" TEXT;
CREATE UNIQUE INDEX "GlAccount_workspaceId_semanticKey_key" ON "GlAccount"("workspaceId", "semanticKey");
CREATE TABLE "AccountingOnboarding" (
 "workspaceId" TEXT NOT NULL,
 "schemaVersion" INTEGER NOT NULL,
 "revision" INTEGER NOT NULL,
 "status" TEXT NOT NULL,
 "input" JSONB NOT NULL,
 "settingsSnapshot" JSONB NOT NULL,
 "outcome" TEXT,
 "templateVersion" TEXT,
 "appliedRequestKey" TEXT,
 "appliedPayloadDigest" TEXT,
 "draftEntryId" TEXT,
 "preparedAt" TIMESTAMP(3),
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 "updatedAt" TIMESTAMP(3) NOT NULL,
 CONSTRAINT "AccountingOnboarding_pkey" PRIMARY KEY ("workspaceId"),
 CONSTRAINT "AccountingOnboarding_status_check" CHECK ("status" IN ('collecting','review_required','migration_required','prepared')),
 CONSTRAINT "AccountingOnboarding_revision_check" CHECK ("revision" > 0),
 CONSTRAINT "AccountingOnboarding_result_check" CHECK (
  ("status" <> 'prepared' AND "outcome" IS NULL AND "preparedAt" IS NULL AND "appliedRequestKey" IS NULL AND "appliedPayloadDigest" IS NULL AND "draftEntryId" IS NULL) OR
  ("status" = 'prepared' AND "outcome" IS NOT NULL AND "preparedAt" IS NOT NULL AND "appliedRequestKey" IS NOT NULL AND "appliedPayloadDigest" IS NOT NULL AND (("outcome" = 'zero_no_journal' AND "draftEntryId" IS NULL) OR ("outcome" = 'manual_draft' AND "draftEntryId" IS NOT NULL)))
 )
);
CREATE UNIQUE INDEX "AccountingOnboarding_draftEntryId_key" ON "AccountingOnboarding"("draftEntryId");
CREATE UNIQUE INDEX "AccountingOnboarding_workspaceId_draftEntryId_key" ON "AccountingOnboarding"("workspaceId", "draftEntryId");
ALTER TABLE "AccountingOnboarding" ADD CONSTRAINT "AccountingOnboarding_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "AccountingOnboarding" ADD CONSTRAINT "AccountingOnboarding_workspaceId_draftEntryId_fkey" FOREIGN KEY ("workspaceId", "draftEntryId") REFERENCES "JournalEntry"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
