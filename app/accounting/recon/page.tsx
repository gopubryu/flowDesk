"use client";
import {useState,type FormEvent} from "react";
import {Card,CardContent} from "@/components/ui/card";
import {Button} from "@/components/ui/button";
import {Input} from "@/components/ui/input";
import {activeWorkspaceId} from "@/lib/master-data-client";
import {reconHeaders} from "@/lib/accounting-recon-preview";
type Row={scope:string;accountCode:string;accountName:string;vendorCode:string|null;internal:Record<string,string>|null;external:Record<string,string>|null;codes:string[]};
type Result={error?:string;errors?:{message:string;file:string;row?:number}[];formatNotice?:string;rows?:Row[];consistency?:{accountCode:string;side:string;code:string}[];matchedCount?:number;unresolvedCount?:number;taxReviewStatus?:string;openingCompleteness?:string};
const names={recon_map:"ID 매핑",recon_gl:"외부 GL",recon_ar_ap:"외부 AR/AP"} as const;
export default function ReconPreviewPage(){
 const [result,setResult]=useState<Result|null>(null),[busy,setBusy]=useState(false);
 async function submit(e:FormEvent<HTMLFormElement>){
  e.preventDefault();const form=new FormData(e.currentTarget);setBusy(true);setResult(null);
  try{const ws=await activeWorkspaceId();const r=await fetch(`/api/accounting/recon-preview?workspaceId=${encodeURIComponent(ws)}`,{method:"POST",body:form,cache:"no-store"});setResult(await r.json());}
  catch{setResult({error:"월별 비교를 완료하지 못했습니다."});}finally{setBusy(false);}
 }
 return <div className="space-y-4"><h1 className="text-2xl font-bold">월별 대사 미리보기</h1>
  <p className="text-sm text-muted-foreground">제품 표준 CSV 형식만 지원합니다. 실제 세무사·전기 프로그램 파일 형식은 확인되지 않았으며 자동 변환하지 않습니다. 비교 결과는 저장되지 않고 대사 완료·세무 인증이 아닙니다. 기초잔액 잠금이 끝난 이관 사업장만 사용할 수 있습니다.</p>
  <Card><CardContent className="p-4"><form className="space-y-3" onSubmit={e=>void submit(e)}>
   <label className="block">대사 월<Input name="yearMonth" aria-label="대사 월" placeholder="YYYY-MM" required/></label>
   {(Object.keys(names) as (keyof typeof names)[]).map(k=><label className="block" key={k}>{names[k]} ({k}.csv)<Input type="file" name={k} accept=".csv" aria-label={names[k]} required/><span className="text-xs">헤더: {reconHeaders[k].join(",")}</span></label>)}
   <Button type="submit" disabled={busy}>{busy?"비교 중…":"비교"}</Button></form></CardContent></Card>
  {result?.error&&<p role="alert" className="text-destructive">{result.error}{result.errors?.map((x,i)=><span key={i} className="block">{x.file}{x.row?` ${x.row}행`:""}: {x.message}</span>)}</p>}
  {result?.rows&&<Card><CardContent className="space-y-2 p-4"><p>일치 {result.matchedCount}건 · 차이/누락 {result.unresolvedCount}건 · 세무 검토 {result.taxReviewStatus==="not_reviewed"?"미검토":"-"} · 기초 검증 {result.openingCompleteness==="not_verified"?"미확인":"-"}</p>
   <table className="w-full text-sm"><thead><tr><th>구분</th><th>계정</th><th>거래처</th><th>사유</th><th>FlowDesk 기초/차변/대변/기말</th><th>외부</th></tr></thead><tbody>
   {result.rows.map((x,i)=><tr key={i}><td>{x.scope==="gl"?"GL":"AR/AP"}</td><td>{x.accountCode} {x.accountName}</td><td>{x.vendorCode??"-"}</td><td>{x.codes.join(", ")}</td><td>{x.internal?[x.internal.openingNet,x.internal.periodDebit,x.internal.periodCredit,x.internal.closingNet].join(" / "):"-"}</td><td>{x.external?[x.external.openingNet,x.external.periodDebit,x.external.periodCredit,x.external.closingNet].join(" / "):"-"}</td></tr>)}</tbody></table>
   {result.consistency?.map((c,i)=><p key={i}>{c.accountCode} ({c.side==="internal"?"FlowDesk":"외부"}): {c.code}</p>)}</CardContent></Card>}
 </div>;
}
