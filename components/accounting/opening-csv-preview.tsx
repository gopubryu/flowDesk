"use client";
import {useEffect,useRef,useState,type FormEvent} from "react";
import {Button} from "@/components/ui/button";
import {Input} from "@/components/ui/input";
import {Card,CardContent} from "@/components/ui/card";
import {headers,openingFiles,type OpeningResult,type OpeningIssue} from "@/lib/accounting-opening-csv";
import type {DraftView} from "@/lib/accounting-opening-draft";
import Link from "next/link";
import {openingPostConfirmation} from "@/lib/accounting-opening-post-ui";
import {formatLedgerAmount} from "@/lib/accounting-ledger-ui";

export function OpeningCsvPreview({workspaceId,booksStartDate,allowed}:{workspaceId:string;booksStartDate:string;allowed:boolean}){
 const [result,setResult]=useState<OpeningResult|null>(null),[issues,setIssues]=useState<OpeningIssue[]>([]),[error,setError]=useState(""),[busy,setBusy]=useState(false);
 const pending=useRef<AbortController|null>(null),saving=useRef(false),prepared=useRef<{form:FormData;revision:number;digest:string}|null>(null);
 const [draft,setDraft]=useState<DraftView|null>(null),[draftError,setDraftError]=useState(""),[savingUi,setSavingUi]=useState(false),[reload,setReload]=useState(0);
 const draftUrl=`/api/accounting/opening-csv/draft?workspaceId=${encodeURIComponent(workspaceId)}`;
 useEffect(()=>{
  const c=new AbortController();
  if(allowed)void fetch(draftUrl,{cache:"no-store",signal:c.signal}).then(async r=>{if(!r.ok)throw new Error();const d=await r.json() as DraftView;if(!c.signal.aborted)setDraft(d);}).catch(()=>{if(!c.signal.aborted)setDraftError("저장된 초안을 조회하지 못했습니다.");});
  return ()=>c.abort();
 },[allowed,draftUrl,reload]);
 useEffect(()=>()=>pending.current?.abort(),[]);
 function clear(){prepared.current=null;pending.current?.abort();pending.current=null;setResult(null);setIssues([]);setError("");setBusy(false);}
 async function submit(event:FormEvent<HTMLFormElement>){
  event.preventDefault();if(saving.current)return;clear();if(!allowed)return;
  const revision=draft?.revision,form=new FormData(event.currentTarget),controller=new AbortController();pending.current=controller;setBusy(true);
  try{
   const response=await fetch(`/api/accounting/opening-csv/preview?workspaceId=${encodeURIComponent(workspaceId)}`,{method:"POST",body:form,cache:"no-store",signal:controller.signal});
   if(pending.current!==controller)return;
   if(response.status===401){const next=window.location.pathname;window.location.assign(`/sign-in?${new URLSearchParams({reason:"session-expired",next})}`);return;}
   const data=await response.json();if(pending.current!==controller)return;
   if(!response.ok){setIssues(Array.isArray(data.errors)?data.errors:[]);setError(`[${response.status}] ${data.error??"CSV 검증에 실패했습니다."}`);return;}
   if(data.applicable&&typeof data.previewDigest==="string"&&revision!==undefined)prepared.current={form,revision,digest:data.previewDigest};
   setResult(data);setIssues(data.errors);
  }catch{if(pending.current===controller)setError("CSV 검증 결과를 받지 못했습니다. 다시 시도하세요.");}
  finally{if(pending.current===controller){pending.current=null;setBusy(false);}}
 }
 async function save(){
  const snapshot=prepared.current;if(!allowed||!snapshot||saving.current||draft?.openingJournalId)return;
  saving.current=true;setSavingUi(true);setDraftError("");clear();
  try{
   const form=snapshot.form;form.set("previewDigest",snapshot.digest);form.set("expectedRevision",String(snapshot.revision));
   const response=await fetch(draftUrl,{method:"POST",body:form,cache:"no-store"});const data=await response.json();
   if(!response.ok){setDraftError(data.error??"초안을 저장하지 못했습니다.");setDraft(null);setReload(x=>x+1);return;}
   setDraft(data);
  }catch{setDraftError("저장 결과를 확인하지 못했습니다. 저장된 초안을 다시 조회합니다.");setDraft(null);setReload(x=>x+1);}
  finally{saving.current=false;setSavingUi(false);}
 }
 const confirmation=openingPostConfirmation(workspaceId,draft);
 async function post(){
  if(!allowed||!confirmation||saving.current||!window.confirm("잠정 기초전표를 게시하고 즉시 장부에 반영할까요? 실제 기초잔액이 확정되는 것은 아닙니다."))return;
  saving.current=true;setSavingUi(true);setDraftError("");clear();
  try{
   const r=await fetch("/api/accounting/opening-csv/post",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(confirmation),cache:"no-store"});const data=await r.json();
   if(!r.ok){setDraftError(data.error??"잠정 게시에 실패했습니다.");setReload(x=>x+1);return;}
   const id=data.journal?.id;if(typeof id!=="string")throw new Error();setDraft(d=>d?{...d,openingJournalId:id}:d);setReload(x=>x+1);
  }catch{setDraftError("게시 결과를 확인하지 못했습니다. 저장된 초안을 다시 조회합니다.");setReload(x=>x+1);}
  finally{saving.current=false;setSavingUi(false);}
 }
 async function lock(event:FormEvent<HTMLFormElement>){
  event.preventDefault();
  if(!allowed||!draft?.canClose||draft.openingStatus!=="tentative"||!draft.openingSetId||!draft.openingJournalId||!draft.payloadDigest||saving.current)return;
  const form=new FormData(event.currentTarget),reason=String(form.get("reason")??"").trim(),evidenceRef=String(form.get("evidenceRef")??"").trim();
  if(!reason||!evidenceRef||!form.has("reconciled")||!form.has("noUnresolvedDifferences"))return;
  if(!window.confirm("대조를 확인한 현재 기초잔액을 잠글까요? 전표와 장부 금액은 그대로이며 잠금 해제는 지원하지 않습니다."))return;
  saving.current=true;setSavingUi(true);setDraftError("");
  try{
   const r=await fetch("/api/accounting/opening-csv/lock",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({workspaceId,openingSetId:draft.openingSetId,expectedJournalEntryId:draft.openingJournalId,payloadDigest:draft.payloadDigest,reason,evidenceRef,reconciled:true,noUnresolvedDifferences:true}),cache:"no-store"});
   const data=await r.json();
   if(!r.ok){setDraftError(`[${r.status}] ${data.error??"기초잔액을 잠그지 못했습니다."}`);return;}
   if(data.status!=="locked"||data.openingSetId!==draft.openingSetId)throw new Error();
   setDraft({...draft,openingStatus:"locked"});
  }catch{setDraftError("잠금 결과를 확인하지 못했습니다. 저장된 초안을 다시 조회합니다.");}
  finally{saving.current=false;setSavingUi(false);setReload(x=>x+1);}
 }
 function refreshDraft(){clear();setDraft(null);setDraftError("");setReload(x=>x+1);}
 const p=result?.preview;
 return <Card id="opening-csv"><CardContent className="space-y-3 p-4">
  <h2 className="font-semibold">이관 CSV 검증</h2>
  <p>원본 기준일은 장부 개시 직전일이어야 합니다. 후보 게시일: {result?.entryDate??booksStartDate}. 원본 파일은 보관하지 않습니다. 초안 저장만으로는 장부에 반영되지 않습니다. 별도 잠정 게시 후 장부에 반영되며, 기초 확정이나 세무 인증은 아닙니다. 기존 수동 초안과 중복될 수 있습니다.</p>
  {!allowed&&<p id="opening-csv-denied">조회 전용입니다. CSV 검증은 활성 ADMIN 또는 OPERATOR가 할 수 있습니다.</p>}
  <form onSubmit={submit} onChange={clear} className="space-y-3">
   <fieldset disabled={!allowed||savingUi||!!draft?.openingJournalId} aria-describedby={!allowed?"opening-csv-denied":undefined} className="space-y-3">
    <label className="block">자료 기준일<Input name="asOfDate" type="date" required /></label>
    {openingFiles.map(key=><label className="block" key={key}>{key}.csv<Input name={key} type="file" accept=".csv,text/csv" required/><small className="break-all">{headers[key].join(",")}</small></label>)}
    <p className="text-sm">UTF-8 / 파일별 1 MiB·5,000행 제한. 사업자번호·계좌번호 등 민감정보를 넣지 마세요.</p>
    <Button type="submit" disabled={busy||!allowed}>{busy?"검증 중…":"CSV 검증"}</Button>
   </fieldset>
  </form>
  {error&&<p role="alert">{error}</p>}
  {allowed&&<section aria-label="저장된 기초잔액 초안" className="space-y-2">
   <h3 className="font-semibold">저장된 기초잔액 초안</h3>
   <Button type="button" disabled={savingUi} onClick={refreshDraft}>저장된 초안 다시 조회</Button>
   {draftError&&<p>{draftError}</p>}
   {draft?.preview?<div data-testid="opening-csv-saved-draft">
    <p>잠정 초안 · 개정 {draft.revision} · 기준일 {draft.asOfDate} · 후보 게시일 {draft.entryDate}</p>
    {draft.openingJournalId?<p><Link className="text-primary underline" href={`/accounting/journals/${draft.openingJournalId}`}>{draft.openingStatus==="locked"?"기초잔액 잠금 전표 보기":"잠정 기초·미확정 전표 보기"}</Link> · 장부 반영됨 · 초안 교체 불가</p>:draft.canPost&&<Button type="button" disabled={!confirmation||savingUi} onClick={()=>void post()}>잠정 기초전표 게시</Button>}
    {draft.openingStatus==="locked"&&<p role="status">기초잔액 잠금 · 장부 금액은 그대로이며 전체 기초 검증이나 세무 인증은 아닙니다.</p>}
    {draft.openingStatus==="tentative"&&<form onSubmit={lock} aria-label="기초잔액 잠금" className="space-y-2">
     <p>외부 자료는 시스템이 검증하지 않습니다. 원본·계좌번호 등 민감정보 대신 문서명, 기준일, 버전만 적으세요.</p>
     {!draft.canClose&&<p>잠금에는 명시적인 마감 권한이 필요합니다.</p>}
     <fieldset disabled={!draft.canClose||savingUi} className="space-y-2">
      <label className="block">잠금 사유<Input name="reason" required maxLength={240}/></label>
      <label className="block">대조 자료 참조<Input name="evidenceRef" required maxLength={240}/></label>
      <label className="block"><input type="checkbox" name="reconciled" required/> 결산 자료와 대조를 완료했습니다</label>
      <label className="block"><input type="checkbox" name="noUnresolvedDifferences" required/> 미해결 차이가 없습니다</label>
      <Button type="submit">기초잔액 잠금</Button>
     </fieldset>
    </form>}
    {!draft.openingJournalId&&draft.stale&&<p>현재 상태와 불일치 — 확정 전표, 마감 또는 설정·매핑을 확인하세요.</p>}
    <p>저장 차변 / 대변: {formatLedgerAmount(draft.preview.candidateTotals.debit)} / {formatLedgerAmount(draft.preview.candidateTotals.credit)}</p>
    <table><thead><tr><th>계정</th><th>거래처</th><th>차변</th><th>대변</th></tr></thead><tbody>{draft.preview.openingLines.map((l,i)=><tr key={i}><td>{l.accountCode??"-"} {l.accountName}</td><td>{l.vendorCode??"-"} {l.vendorName}</td><td>{formatLedgerAmount(l.debit)}</td><td>{formatLedgerAmount(l.credit)}</td></tr>)}</tbody></table>
   </div>:<p>{draft?"저장 차변 / 대변: - / -":draftError?"저장 차변 / 대변: 확인 불가":"저장된 초안 조회 중…"}</p>}
  </section>}
  <p role="status">{p?"검증 통과(미저장)":result||issues.length?"검증 불가":"미검증"}</p>
  {result?.gapDays!=null&&result.gapDays>1&&<p>자료 기준일과 개시일 차이: {result.gapDays}일</p>}
  <p data-testid="opening-csv-totals">후보 차변 / 대변: {formatLedgerAmount(p?.candidateTotals.debit)} / {formatLedgerAmount(p?.candidateTotals.credit)}</p>
  {issues.length>200&&<p>진단 {issues.length}건 중 처음 200건을 표시합니다.</p>}
  {issues.length>0&&<div className="overflow-x-auto"><table className="w-full text-sm"><thead><tr><th>파일</th><th>레코드</th><th>진단</th></tr></thead><tbody>{issues.slice(0,200).map((x,i)=><tr key={i}><td>{x.file==="request"?"요청":`${x.file}.csv`}</td><td>{x.row??"-"}</td><td>{x.message}</td></tr>)}</tbody></table></div>}
  {p&&<div data-testid="opening-csv-preview" className="space-y-3 overflow-x-auto">
   {allowed&&!draft?.openingJournalId&&prepared.current&&<Button type="button" disabled={savingUi} onClick={save}>잠정 초안 저장</Button>}
   <p>GL 요약 차변 / 대변: {formatLedgerAmount(p.glTotals.debit)} / {formatLedgerAmount(p.glTotals.credit)}</p>
   <table className="w-full text-sm"><caption>후보 전표 (미저장)</caption><thead><tr><th>계정</th><th>거래처</th><th>차변</th><th>대변</th></tr></thead><tbody>{p.openingLines.map((l,i)=><tr key={i}><td>{l.accountCode} · {l.accountName}</td><td>{l.vendorCode?`${l.vendorCode} · ${l.vendorName}`:"-"}</td><td>{formatLedgerAmount(l.debit)}</td><td>{formatLedgerAmount(l.credit)}</td></tr>)}</tbody></table>
   {p.reconciliation.length>0&&<table className="w-full text-sm"><caption>거래처 대사: 차변 / 대변 / 순액</caption><thead><tr><th>계정</th><th>GL 요약</th><th>거래처 합계</th></tr></thead><tbody>{p.reconciliation.map(r=><tr key={r.accountId}><td>{r.accountCode}</td><td>{[r.glDebit,r.glCredit,r.glNet].map(formatLedgerAmount).join(" / ")}</td><td>{[r.detailDebit,r.detailCredit,r.detailNet].map(formatLedgerAmount).join(" / ")}</td></tr>)}</tbody></table>}
  </div>}
 </CardContent></Card>;
}
