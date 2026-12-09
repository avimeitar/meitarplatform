-- AlterTable
ALTER TABLE "Inquiry" ADD COLUMN     "metaAdId" TEXT,
ADD COLUMN     "metaCampaignId" TEXT;

-- CreateTable
CREATE TABLE "MetaAdAccount" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'ILS',
    "timezone" TEXT,
    "status" INTEGER NOT NULL DEFAULT 1,
    "business" TEXT,
    "isDefault" BOOLEAN NOT NULL DEFAULT false,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "lastSyncAt" TIMESTAMP(3),
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MetaAdAccount_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MetaCampaign" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "objective" TEXT,
    "status" TEXT NOT NULL,
    "effective" TEXT,
    "dailyBudget" INTEGER,
    "lifetimeBudget" INTEGER,
    "projectId" TEXT,
    "builtById" TEXT,
    "adsetId" TEXT,
    "formId" TEXT,
    "pageId" TEXT,
    "goal" TEXT,
    "publishedAt" TIMESTAMP(3),
    "publishedById" TEXT,
    "startAt" TIMESTAMP(3),
    "endAt" TIMESTAMP(3),
    "metaCreatedAt" TIMESTAMP(3),
    "syncedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MetaCampaign_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MetaAd" (
    "id" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "adsetId" TEXT,
    "name" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "effective" TEXT,
    "creativeId" TEXT,
    "thumb" TEXT,
    "body" TEXT,
    "title" TEXT,
    "syncedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MetaAd_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MetaAdDay" (
    "adId" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "campaignId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "spend" INTEGER NOT NULL DEFAULT 0,
    "impressions" INTEGER NOT NULL DEFAULT 0,
    "clicks" INTEGER NOT NULL DEFAULT 0,
    "leads" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "MetaAdDay_pkey" PRIMARY KEY ("adId","date")
);

-- CreateTable
CREATE TABLE "MetaEvent" (
    "id" TEXT NOT NULL,
    "leadId" TEXT NOT NULL,
    "metaLeadId" TEXT NOT NULL,
    "stage" TEXT NOT NULL,
    "baseline" TEXT,
    "eventTime" TIMESTAMP(3) NOT NULL,
    "sendAfter" TIMESTAMP(3) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "eventName" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lockedAt" TIMESTAMP(3),
    "sentAt" TIMESTAMP(3),
    "error" TEXT,
    "trace" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MetaEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "MetaCampaign_accountId_idx" ON "MetaCampaign"("accountId");

-- CreateIndex
CREATE INDEX "MetaCampaign_projectId_idx" ON "MetaCampaign"("projectId");

-- CreateIndex
CREATE INDEX "MetaAd_campaignId_idx" ON "MetaAd"("campaignId");

-- CreateIndex
CREATE INDEX "MetaAdDay_campaignId_date_idx" ON "MetaAdDay"("campaignId", "date");

-- CreateIndex
CREATE INDEX "MetaAdDay_accountId_date_idx" ON "MetaAdDay"("accountId", "date");

-- CreateIndex
CREATE INDEX "MetaEvent_status_sendAfter_idx" ON "MetaEvent"("status", "sendAfter");

-- CreateIndex
CREATE INDEX "MetaEvent_leadId_idx" ON "MetaEvent"("leadId");

-- CreateIndex
CREATE UNIQUE INDEX "MetaEvent_metaLeadId_stage_key" ON "MetaEvent"("metaLeadId", "stage");

-- CreateIndex
CREATE INDEX "Inquiry_metaCampaignId_idx" ON "Inquiry"("metaCampaignId");

-- AddForeignKey
ALTER TABLE "MetaCampaign" ADD CONSTRAINT "MetaCampaign_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "MetaAdAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MetaCampaign" ADD CONSTRAINT "MetaCampaign_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MetaAd" ADD CONSTRAINT "MetaAd_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "MetaCampaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MetaEvent" ADD CONSTRAINT "MetaEvent_leadId_fkey" FOREIGN KEY ("leadId") REFERENCES "Lead"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Facebook leads already in the system: the ad (and, when Facebook said it, the campaign) that brought each one
UPDATE "Inquiry"
SET "metaAdId" = NULLIF("payload" -> 'meta' ->> 'ad_id', ''),
    "metaCampaignId" = NULLIF("payload" -> 'meta' ->> 'campaign_id', '')
WHERE "externalId" LIKE 'meta:%' AND "payload" -> 'meta' IS NOT NULL;
