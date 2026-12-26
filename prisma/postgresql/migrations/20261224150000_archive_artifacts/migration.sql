-- 原地归档已下线的龙虾产物历史表（无损改名，不删除数据）。
ALTER TABLE IF EXISTS "artifact_thumbnail_jobs" RENAME TO "archived_20261224_artifact_thumbnail_jobs";
ALTER TABLE IF EXISTS "artifact_index_jobs" RENAME TO "archived_20261224_artifact_index_jobs";
ALTER TABLE IF EXISTS "artifact_chunks" RENAME TO "archived_20261224_artifact_chunks";
ALTER TABLE IF EXISTS "artifact_tag_links" RENAME TO "archived_20261224_artifact_tag_links";
ALTER TABLE IF EXISTS "artifacts" RENAME TO "archived_20261224_artifacts";
ALTER TABLE IF EXISTS "artifact_tags" RENAME TO "archived_20261224_artifact_tags";
ALTER TABLE IF EXISTS "artifact_categories" RENAME TO "archived_20261224_artifact_categories";
ALTER TABLE IF EXISTS "artifact_batches" RENAME TO "archived_20261224_artifact_batches";
