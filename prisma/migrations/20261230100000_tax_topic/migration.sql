-- Tax refunds: the capital gains tax (מס שבח) campaign apart from the income tax refunds
ALTER TABLE "TaxLead" ADD COLUMN "topic" TEXT NOT NULL DEFAULT 'refund';
CREATE INDEX "TaxLead_topic_idx" ON "TaxLead"("topic");
-- the leads already in: by what came with them (the sheet's columns, the campaign, the form)
UPDATE "TaxLead" SET "topic" = 'shevach'
WHERE "campaign" LIKE '%שבח%' OR "adset" LIKE '%שבח%' OR "ad" LIKE '%שבח%' OR "form" LIKE '%שבח%' OR COALESCE("payload"::text, '') LIKE '%שבח%';
