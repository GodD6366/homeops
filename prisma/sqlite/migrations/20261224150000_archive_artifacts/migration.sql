-- 原地归档已下线的龙虾产物历史表（无损改名，不删除数据）。
ALTER TABLE "artifact_thumbnail_jobs" RENAME TO "archived_20261224_artifact_thumbnail_jobs";
ALTER TABLE "artifact_index_jobs" RENAME TO "archived_20261224_artifact_index_jobs";
ALTER TABLE "artifact_chunks" RENAME TO "archived_20261224_artifact_chunks";
ALTER TABLE "artifact_tag_links" RENAME TO "archived_20261224_artifact_tag_links";
ALTER TABLE "artifacts" RENAME TO "archived_20261224_artifacts";
ALTER TABLE "artifact_tags" RENAME TO "archived_20261224_artifact_tags";
ALTER TABLE "artifact_categories" RENAME TO "archived_20261224_artifact_categories";
ALTER TABLE "artifact_batches" RENAME TO "archived_20261224_artifact_batches";
