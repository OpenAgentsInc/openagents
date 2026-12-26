-- Coalesce forward-only schema dump (`coalesce schema:dump`)

CREATE TABLE IF NOT EXISTS "_effuse_migrations" (
  "id" VARCHAR(191) PRIMARY KEY,
  "batch" INTEGER NOT NULL,
  "checksum" VARCHAR(64) NOT NULL,
  "applied_at" VARCHAR(64) NOT NULL
);

CREATE TABLE IF NOT EXISTS "chirps" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "author_id" TEXT NOT NULL,
  "author_handle" TEXT NOT NULL,
  "body" TEXT NOT NULL,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS "idx_chirps_created_cursor"
  ON "chirps" ("created_at" DESC, "id" DESC);
