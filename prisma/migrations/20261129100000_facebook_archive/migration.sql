-- AlterTable
ALTER TABLE "ArchiveBatch" ADD COLUMN     "what" TEXT NOT NULL DEFAULT 'all';

-- CreateTable
CREATE TABLE "MetaLead" (
    "id" TEXT NOT NULL,
    "takenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MetaLead_pkey" PRIMARY KEY ("id")
);


-- Facebook leads already taken: from the inquiries in the system, and from clients already in the archive
INSERT INTO "MetaLead" ("id")
SELECT DISTINCT substring("externalId" from 6) FROM "Inquiry" WHERE "externalId" LIKE 'meta:%'
ON CONFLICT DO NOTHING;
INSERT INTO "MetaLead" ("id")
SELECT DISTINCT q -> 'payload' -> 'meta' ->> 'leadgen_id'
FROM "ArchiveRecord" r, jsonb_array_elements(COALESCE(r."data" -> 'inquiries', '[]'::jsonb)) q
WHERE r."kind" = 'lead' AND q -> 'payload' -> 'meta' ->> 'leadgen_id' IS NOT NULL
ON CONFLICT DO NOTHING;
