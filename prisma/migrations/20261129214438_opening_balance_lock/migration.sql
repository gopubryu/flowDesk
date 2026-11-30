ALTER TABLE "OpeningBalanceSet"
  ADD COLUMN "lockedAt" TIMESTAMP(3),
  ADD COLUMN "lockedBy" TEXT,
  ADD COLUMN "lockReason" VARCHAR(240),
  ADD COLUMN "lockEvidenceRef" VARCHAR(240),
  ADD COLUMN "lockPayloadDigest" CHAR(64),
  ADD COLUMN "lockRequestDigest" CHAR(64);

ALTER TABLE "OpeningBalanceSet" ADD CONSTRAINT "OpeningBalanceSet_lock_metadata_check" CHECK (
  ("status" = 'locked' AND "lockedAt" IS NOT NULL AND "lockedBy" IS NOT NULL
    AND "lockReason" IS NOT NULL AND length(btrim("lockReason")) > 0
    AND "lockEvidenceRef" IS NOT NULL AND length(btrim("lockEvidenceRef")) > 0
    AND "lockPayloadDigest" IS NOT NULL AND "lockPayloadDigest" ~ '^[a-f0-9]{64}$'
    AND "lockRequestDigest" IS NOT NULL AND "lockRequestDigest" ~ '^[a-f0-9]{64}$')
  OR ("status" <> 'locked' AND "lockedAt" IS NULL AND "lockedBy" IS NULL AND "lockReason" IS NULL
    AND "lockEvidenceRef" IS NULL AND "lockPayloadDigest" IS NULL AND "lockRequestDigest" IS NULL)
);
