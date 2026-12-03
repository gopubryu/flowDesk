"use client";
import Link from "next/link";
import {useRef,useState,type FormEvent} from "react";
import {Card,CardContent} from "@/components/ui/card";
import {Button} from "@/components/ui/button";
import {Input} from "@/components/ui/input";
import {activeWorkspaceId} from "@/lib/master-data-client";
import {reconHeaders} from "@/lib/accounting-recon-preview";
type Fig={openingNet:string;periodDebit:string;periodCredit:string;closingNet:string}|null;
type Row={scope:string;accountCode:string;accountName:string;vendorCode:string|null;internal:Fig;external:Fig;codes:string[]};
type Unver={accountCode:string;accountName:string;vendorCode:string|null;code:string;partners?:{vendorId:string|null;vendorCode:string|null}[]};
type Result={status:number;error?:string;errors?:{message:string;file:string;row?:number;code?:string}[];yearMonth?:string;rows?:Row[];consistency?:{accountCode:string;side:string;code:string}[];unverifiable?:Unver[];matchedCount?:number;differenceCount?:number;unverifiableCount?:number;taxReviewStatus?:string;openingCompleteness?:string};
const names={recon_map:"ID 매핑",recon_gl:"외부 GL",recon_ar_ap:"외부 거래처 필수 계정 상세"} as const;
const unverLabel:Record<string,string>={DETAIL_NOT_PROVIDED:"외부 상세 미제공",EXTERNAL_DETAIL_MISSING:"이 거래처의 외부 상세 없음",GL_NOT_PROVIDED:"외부 GL 미제공",INTERNAL_PARTNER_UNASSIGNED:"내부 거래처 미지정"};
const fig=(f:Fig)=>f?[f.openingNet,f.periodDebit,f.periodCredit,f.closingNet].join(" / "):"-";
export default function ReconPreviewPage(){
 const [result,setResult]=useState<Result|null>(null),[busy,setBusy]=useState(false);
 // Request generation: any input change or new submit invalidates every earlier request, so a late success, error or JSON body can never touch the screen.
 const generation=useRef(0),controller=useRef<AbortController|null>(null);
 const invalidate=()=>{generation.current++;controller.current?.abort();controller.current=null;};
 const clear=()=>{invalidate();setResult(null);setBusy(false);};
 async function submit(e:FormEvent<HTMLFormElement>){
  e.preventDefault();const form=new FormData(e.currentTarget);invalidate();
  const mine=generation.current,abort=new AbortController(),current=()=>generation.current===mine;
  controller.current=abort;setBusy(true);setResult(null);
  try{
   const ws=await activeWorkspaceId();if(!current())return;
   const r=await fetch(`/api/accounting/recon-preview?workspaceId=${encodeURIComponent(ws)}`,{method:"POST",body:form,cache:"no-store",signal:abort.signal});if(!current())return;
   const body=await r.json();if(!current())return;
   setResult({...body,status:r.status});
  }catch{if(current())setResult({status:0,error:"월별 비교를 완료하지 못했습니다."});}
  finally{if(current()){setBusy(false);controller.current=null;}}
 }
 const reason=result?.status===403?"활성 ADMIN 또는 OPERATOR 권한이 필요합니다.":result?.errors?.some(x=>x.code==="NOT_ELIGIBLE")?"기초잔액 잠금이 끝난 이관 사업장만 사용할 수 있습니다. 회계 시작 준비에서 이관·잠금 상태를 확인하세요.":null;
 return <div className="space-y-4"><h1 className="text-2xl font-bold">월별 대사 미리보기</h1>
  <p className="text-sm text-muted-foreground">이 화면은 거래처 필수 계정 상세 비교입니다. AR/AP 완전성 검증이 아닙니다. 제품 표준 CSV 형식만 지원하며 실제 세무사·전기 프로그램 파일 형식은 확인되지 않았고 자동 변환하지 않습니다. 비교 결과는 저장되지 않으며 대사 완료·세무 인증이 아닙니다. 파일 토큰 recon_ar_ap는 기존 이름과의 호환을 위해 유지한 이름입니다.</p>
  <p className="text-sm"><Link className="text-primary underline" href="/accounting">회계 홈</Link> · <Link className="text-primary underline" href="/accounting/start">회계 시작 준비</Link></p>
  <Card><CardContent className="p-4"><form className="space-y-3" onSubmit={e=>void submit(e)}>
   <label className="block">대사 월<Input name="yearMonth" aria-label="대사 월" placeholder="YYYY-MM" required onChange={clear}/></label>
   {(Object.keys(names) as (keyof typeof names)[]).map(k=><label className="block" key={k}>{names[k]} ({k}.csv)<Input type="file" name={k} accept=".csv" aria-label={names[k]} required onChange={clear}/><span className="text-xs">헤더: {reconHeaders[k].join(",")}</span></label>)}
   <Button type="submit" disabled={busy}>{busy?"비교 중…":"비교"}</Button></form></CardContent></Card>
  {result?.error&&<p role="alert" data-testid="recon-error" className="text-destructive">{result.error}{reason&&<span className="block">{reason}</span>}{result.errors?.map((x,i)=><span key={i} className="block">{x.file}{x.row?` ${x.row}행`:""}: {x.message}</span>)}</p>}
  {result?.rows&&<Card><CardContent className="space-y-2 p-4"><div data-testid="recon-result" className="space-y-2"><p data-testid="recon-target-month">대상 월: {result.yearMonth}</p>
   <p data-testid="recon-counts">비교키 일치 {result.matchedCount}건 · 금액·등식 차이 항목 {result.differenceCount}건 · 자료누락·미지정 진단 {result.unverifiableCount}건 · 세무 검토 {result.taxReviewStatus==="not_reviewed"?"미검토":"-"} · 기초 검증 {result.openingCompleteness==="not_verified"?"미확인":"-"}</p>
   <p className="text-xs text-muted-foreground">건수 단위: 비교키 일치는 GL·거래처 비교키 수, 금액·등식 차이 항목은 차이 행과 GL-상세 합계 불일치 수, 자료누락·미지정 진단은 계정(또는 거래처) 단위 진단 수입니다. 자료누락·미지정은 금액 불일치가 아니며, 내부 거래처 미지정은 계정당 1건으로 묶고 영향 거래처를 함께 표시합니다. 미지정 활동이 있는 계정의 거래처 쌍은 금액이 같아도 비교키 일치로 세지 않습니다. 판단할 수 없는 내부 금액은 미확인으로 표시하며 일치 건수는 완전성을 뜻하지 않습니다.</p>
   <table className="w-full text-sm"><thead><tr><th>구분</th><th>계정</th><th>거래처</th><th>사유</th><th>FlowDesk 기초/차변/대변/기말</th><th>외부</th></tr></thead><tbody>
   {result.rows.map((x,i)=><tr key={i}><td>{x.scope==="gl"?"GL":"거래처 필수 계정 상세"}</td><td>{x.accountCode} {x.accountName}</td><td>{x.vendorCode??"-"}</td><td>{x.codes.join(", ")}</td><td>{x.internal?fig(x.internal):"미확인"}</td><td>{fig(x.external)}</td></tr>)}</tbody></table>
   {result.consistency?.map((c,i)=><p key={i}>{c.accountCode} ({c.side==="internal"?"FlowDesk":"외부"}): GL과 상세 합계 불일치</p>)}
   {result.unverifiable&&result.unverifiable.length>0&&<div data-testid="recon-unverifiable"><h2 className="font-semibold">검증불가 (자료누락·미지정 진단)</h2>{result.unverifiable.map((u,i)=><p key={i}>{u.accountCode} {u.accountName}{u.vendorCode?` / ${u.vendorCode}`:""}: {unverLabel[u.code]??u.code}{u.partners&&u.partners.length>0?` (영향 거래처: ${u.partners.map(p=>p.vendorCode??p.vendorId??"-").join(", ")})`:""}</p>)}</div>}</div></CardContent></Card>}
 </div>;
}
