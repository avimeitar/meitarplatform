-- Tax refunds: a separate business, kept apart from the real estate clients
CREATE TABLE "TaxLead" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "email" TEXT,
    "status" TEXT NOT NULL DEFAULT 'new',
    "campaign" TEXT,
    "adset" TEXT,
    "ad" TEXT,
    "form" TEXT,
    "platform" TEXT,
    "refund" INTEGER,
    "fee" INTEGER,
    "nextAt" TIMESTAMP(3),
    "lostReason" TEXT,
    "payload" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "lastInAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "TaxLead_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "TaxLead_phone_key" ON "TaxLead"("phone");
CREATE INDEX "TaxLead_createdAt_idx" ON "TaxLead"("createdAt");
CREATE INDEX "TaxLead_status_idx" ON "TaxLead"("status");
CREATE INDEX "TaxLead_campaign_idx" ON "TaxLead"("campaign");

CREATE TABLE "TaxNote" (
    "id" TEXT NOT NULL,
    "leadId" TEXT NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'note',
    "text" TEXT NOT NULL,
    "byName" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "TaxNote_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "TaxNote_leadId_createdAt_idx" ON "TaxNote"("leadId", "createdAt");
ALTER TABLE "TaxNote" ADD CONSTRAINT "TaxNote_leadId_fkey" FOREIGN KEY ("leadId") REFERENCES "TaxLead"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "TaxCost" (
    "id" TEXT NOT NULL,
    "campaign" TEXT NOT NULL,
    "month" TEXT NOT NULL,
    "amount" INTEGER NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "TaxCost_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "TaxCost_campaign_month_key" ON "TaxCost"("campaign", "month");
