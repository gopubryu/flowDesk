"use client";
import { useCallback, useEffect, useState } from "react";
import { activeWorkspaceId } from "@/lib/master-data-client";
import { clientJson } from "@/lib/client-request";
import { accountingMessage, type AccountingContext } from "@/lib/accounting-ui";
export type GlAccountRow = { id: string; code: string; name: string; class: string; normalBalance: string; vatType: string; active: boolean; partnerRequired: boolean };
export type VendorRow = { id: string; code: string; name: string };
export type JournalRow = { id: string; entryDate: string; status: "draft" | "posted"; source: string; openingLocked?:boolean; memo: string | null; reversesEntryId: string | null; reversedBy: string | null; lines: { accountId: string; vendorId: string | null; debit: string; credit: string; account: GlAccountRow; vendor: VendorRow | null }[] };
export function useAccountingContext() {
  const [context, setContext] = useState<AccountingContext | null>(null);
  const [error, setError] = useState("");
  const reload = useCallback(async () => {
    setContext(null); setError("");
    try { const workspaceId = await activeWorkspaceId(); setContext(await clientJson<AccountingContext>(`/api/accounting/context?workspaceId=${encodeURIComponent(workspaceId)}`)); }
    catch (e) { setError(accountingMessage(e)); }
  }, []);
  useEffect(() => { void reload(); }, [reload]);
  return { context, error, reload };
}
export function scopedUrl(path: string, workspaceId: string) { return `${path}?workspaceId=${encodeURIComponent(workspaceId)}`; }
