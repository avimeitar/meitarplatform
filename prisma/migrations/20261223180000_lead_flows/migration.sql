-- CreateTable
CREATE TABLE "LeadFlow" (
    "id" TEXT NOT NULL,
    "leadId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "step" INTEGER NOT NULL DEFAULT 0,
    "nextAt" TIMESTAMP(3),
    "startedAt" TIMESTAMP(3) NOT NULL,
    "stopWhy" TEXT,
    "stopNote" TEXT,
    "stoppedAt" TIMESTAMP(3),
    "stoppedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LeadFlow_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "LeadFlow_status_nextAt_idx" ON "LeadFlow"("status", "nextAt");

-- CreateIndex
CREATE INDEX "LeadFlow_leadId_kind_idx" ON "LeadFlow"("leadId", "kind");

-- CreateIndex
CREATE UNIQUE INDEX "LeadFlow_leadId_kind_startedAt_key" ON "LeadFlow"("leadId", "kind", "startedAt");

-- AddForeignKey
ALTER TABLE "LeadFlow" ADD CONSTRAINT "LeadFlow_leadId_fkey" FOREIGN KEY ("leadId") REFERENCES "Lead"("id") ON DELETE CASCADE ON UPDATE CASCADE;

