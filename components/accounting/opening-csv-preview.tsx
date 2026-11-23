"use client";
import {useEffect,useRef,useState,type FormEvent} from "react";
import {Button} from "@/components/ui/button";
import {Input} from "@/components/ui/input";
import {Card,CardContent} from "@/components/ui/card";
import {headers,openingFiles,type OpeningResult,type OpeningIssue} from "@/lib/accounting-opening-csv";
import {formatLedgerAmount} from "@/lib/accounting-ledger-ui";

export function OpeningCsvPreview({workspaceId,booksStartDate,allowed}:{workspaceId:string;booksStartDate:string;allowed:boolean}){
 const [result,setResult]=useState<OpeningResult|null>(null),[issues,setIssues]=useState<OpeningIssue[]>([]),[error,setError]=useState(""),[busy,setBusy]=useState(false);
 const pending=useRef<AbortController|null>(null);
 useEffect(()=>()=>pending.current?.abort(),[]);
 function clear(){pending.current?.abort();pending.current=null;setResult(null);setIssues([]);setError("");setBusy(false);}
 async function submit(event:FormEvent<HTMLFormElement>){
  event.preventDefault();clear();if(!allowed)return;
  const form=new FormData(event.currentTarget),controller=new AbortController();pending.current=controller;setBusy(true);
  try{
   const response=await fetch(`/api/accounting/opening-csv/preview?workspaceId=${encodeURIComponent(workspaceId)}`,{method:"POST",body:form,cache:"no-store",signal:controller.signal});
   if(pending.current!==controller)return;
   if(response.status===401){const next=window.location.pathname;window.location.assign(`/sign-in?${new URLSearchParams({reason:"session-expired",next})}`);return;}
   const data=await response.json();if(pending.current!==controller)return;
   if(!response.ok){setIssues(Array.isArray(data.errors)?data.errors:[]);setError(`[${response.status}] ${data.error??"CSV 검증에 실패했습니다."}`);return;}
   setResult(data);setIssues(data.errors);
  }catch{if(pending.current===controller)setError("CSV 검증 결과를 받지 못했습니다. 다시 시도하세요.");}
  finally{if(pending.current===controller){pending.current=null;setBusy(false);}}
 }
 const p=result?.preview;
 return <Card id="opening-csv"><CardContent className="space-y-3 p-4">
  <h2 className="font-semibold">이관 CSV 검증</h2>
  <p>원본 기준일은 장부 개시 직전일이어야 합니다. 후보 게시일: {result?.entryDate??booksStartDate}. 파일·결과·전표는 저장하지 않으며 확정 또는 세무 인증을 제공하지 않습니다.</p>
  {!allowed&&<p id="opening-csv-denied">조회 전용입니다. CSV 검증은 활성 ADMIN 또는 OPERATOR가 할 수 있습니다.</p>}
  <form onSubmit={submit} onChange={clear} className="space-y-3">
   <fieldset disabled={!allowed} aria-describedby={!allowed?"opening-csv-denied":undefined} className="space-y-3">
    <label className="block">자료 기준일<Input name="asOfDate" type="date" required /></label>
    {openingFiles.map(key=><label className="block" key={key}>{key}.csv<Input name={key} type="file" accept=".csv,text/csv" required/><small className="break-all">{headers[key].join(",")}</small></label>)}
    <p className="text-sm">UTF-8 / 파일별 1 MiB·5,000행 제한. 사업자번호·계좌번호 등 민감정보를 넣지 마세요.</p>
    <Button type="submit" disabled={busy||!allowed}>{busy?"검증 중…":"CSV 검증"}</Button>
   </fieldset>
  </form>
  {error&&<p role="alert">{error}</p>}
  <p role="status">{p?"검증 통과(미저장)":result||issues.length?"검증 불가":"미검증"}</p>
  {result?.gapDays!=null&&result.gapDays>1&&<p>자료 기준일과 개시일 차이: {result.gapDays}일</p>}
  <p data-testid="opening-csv-totals">후보 차변 / 대변: {formatLedgerAmount(p?.candidateTotals.debit)} / {formatLedgerAmount(p?.candidateTotals.credit)}</p>
  {issues.length>200&&<p>진단 {issues.length}건 중 처음 200건을 표시합니다.</p>}
  {issues.length>0&&<div className="overflow-x-auto"><table className="w-full text-sm"><thead><tr><th>파일</th><th>레코드</th><th>진단</th></tr></thead><tbody>{issues.slice(0,200).map((x,i)=><tr key={i}><td>{x.file==="request"?"요청":`${x.file}.csv`}</td><td>{x.row??"-"}</td><td>{x.message}</td></tr>)}</tbody></table></div>}
  {p&&<div data-testid="opening-csv-preview" className="space-y-3 overflow-x-auto">
   <p>GL 요약 차변 / 대변: {formatLedgerAmount(p.glTotals.debit)} / {formatLedgerAmount(p.glTotals.credit)}</p>
   <table className="w-full text-sm"><caption>후보 전표 (미저장)</caption><thead><tr><th>계정</th><th>거래처</th><th>차변</th><th>대변</th></tr></thead><tbody>{p.openingLines.map((l,i)=><tr key={i}><td>{l.accountCode} · {l.accountName}</td><td>{l.vendorCode?`${l.vendorCode} · ${l.vendorName}`:"-"}</td><td>{formatLedgerAmount(l.debit)}</td><td>{formatLedgerAmount(l.credit)}</td></tr>)}</tbody></table>
   {p.reconciliation.length>0&&<table className="w-full text-sm"><caption>거래처 대사: 차변 / 대변 / 순액</caption><thead><tr><th>계정</th><th>GL 요약</th><th>거래처 합계</th></tr></thead><tbody>{p.reconciliation.map(r=><tr key={r.accountId}><td>{r.accountCode}</td><td>{[r.glDebit,r.glCredit,r.glNet].map(formatLedgerAmount).join(" / ")}</td><td>{[r.detailDebit,r.detailCredit,r.detailNet].map(formatLedgerAmount).join(" / ")}</td></tr>)}</tbody></table>}
  </div>}
 </CardContent></Card>;
}
