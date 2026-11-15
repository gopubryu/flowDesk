import { Prisma } from "@prisma/client";
import { prisma } from "./prisma";
import { AccountingError } from "./accounting-domain";
import { type AccountingActor } from "./accounting-server";
import { assertPeriodPermission, periodMonth, periodMutation } from "./accounting-period";
import { retryAccountingTransaction } from "./accounting-retry";

export async function listAccountingPeriods(actor: AccountingActor, yearValue: unknown) {
  if(typeof yearValue!=="string"||!/^(?!0000)\d{4}$/.test(yearValue))throw new AccountingError("Invalid accounting year");
  const [workspace,grant,member,periods]=await Promise.all([
    prisma.workspace.findUniqueOrThrow({where:{id:actor.workspaceId}}),
    prisma.accountingGrant.findUnique({where:{workspaceId_userId:actor}}),
    prisma.workspaceMember.findUnique({where:{workspaceId_userId:actor}}),
    prisma.accountingPeriod.findMany({where:{workspaceId:actor.workspaceId,yearMonth:{gte:`${yearValue}-01`,lte:`${yearValue}-12`}},orderBy:{yearMonth:"asc"}}),
  ]);
  const closers=await prisma.user.findMany({where:{id:{in:periods.flatMap(p=>p.closedBy?[p.closedBy]:[])}},select:{id:true,name:true}});
  return {
    workspaceId:actor.workspaceId,canClose:!!member?.isActive&&["ADMIN","OPERATOR"].includes(member.role)&&grant?.canClose===true,
    booksStartDate:workspace.booksStartDate.toISOString().slice(0,10),fiscalYearStartMonth:workspace.fiscalYearStartMonth,fiscalYearStartDay:workspace.fiscalYearStartDay,
    periods:Array.from({length:12},(_,i)=>`${yearValue}-${String(i+1).padStart(2,"0")}`).filter(month=>month>=workspace.booksStartDate.toISOString().slice(0,7)).map(month=>{
      const info=periodMonth(month,workspace),row=periods.find(p=>p.yearMonth===month);
      return {yearMonth:month,status:row?.closedAt?"closed":"open",closedAt:row?.closedAt?.toISOString()??null,closedBy:row?.closedBy??null,closedByName:row?.closedBy?closers.find(u=>u.id===row.closedBy)?.name??"탈퇴 사용자":null,fiscalYearStart:info.fiscalYearStart,fiscalYearEnd:info.fiscalYearEnd};
    }),
  };
}

export async function changeAccountingPeriod(actor:AccountingActor, month:unknown, action:"close"|"reopen", value:unknown) {
  return retryAccountingTransaction(()=>prisma.$transaction(async tx=>{
    const member=await tx.workspaceMember.findUnique({where:{workspaceId_userId:actor}});
    const grant=await tx.accountingGrant.findUnique({where:{workspaceId_userId:actor}});
    assertPeriodPermission(member?.isActive?member.role:"",grant);
    const workspace=await tx.workspace.findUniqueOrThrow({where:{id:actor.workspaceId}});
    const info=periodMonth(month,workspace),key={workspaceId:actor.workspaceId,yearMonth:info.yearMonth};
    const previous=await tx.accountingPeriod.findUnique({where:{workspaceId_yearMonth:key}});
    const reason=periodMutation(value,action,previous?.closedAt!=null);
    const data=action==="close"?{closedAt:new Date(),closedBy:actor.userId}:{closedAt:null,closedBy:null};
    const row=await tx.accountingPeriod.upsert({where:{workspaceId_yearMonth:key},create:{...key,...data},update:data});
    await tx.auditLog.create({data:{workspaceId:actor.workspaceId,actorUserId:actor.userId,resourceType:"AccountingPeriod",resourceId:row.id,resourceCode:info.yearMonth,
      action:action==="close"?"ACCOUNTING_PERIOD_CLOSED":"ACCOUNTING_PERIOD_REOPENED",reason,
      before:{closedAt:previous?.closedAt?.toISOString()??null,closedBy:previous?.closedBy??null},
      after:{yearMonth:row.yearMonth,closedAt:row.closedAt?.toISOString()??null,closedBy:row.closedBy,fiscalYearStart:info.fiscalYearStart,fiscalYearEnd:info.fiscalYearEnd},
    }});
    return {yearMonth:row.yearMonth,status:row.closedAt?"closed":"open",closedAt:row.closedAt?.toISOString()??null,closedBy:row.closedBy};
  },{isolationLevel:Prisma.TransactionIsolationLevel.Serializable}));
}
