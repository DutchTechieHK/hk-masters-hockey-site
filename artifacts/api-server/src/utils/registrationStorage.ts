import { db } from "@workspace/db";
import { sql } from "drizzle-orm";

// ---------------------------------------------------------------------------
// Storage safety net for player registration (same idea as utils/squads.ts).
//
// The registration step adds columns to `players` and
// `membership_interest_submissions` and a new `clubs` table. Drizzle selects
// every column it knows about, so if a deployment ran without
// `pnpm --filter db push`, ordinary member pages and the Notion sync would
// fail on the missing columns. This adds them at start-up. Every statement is
// idempotent and additive, and mirrors
// lib/db/migrations/20261214_player_registration.sql exactly.
// ---------------------------------------------------------------------------

/** Clubs offered in the registration form's pick list until an admin edits the list. */
export const DEFAULT_CLUBS = [
  "HKCC",
  "HKFC",
  "Valley",
  "KCC",
  "Elite",
  "UBSC",
  "Rhino",
  "Khalsa",
  "Aquila",
  "SSSC",
  "Shaheen",
  "Pakistan Association",
  "Recreio",
  "Nanki",
  "Dutch Hockey Club",
  "Discovery Bay",
] as const;

const STATEMENTS = [
  sql`CREATE TABLE IF NOT EXISTS clubs (
    id serial PRIMARY KEY,
    name text NOT NULL,
    sort_order integer NOT NULL DEFAULT 0,
    active boolean NOT NULL DEFAULT true,
    created_at timestamp NOT NULL DEFAULT now(),
    updated_at timestamp NOT NULL DEFAULT now()
  )`,
  sql`CREATE UNIQUE INDEX IF NOT EXISTS clubs_name_lower_unique ON clubs (lower(name))`,
  sql`ALTER TABLE players ADD COLUMN IF NOT EXISTS club_id integer`,
  sql`ALTER TABLE players ADD COLUMN IF NOT EXISTS club_other_name text`,
  sql`ALTER TABLE players ADD COLUMN IF NOT EXISTS current_divisions text[]`,
  sql`DO $$ BEGIN
    ALTER TABLE players ADD CONSTRAINT players_club_id_clubs_id_fk FOREIGN KEY (club_id) REFERENCES clubs(id);
  EXCEPTION WHEN duplicate_object THEN NULL; END $$`,
  sql`ALTER TABLE membership_interest_submissions
    ADD COLUMN IF NOT EXISTS first_name text,
    ADD COLUMN IF NOT EXISTS last_name text,
    ADD COLUMN IF NOT EXISTS date_of_birth text,
    ADD COLUMN IF NOT EXISTS positions text[],
    ADD COLUMN IF NOT EXISTS club_id integer,
    ADD COLUMN IF NOT EXISTS club_other_name text,
    ADD COLUMN IF NOT EXISTS current_divisions text[],
    ADD COLUMN IF NOT EXISTS wants_league_team boolean,
    ADD COLUMN IF NOT EXISTS fee_category_key text,
    ADD COLUMN IF NOT EXISTS fee_amount numeric(10,2),
    ADD COLUMN IF NOT EXISTS interests text[],
    ADD COLUMN IF NOT EXISTS availability text[],
    ADD COLUMN IF NOT EXISTS playing_experience text,
    ADD COLUMN IF NOT EXISTS heard_about_us text,
    ADD COLUMN IF NOT EXISTS applicant_notes text,
    ADD COLUMN IF NOT EXISTS consented_at timestamp,
    ADD COLUMN IF NOT EXISTS consent_version text,
    ADD COLUMN IF NOT EXISTS marketing_opt_in boolean,
    ADD COLUMN IF NOT EXISTS review_status text,
    ADD COLUMN IF NOT EXISTS admin_notes text,
    ADD COLUMN IF NOT EXISTS reviewed_by text,
    ADD COLUMN IF NOT EXISTS review_log jsonb,
    ADD COLUMN IF NOT EXISTS updated_at timestamp,
    ADD COLUMN IF NOT EXISTS registration_key text`,
  sql`DO $$ BEGIN
    ALTER TABLE membership_interest_submissions
      ADD CONSTRAINT membership_interest_submissions_club_id_clubs_id_fk FOREIGN KEY (club_id) REFERENCES clubs(id);
  EXCEPTION WHEN duplicate_object THEN NULL; END $$`,
  sql`CREATE INDEX IF NOT EXISTS membership_interest_submissions_review_status_idx
    ON membership_interest_submissions (season_id, review_status)`,
  sql`CREATE UNIQUE INDEX IF NOT EXISTS membership_interest_submissions_registration_key_unique
    ON membership_interest_submissions (registration_key)`,
];

let storageReady = false;

export function registrationStorageReady(): boolean {
  return storageReady;
}

/**
 * Idempotent. Never throws: a failure is logged and the rest of the app
 * starts as before. Seeds the default clubs only when the list is empty, so
 * an admin's edits are never overwritten.
 */
export async function ensureRegistrationStorage(): Promise<boolean> {
  if (storageReady) return true;
  try {
    await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('hk-masters-registration-storage'))`);
      for (const statement of STATEMENTS) await tx.execute(statement);
      const result = await tx.execute(sql`SELECT count(*)::int AS n FROM clubs`);
      const count = (result.rows[0] as { n?: number } | undefined)?.n ?? 0;
      if (count === 0) {
        for (const [index, name] of DEFAULT_CLUBS.entries()) {
          await tx.execute(sql`INSERT INTO clubs (name, sort_order) VALUES (${name}, ${(index + 1) * 10}) ON CONFLICT DO NOTHING`);
        }
      }
    });
    storageReady = true;
  } catch (error) {
    console.error("[registrations] could not prepare registration storage:", error);
    storageReady = false;
  }
  return storageReady;
}
