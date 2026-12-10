-- CreateTable
CREATE TABLE "ActiveSpan" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "startAt" TIMESTAMP(3) NOT NULL,
    "endAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ActiveSpan_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ActiveSpan_userId_endAt_idx" ON "ActiveSpan"("userId", "endAt");

-- AddForeignKey
ALTER TABLE "ActiveSpan" ADD CONSTRAINT "ActiveSpan_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;
