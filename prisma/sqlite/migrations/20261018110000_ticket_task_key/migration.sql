-- 工单去重键：接入方自行计算 task_key（同一件待办在多次触发中保持不变）。
-- task_active_key 只在工单仍「活跃」（pending/queued/in_progress）时等于 task_key，
-- 进入终态（completed/failed/rejected/withdrawn）或删除后置为 NULL，
-- 因此同一 task_key 同时最多只有一张活跃工单，终态后允许再次建单。
ALTER TABLE "tickets" ADD COLUMN "task_key" TEXT;
ALTER TABLE "tickets" ADD COLUMN "task_active_key" TEXT;
CREATE INDEX "idx_tickets_task_key" ON "tickets"("task_key");
CREATE UNIQUE INDEX "uq_tickets_task_active_key" ON "tickets"("task_active_key");
