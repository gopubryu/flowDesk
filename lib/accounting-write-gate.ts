import type { Prisma } from "@prisma/client";

// A real tuple write, not just a lock: a waiting Serializable transaction
// must retry on a newer tuple instead of continuing with its old snapshot.
export async function serializeAccountingWrite(tx: Prisma.TransactionClient, workspaceId: string) {
 await tx.$executeRaw`UPDATE "Workspace" SET "booksStartDate"="booksStartDate" WHERE "id"=${workspaceId}`;
}
