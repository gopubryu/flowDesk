import {Prisma} from "@prisma/client";
import {prisma} from "./prisma";
import {ForbiddenError} from "./workspace-auth";
import {AccountingError} from "./accounting-domain";
import {parseAccountingSettings,parseAccountingGrant} from "./accounting-admin";
import {serializeAccountingWrite} from "./accounting-write-gate";
import {retryAccountingTransaction} from "./accounting-retry";
import type {AccountingActor} from "./accounting-server";
const configSelect={fiscalYearStartMonth:true,fiscalYearStartDay:true,booksStartDate:true} as const;
function snapshot(value:{fiscalYearStartMonth:number;fiscalYearStartDay:number;booksStartDate:Date}){return{fiscalYearStartMonth:value.fiscalYearStartMonth,fiscalYearStartDay:value.fiscalYearStartDay,booksStartDate:value.booksStartDate.toISOString().slice(0,10)};}
async function admin(tx:Prisma.TransactionClient,actor:AccountingActor){const member=await tx.workspaceMember.findUnique({where:{workspaceId_userId:actor}});if(!member?.isActive||member.role!=="ADMIN")throw new ForbiddenError();}
function transaction<T>(work:(tx:Prisma.TransactionClient)=>Promise<T>){return retryAccountingTransaction(()=>prisma.$transaction(work,{isolationLevel:Prisma.TransactionIsolationLevel.Serializable}));}
export async function accountingSettings(actor:AccountingActor){
 const [workspace,member,posted,audit]=await Promise.all([
  prisma.workspace.findUniqueOrThrow({where:{id:actor.workspaceId},select:configSelect}),
  prisma.workspaceMember.findUnique({where:{workspaceId_userId:actor}}),
  prisma.journalEntry.count({where:{workspaceId:actor.workspaceId,status:"posted"}}),
  prisma.auditLog.findFirst({where:{workspaceId:actor.workspaceId,resourceType:"AccountingSettings",action:{in:["ACCOUNTING_SETTINGS_UPDATED","ACCOUNTING_SETTINGS_CONFIRMED"]}},orderBy:[{createdAt:"desc"},{id:"desc"}],select:{after:true}}),
 ]);
 const values=snapshot(workspace),after=audit?.after as Record<string,unknown>|null;
 return{...values,workspaceId:actor.workspaceId,canManage:member?.isActive===true&&member.role==="ADMIN",postedLocked:posted>0,confirmed:!!after&&Object.entries(values).every(([key,value])=>after[key]===value)};
}
export async function saveAccountingSettings(actor:AccountingActor,value:unknown){
 return transaction(async tx=>{
  await admin(tx,actor);await serializeAccountingWrite(tx,actor.workspaceId);const parsed=parseAccountingSettings(value);const old=await tx.workspace.findUniqueOrThrow({where:{id:actor.workspaceId},select:configSelect});
  const before=snapshot(old),after=snapshot(parsed),changed=JSON.stringify(before)!==JSON.stringify(after);
  if(changed&&await tx.journalEntry.count({where:{workspaceId:actor.workspaceId,status:"posted"}})>0)throw new AccountingError("Accounting settings are locked after posting",409);
  await tx.workspace.update({where:{id:actor.workspaceId},data:{fiscalYearStartMonth:parsed.fiscalYearStartMonth,fiscalYearStartDay:parsed.fiscalYearStartDay,booksStartDate:parsed.booksStartDate}});
  await tx.auditLog.create({data:{workspaceId:actor.workspaceId,actorUserId:actor.userId,resourceType:"AccountingSettings",resourceId:actor.workspaceId,action:changed?"ACCOUNTING_SETTINGS_UPDATED":"ACCOUNTING_SETTINGS_CONFIRMED",reason:parsed.reason,before,after}});
  return{...after,confirmed:true};
 });
}
export async function listAccountingGrants(actor:AccountingActor){
 return transaction(async tx=>{
  await admin(tx,actor);
  const members=await tx.workspaceMember.findMany({where:{workspaceId:actor.workspaceId},select:{userId:true,role:true,isActive:true,user:{select:{name:true}}},orderBy:{createdAt:"asc"}});
  const grants=await tx.accountingGrant.findMany({where:{workspaceId:actor.workspaceId},select:{userId:true,canPost:true,canClose:true}});
  return{actorUserId:actor.userId,members:members.map(m=>({userId:m.userId,name:m.user.name,role:m.role,isActive:m.isActive,eligible:m.isActive&&["ADMIN","OPERATOR"].includes(m.role),canPost:grants.find(g=>g.userId===m.userId)?.canPost??false,canClose:grants.find(g=>g.userId===m.userId)?.canClose??false}))};
 });
}
export async function saveAccountingGrant(actor:AccountingActor,value:unknown){
 return transaction(async tx=>{
  await admin(tx,actor);await serializeAccountingWrite(tx,actor.workspaceId);const data=parseAccountingGrant(value,actor.userId),key={workspaceId:actor.workspaceId,userId:data.targetUserId};
  const target=await tx.workspaceMember.findUnique({where:{workspaceId_userId:key}});
  if(!target||!target.isActive||!["ADMIN","OPERATOR"].includes(target.role))throw new ForbiddenError();
  const before=await tx.accountingGrant.findUnique({where:{workspaceId_userId:key}});
  const row=await tx.accountingGrant.upsert({where:{workspaceId_userId:key},create:{...key,canPost:data.canPost,canClose:data.canClose},update:{canPost:data.canPost,canClose:data.canClose}});
  await tx.auditLog.create({data:{workspaceId:actor.workspaceId,actorUserId:actor.userId,resourceType:"AccountingGrant",resourceId:row.id,action:"ACCOUNTING_GRANT_CHANGED",reason:data.reason,before:{canPost:before?.canPost??false,canClose:before?.canClose??false},after:{userId:data.targetUserId,canPost:row.canPost,canClose:row.canClose,selfChange:actor.userId===data.targetUserId,selfConfirmed:data.confirmSelf}}});
  return{userId:data.targetUserId,canPost:row.canPost,canClose:row.canClose};
 });
}
