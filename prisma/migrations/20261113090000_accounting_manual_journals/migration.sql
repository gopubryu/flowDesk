-- CreateEnum
CREATE TYPE "JournalStatus" AS ENUM ('draft', 'posted');

-- AlterTable
ALTER TABLE "Workspace" ADD COLUMN     "booksStartDate" DATE NOT NULL DEFAULT '2027-01-01 00:00:00 +00:00',
ADD COLUMN     "fiscalYearStartDay" INTEGER NOT NULL DEFAULT 1,
ADD COLUMN     "fiscalYearStartMonth" INTEGER NOT NULL DEFAULT 1;

-- CreateTable
CREATE TABLE "GlAccount" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "class" TEXT NOT NULL,
    "normalBalance" TEXT NOT NULL,
    "vatType" TEXT NOT NULL DEFAULT 'none',
    "partnerRequired" BOOLEAN NOT NULL DEFAULT false,
    "systemSeed" BOOLEAN NOT NULL DEFAULT false,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "GlAccount_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AccountingGrant" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "canPost" BOOLEAN NOT NULL DEFAULT false,
    "canClose" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AccountingGrant_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "JournalEntry" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "entryDate" DATE NOT NULL,
    "processedAt" TIMESTAMP(3),
    "source" TEXT NOT NULL DEFAULT 'manual',
    "status" "JournalStatus" NOT NULL DEFAULT 'draft',
    "reversesEntryId" TEXT,
    "memo" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "JournalEntry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "JournalLine" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "entryId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "vendorId" TEXT,
    "debit" DECIMAL(18,0) NOT NULL,
    "credit" DECIMAL(18,0) NOT NULL,
    "position" INTEGER NOT NULL,

    CONSTRAINT "JournalLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AccountingPeriod" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "yearMonth" TEXT NOT NULL,
    "closedAt" TIMESTAMP(3),
    "closedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AccountingPeriod_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "GlAccount_workspaceId_code_key" ON "GlAccount"("workspaceId", "code");

-- CreateIndex
CREATE UNIQUE INDEX "GlAccount_workspaceId_id_key" ON "GlAccount"("workspaceId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "AccountingGrant_workspaceId_userId_key" ON "AccountingGrant"("workspaceId", "userId");

-- CreateIndex
CREATE UNIQUE INDEX "JournalEntry_reversesEntryId_key" ON "JournalEntry"("reversesEntryId");

-- CreateIndex
CREATE INDEX "JournalEntry_workspaceId_entryDate_idx" ON "JournalEntry"("workspaceId", "entryDate");

-- CreateIndex
CREATE INDEX "JournalEntry_workspaceId_status_idx" ON "JournalEntry"("workspaceId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "JournalEntry_workspaceId_id_key" ON "JournalEntry"("workspaceId", "id");

-- CreateIndex
CREATE INDEX "JournalLine_workspaceId_entryId_idx" ON "JournalLine"("workspaceId", "entryId");

-- CreateIndex
CREATE INDEX "JournalLine_workspaceId_accountId_idx" ON "JournalLine"("workspaceId", "accountId");

-- CreateIndex
CREATE INDEX "JournalLine_workspaceId_vendorId_idx" ON "JournalLine"("workspaceId", "vendorId");

-- CreateIndex
CREATE UNIQUE INDEX "JournalLine_entryId_position_key" ON "JournalLine"("entryId", "position");

-- CreateIndex
CREATE UNIQUE INDEX "AccountingPeriod_workspaceId_yearMonth_key" ON "AccountingPeriod"("workspaceId", "yearMonth");

-- CreateIndex
CREATE UNIQUE INDEX "Vendor_workspaceId_id_key" ON "Vendor"("workspaceId", "id");

-- AddForeignKey
ALTER TABLE "GlAccount" ADD CONSTRAINT "GlAccount_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AccountingGrant" ADD CONSTRAINT "AccountingGrant_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AccountingGrant" ADD CONSTRAINT "AccountingGrant_workspaceId_userId_fkey" FOREIGN KEY ("workspaceId", "userId") REFERENCES "WorkspaceMember"("workspaceId", "userId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "JournalEntry" ADD CONSTRAINT "JournalEntry_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "JournalEntry" ADD CONSTRAINT "JournalEntry_workspaceId_reversesEntryId_fkey" FOREIGN KEY ("workspaceId", "reversesEntryId") REFERENCES "JournalEntry"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "JournalLine" ADD CONSTRAINT "JournalLine_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "JournalLine" ADD CONSTRAINT "JournalLine_workspaceId_entryId_fkey" FOREIGN KEY ("workspaceId", "entryId") REFERENCES "JournalEntry"("workspaceId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "JournalLine" ADD CONSTRAINT "JournalLine_workspaceId_accountId_fkey" FOREIGN KEY ("workspaceId", "accountId") REFERENCES "GlAccount"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "JournalLine" ADD CONSTRAINT "JournalLine_workspaceId_vendorId_fkey" FOREIGN KEY ("workspaceId", "vendorId") REFERENCES "Vendor"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AccountingPeriod" ADD CONSTRAINT "AccountingPeriod_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
