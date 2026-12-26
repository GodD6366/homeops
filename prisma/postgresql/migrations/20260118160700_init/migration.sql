-- CreateEnum
CREATE TYPE "FeedingType" AS ENUM ('breast', 'formula');

-- CreateEnum
CREATE TYPE "DiaperType" AS ENUM ('wet', 'dry', 'mixed');

-- CreateTable
CREATE TABLE "feeding_records" (
    "id" SERIAL NOT NULL,
    "timestamp" BIGINT NOT NULL,
    "amount" DOUBLE PRECISION,
    "type" "FeedingType" NOT NULL,
    "notes" TEXT,
    "created_at" BIGINT NOT NULL DEFAULT (extract(epoch from now()) * 1000)::bigint,

    CONSTRAINT "feeding_records_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "diaper_records" (
    "id" SERIAL NOT NULL,
    "timestamp" BIGINT NOT NULL,
    "type" "DiaperType" NOT NULL,
    "notes" TEXT,
    "created_at" BIGINT NOT NULL DEFAULT (extract(epoch from now()) * 1000)::bigint,

    CONSTRAINT "diaper_records_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "idx_feeding_timestamp" ON "feeding_records"("timestamp");

-- CreateIndex
CREATE INDEX "idx_diaper_timestamp" ON "diaper_records"("timestamp");
