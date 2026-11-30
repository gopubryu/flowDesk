"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { useAccountingContext, scopedUrl, type JournalRow } from "@/components/accounting/client";
import { accountingAccess, accountingMessage } from "@/lib/accounting-ui";
import { clientJson } from "@/lib/client-request";
export default function JournalsPage() {
  const {context,error:contextError}=useAccountingContext(), access=accountingAccess(context), router=useRouter();
  const [rows,setRows]=useState<JournalRow[]>([]), [error,setError]=useState(""), [loading,setLoading]=useState(false), [from,setFrom]=useState(""), [to,setTo]=useState(""), [query,setQuery]=useState("");
  async function load() { if(!context)return; setLoading(true); setError(""); try{setRows(await clientJson<JournalRow[]>(scopedUrl("/api/journal-entries",context.workspaceId)));}catch(e){setError(accountingMessage(e));}finally{setLoading(false);} }
  useEffect(()=>{if(context)void load(); // eslint-disable-next-line react-hooks/exhaustive-deps
  },[context]);
  const filtered=rows.filter(r=>(!from||r.entryDate>=from)&&(!to||r.entryDate<=to)&&(!query||(r.memo??"").includes(query)));
  return <div className="space-y-4"><h1 className="text-2xl font-bold">수동전표</h1>{(error||contextError)&&<p role="alert" className="text-destructive">{error||contextError}</p>}
    <Button disabled={!access.write} aria-describedby="new-reason" onClick={()=>router.push("/accounting/journals/new")}>새 수동전표</Button>{!access.write&&<p id="new-reason" className="text-sm text-muted-foreground">{access.writeReason}</p>}
    <Card><CardContent className="space-y-4 p-4"><div className="flex flex-wrap items-end gap-3"><label>시작일<Input type="date" aria-label="시작일" value={from} onChange={e=>setFrom(e.target.value)}/></label><label>종료일<Input type="date" aria-label="종료일" value={to} onChange={e=>setTo(e.target.value)}/></label><label>적요 검색<Input aria-label="적요 검색" value={query} onChange={e=>setQuery(e.target.value)}/></label><Button variant="outline" disabled={!context||loading} onClick={()=>void load()}>조회</Button></div>
    {loading&&<p role="status">전표 조회 중…</p>}<div className="overflow-x-auto"><table className="w-full text-left text-sm"><thead className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground"><tr><th>전표일</th><th>적요 / 상세</th><th>상태</th></tr></thead><tbody>{filtered.map(row=><tr key={row.id} className="border-t"><td className="py-3">{row.entryDate}</td><td><Link className="text-primary underline" href={`/accounting/journals/${row.id}`}>{row.memo||"전표 상세"}</Link></td><td><Badge variant={row.status==="posted"?"default":"secondary"}>{row.openingLocked?"기초잔액 잠금":row.source==="opening"?"잠정 기초·미확정":row.status==="posted"?"확정":"초안"}</Badge>{row.reversesEntryId&&" · 역분개"}{row.reversedBy&&" · 역분개 완료"}</td></tr>)}</tbody></table></div>{!loading&&filtered.length===0&&<p>조회된 전표가 없습니다.</p>}</CardContent></Card></div>;
}
