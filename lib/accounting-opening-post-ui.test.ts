import assert from "node:assert/strict";
import test from "node:test";
import {openingPostConfirmation} from "./accounting-opening-post-ui";
const draft={canPost:true,stale:false,openingJournalId:null,revision:2,payloadDigest:"a".repeat(64),snapshotDigest:"b".repeat(64)};
test("only a current unposted draft with an explicit posting grant is actionable",()=>{
 assert.deepEqual(openingPostConfirmation("w",draft),{workspaceId:"w",expectedRevision:2,payloadDigest:draft.payloadDigest,snapshotDigest:draft.snapshotDigest});
 for(const d of [null,{...draft,stale:true},{...draft,canPost:false},{...draft,openingJournalId:"j"},{...draft,snapshotDigest:null}]) assert.equal(openingPostConfirmation("w",d),null);
});
