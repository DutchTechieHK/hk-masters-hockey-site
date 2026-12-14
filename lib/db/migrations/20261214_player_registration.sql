-- Player registration, step R1. Additive only: nothing is removed or renamed.
-- The API applies the same statements at start-up (utils/registrationStorage.ts),
-- so a deployment where `pnpm --filter db push` did not run keeps working.
BEGIN;
CREATE TABLE IF NOT EXISTS clubs (
  id serial PRIMARY KEY,
  name text NOT NULL,
  sort_order integer NOT NULL DEFAULT 0,
  active boolean NOT NULL DEFAULT true,
  created_at timestamp NOT NULL DEFAULT now(),
  updated_at timestamp NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS clubs_name_lower_unique ON clubs (lower(name));

ALTER TABLE players ADD COLUMN IF NOT EXISTS club_id integer;
ALTER TABLE players ADD COLUMN IF NOT EXISTS club_other_name text;
ALTER TABLE players ADD COLUMN IF NOT EXISTS current_divisions text[];
DO $$ BEGIN
  ALTER TABLE players ADD CONSTRAINT players_club_id_clubs_id_fk FOREIGN KEY (club_id) REFERENCES clubs(id);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

ALTER TABLE membership_interest_submissions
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
  ADD COLUMN IF NOT EXISTS registration_key text;
DO $$ BEGIN
  ALTER TABLE membership_interest_submissions
    ADD CONSTRAINT membership_interest_submissions_club_id_clubs_id_fk FOREIGN KEY (club_id) REFERENCES clubs(id);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
CREATE INDEX IF NOT EXISTS membership_interest_submissions_review_status_idx
  ON membership_interest_submissions (season_id, review_status);
CREATE UNIQUE INDEX IF NOT EXISTS membership_interest_submissions_registration_key_unique
  ON membership_interest_submissions (registration_key);
COMMIT;
