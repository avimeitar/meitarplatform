-- Tasks and history copied from Fireberry carry its id, so copying again never adds them twice.
ALTER TABLE "Activity" ADD COLUMN "externalId" TEXT;
ALTER TABLE "Task" ADD COLUMN "externalId" TEXT;
CREATE UNIQUE INDEX "Activity_externalId_key" ON "Activity"("externalId");
CREATE UNIQUE INDEX "Task_externalId_key" ON "Task"("externalId");
