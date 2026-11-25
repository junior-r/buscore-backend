-- Phase 2: protected APK distribution (PROJECT_PROPOSAL §8.4).

-- CreateEnum
CREATE TYPE "ApkChannel" AS ENUM ('STABLE', 'BETA');

-- CreateEnum
CREATE TYPE "ApkReleaseStatus" AS ENUM ('PUBLISHED', 'REJECTED', 'WITHDRAWN');

-- CreateTable
CREATE TABLE "apk_releases" (
    "id" UUID NOT NULL,
    "channel" "ApkChannel" NOT NULL,
    "status" "ApkReleaseStatus" NOT NULL,
    "package_name" VARCHAR(255),
    "version_code" INTEGER,
    "version_name" VARCHAR(64),
    "min_sdk" INTEGER,
    "signing_cert_sha256" CHAR(64),
    "sha256" CHAR(64) NOT NULL,
    "size_bytes" BIGINT NOT NULL,
    "file_path" TEXT,
    "original_filename" VARCHAR(255) NOT NULL,
    "release_notes" TEXT NOT NULL DEFAULT '',
    "min_supported_version_code" INTEGER NOT NULL DEFAULT 0,
    "rejection_reason" VARCHAR(64),
    "rejection_detail" TEXT,
    "uploaded_by" UUID NOT NULL,
    "published_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "apk_releases_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "apk_downloads" (
    "id" UUID NOT NULL,
    "release_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "ip" VARCHAR(64),
    "at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "apk_downloads_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "apk_releases_channel_status_version_code_idx" ON "apk_releases"("channel", "status", "version_code");

-- CreateIndex
CREATE INDEX "apk_downloads_release_id_at_idx" ON "apk_downloads"("release_id", "at");

-- AddForeignKey
ALTER TABLE "apk_downloads" ADD CONSTRAINT "apk_downloads_release_id_fkey" FOREIGN KEY ("release_id") REFERENCES "apk_releases"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- One published release per channel and versionCode (rejected/withdrawn rows may repeat it).
CREATE UNIQUE INDEX "apk_releases_published_version_key" ON "apk_releases" ("channel", "version_code")
  WHERE "status" = 'PUBLISHED';
