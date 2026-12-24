-- Passkeys (WebAuthn): sign in with Windows Hello, Touch ID, Android or a security key.

-- Only the credential's public key is stored; the private key never leaves the authenticator.
CREATE TABLE "passkeys" (
  "id" UUID NOT NULL,
  "user_id" UUID NOT NULL,
  "credential_id" VARCHAR(1024) NOT NULL,
  "public_key" BYTEA NOT NULL,
  "counter" BIGINT NOT NULL DEFAULT 0,
  "transports" TEXT[],
  "device_type" VARCHAR(16) NOT NULL,
  "backed_up" BOOLEAN NOT NULL,
  "name" VARCHAR(80) NOT NULL,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "last_used_at" TIMESTAMPTZ(3),
  CONSTRAINT "passkeys_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "passkeys_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "passkeys_credential_id_key" ON "passkeys"("credential_id");
CREATE INDEX "passkeys_user_id_idx" ON "passkeys"("user_id");

-- Single-use challenges: consumed by DELETE ... RETURNING, so a response can be verified once.
CREATE TABLE "webauthn_challenges" (
  "id" UUID NOT NULL,
  "purpose" VARCHAR(16) NOT NULL,
  "challenge" VARCHAR(128) NOT NULL,
  "user_id" UUID,
  "expires_at" TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT "webauthn_challenges_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "webauthn_challenges_purpose_check" CHECK ("purpose" IN ('REGISTER', 'SIGN_IN'))
);
CREATE INDEX "webauthn_challenges_expires_at_idx" ON "webauthn_challenges"("expires_at");
