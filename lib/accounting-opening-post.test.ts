import assert from 'node:assert/strict';
import test from 'node:test';
import { digest } from './accounting-opening-draft';
import { verifyOpeningPayload, parseOpeningPost, assertOpeningMappings } from './accounting-opening-post';
const lines=[{credit:'0',debit:'999999999999999999',vendorId:null,accountId:'cash'},{accountId:'capital',vendorId:null,debit:'0',credit:'999999999999999999'}];
test('canonical saved payload keeps exact amounts and detects tampering',()=>{
 assert.deepEqual(verifyOpeningPayload(lines,digest(lines)),lines);
 assert.throws(()=>verifyOpeningPayload(lines.reverse(),digest([...lines].reverse())),/PAYLOAD_CORRUPT/);
 lines.reverse();
});
test('rejects malformed, duplicate, two-sided, out-of-range and unbalanced saved lines even with matching hashes',()=>{
 for(const x of [[lines[0]], [lines[0],{...lines[1],accountId:'cash'}], [lines[0],{...lines[1],debit:'1'}], [{...lines[0],debit:'1000000000000000000'},lines[1]], [lines[0],{...lines[1],credit:'1'}], [lines[0],{...lines[1],extra:'bad'}]])assert.throws(()=>verifyOpeningPayload(x,digest(x)),/PAYLOAD_CORRUPT/);
});
test('revalidates active AR/AP account and vendor mapping and rejects zero-net detail groups',()=>{
 const accounts=[{id:'ar',active:true,partnerRequired:true},{id:'bank',active:true,partnerRequired:false}];
 const rows=[{accountId:'ar',vendorId:'p',debit:'0',credit:'15'},{accountId:'ar',vendorId:'q',debit:'5',credit:'0'},{accountId:'bank',vendorId:null,debit:'10',credit:'0'}];
 assert.doesNotThrow(()=>assertOpeningMappings(rows,accounts,[{id:'p'},{id:'q'}]));
 assert.throws(()=>assertOpeningMappings(rows,accounts,[{id:'p'}]),/SNAPSHOT_CHANGED/);
 assert.throws(()=>assertOpeningMappings(rows,[{...accounts[0],active:false},accounts[1]],[{id:'p'},{id:'q'}]),/SNAPSHOT_CHANGED/);
 assert.throws(()=>assertOpeningMappings([rows[0],{...rows[1],debit:'15'}],accounts,[{id:'p'},{id:'q'}]),/SNAPSHOT_CHANGED/);
});
test('posting only accepts canonical confirmation metadata, never client lines',()=>{
 const input={workspaceId:'w',expectedRevision:1,payloadDigest:digest(lines),snapshotDigest:'a'.repeat(64)};
 assert.deepEqual(parseOpeningPost(input),input);
 assert.throws(()=>parseOpeningPost({...input,lines}));
 assert.throws(()=>parseOpeningPost({...input,expectedRevision:'1'}));
});
