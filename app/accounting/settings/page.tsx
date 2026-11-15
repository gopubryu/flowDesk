"use client";
import {useCallback,useEffect,useState} from "react";
import {Card,CardContent} from "@/components/ui/card";
import {Button} from "@/components/ui/button";
import {Input} from "@/components/ui/input";
import {Badge} from "@/components/ui/badge";
import {activeWorkspaceId} from "@/lib/master-data-client";
import {clientJson} from "@/lib/client-request";
import {accountingAdminMessage,type AccountingSettings,type AccountingGrantMember} from "@/lib/accounting-admin-ui";
export default function AccountingSettingsPage(){
 const [settings,setSettings]=useState<AccountingSettings|null>(null),[members,setMembers]=useState<AccountingGrantMember[]>([]),[actor,setActor]=useState("");
 const [month,setMonth]=useState(""),[day,setDay]=useState(""),[date,setDate]=useState(""),[confirmSettings,setConfirmSettings]=useState(false),[reason,setReason]=useState("");
 const [confirmSelf,setConfirmSelf]=useState(false),[grantReason,setGrantReason]=useState(""),[error,setError]=useState(""),[notice,setNotice]=useState(""),[busy,setBusy]=useState(false),[loading,setLoading]=useState(true);
 const load=useCallback(async()=>{
  setLoading(true);setSettings(null);setMembers([]);setActor("");
  try{const workspaceId=await activeWorkspaceId();const row=await clientJson<AccountingSettings>(`/api/accounting/settings?workspaceId=${encodeURIComponent(workspaceId)}`);setMonth(String(row.fiscalYearStartMonth));setDay(String(row.fiscalYearStartDay));setDate(row.booksStartDate);setConfirmSettings(false);setConfirmSelf(false);
   if(row.canManage){const grants=await clientJson<{actorUserId:string;members:AccountingGrantMember[]}>(`/api/accounting/grants?workspaceId=${encodeURIComponent(workspaceId)}`);setMembers(grants.members);setActor(grants.actorUserId);}setSettings(row);
  }catch(e){setError(accountingAdminMessage(e));}finally{setLoading(false);}
 },[]);
 useEffect(()=>{void load();},[load]);
 const manage=settings?.canManage===true&&!loading,edit=manage&&!settings?.postedLocked&&!busy;
 async function saveSettings(){if(!settings||!manage||busy||!confirmSettings||!reason.trim())return;setBusy(true);setError("");setNotice("");try{await clientJson("/api/accounting/settings",{method:"PATCH",body:JSON.stringify({workspaceId:settings.workspaceId,fiscalYearStartMonth:Number(month),fiscalYearStartDay:Number(day),booksStartDate:date,confirmSettings,reason})});setReason("");await load();setNotice("회계 설정이 저장되었습니다.");}catch(e){setError(accountingAdminMessage(e));}finally{setBusy(false);}}
 async function saveGrant(member:AccountingGrantMember){if(!settings||!manage||busy||!member.eligible||!grantReason.trim()||(member.userId===actor&&!confirmSelf))return;setBusy(true);setError("");setNotice("");try{await clientJson("/api/accounting/grants",{method:"PATCH",body:JSON.stringify({workspaceId:settings.workspaceId,targetUserId:member.userId,canPost:member.canPost,canClose:member.canClose,reason:grantReason,confirmSelf:member.userId===actor&&confirmSelf})});await load();setGrantReason("");setNotice("회계권한 변경이 저장되었습니다.");}catch(e){setError(accountingAdminMessage(e));}finally{setBusy(false);}}
 function changeGrant(userId:string,patch:Partial<AccountingGrantMember>){if(!manage||busy)return;setMembers(rows=>rows.map(row=>row.userId===userId?{...row,...patch}:row));}
 return <div className="space-y-4"><h1 className="text-2xl font-bold">설정·회계권한</h1><p className="text-sm text-muted-foreground">멤버 관리 권한(ADMIN)과 회계행위 권한(ACCOUNTING_POST/CLOSE)은 별개입니다. ADMIN도 명시적 부여 전에는 확정·마감할 수 없습니다.</p>
 {error&&<p role="alert" className="text-destructive">{error}</p>}{notice&&<p role="status">{notice}</p>}{loading&&<p role="status">권한·설정 조회 중…</p>}
 {!manage&&<p id="management-reason" className="text-sm text-muted-foreground">조회 전용입니다. 설정·회계권한 변경은 ADMIN 관리 권한이 필요합니다.</p>}
 <Card><CardContent className="space-y-4 p-4"><h2 className="font-semibold">회계 설정 <Badge variant={settings?.confirmed?"default":"secondary"}>{settings?.confirmed?"명시적 확인 기록 있음":"저장된 값 · 확인 필요"}</Badge></h2>
 <p className="text-sm text-muted-foreground">기존 저장값이 조직의 실제 회계기준이라는 보장은 없습니다. 실제 기준을 확인한 뒤 명시적으로 확인·저장하세요.</p>{settings?.postedLocked&&<p role="status" className="text-sm">확정 전표가 있어 개시일·사업연도는 잠겨 있습니다. 현재 값의 확인만 가능합니다.</p>}
 <form className="space-y-3" onSubmit={e=>{e.preventDefault();void saveSettings();}}><div className="flex flex-wrap gap-3"><label>사업연도 시작 월<Input aria-label="사업연도 시작 월" type="number" min="1" max="12" required value={month} disabled={!edit} onChange={e=>setMonth(e.target.value)}/></label><label>사업연도 시작 일<Input aria-label="사업연도 시작 일" type="number" min="1" max="31" required value={day} disabled={!edit} onChange={e=>setDay(e.target.value)}/></label><label>회계 개시일<Input aria-label="회계 개시일" type="date" required value={date} disabled={!edit} onChange={e=>setDate(e.target.value)}/></label></div>
 <label className="block text-sm"><input type="checkbox" checked={confirmSettings} disabled={!manage||busy} onChange={e=>setConfirmSettings(e.target.checked)}/> 조직의 실제 회계기준과 저장된 값을 확인했습니다</label><label className="block">설정 변경 사유<Input aria-label="설정 변경 사유" required maxLength={2000} value={reason} disabled={!manage||busy} onChange={e=>setReason(e.target.value)}/></label><Button type="submit" disabled={!manage||busy||!confirmSettings||!reason.trim()} aria-describedby={!manage?"management-reason":undefined}>설정 확인·저장</Button></form>
 </CardContent></Card>
 <Card><CardContent className="space-y-4 p-4"><h2 className="font-semibold">회계권한 관리</h2><p className="text-sm text-muted-foreground">같은 업무공간의 활성 ADMIN/OPERATOR만 대상입니다. 한 담당자에게 두 권한을 함께 부여할 수 있습니다. 회수는 두 항목을 모두 해제하여 저장합니다. 재초대 복귀자는 이전 권한이 회수되며 새 부여가 필요합니다.</p>
 <label className="block">회계권한 변경 사유<Input aria-label="회계권한 변경 사유" maxLength={2000} value={grantReason} disabled={!manage||busy} onChange={e=>setGrantReason(e.target.value)}/></label><label className="block text-sm"><input type="checkbox" checked={confirmSelf} disabled={!manage||busy} onChange={e=>setConfirmSelf(e.target.checked)}/> 본인 권한 변경을 명시적으로 확인합니다</label>
 <div className="overflow-x-auto"><table className="w-full text-left text-sm"><thead className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground"><tr><th>멤버</th><th>역할·상태</th><th>전표 확정</th><th>월 마감</th><th>처리</th></tr></thead><tbody>{members.map(member=><tr key={member.userId} className="border-t"><td className="py-3">{member.name}{member.userId===actor?" (본인)":""}</td><td>{member.role} · {member.isActive?"활성":"비활성"}</td><td><input type="checkbox" aria-label={`${member.name} 전표 확정 권한`} checked={member.canPost} disabled={!manage||!member.eligible||busy} onChange={e=>changeGrant(member.userId,{canPost:e.target.checked})}/></td><td><input type="checkbox" aria-label={`${member.name} 월 마감 권한`} checked={member.canClose} disabled={!manage||!member.eligible||busy} onChange={e=>changeGrant(member.userId,{canClose:e.target.checked})}/></td><td><Button variant="outline" aria-label={`${member.name} 권한 저장`} disabled={!manage||!member.eligible||busy||!grantReason.trim()||(member.userId===actor&&!confirmSelf)} onClick={()=>void saveGrant(member)}>권한 저장</Button>{!member.eligible&&<p className="text-xs text-muted-foreground">VIEWER·비활성 멤버는 변경 불가</p>}</td></tr>)}</tbody></table></div>
 <Button variant="outline" disabled={busy||loading} onClick={()=>{setError("");void load();}}>새로고침</Button>
 </CardContent></Card></div>;
}
