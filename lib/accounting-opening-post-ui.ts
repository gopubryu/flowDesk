import type {DraftView} from "./accounting-opening-draft";
type Confirmation=Pick<DraftView,"canPost"|"stale"|"openingJournalId"|"revision"|"payloadDigest"|"snapshotDigest">;
export function openingPostConfirmation(workspaceId:string,draft:Confirmation|null){
 if(!draft?.canPost||draft.stale||draft.openingJournalId||draft.revision<1||!draft.payloadDigest||!draft.snapshotDigest)return null;
 return {workspaceId,expectedRevision:draft.revision,payloadDigest:draft.payloadDigest,snapshotDigest:draft.snapshotDigest};
}
