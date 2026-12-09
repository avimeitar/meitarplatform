-- AlterTable
ALTER TABLE "Lead" ADD COLUMN     "consentAt" TIMESTAMP(3),
ADD COLUMN     "consentFrom" TEXT,
ADD COLUMN     "optOutAt" TIMESTAMP(3),
ADD COLUMN     "optOutHow" TEXT;

-- CreateTable
CREATE TABLE "WaTemplate" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "language" TEXT NOT NULL DEFAULT 'he',
    "title" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "metaId" TEXT,
    "headerKind" TEXT NOT NULL DEFAULT 'none',
    "header" TEXT,
    "body" TEXT NOT NULL,
    "footer" TEXT,
    "buttons" JSONB NOT NULL DEFAULT '[]',
    "examples" JSONB NOT NULL DEFAULT '{}',
    "reason" TEXT,
    "categoryWas" TEXT,
    "submittedAt" TIMESTAMP(3),
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WaTemplate_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Broadcast" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "templateId" TEXT,
    "audience" JSONB NOT NULL DEFAULT '{}',
    "skipRecent" BOOLEAN NOT NULL DEFAULT true,
    "fill" JSONB NOT NULL DEFAULT '{}',
    "sendAt" TIMESTAMP(3),
    "confirmedAt" TIMESTAMP(3),
    "confirmedById" TEXT,
    "startedAt" TIMESTAMP(3),
    "finishedAt" TIMESTAMP(3),
    "pausedWhy" TEXT,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Broadcast_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BroadcastRecipient" (
    "id" TEXT NOT NULL,
    "broadcastId" TEXT NOT NULL,
    "leadId" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'QUEUED',
    "params" JSONB,
    "waId" TEXT,
    "errorCode" INTEGER,
    "error" TEXT,
    "tries" INTEGER NOT NULL DEFAULT 0,
    "nextTryAt" TIMESTAMP(3),
    "sentAt" TIMESTAMP(3),
    "deliveredAt" TIMESTAMP(3),
    "readAt" TIMESTAMP(3),
    "repliedAt" TIMESTAMP(3),
    "optedOutAt" TIMESTAMP(3),

    CONSTRAINT "BroadcastRecipient_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WaChat" (
    "id" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "leadId" TEXT,
    "profileName" TEXT,
    "lastInAt" TIMESTAMP(3),
    "lastAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "preview" TEXT,
    "unread" INTEGER NOT NULL DEFAULT 0,
    "listed" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WaChat_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WaMessage" (
    "id" TEXT NOT NULL,
    "chatId" TEXT NOT NULL,
    "direction" TEXT NOT NULL,
    "waId" TEXT,
    "kind" TEXT NOT NULL,
    "text" TEXT NOT NULL DEFAULT '',
    "templateId" TEXT,
    "header" TEXT,
    "footer" TEXT,
    "buttons" TEXT[],
    "replyTo" TEXT,
    "mediaId" TEXT,
    "mediaType" TEXT,
    "mediaName" TEXT,
    "status" TEXT NOT NULL DEFAULT 'SENT',
    "errorCode" INTEGER,
    "error" TEXT,
    "userId" TEXT,
    "broadcastId" TEXT,
    "deliveredAt" TIMESTAMP(3),
    "readAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WaMessage_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "WaTemplate_metaId_key" ON "WaTemplate"("metaId");

-- CreateIndex
CREATE UNIQUE INDEX "WaTemplate_name_language_key" ON "WaTemplate"("name", "language");

-- CreateIndex
CREATE INDEX "Broadcast_status_idx" ON "Broadcast"("status");

-- CreateIndex
CREATE INDEX "Broadcast_createdAt_idx" ON "Broadcast"("createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "BroadcastRecipient_waId_key" ON "BroadcastRecipient"("waId");

-- CreateIndex
CREATE INDEX "BroadcastRecipient_broadcastId_status_idx" ON "BroadcastRecipient"("broadcastId", "status");

-- CreateIndex
CREATE INDEX "BroadcastRecipient_leadId_sentAt_idx" ON "BroadcastRecipient"("leadId", "sentAt");

-- CreateIndex
CREATE INDEX "BroadcastRecipient_status_nextTryAt_idx" ON "BroadcastRecipient"("status", "nextTryAt");

-- CreateIndex
CREATE UNIQUE INDEX "BroadcastRecipient_broadcastId_leadId_key" ON "BroadcastRecipient"("broadcastId", "leadId");

-- CreateIndex
CREATE UNIQUE INDEX "WaChat_phone_key" ON "WaChat"("phone");

-- CreateIndex
CREATE UNIQUE INDEX "WaChat_leadId_key" ON "WaChat"("leadId");

-- CreateIndex
CREATE INDEX "WaChat_listed_lastAt_idx" ON "WaChat"("listed", "lastAt");

-- CreateIndex
CREATE UNIQUE INDEX "WaMessage_waId_key" ON "WaMessage"("waId");

-- CreateIndex
CREATE INDEX "WaMessage_chatId_createdAt_idx" ON "WaMessage"("chatId", "createdAt");

-- CreateIndex
CREATE INDEX "WaMessage_broadcastId_idx" ON "WaMessage"("broadcastId");

-- CreateIndex
CREATE INDEX "Lead_lastActivityAt_idx" ON "Lead"("lastActivityAt");

-- AddForeignKey
ALTER TABLE "Broadcast" ADD CONSTRAINT "Broadcast_templateId_fkey" FOREIGN KEY ("templateId") REFERENCES "WaTemplate"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BroadcastRecipient" ADD CONSTRAINT "BroadcastRecipient_broadcastId_fkey" FOREIGN KEY ("broadcastId") REFERENCES "Broadcast"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BroadcastRecipient" ADD CONSTRAINT "BroadcastRecipient_leadId_fkey" FOREIGN KEY ("leadId") REFERENCES "Lead"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WaChat" ADD CONSTRAINT "WaChat_leadId_fkey" FOREIGN KEY ("leadId") REFERENCES "Lead"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WaMessage" ADD CONSTRAINT "WaMessage_chatId_fkey" FOREIGN KEY ("chatId") REFERENCES "WaChat"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- clients who already agreed to marketing messages: when is not known, so the day they came in
UPDATE "Lead" SET "consentAt" = "createdAt", "consentFrom" = 'קודם לוואטסאפ העסקי' WHERE "consent" = true AND "consentAt" IS NULL;

-- sales managers may answer on the business number, send broadcasts and word templates
UPDATE "Role" SET "permissions" = array_append("permissions", 'whatsapp.chat')
WHERE "key" = 'manager' AND NOT ('whatsapp.chat' = ANY("permissions"));
UPDATE "Role" SET "permissions" = array_append("permissions", 'whatsapp.send')
WHERE "key" = 'manager' AND NOT ('whatsapp.send' = ANY("permissions"));
UPDATE "Role" SET "permissions" = array_append("permissions", 'whatsapp.templates')
WHERE "key" = 'manager' AND NOT ('whatsapp.templates' = ANY("permissions"));
