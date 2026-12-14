# HK Masters Hockey — Project Overview

## Architecture

See [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) for a one-page view of the 4 URLs (public site, Decap CMS, player PWA, coach portal), what hosts each one, and what gets rebuilt when you change a folder. Read it first before changing deployment, routing, or anything under `/admin/`.

## What This Is

Two separate web applications managed in a pnpm monorepo:

1. **Public website** (`hk-masters-web`) — the club's public-facing site promoting the MO40 and MO50 teams at the Rotterdam 2026 World Masters Hockey Cup. Live at **hkmastershockey.com**.
2. **Management app** (`hk-masters`) — internal admin tool for managing players, kits, fees, travel, fundraising, sponsors, schedule, logistics, and the Journal moderation queue.
3. **API server** (`api-server`) — shared Express backend used by both apps.

## Deployment Architecture

**IMPORTANT**: There are two separate deployments:

### 1. Public website → Netlify (hkmastershockey.com)
- Code lives here in Replit
- Push to GitHub triggers Netlify build automatically: `git pull -X ours origin main && git push origin main`
- GitHub repo: `https://github.com/DutchTechieHK/hk-masters-hockey-site.git`
- Netlify builds with: `pnpm --filter @workspace/hk-masters-web run build && cp -r artifacts/hk-masters-web/netlify-cms artifacts/hk-masters-web/dist/public/admin` (the second step injects the Decap CMS into `/admin/` on Netlify only)
- Publishes from: `artifacts/hk-masters-web/dist/public`
- Config: `netlify.toml` at project root
- API calls from the public website are **proxied by Netlify** to the Replit deployment (see netlify.toml `[[redirects]]`)

### 2. Management app + API server → Replit deployment
- Replit deployment URL: `https://masters-world-hub.replit.app`
- Contains: management app (hk-masters) and the Express API server
- Deploy via: Replit "Republish" button
- The API at `https://masters-world-hub.replit.app/api/...` is used by the Netlify proxy

### How the proxy works
The `netlify.toml` has a redirect rule: any `/api/*` request to hkmastershockey.com is forwarded server-to-server by Netlify to `https://masters-world-hub.replit.app/api/:splat`. The browser never makes a cross-origin request, so no CORS needed. **Both deployments must be live for the public website to fully function.**

## Stack

- **Monorepo**: pnpm workspaces, Node.js 24
- **Frontend**: React + Vite (both apps), TailwindCSS, Shadcn-style components
- **API**: Express 5, PostgreSQL + Drizzle ORM, Zod validation
- **Public CMS**: The management app's **Website Content** editor manages API-backed public page text. Decap CMS remains available for file-backed content; its source lives in `artifacts/hk-masters-web/netlify-cms/` and is copied into `dist/public/admin/` **only by the Netlify build**. Public JSON files in `artifacts/hk-masters-web/src/content/` provide baked-in fallbacks.
- **Media**: Cloudinary (cloud: `djyvdrhal`, API key: `467487618148569`)
- **Email**: Resend (`RESEND_API_KEY` secret set). Domain hkmastershockey.com not yet verified in Resend — emails fall back to `onboarding@resend.dev`

## Secrets / Environment Variables

- `ADMIN_API_KEY` — protects admin API routes and Journal admin login
- `RESEND_API_KEY` — for sending email notifications on new Journal submissions
- `VITE_CLOUDINARY_UPLOAD_PRESET` — unsigned Cloudinary upload preset for public photo uploads in the Journal contribution form

## Teams

Only **MO40** (Men's Over-40) and **MO50** (Men's Over-50). W35 was fully removed.

### Squads (several per member)

- `squad_memberships` (one row per member, team and season) is the source of truth for who is in a team's squad. A member can be in several squads in one season. Every current team has a squad; the internal "Awaiting Selection" team and the archived Rotterdam teams do not.
- `player_participations.team_id` is kept only as the member's **primary** squad (the one joined first) so older single-team code keeps working. Never write it directly: change squads through `PUT /api/teams/:id/squad/:playerId`, or the helpers in `artifacts/api-server/src/utils/squads.ts` (`syncPrimarySquad`, `removeFromAllSquads`, `removeSquadsOutsideSection`).
- To ask "is this member in team X's squad", use `inSquadOrPrimary(...)` / `currentSquadTeamIds(...)` from `utils/squads.ts`, not `player_participations.team_id = X`.
- Shirt numbers for the current season belong to a squad: they are set in the squad list (`PUT /api/teams/:id/squad/:playerId/shirt-number`, helper `setSquadShirtNumber` in `utils/shirtNumbers.ts`) and stored as the current assignment in the season's league shirt context. A number can only be given to a member of that team's squad, and leaving a squad closes the number (kept in history, with an audit entry) via `endSquadShirtNumbers`. The member profile shows history and records past numbers only.
- `reconcileSquads` runs with `ensureMembershipFoundation` and copies any squad recorded the old way into the squad list. It never removes squads. `ensureSquadStorage` creates the table at start-up if it is missing; without the table the app falls back to one team per member instead of failing.

### Membership categories (several per member)

- `player_categories` (one row per member, season and category) holds the **real** categories a member has. A member can hold several. Awaiting Selection and Trials (`protected` categories) are a **status**: a member has either a status or one or more real categories, never both.
- `players.current_membership_tier` and `player_participations.membership_tier` hold only the **main** category (highest default fee), or the status. Do not write them directly: use `setMemberCategories` in `artifacts/api-server/src/utils/memberCategories.ts`, which also keeps the fee due in step.
- Fee rule: the amount due is the highest default fee among the member's categories. A fee set by hand (amount due differs from that standard) is **kept** when categories change and is flagged in the UI. Payments are never touched.
- API: member records return `membershipCategories` (main first) and `membershipFeeStandard`. Create/update accept `membershipCategories` (the complete list). Bulk edit values: `"key"` replaces, `"add:key"` adds, `"remove:key"` removes.
- `reconcileMemberCategories` runs with `ensureMembershipFoundation`: it copies a category written the old way into the list and re-points the main category. It never changes a fee. `ensureCategoryListStorage` creates the table at start-up if missing; without it the app falls back to one category per member.
- After pulling schema changes from GitHub, run `pnpm --filter db push` in the Shell **before** republishing, otherwise Replit's publish step proposes to drop tables the development database does not have yet.

### Team definition and linked staff

- A team is defined by its **section** (`teams.membership_section`) and the member categories it draws its squad from (`team_categories`). No categories means the whole section is eligible. `teams.category` is no longer edited in the team form; it stays for the Rotterdam archive tags (MO40, MO50) and older code.
- The squad pick list (`GET /api/teams/:id/squad`) only offers members of the section who hold one of the team's categories. Members already in the squad who do not fit stay listed with `categoryMismatch: true`; nobody is removed automatically.
- Manager, assistant manager, coach and captain are members linked in `team_staff` (one person per role per team). API fields: `managerPlayerId`, `assistantManagerPlayerId`, `coachPlayerId`, `captainPlayerId`. The text columns on `teams` (`manager_name`, `coach_name`, ...) are filled from the linked member by `setTeamStaff` and `refreshTeamStaffText` in `artifacts/api-server/src/utils/teamSetup.ts`, so the public site keeps working. Do not write those text columns for a linked role.
- Holding a role never grants staff access. Staff Access stays a separate grant.
- `autoLinkTypedStaffNames` runs at start-up and links a typed name that matches exactly one current member. `ensureTeamSetupStorage` creates the tables if missing; without them teams fall back to typed names and whole-section squads.

### Player registration (replacing the Notion sign-up form)

Plan: `registration/2026-12-14_player-registration-plan` (steps R1 to R6). Step R1 (database + API) and R2 (admin **Registrations** page at `/registrations`: list with status tabs, filters and flags; detail panel with approve / not eligible / duplicate / reopen, answer editing, admin notes, history; CSV export; clubs list manager) are built. R3, the public form at `/register` on the public site, is built but **not linked anywhere** (no menu link; `/join` and the Teams page buttons still go to the Notion form) so both can be tested side by side. Its wording is edited under Website Content → Register; the consent version stored with each registration is `2026-12-v1-<fingerprint of the notice and tick-box texts>`, so editing that wording gives new registrations a new version. The Registrations page has a **Test data** menu that adds or removes six fake `TEST …` registrations (and any member approved from them).

- Registrations are rows in `membership_interest_submissions` with `source = 'web_form'` and a `review_status` of `new`, `approved`, `not_eligible` or `duplicate`. Notion rows (`source = 'notion_join'`) keep `review_status` empty and are handled exactly as before; the Notion sync and the old review panel on the Members page are unchanged, except that the panel no longer lists or edits `web_form` rows.
- **Nobody becomes a member until an admin approves.** Approve creates the member (Awaiting Selection, or Trials when they want the league team) or updates the member with the same email, and sets the amount due from the fee tier they picked (an active, non-status category with a fee). A member who already holds a real category keeps it. Where the member already holds a different value, approval returns `409` with `code: "differences"` and the admin chooses per field (`fieldChoices`); empty member fields are filled in automatically.
- One registration per email per season (`registration_key`): a second submission updates the first and puts it back to `new`.
- `clubs` table: the HK clubs pick list (admin editable, never deleted, `active=false` hides one). Members have `club_id` / `club_other_name` / `current_divisions`.
- API: public `GET /api/registrations/options`, `POST /api/registrations` (consent required, spam trap field `website`, rate limited); admin `GET /api/registrations` (+ `/export.csv`, `/:id`), `PATCH /:id`, `POST /:id/approve`, `/:id/not-eligible`, `/:id/duplicate`, `/:id/reopen`; admin `GET/POST/PATCH /api/clubs`.
- `ensureRegistrationStorage()` (utils/registrationStorage.ts) adds the columns and the clubs table at start-up, mirroring `lib/db/migrations/20261214_player_registration.sql`, so a deployment without `pnpm --filter db push` keeps working.

## Monorepo Structure

```
artifacts/
├── hk-masters-web/     # Public website (React + Vite, static) — also re-deployed as the Player PWA on Replit
│   ├── src/pages/      # Home, About, Teams, Events, Rotterdam2026, Journal, JournalArticle, Media, Sponsors, Contact
│   ├── src/content/    # CMS-managed JSON content files
│   └── netlify-cms/    # Decap CMS (Netlify-only — copied into dist/public/admin/ by netlify.toml; never shipped on Replit)
├── hk-masters/         # Management app (React + Vite, static)
│   └── src/pages/      # Dashboard, Teams, Players, Kits, Travel, Fees, Fundraising, Sponsors, Schedule, Logistics, Journal (admin moderation)
└── api-server/         # Express API (serves /api/...)
    └── src/
        ├── routes/     # contributions, teams, players, kits, fundraising, logistics, health, adminAuth
        └── middleware/ # adminAuth (requireAdminAccess), adminSession (session tokens)
lib/
├── db/                 # Drizzle ORM schema + migrations
├── api-spec/           # OpenAPI spec
├── api-zod/            # Generated Zod schemas
└── api-client-react/   # Generated React Query hooks (Orval)
```

## Routing (dev)

| Path | Artifact |
|------|----------|
| `/` | Management app (hk-masters) |
| `/hk-masters-web/` | Public website |
| `/api/...` | API server |

## Public Website Pages

**CMS convention:** Any new or changed user-facing public website copy must also be exposed in the management app's Website Content editor, represented in the API page-text defaults, and backed by the public site's content fallback. Do not hardcode editable page copy only in a public React component.

1. Home — hero, photo strip, Rotterdam countdown, squad cards, events, sponsors
2. About
3. Teams
4. Events
5. Rotterdam 2026 — squad details, "Next match" widget per team
6. Schedule — fixtures grouped by date, upcoming + results sections (data from `/api/matches`)
7. Journal — community articles/photos feed + contribution form + individual article pages (`/journal/:id`)
8. Media — photo albums (CMS) + "Community Contributions" album auto-populated from approved photo submissions
9. Sponsors
10. Contact
11. My Details (`/my-details/:token`) — player self-service portal: tokenised link from admin opens a pre-filled form to edit travel, passport, emergency contact, kit sizes, dietary and medical info. Admin-locked fields (name, team, shirt#, email, fee) display read-only.

## Journal Feature

Community members can submit articles and photos via the public Journal page. Submissions are reviewed in the Management app's Journal section before appearing publicly.

**Auth model**: Browser login POSTs the `ADMIN_API_KEY` as a password to `POST /api/admin/auth`, receives a session token (stored in localStorage), used as `x-session-token` header. Server-to-server calls use `x-admin-key` header directly.

**Session lifetime**: Admin session tokens use a sliding 12-hour idle timeout with a 30-day absolute cap from creation. Each authenticated request slides the expiry forward to `now + 12h` (capped at `createdAt + 30d`), so coaches stay signed in throughout multi-hour working sessions and across days of regular use, while abandoned sessions still expire after 12h of inactivity and no session can outlive 30 days even with constant use.

**API endpoints**:
- `GET /api/contributions/approved` — public; returns approved submissions
- `GET /api/contributions/approved/:id` — public; single approved article
- `GET /api/contributions` — admin only; all submissions with status filter
- `POST /api/contributions` — public; submit a contribution (triggers Resend email)
- `PUT /api/contributions/:id` — admin only; approve/decline
- `POST /api/admin/auth` — exchange password for session token
- `DELETE /api/admin/auth` — logout
- `GET /api/admin/auth` — check session validity

**Player self-service endpoints** (no auth, token in URL):
- `GET /api/players/self/:token` — returns the SelfPlayer view (no fee data) plus locked context (name/team/shirt/email)
- `PATCH /api/players/self/:token` — updates only the whitelisted editable fields; ignores name/teamId/shirtNumber/email/feePaid attempts
- `players.access_token` (text, unique, nullable) backfilled with `gen_random_uuid()`; new players get one at creation time

## Management App Pages

1. Dashboard — stats, deadlines
2. Teams — MO40 & MO50 with roster
3. Players — full player profiles with kit sizes, passport, fees, flights; "Copy self-service link" button per row generates `${VITE_PUBLIC_SITE_URL}/my-details/<token>`
4. Kits — per-player kit orders with status tracking
5. Fundraising — sponsor/donor records
6. Logistics — Kanban board
7. Journal — admin moderation (login required, session-based)
8. Schedule — match fixtures CRUD (login required); per-team grouping; conditional score inputs based on status
9. Announcements — two tabs: "In-app feed" (pinnable CRUD board for players), "Email players" (bulk email composer with audience selector, recipient preview, confirmation modal, send history table)

## Match Timezones and Operational Scope

- Current Local Masters League & Socials matches use **Hong Kong time (`Asia/Hong_Kong`)** for CSV imports, manual editing, schedule display, and calendar timestamps.
- World Cup 2026 archive matches retain their historical **Rotterdam time (`Europe/Amsterdam`)** presentation.
- New current matches must be classified with the `local_2026_27` operational scope. Archived World Cup matches use `world_cup_2026` and remain read-only.

## Database Tables

- `teams`, `players`, `kits`, `fundraising`, `logistics`
- `contributions` — id, title, author_name, author_email, content_type (article|photo|both), article_body, photo_urls (text[]), status (pending|approved|declined), admin_note, created_at, reviewed_at
- `matches` — id, team_id (FK), opponent, kickoff_at, venue, our_score (nullable), their_score (nullable), status (scheduled|in_progress|final|cancelled), notes, created_at
- `email_blasts` — id, subject, body, audience_type, team_ids (JSON), player_ids (JSON), recipient_count, sent_count, failed_count, sent_by_email, sent_at

## Bulk Email

Admin can send emails to all players, by squad, or selected individuals from Announcements → "Email players" tab.
- Endpoint: `POST /api/players/send-bulk-email` (requireAdminAccess) — body: `{audienceType, teamIds?, playerIds?, subject, body}`
- History: `GET /api/players/email-blasts` — returns last 50 blasts with sent/failed counts
- Email function: `sendBulkAnnouncementEmail()` in `artifacts/api-server/src/utils/email.ts`
- Schema: `lib/db/src/schema/email-blasts.ts`, Zod: `lib/api-zod/src/email-blasts.ts`

## Rotterdam 2026

- Dates: 22 July – 1 August 2026
- "Rotterdam mode" on homepage active until 15 Sep 2026
- Rotterdam content managed via `src/content/rotterdam.json`
