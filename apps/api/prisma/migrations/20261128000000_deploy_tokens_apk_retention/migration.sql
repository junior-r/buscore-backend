-- Phase E: machine credentials for CI (apk:publish only) and APK retention.

-- Revocable deploy tokens. Only the SHA-256 of the token is stored; `prefix` identifies it in lists.
CREATE TABLE "deploy_tokens" (
  "id" UUID NOT NULL,
  "name" VARCHAR(80) NOT NULL,
  "prefix" VARCHAR(16) NOT NULL,
  "token_hash" CHAR(64) NOT NULL,
  "scopes" TEXT[] NOT NULL,
  "created_by" UUID NOT NULL,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "last_used_at" TIMESTAMPTZ(3),
  "revoked_at" TIMESTAMPTZ(3),
  CONSTRAINT "deploy_tokens_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "deploy_tokens_scopes_check" CHECK ("scopes" <@ ARRAY['apk:publish']::TEXT[] AND cardinality("scopes") > 0),
  CONSTRAINT "deploy_tokens_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "deploy_tokens_token_hash_key" ON "deploy_tokens"("token_hash");

-- Older published APKs beyond the retention window: listed nowhere, binary deleted.
ALTER TYPE "ApkReleaseStatus" ADD VALUE 'ARCHIVED';
ALTER TABLE "apk_releases" ADD COLUMN "archived_at" TIMESTAMPTZ(3);
