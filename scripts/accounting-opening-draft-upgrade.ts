import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from "node:fs";
import {join,resolve,dirname} from "node:path";
import {assertSafeIntegrationDatabase} from "../lib/test-db-safety";
const base="0152d7639efcdb337a416991feb551c722ee3f9a";
async function main(){
 assert.equal(process.env.CI,"true");assert.equal(process.env.INTEGRATION_TEST,"1");assert.ok(process.env.RUNNER_TEMP);
 const old=assertSafeIntegrationDatabase(process.env.TEST_DATABASE_URL,process.env.DATABASE_URL).href;
 const url=new URL(old);url.pathname="/flowdesk_opening_draft_upgrade_test";const target=url.href;assertSafeIntegrationDatabase(target,target);
 const git=(...args:string[])=>execFileSync("git",args,{encoding:"utf8"});
 assert.equal(git("rev-parse",`${base}^{tree}`).trim(),"5a61c314276f4f0c14897c5d59959b74fd91605e");
 const temp=mkdtempSync(join(process.env.RUNNER_TEMP,"opening-draft-upgrade-"));
 const {PrismaClient}=await import("@prisma/client");const admin=new PrismaClient({datasources:{db:{url:old}}});let db:InstanceType<typeof PrismaClient>|undefined;
 const cli=resolve("node_modules/prisma/build/index.js"),schema=resolve("prisma/schema.prisma"),env={...process.env,DATABASE_URL:target,DATABASE_URL_UNPOOLED:target,TEST_DATABASE_URL:target};
 const run=(...args:string[])=>execFileSync(process.execPath,[cli,...args],{cwd:temp,env,stdio:"pipe"});
 try{
  for(const path of ["prisma/schema.prisma",...git("ls-tree","-r","--name-only",base,"prisma/migrations").trim().split(/\r?\n/)] ){
   const file=join(temp,path);mkdirSync(dirname(file),{recursive:true});writeFileSync(file,git("show",`${base}:${path}`));
  }
  await admin.$executeRawUnsafe('CREATE DATABASE "flowdesk_opening_draft_upgrade_test"');
  db=new PrismaClient({datasources:{db:{url:target}}});
  run("migrate","deploy","--schema",join(temp,"prisma/schema.prisma"));
  await db.$executeRaw`INSERT INTO "Workspace" (id,name,"updatedAt") VALUES ('opening-upgrade','Existing workspace',CURRENT_TIMESTAMP)`;
  await db.$executeRaw`INSERT INTO "GlAccount" (id,"workspaceId",code,name,class,"normalBalance","updatedAt") VALUES ('opening-upgrade-account','opening-upgrade','OLD','Existing account','asset','debit',CURRENT_TIMESTAMP)`;
  const snapshot=async()=>({work:await db!.$queryRaw`SELECT to_jsonb(w) AS row FROM "Workspace" w WHERE id='opening-upgrade'`,account:await db!.$queryRaw`SELECT to_jsonb(a) AS row FROM "GlAccount" a WHERE id='opening-upgrade-account'`});
  const before=await snapshot(),[relation]=await db.$queryRaw<{name:string|null}[]>`SELECT to_regclass('"OpeningCsvDraft"')::text AS name`;assert.equal(relation.name,null);
  run("migrate","deploy","--schema",schema);
  const [rows]=await db.$queryRaw<{count:number}[]>`SELECT count(*)::int AS count FROM "OpeningCsvDraft"`;assert.equal(rows.count,0);
  assert.deepEqual(await snapshot(),before);
  run("migrate","diff","--from-url",target,"--to-schema-datamodel",schema,"--exit-code");
  console.log("opening CSV draft upgrade PASS: exact merged base + existing fixture preserved, empty additive table, no Prisma drift");
 }finally{await db?.$disconnect();await admin.$disconnect();rmSync(temp,{recursive:true,force:true});}
}
main().catch(()=>{console.error("Opening CSV draft upgrade failed");process.exitCode=1;});
