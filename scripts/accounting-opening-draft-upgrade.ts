import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from "node:fs";
import {join,resolve,dirname} from "node:path";
import {assertSafeIntegrationDatabase} from "../lib/test-db-safety";
const locking=process.argv[2]==="opening-lock";
const posting=process.argv[2]==="tentative-post";
const base=locking?"294507950d762e2ca754a74bea52043e97c3c14e":posting?"10ed3a0050aa26ad41fa9082b19a161b849234db":"0152d7639efcdb337a416991feb551c722ee3f9a";
const database=locking?"flowdesk_opening_lock_upgrade_test":posting?"flowdesk_opening_post_upgrade_test":"flowdesk_opening_draft_upgrade_test";
async function main(){
 assert.equal(process.env.CI,"true");assert.equal(process.env.INTEGRATION_TEST,"1");assert.ok(process.env.RUNNER_TEMP);
 const old=assertSafeIntegrationDatabase(process.env.TEST_DATABASE_URL,process.env.DATABASE_URL).href;
 const url=new URL(old);url.pathname=`/${database}`;const target=url.href;assertSafeIntegrationDatabase(target,target);
 const git=(...args:string[])=>execFileSync("git",args,{encoding:"utf8"});
 assert.equal(git("rev-parse",`${base}^{tree}`).trim(),locking?"89439152cee068cb966084e4f75ab694ccb53905":posting?"0c8d91cb68218e956605782c091a86f2a6780a81":"5a61c314276f4f0c14897c5d59959b74fd91605e");
 const temp=mkdtempSync(join(process.env.RUNNER_TEMP,"opening-draft-upgrade-"));
 const {PrismaClient}=await import("@prisma/client");const admin=new PrismaClient({datasources:{db:{url:old}}});let db:InstanceType<typeof PrismaClient>|undefined;
 const cli=resolve("node_modules/prisma/build/index.js"),schema=resolve("prisma/schema.prisma"),env={...process.env,DATABASE_URL:target,DATABASE_URL_UNPOOLED:target,TEST_DATABASE_URL:target};
 const run=(...args:string[])=>execFileSync(process.execPath,[cli,...args],{cwd:temp,env,stdio:"pipe"});
 try{
  for(const path of ["prisma/schema.prisma",...git("ls-tree","-r","--name-only",base,"prisma/migrations").trim().split(/\r?\n/)] ){
   const file=join(temp,path);mkdirSync(dirname(file),{recursive:true});writeFileSync(file,execFileSync("git",["cat-file","blob",`${base}:${path}`]));
  }
  await admin.$executeRawUnsafe(`CREATE DATABASE "${database}"`);
  db=new PrismaClient({datasources:{db:{url:target}}});
  run("migrate","deploy","--schema",join(temp,"prisma/schema.prisma"));
  await db.$executeRaw`INSERT INTO "Workspace" (id,name,"updatedAt") VALUES ('opening-upgrade','Existing workspace',CURRENT_TIMESTAMP)`;
  await db.$executeRaw`INSERT INTO "GlAccount" (id,"workspaceId",code,name,class,"normalBalance","updatedAt") VALUES ('opening-upgrade-account','opening-upgrade','OLD','Existing account','asset','debit',CURRENT_TIMESTAMP)`;
  const snapshot=async()=>({work:await db!.$queryRaw`SELECT to_jsonb(w) AS row FROM "Workspace" w WHERE id='opening-upgrade'`,account:await db!.$queryRaw`SELECT to_jsonb(a) AS row FROM "GlAccount" a WHERE id='opening-upgrade-account'`});
  if(locking){
  await db.$executeRaw`INSERT INTO "GlAccount" (id,"workspaceId",code,name,class,"normalBalance","updatedAt") VALUES ('opening-upgrade-owner','opening-upgrade','OWNER','Existing owner','equity','credit',CURRENT_TIMESTAMP)`;
  await db.$executeRaw`INSERT INTO "JournalEntry" (id,"workspaceId","entryDate",status,source,"processedAt","updatedAt") VALUES ('opening-upgrade-journal','opening-upgrade','2027-01-01','posted','opening',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)`;
  await db.$executeRaw`INSERT INTO "JournalLine" (id,"workspaceId","entryId",position,"accountId",debit,credit) VALUES ('opening-upgrade-debit','opening-upgrade','opening-upgrade-journal',0,'opening-upgrade-account',10,0),('opening-upgrade-credit','opening-upgrade','opening-upgrade-journal',1,'opening-upgrade-owner',0,10)`;
  await db.$executeRaw`INSERT INTO "OpeningBalanceSet" (id,"workspaceId","asOfDate",status,"journalEntryId","postedBy") VALUES ('opening-upgrade-set','opening-upgrade','2026-12-31','tentative','opening-upgrade-journal','fixture')`;
  await db.$executeRaw`INSERT INTO "OpeningCsvDraft" ("workspaceId","revision","asOfDate","entryDate",payload,"payloadDigest","snapshotDigest","sourceDigest","lineCount","debitTotal","creditTotal","createdBy","updatedBy","updatedAt","openingSetId") VALUES ('opening-upgrade',1,'2026-12-31','2027-01-01','[{"accountId":"opening-upgrade-account","vendorId":null,"debit":"10","credit":"0"},{"accountId":"opening-upgrade-owner","vendorId":null,"debit":"0","credit":"10"}]',repeat('a',64),repeat('b',64),repeat('c',64),2,10,10,'fixture','fixture',CURRENT_TIMESTAMP,'opening-upgrade-set')`;
  const linked=()=>db!.$queryRaw`SELECT to_jsonb(d) AS draft,to_jsonb(j) AS journal,(SELECT jsonb_agg(to_jsonb(l) ORDER BY l.position) FROM "JournalLine" l WHERE l."entryId"=j.id) AS lines FROM "OpeningCsvDraft" d JOIN "OpeningBalanceSet" s ON (s."workspaceId",s.id)=(d."workspaceId",d."openingSetId") JOIN "JournalEntry" j ON (j."workspaceId",j.id)=(s."workspaceId",s."journalEntryId") WHERE d."workspaceId"='opening-upgrade'`;
  const original=await linked(),settings=await snapshot(),sets=await db.$queryRaw`SELECT to_jsonb(s) AS row FROM "OpeningBalanceSet" s WHERE id='opening-upgrade-set'`;
  assert.equal((original as unknown[]).length,1);run("migrate","deploy","--schema",schema);
  assert.deepEqual(await linked(),original);assert.deepEqual(await snapshot(),settings);
  assert.deepEqual(await db.$queryRaw`SELECT to_jsonb(s)-ARRAY['lockedAt','lockedBy','lockReason','lockEvidenceRef','lockPayloadDigest','lockRequestDigest'] AS row FROM "OpeningBalanceSet" s WHERE id='opening-upgrade-set' AND status='tentative' AND "lockedAt" IS NULL AND "lockedBy" IS NULL AND "lockReason" IS NULL AND "lockEvidenceRef" IS NULL AND "lockPayloadDigest" IS NULL AND "lockRequestDigest" IS NULL`,sets);
  run("migrate","diff","--from-url",target,"--to-schema-datamodel",schema,"--exit-code");
  console.log("opening balance lock upgrade PASS: exact merged base, tentative set/draft/journal/lines preserved, null lock metadata and no Prisma drift");return;
 }
 if(posting){
   const [pre]=await db.$queryRaw<{name:string|null}[]>`SELECT to_regclass('"OpeningBalanceSet"')::text AS name`;assert.equal(pre.name,null);
   await db.$executeRaw`INSERT INTO "OpeningCsvDraft" ("workspaceId","revision","asOfDate","entryDate",payload,"payloadDigest","snapshotDigest","sourceDigest","lineCount","debitTotal","creditTotal","createdBy","updatedBy","updatedAt") VALUES ('opening-upgrade',7,'2026-12-31','2027-01-01','[{"accountId":"opening-upgrade-account","vendorId":null,"debit":"10","credit":"0"},{"accountId":"balance-fixture","vendorId":null,"debit":"0","credit":"10"}]',repeat('a',64),repeat('b',64),repeat('c',64),2,10,10,'fixture','fixture',CURRENT_TIMESTAMP)`;
   const prior=await db.$queryRaw`SELECT to_jsonb(d) AS row FROM "OpeningCsvDraft" d`;
   const settings=await snapshot();run("migrate","deploy","--schema",schema);
   assert.deepEqual(await db.$queryRaw`SELECT to_jsonb(d)-'openingSetId' AS row FROM "OpeningCsvDraft" d WHERE "openingSetId" IS NULL`,prior);
   const [count]=await db.$queryRaw<{n:bigint}[]>`SELECT count(*) AS n FROM "OpeningBalanceSet"`;assert.equal(count.n,BigInt(0));
   assert.deepEqual(await snapshot(),settings);run("migrate","diff","--from-url",target,"--to-schema-datamodel",schema,"--exit-code");
   console.log("opening tentative post upgrade PASS: exact base draft retained, null link, empty set and no Prisma drift");return;
  }
  const before=await snapshot(),[relation]=await db.$queryRaw<{name:string|null}[]>`SELECT to_regclass('"OpeningCsvDraft"')::text AS name`;assert.equal(relation.name,null);
  run("migrate","deploy","--schema",schema);
  const [rows]=await db.$queryRaw<{count:number}[]>`SELECT count(*)::int AS count FROM "OpeningCsvDraft"`;assert.equal(rows.count,0);
  assert.deepEqual(await snapshot(),before);
  run("migrate","diff","--from-url",target,"--to-schema-datamodel",schema,"--exit-code");
  console.log("opening CSV draft upgrade PASS: exact merged base + existing fixture preserved, empty additive table, no Prisma drift");
 }finally{await db?.$disconnect();await admin.$disconnect();rmSync(temp,{recursive:true,force:true});}
}
main().catch(()=>{console.error("Opening CSV draft upgrade failed");process.exitCode=1;});
