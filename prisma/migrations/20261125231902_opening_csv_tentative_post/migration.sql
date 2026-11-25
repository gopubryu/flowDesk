CREATE TABLE "OpeningBalanceSet" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "asOfDate" DATE NOT NULL,
    "status" TEXT NOT NULL,
    "journalEntryId" TEXT NOT NULL,
    "postedBy" TEXT NOT NULL,
    CONSTRAINT "OpeningBalanceSet_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "OpeningBalanceSet_status_check" CHECK ("status" IN ('tentative', 'locked', 'superseded'))
);
CREATE UNIQUE INDEX "OpeningBalanceSet_workspaceId_id_key" ON "OpeningBalanceSet"("workspaceId", "id");
CREATE UNIQUE INDEX "OpeningBalanceSet_workspaceId_journalEntryId_key" ON "OpeningBalanceSet"("workspaceId", "journalEntryId");
CREATE UNIQUE INDEX "OpeningBalanceSet_active_workspace_key" ON "OpeningBalanceSet"("workspaceId") WHERE "status" IN ('tentative', 'locked');
ALTER TABLE "OpeningBalanceSet" ADD CONSTRAINT "OpeningBalanceSet_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "OpeningBalanceSet" ADD CONSTRAINT "OpeningBalanceSet_workspaceId_journalEntryId_fkey" FOREIGN KEY ("workspaceId", "journalEntryId") REFERENCES "JournalEntry"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "OpeningCsvDraft" ADD COLUMN "openingSetId" TEXT;
CREATE UNIQUE INDEX "OpeningCsvDraft_workspaceId_openingSetId_key" ON "OpeningCsvDraft"("workspaceId", "openingSetId");
ALTER TABLE "OpeningCsvDraft" ADD CONSTRAINT "OpeningCsvDraft_workspaceId_openingSetId_fkey" FOREIGN KEY ("workspaceId", "openingSetId") REFERENCES "OpeningBalanceSet"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
