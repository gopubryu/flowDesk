"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { CodeNameField } from "./code-name-field";
import { useAccountingContext, scopedUrl, type GlAccountRow, type JournalRow } from "./client";
import { accountingAccess, accountingMessage, journalPreview } from "@/lib/accounting-ui";
import { clientJson } from "@/lib/client-request";
type Line = { accountId: string; vendorId: string | null; debit: string; credit: string };
const blank = (): Line => ({ accountId: "", vendorId: null, debit: "0", credit: "0" });
export function JournalEditor({ id }: { id?: string }) {
  const router=useRouter(), {context,error:contextError}=useAccountingContext(), access=accountingAccess(context);
  const [entry,setEntry]=useState<JournalRow|null>(null), [accounts,setAccounts]=useState<GlAccountRow[]>([]), [lines,setLines]=useState<Line[]>([blank(),blank()]);
  const [date,setDate]=useState(""), [memo,setMemo]=useState(""), [error,setError]=useState(""), [notice,setNotice]=useState(""), [loading,setLoading]=useState(true), [busy,setBusy]=useState(false);
  const [reverseDate,setReverseDate]=useState(""), [reverseMemo,setReverseMemo]=useState("");
  const dirty=!!entry&&(entry.entryDate!==date||(entry.memo??"")!==memo||JSON.stringify(entry.lines.map(l=>({accountId:l.accountId,vendorId:l.vendorId,debit:l.debit,credit:l.credit})))!==JSON.stringify(lines));
  const posted = entry?.status === "posted";
  const entryReady = !id || entry?.id === id;
  const editable = access.write && entryReady && !posted && !loading && !busy;
  const preview=journalPreview(lines);
  const valid=preview.valid && lines.every(l=>{const account=accounts.find(a=>a.id===l.accountId&&a.active);return !!account&&(!account.partnerRequired||!!l.vendorId);})&&!!date;
  function adopt(row:JournalRow) {setEntry(row);setDate(row.entryDate);setMemo(row.memo??"");setLines(row.lines.map(l=>({accountId:l.accountId,vendorId:l.vendorId,debit:l.debit,credit:l.credit})));}
  useEffect(()=>{
    if(!context)return;
    let cancelled=false;setLoading(true);setError("");
    void Promise.all([clientJson<GlAccountRow[]>(scopedUrl("/api/gl-accounts",context.workspaceId)),id?clientJson<JournalRow>(scopedUrl(`/api/journal-entries/${id}`,context.workspaceId)):Promise.resolve(null)]).then(([list,row])=>{
      if(cancelled)return;setAccounts(list);if(row)adopt(row);else setDate(context.booksStartDate);
    }).catch(e=>{if(!cancelled)setError(accountingMessage(e));}).finally(()=>{if(!cancelled)setLoading(false);});
    return()=>{cancelled=true;};
  },[context,id]);
  function change(index:number, patch:Partial<Line>){if(!editable)return;setLines(rows=>rows.map((row,i)=>i===index?{...row,...patch}:row));}
  async function save(){
    if(!context||!editable||!valid)return;setBusy(true);setError("");setNotice("");
    try{const row=await clientJson<JournalRow>(id?`/api/journal-entries/${id}`:"/api/journal-entries",{method:id?"PATCH":"POST",body:JSON.stringify({workspaceId:context.workspaceId,entryDate:date,memo:memo||null,lines})});adopt(row);setNotice("초안이 저장되었습니다.");if(!id)router.replace(`/accounting/journals/${row.id}`);}
    catch(e){setError(accountingMessage(e));}finally{setBusy(false);}
  }
  const openingEntry=entry?.source==="opening";
  const openingLocked=openingEntry&&entry?.openingLocked===true;
  async function transition(action: "post" | "reverse") {
    if(!context||!entry||!entryReady||!access.post||busy||loading||dirty||openingEntry)return;
    if(!window.confirm(action==="post"?"저장된 전표를 확정할까요? 이후 편집할 수 없습니다.":"원전표를 유지하고 반대 금액의 역분개 전표를 생성할까요?"))return;
    setBusy(true);setError("");setNotice("");
    try {
      const row=await clientJson<JournalRow>(`/api/journal-entries/${entry.id}/${action}`,{method:"POST",body:JSON.stringify({workspaceId:context.workspaceId,...(action==="reverse"?{entryDate:reverseDate,memo:reverseMemo||null}:{})})});
      if(action==="reverse") {setEntry({...entry,reversedBy:row.id});setNotice("역분개 전표가 생성되었습니다. 아래 역분개 결과 링크에서 확인하세요.");}
      else {adopt(row);setNotice("전표가 확정되었습니다.");}
    }catch(e){setError(accountingMessage(e));}finally{setBusy(false);}
  }
  return <div className="space-y-4"><div className="flex items-center gap-4"><h1 className="text-2xl font-bold">{id?"전표 상세":"새 수동전표"}</h1><Badge variant={posted?"default":"secondary"}>{openingLocked?"기초잔액 잠금":openingEntry?"잠정 기초·미확정":posted?"확정":"초안"}</Badge><Link className="text-primary underline" href="/accounting/journals">목록</Link></div>
    {(error||contextError)&&<p role="alert" className="text-destructive">{error||contextError}</p>}{notice&&<p role="status">{notice}</p>}{loading&&<p role="status">전표 조회 중…</p>}
    <p className="text-sm text-muted-foreground">회계 개시일: {context?.booksStartDate??"-"}. 미래 날짜는 초안 저장만 가능합니다. {openingLocked?"기초잔액이 잠겼습니다. 편집·범용 역분개가 불가하며 전체 기초 검증이나 세무 인증은 아닙니다.":openingEntry?"잠정 기초전표는 장부에 반영되며 편집·범용 역분개가 불가합니다.":posted?"확정 전표는 편집할 수 없습니다. 정정은 역분개를 사용하세요.":"각 행은 차변·대변 중 한쪽에만 원 단위 정수를 입력하세요."}</p>
    {!access.write&&<p id="journal-write-reason" className="text-sm text-muted-foreground">{access.writeReason}</p>}
    <Card><CardContent className="space-y-4 p-4"><div className="flex flex-wrap gap-4"><label>전표일<Input aria-label="전표일" type="date" value={date} disabled={!editable} onChange={e=>setDate(e.target.value)}/></label><label className="grow">적요<Input aria-label="적요" value={memo} disabled={!editable} onChange={e=>setMemo(e.target.value)}/></label></div>
    <div className="overflow-x-auto"><table className="w-full text-left text-sm"><thead className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground"><tr><th>계정과목</th><th>거래처</th><th>차변(원)</th><th>대변(원)</th><th>행 삭제</th></tr></thead><tbody>{lines.map((line,index)=>{
      const account=accounts.find(a=>a.id===line.accountId);
      return <tr key={index} className="border-t" data-testid={`journal-line-${index}`}><td className="py-3 pr-2"><CodeNameField label={`계정 ${index+1}`} rows={editable?accounts.filter(a=>a.active):accounts} value={line.accountId} disabled={!editable} onSelect={accountId=>change(index,{accountId})}/></td><td className="pr-2"><CodeNameField label={`거래처 ${index+1}`} rows={context?.vendors??[]} value={line.vendorId??""} disabled={!editable} onSelect={vendorId=>change(index,{vendorId:vendorId||null})}/>{account?.partnerRequired&&<span className="text-xs text-destructive">거래처 필수</span>}</td><td><Input aria-label={`차변 ${index+1}`} inputMode="numeric" value={line.debit} disabled={!editable} onChange={e=>change(index,{debit:e.target.value,credit:e.target.value!=="0"&&e.target.value!==""?"0":line.credit})}/></td><td><Input aria-label={`대변 ${index+1}`} inputMode="numeric" value={line.credit} disabled={!editable} onChange={e=>change(index,{credit:e.target.value,debit:e.target.value!=="0"&&e.target.value!==""?"0":line.debit})}/></td><td><Button variant="ghost" disabled={!editable||lines.length<=2} aria-label={`${index+1}행 삭제`} onClick={()=>setLines(rows=>rows.filter((_,i)=>i!==index))}>삭제</Button></td></tr>;
    })}</tbody></table></div>
    <Button variant="outline" disabled={!editable||lines.length>=500} onClick={()=>setLines(rows=>[...rows,blank()])}>행 추가</Button>
    <p role="status" aria-live="polite">차변 합계: {preview.debit}원 / 대변 합계: {preview.credit}원 · {preview.valid?"균형 일치":"2행 이상·차대 균형·양수 금액을 확인하세요."}</p>
    <Button disabled={!editable||!valid} aria-describedby={!access.write?"journal-write-reason":undefined} onClick={()=>void save()}>초안 저장</Button>
    </CardContent></Card>
    {!openingEntry&&<Card><CardContent className="space-y-3 p-4"><h2 className="font-semibold">확정·역분개</h2>
      {!access.post&&<p id="journal-post-reason" className="text-sm text-muted-foreground">{access.postReason}</p>}
      {!entry&&<p className="text-sm">먼저 초안을 저장하세요.</p>}{dirty&&<p className="text-sm">수정 내용을 초안 저장한 뒤 확정하세요.</p>}
      <Button disabled={!access.post||!entryReady||!entry||posted||dirty||busy||loading} aria-describedby={!access.post?"journal-post-reason":undefined} onClick={()=>void transition("post")}>전표 확정</Button>
      <div className="flex flex-wrap items-end gap-3"><label>역분개일<Input aria-label="역분개일" type="date" value={reverseDate} disabled={!access.post||!entryReady||!posted||busy||!!entry?.reversedBy} onChange={e=>setReverseDate(e.target.value)}/></label><label>역분개 사유<Input aria-label="역분개 사유" value={reverseMemo} disabled={!access.post||!entryReady||!posted||busy||!!entry?.reversedBy} onChange={e=>setReverseMemo(e.target.value)}/></label><Button variant="outline" disabled={!access.post||!entryReady||!posted||busy||loading||!!entry?.reversedBy||!reverseDate} aria-describedby={!access.post?"journal-post-reason":undefined} onClick={()=>void transition("reverse")}>역분개 실행</Button></div>
      {entry?.reversesEntryId&&<p><Link className="text-primary underline" href={`/accounting/journals/${entry.reversesEntryId}`}>원전표 보기</Link></p>}
      {entry?.reversedBy&&<p><Link className="text-primary underline" href={`/accounting/journals/${entry.reversedBy}`}>역분개 결과 보기</Link> · 원전표는 확정 상태로 보존됩니다.</p>}
    </CardContent></Card>}
  </div>;
}
