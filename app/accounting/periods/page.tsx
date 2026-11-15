"use client";
import {useCallback,useEffect,useRef,useState} from "react";
import {Card,CardContent} from "@/components/ui/card";
import {Button} from "@/components/ui/button";
import {Input} from "@/components/ui/input";
import {Badge} from "@/components/ui/badge";
import {Dialog,DialogContent,DialogHeader,DialogTitle} from "@/components/ui/dialog";
import {activeWorkspaceId} from "@/lib/master-data-client";
import {clientJson} from "@/lib/client-request";
import {parsePeriodYear,PERIOD_YEAR_MIN,PERIOD_YEAR_MAX} from "@/lib/accounting-period";
import {periodMessage,type PeriodList,type PeriodRow} from "@/lib/accounting-period-ui";
export default function PeriodsPage(){
  const [year,setYear]=useState(String(new Date().getFullYear())),[data,setData]=useState<PeriodList|null>(null),[error,setError]=useState(""),[notice,setNotice]=useState(""),[loading,setLoading]=useState(true),[busy,setBusy]=useState(false);
  const [selected,setSelected]=useState<{row:PeriodRow;action:"close"|"reopen"}|null>(null),[reason,setReason]=useState("");
  const sequence=useRef(0),opener=useRef<HTMLButtonElement|null>(null);
  const load=useCallback(async()=>{
    const current=++sequence.current;setLoading(true);setData(null);setError("");setSelected(null);
    try{parsePeriodYear(year);const workspaceId=await activeWorkspaceId();const result=await clientJson<PeriodList>(`/api/accounting/periods?workspaceId=${encodeURIComponent(workspaceId)}&year=${encodeURIComponent(year)}`);if(current===sequence.current)setData(result);}
    catch(e){if(current===sequence.current)setError(periodMessage(e));}finally{if(current===sequence.current)setLoading(false);}
  },[year]);
  useEffect(()=>{void load();return()=>{sequence.current++;};},[load]);
  function closeDialog(){if(busy)return;setSelected(null);requestAnimationFrame(()=>opener.current?.focus());}
  async function submit(){
    if(!data?.canClose||!selected||busy||!reason.trim())return;setBusy(true);setError("");setNotice("");
    try{await clientJson(`/api/accounting/periods/${selected.row.yearMonth}/${selected.action}`,{method:"POST",body:JSON.stringify({workspaceId:data.workspaceId,reason})});setNotice(`${selected.row.yearMonth} ${selected.action==="close"?"마감":"마감 해제"} 완료`);setSelected(null);await load();}
    catch(e){setError(periodMessage(e));}finally{setBusy(false);}
  }
  const allowed=data?.canClose===true&&!loading;
  return <div className="space-y-4"><h1 className="text-2xl font-bold">월 마감</h1>
    <p className="text-sm text-muted-foreground">지원 연도: {PERIOD_YEAR_MIN}~{PERIOD_YEAR_MAX}년</p>
    <p className="text-sm text-muted-foreground">마감된 월에도 초안은 저장·수정할 수 있지만, 해당 월 날짜의 확정·역분개는 차단됩니다. 확정 전표 자체는 항상 편집 불가입니다.</p>
    <p id="period-permission" className="text-sm text-muted-foreground">{allowed?"ACCOUNTING_CLOSE 권한으로 마감·해제를 처리합니다. 사유와 처리자는 감사 로그에 기록됩니다.":"월 마감·해제에는 별도 ACCOUNTING_CLOSE 권한이 필요합니다. 시스템 ADMIN 권한만으로는 처리할 수 없습니다."}</p>
    {(error&&!selected)&&<p role="alert" className="text-destructive">{error}</p>}{notice&&<p role="status">{notice}</p>}
    <Card><CardContent className="space-y-4 p-4"><div className="flex items-end gap-3"><label>조회 연도<Input type="number" aria-label="조회 연도" min={PERIOD_YEAR_MIN} max={PERIOD_YEAR_MAX} value={year} disabled={busy} onChange={e=>setYear(e.target.value)}/></label><Button variant="outline" disabled={busy||loading} onClick={()=>void load()}>조회</Button></div>
    {data&&<p className="text-sm">회계 개시일 {data.booksStartDate} · 회계연도 시작 {data.fiscalYearStartMonth}월 {data.fiscalYearStartDay}일 · 마감 단위는 달력 월 전체입니다.</p>}
    {loading&&<p role="status">월 상태 조회 중…</p>}
    <div className="overflow-x-auto"><table className="w-full text-left text-sm"><thead className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground"><tr><th>월</th><th>회계연도(월 시작일 기준)</th><th>상태</th><th>마감 시각</th><th>마감자</th><th>처리</th></tr></thead><tbody>{data?.periods.map(row=><tr key={row.yearMonth} className="border-t" data-testid={`period-${row.yearMonth}`}><td className="py-3">{row.yearMonth}</td><td className="text-xs">{row.fiscalYearStart} ~ {row.fiscalYearEnd}</td><td><Badge variant={row.status==="closed"?"default":"secondary"}>{row.status==="closed"?"마감":"열림"}</Badge></td><td>{row.closedAt?new Date(row.closedAt).toLocaleString("ko-KR"):"-"}</td><td>{row.closedByName??"-"}</td><td><Button variant="outline" disabled={!allowed||busy} aria-describedby="period-permission" onClick={e=>{if(!allowed)return;opener.current=e.currentTarget;setReason("");setError("");setSelected({row,action:row.status==="closed"?"reopen":"close"});}}>{row.status==="closed"?"마감 해제":"월 마감"}</Button></td></tr>)}</tbody></table></div>
    {!loading&&data?.periods.length===0&&<p>회계 개시일 이후 월이 없습니다. 조회 연도를 변경하세요.</p>}
    </CardContent></Card>
    <Dialog open={!!selected} onOpenChange={open=>{if(!open)closeDialog();}}><DialogContent onClose={closeDialog}><DialogHeader><DialogTitle>{selected?.row.yearMonth} {selected?.action==="close"?"월 마감":"마감 해제"}</DialogTitle></DialogHeader>
      <form className="space-y-4" onSubmit={e=>{e.preventDefault();void submit();}}><p className="text-sm">{selected?.action==="close"?"확정·역분개를 잠급니다. 초안 저장은 가능합니다.":"이 월에 다시 확정·역분개할 수 있도록 잠금을 해제합니다."}</p><label className="block">처리 사유 (필수)<Input aria-label="처리 사유" required maxLength={2000} autoFocus value={reason} disabled={busy} onChange={e=>setReason(e.target.value)}/></label>{error&&<p role="alert" className="text-destructive">{error}</p>}<div className="flex gap-2"><Button type="submit" disabled={!allowed||busy||!reason.trim()}>처리 확인</Button><Button type="button" variant="outline" disabled={busy} onClick={closeDialog}>취소</Button></div></form>
    </DialogContent></Dialog>
  </div>;
}
