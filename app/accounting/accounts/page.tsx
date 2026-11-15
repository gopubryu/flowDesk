"use client";
import { useEffect, useState } from "react";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { useAccountingContext, scopedUrl, type GlAccountRow } from "@/components/accounting/client";
import { accountingAccess, accountingMessage } from "@/lib/accounting-ui";
import { clientJson } from "@/lib/client-request";
const empty = { code: "", name: "", class: "asset", normalBalance: "debit", vatType: "none", partnerRequired: false };
export default function AccountsPage() {
  const { context, error: contextError } = useAccountingContext();
  const access = accountingAccess(context);
  const [rows, setRows] = useState<GlAccountRow[]>([]), [form, setForm] = useState(empty), [error, setError] = useState(""), [busy, setBusy] = useState(false), [loading, setLoading] = useState(true);
  const load = async () => { if (!context) return; setLoading(true); try { setRows(await clientJson<GlAccountRow[]>(scopedUrl("/api/gl-accounts", context.workspaceId))); } finally { setLoading(false); } };
  useEffect(() => { if (context) void load().catch(e => setError(accountingMessage(e))); /* workspace-scoped response only */ // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [context]);
  async function save(row?: GlAccountRow) {
    if (!context || !access.write || busy) return;
    setBusy(true); setError("");
    try {
      const data = row ? { code: row.code, name: row.name, class: row.class, normalBalance: row.normalBalance, vatType: row.vatType, partnerRequired: row.partnerRequired, active: !row.active } : { ...form, active: true };
      await clientJson(row ? `/api/gl-accounts/${row.id}` : "/api/gl-accounts", { method: row ? "PATCH" : "POST", body: JSON.stringify({ ...data, workspaceId: context.workspaceId }) });
      if (!row) setForm(empty);
      await load();
    } catch(e) { setError(accountingMessage(e)); } finally { setBusy(false); }
  }
  return <div className="space-y-4"><h1 className="text-2xl font-bold">계정과목</h1>
    {(contextError || error) && <p role="alert" className="text-sm text-destructive">{contextError || error}</p>}
    {!access.write && <p id="account-write-reason" className="text-sm text-muted-foreground">{access.writeReason}</p>}
    <Card><CardContent className="p-4"><form className="flex flex-wrap items-end gap-3" onSubmit={e => { e.preventDefault(); void save(); }}>
      <label className="text-sm">계정코드<Input aria-label="계정코드" required value={form.code} disabled={!access.write || busy} onChange={e => setForm({...form,code:e.target.value})}/></label>
      <label className="text-sm">계정명<Input aria-label="계정명" required value={form.name} disabled={!access.write || busy} onChange={e => setForm({...form,name:e.target.value})}/></label>
      <label className="text-sm">분류<select aria-label="계정 분류" className="block rounded border p-2" value={form.class} disabled={!access.write || busy} onChange={e => setForm({...form,class:e.target.value})}>{[["asset","자산"],["liability","부채"],["equity","자본"],["revenue","수익"],["expense","비용"]].map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></label>
      <label className="text-sm">정상잔액<select aria-label="정상잔액" className="block rounded border p-2" value={form.normalBalance} disabled={!access.write || busy} onChange={e=>setForm({...form,normalBalance:e.target.value})}><option value="debit">차변</option><option value="credit">대변</option></select></label>
      <label className="text-sm">부가세 구분<select aria-label="부가세 구분" className="block rounded border p-2" value={form.vatType} disabled={!access.write || busy} onChange={e=>setForm({...form,vatType:e.target.value})}>{[["none","없음"],["input","매입"],["output","매출"],["import_vat","수입"]].map(([v,l])=><option key={v} value={v}>{l}</option>)}</select></label>
      <label className="text-sm"><input type="checkbox" checked={form.partnerRequired} disabled={!access.write || busy} onChange={e=>setForm({...form,partnerRequired:e.target.checked})}/> 거래처 필수</label>
      <Button type="submit" disabled={!access.write || busy} aria-describedby={!access.write ? "account-write-reason" : undefined}>계정 생성</Button>
    </form></CardContent></Card>
    <Card><CardContent className="overflow-x-auto p-4"><Button type="button" variant="outline" disabled={!context || busy} onClick={()=>{setError(""); void load().catch(e=>setError(accountingMessage(e)));}}>조회</Button>
      {loading && context && <p role="status">계정과목 조회 중…</p>}
      <table className="mt-3 w-full text-left text-sm"><thead className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground"><tr><th>코드</th><th>계정명</th><th>거래처</th><th>상태</th><th>활성 변경</th></tr></thead><tbody>{rows.map(row=><tr key={row.id} className="border-t"><td className="py-3">{row.code}</td><td>{row.name}</td><td>{row.partnerRequired ? "필수" : "선택"}</td><td><Badge variant={row.active ? "default" : "secondary"}>{row.active ? "활성" : "비활성"}</Badge></td><td><Button variant="outline" type="button" disabled={!access.write || busy} aria-describedby={!access.write ? "account-write-reason" : undefined} onClick={()=>void save(row)}>{row.active ? "비활성화" : "활성화"}</Button></td></tr>)}</tbody></table>
      {!loading && rows.length===0 && <p className="py-4 text-muted-foreground">계정과목이 없습니다.</p>}
    </CardContent></Card></div>;
}
