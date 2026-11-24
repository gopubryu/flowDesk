import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {cpSync,mkdtempSync,mkdirSync,readdirSync,writeFileSync,rmSync} from "node:fs";
import {join,resolve} from "node:path";
import {assertSafeIntegrationDatabase} from "../lib/test-db-safety";
const migration="20261115100000_accounting_onboarding";
async function main(){
 assert.equal(process.env.CI,"true","upgrade writes are CI-only");assert.equal(process.env.INTEGRATION_TEST,"1");assertSafeIntegrationDatabase(process.env.TEST_DATABASE_URL,process.env.DATABASE_URL);assert.ok(process.env.RUNNER_TEMP);
 const original=process.env.TEST_DATABASE_URL!;const url=new URL(original);url.pathname="/flowdesk_onboarding_upgrade_test";const target=url.toString();assertSafeIntegrationDatabase(target,target);
 const {PrismaClient}=await import("@prisma/client");const admin=new PrismaClient({datasources:{db:{url:original}}});let db:InstanceType<typeof PrismaClient>|undefined;
 const temp=mkdtempSync(join(process.env.RUNNER_TEMP!,"accounting-onboarding-upgrade-"));
 const cli=resolve("node_modules/prisma/build/index.js"),env={...process.env,DATABASE_URL:target,DATABASE_URL_UNPOOLED:target,TEST_DATABASE_URL:target};
 const run=(args:string[])=>execFileSync(process.execPath,[cli,...args],{env,stdio:"pipe",encoding:"utf8"});
 try{
  // Never reset/reuse an existing DB; CI's disposable service must provide a fresh name.
  await admin.$executeRawUnsafe('CREATE DATABASE "flowdesk_onboarding_upgrade_test"');
  db=new PrismaClient({datasources:{db:{url:target}}});
  const schema=execFileSync("git",["show","cd3486746422814333d5b4a75fce7010ee3b1010:prisma/schema.prisma"],{encoding:"utf8"});writeFileSync(join(temp,"schema.prisma"),schema);mkdirSync(join(temp,"migrations"));
  for(const name of readdirSync("prisma/migrations"))if(name!==migration&&name!=="20261123110000_opening_csv_draft")cpSync(join("prisma/migrations",name),join(temp,"migrations",name),{recursive:true});
  run(["migrate","deploy","--schema",join(temp,"schema.prisma")]);
  await db.$executeRaw`INSERT INTO "Workspace" (id,name,"updatedAt") VALUES ('upgrade-workspace','Existing workspace',CURRENT_TIMESTAMP)`;
  await db.$executeRaw`INSERT INTO "GlAccount" (id,"workspaceId",code,name,class,"normalBalance","updatedAt") VALUES ('upgrade-account','upgrade-workspace','MY_CASH','기존 사용자 현금','asset','debit',CURRENT_TIMESTAMP)`;
  const before=await db.$queryRaw<{row:Record<string,unknown>}[]>`SELECT to_jsonb(a) AS row FROM "GlAccount" a WHERE id='upgrade-account'`;
  assert.equal("semanticKey" in before[0].row,false);
  run(["migrate","deploy","--schema",resolve("prisma/schema.prisma")]);
  const after=await db.glAccount.findUniqueOrThrow({where:{id:"upgrade-account"}});assert.equal(after.semanticKey,null);
  const preserved=await db.$queryRaw<{row:Record<string,unknown>}[]>`SELECT to_jsonb(a)-'semanticKey' AS row FROM "GlAccount" a WHERE id='upgrade-account'`;assert.deepEqual(preserved,before);
  const input={schemaVersion:1,legalForm:"unknown",taxRegime:"unknown",domesticDistribution:"unknown",openingDate:null,hasExistingBooks:"unknown",operatedBeforeOpeningDate:"unknown",hadBusinessBeforeBooksStart:"unknown",zeroConfirmed:false,lines:[],accounts:[]};
  const state=await db.accountingOnboarding.create({data:{workspaceId:"upgrade-workspace",schemaVersion:1,revision:1,status:"review_required",input,settingsSnapshot:{}}});assert.deepEqual(state.input,input);assert.equal(await db.accountingOnboarding.count(),1);
  await db.glAccount.create({data:{workspaceId:"upgrade-workspace",code:"OTHER",name:"또 다른 사용자 계정",class:"asset",normalBalance:"debit"}});assert.equal(await db.glAccount.count({where:{semanticKey:null}}),2);
  run(["migrate","diff","--from-url",target,"--to-schema-datamodel",resolve("prisma/schema.prisma"),"--exit-code"]);
  console.log("accounting onboarding upgrade PASS: exact approved base migrations + existing user account -> additive migration, unchanged account/NULL semantics, durable state and current-schema no drift");
 }finally{await db?.$disconnect();await admin.$disconnect();rmSync(temp,{recursive:true,force:true});}
}
main().catch((e:unknown)=>{console.error(e instanceof Error?e.message:"upgrade harness failed");process.exitCode=1;});
