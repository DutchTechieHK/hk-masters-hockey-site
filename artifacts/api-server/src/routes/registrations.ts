import { Router, type Request, type Response, type NextFunction } from "express";
import crypto from "crypto";
import rateLimit from "express-rate-limit";
import { z } from "zod";
import {
  db,
  clubsTable,
  membershipCategoriesTable,
  membershipInterestSubmissionsTable,
  playerParticipationsTable,
  playersTable,
} from "@workspace/db";
import { and, asc, desc, eq, inArray, isNotNull, sql } from "drizzle-orm";
import { requireAdminAccess } from "../middleware/adminAuth";
import { getSessionLabel } from "../middleware/adminSession";
import { ensureMembershipFoundation } from "./players";
import { ensureHoldingTeam } from "../lib/notionMemberSync";
import { pageTextsFor } from "./site-content";
import { addTestRegistrations, removeTestRegistrations } from "../utils/registrationTestData";
import { categoryKeysByPlayer, setMemberCategories } from "../utils/memberCategories";
import { CategoryError, lockCategories } from "../utils/membershipCategories";
import {
  AVAILABILITY_OPTIONS,
  CURRENT_CONSENT_VERSION,
  DIVISION_OPTIONS,
  INTEREST_OPTIONS,
  MASTERS_MIN_AGE,
  POSITION_OPTIONS,
  PROFILE_FIELDS,
  REGISTRATION_SOURCE,
  REVIEW_STATUSES,
  ageOn,
  appendLog,
  blankFieldsOnly,
  fullName,
  planProfileUpdate,
  profileDifferences,
  publicRegistrationBody,
  registrationAnswers,
  registrationKey,
  toCsv,
  type MemberProfileValues,
  type ProfileField,
  type RegistrationAnswers,
  type RegistrationProfileValues,
} from "../utils/registrations";

/**
 * Player registration API (step R1 of the registration plan).
 *
 * Public:
 *   GET  /api/registrations/options   pick lists for the form
 *   POST /api/registrations           submit a registration (nothing becomes a member yet)
 * Admin:
 *   GET   /api/registrations                 list for the current season, with flags
 *   GET   /api/registrations/export.csv      same list as CSV
 *   GET   /api/registrations/:id             full detail, matching members, differences
 *   PATCH /api/registrations/:id             edit answers / admin notes
 *   POST  /api/registrations/:id/approve     create or update the member
 *   POST  /api/registrations/:id/not-eligible
 *   POST  /api/registrations/:id/duplicate   link to an existing member, fill only blanks
 *   POST  /api/registrations/:id/reopen      back to "new" (not for approved)
 *   POST / DELETE /api/registrations/test-data   add / remove fake "TEST" registrations
 *
 * Registrations live in membership_interest_submissions with source
 * "web_form". Rows from the Notion sync (source "notion_join") are untouched.
 */

const router = Router();
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Submission = typeof membershipInterestSubmissionsTable.$inferSelect;
type Player = typeof playersTable.$inferSelect;

class RegistrationError extends Error {
  constructor(public status: number, message: string, public details?: Record<string, unknown>) { super(message); }
}

const noStore = (_req: Request, res: Response, next: NextFunction) => {
  res.set("Cache-Control", "private, no-store");
  next();
};

// ---------------------------------------------------------------------------
// Shared lookups
// ---------------------------------------------------------------------------
async function currentSeasonId(tx?: Tx): Promise<number> {
  return (await ensureMembershipFoundation(tx)).currentSeasonId;
}

async function clubNames(reader: Pick<typeof db, "select"> = db): Promise<Map<number, string>> {
  const rows = await reader.select({ id: clubsTable.id, name: clubsTable.name }).from(clubsTable);
  return new Map(rows.map((row) => [row.id, row.name]));
}

/** Fee tiers offered on the form: active, non-status categories that have a fee, cheapest first. */
async function feeTiers(reader: Pick<typeof db, "select"> = db) {
  const rows = await reader.select().from(membershipCategoriesTable)
    .where(and(eq(membershipCategoriesTable.retired, false), eq(membershipCategoriesTable.protected, false),
      isNotNull(membershipCategoriesTable.defaultFee)));
  return rows
    .map((row) => ({ key: row.key, name: row.name, fee: Number(row.defaultFee) }))
    .sort((a, b) => a.fee - b.fee || a.name.localeCompare(b.name));
}

async function checkReferences(answers: RegistrationAnswers, reader: Pick<typeof db, "select"> = db) {
  const tier = (await feeTiers(reader)).find((row) => row.key === answers.feeCategoryKey);
  if (!tier) throw new RegistrationError(400, "Choose one of the membership fees shown.", { field: "feeCategoryKey" });
  if (answers.clubId != null) {
    const [club] = await reader.select().from(clubsTable).where(eq(clubsTable.id, answers.clubId));
    if (!club || !club.active) throw new RegistrationError(400, "Choose a club from the list, or type its name under Other.", { field: "clubId" });
  }
  return tier;
}

function answerColumns(answers: RegistrationAnswers, feeAmount: number) {
  return {
    submittedName: fullName(answers.firstName, answers.lastName),
    submittedEmail: answers.email,
    submittedPhone: answers.phone,
    membershipSection: answers.membershipSection,
    membershipTier: answers.wantsLeagueTeam ? "trials" : "awaiting_selection",
    firstName: answers.firstName,
    lastName: answers.lastName,
    dateOfBirth: answers.dateOfBirth,
    positions: answers.positions,
    clubId: answers.clubId,
    clubOtherName: answers.clubId != null ? null : answers.clubOtherName,
    currentDivisions: answers.currentDivisions,
    wantsLeagueTeam: answers.wantsLeagueTeam,
    feeCategoryKey: answers.feeCategoryKey,
    feeAmount: feeAmount.toFixed(2),
    interests: answers.interests,
    availability: answers.availability,
    playingExperience: answers.playingExperience,
    heardAboutUs: answers.heardAboutUs,
    applicantNotes: answers.applicantNotes,
  };
}

function answersOf(row: Submission): Record<string, unknown> {
  return {
    firstName: row.firstName ?? "",
    lastName: row.lastName ?? "",
    email: row.submittedEmail,
    phone: row.submittedPhone ?? "",
    membershipSection: row.membershipSection,
    dateOfBirth: row.dateOfBirth ?? "",
    positions: row.positions ?? [],
    clubId: row.clubId,
    clubOtherName: row.clubOtherName,
    currentDivisions: row.currentDivisions ?? [],
    wantsLeagueTeam: row.wantsLeagueTeam ?? false,
    feeCategoryKey: row.feeCategoryKey ?? "",
    interests: row.interests ?? [],
    availability: row.availability ?? [],
    playingExperience: row.playingExperience,
    heardAboutUs: row.heardAboutUs,
    applicantNotes: row.applicantNotes,
  };
}

function registrationProfile(row: Submission): RegistrationProfileValues {
  return {
    firstName: row.firstName, lastName: row.lastName, submittedName: row.submittedName,
    submittedPhone: row.submittedPhone, dateOfBirth: row.dateOfBirth, positions: row.positions,
    membershipSection: row.membershipSection, clubId: row.clubId, clubOtherName: row.clubOtherName,
    currentDivisions: row.currentDivisions,
  };
}

function memberProfile(player: Player): MemberProfileValues {
  return {
    name: player.name, phone: player.phone, dateOfBirth: player.dateOfBirth, position: player.position,
    currentMembershipSection: player.currentMembershipSection, clubId: player.clubId,
    clubOtherName: player.clubOtherName, currentDivisions: player.currentDivisions,
  };
}

/** Member columns to write for the chosen profile fields. */
function memberUpdates(row: Submission, fields: ProfileField[]): Partial<typeof playersTable.$inferInsert> {
  const updates: Partial<typeof playersTable.$inferInsert> = {};
  for (const field of fields) {
    if (field === "name") updates.name = fullName(row.firstName, row.lastName) || row.submittedName;
    else if (field === "phone") updates.phone = row.submittedPhone;
    else if (field === "dateOfBirth") updates.dateOfBirth = row.dateOfBirth;
    else if (field === "position") updates.position = (row.positions ?? []).join(", ") || null;
    else if (field === "membershipSection") updates.currentMembershipSection = row.membershipSection;
    else if (field === "club") { updates.clubId = row.clubId; updates.clubOtherName = row.clubId != null ? null : row.clubOtherName; }
    else if (field === "currentDivisions") updates.currentDivisions = row.currentDivisions;
  }
  return updates;
}

async function reviewerName(req: Request): Promise<string> {
  const token = req.headers["x-session-token"];
  if (typeof token === "string" && token) return (await getSessionLabel(token)) ?? "Admin";
  return "Admin key";
}

async function membersWithEmail(email: string, reader: Pick<typeof db, "select"> = db) {
  return reader.select().from(playersTable)
    .where(sql`lower(trim(${playersTable.email})) = ${email.trim().toLowerCase()}`)
    .orderBy(asc(playersTable.id));
}

// ---------------------------------------------------------------------------
// Public: options and submission
// ---------------------------------------------------------------------------
// Requests reach the API through the Netlify proxy, so the connection address
// is the proxy's. Limit by email (as player login does), by the visitor
// address Netlify passes on when present, and overall as a backstop.
function visitorKey(req: Request): string {
  const header = req.headers["x-nf-client-connection-ip"] ?? req.headers["x-forwarded-for"];
  const value = Array.isArray(header) ? header[0] : header;
  return (value?.split(",")[0]?.trim() || req.ip || "unknown").toLowerCase();
}
function emailKey(req: Request): string {
  const answers = (req.body as { answers?: { email?: unknown } } | undefined)?.answers;
  return typeof answers?.email === "string" ? answers.email.trim().toLowerCase() || "unknown" : "unknown";
}
const limiterOptions = {
  windowMs: 60 * 60 * 1000, standardHeaders: true, legacyHeaders: false, validate: false,
  message: { error: "Too many registrations from here. Please try again in an hour." },
} as const;
const perEmailLimiter = rateLimit({ ...limiterOptions, limit: 5, keyGenerator: emailKey });
const perVisitorLimiter = rateLimit({ ...limiterOptions, limit: 10, keyGenerator: visitorKey });
const overallLimiter = rateLimit({ ...limiterOptions, limit: 200, keyGenerator: () => "all" });

router.get("/options", async (_req, res) => {
  const [clubs, tiers] = await Promise.all([
    db.select({ id: clubsTable.id, name: clubsTable.name }).from(clubsTable)
      .where(eq(clubsTable.active, true)).orderBy(asc(clubsTable.sortOrder), asc(clubsTable.name)),
    feeTiers(),
  ]);
  res.set("Cache-Control", "public, max-age=300");
  res.json({
    clubs,
    feeTiers: tiers,
    positions: POSITION_OPTIONS,
    divisions: DIVISION_OPTIONS,
    availability: AVAILABILITY_OPTIONS,
    interests: INTEREST_OPTIONS,
    consentVersion: CURRENT_CONSENT_VERSION,
    mastersMinimumAge: MASTERS_MIN_AGE,
  });
});

/**
 * Which consent wording the person saw: the base version plus a short
 * fingerprint of the notice and tick-box texts as they are on the site now.
 * Editing that wording in Website Content gives new registrations a new version.
 */
export async function currentConsentVersion(): Promise<string> {
  const texts = await pageTextsFor("register");
  const wording = JSON.stringify([texts.notice_text ?? "", texts.consent_label ?? "", texts.marketing_label ?? ""]);
  const fingerprint = crypto.createHash("sha256").update(wording).digest("hex").slice(0, 8);
  return `${CURRENT_CONSENT_VERSION}-${fingerprint}`;
}

router.post("/", overallLimiter, perVisitorLimiter, perEmailLimiter, async (req, res) => {
  const body = publicRegistrationBody.parse(req.body);
  // Spam trap: pretend it worked, store nothing.
  if (body.website && body.website.trim()) {
    res.status(201).json({ status: "received" });
    return;
  }
  const answers = registrationAnswers.parse(body.answers);
  await saveRegistration(answers, { consentVersion: await currentConsentVersion(), marketingOptIn: body.marketingOptIn });
  res.status(201).json({ status: "received" });
});

/**
 * Store one registration exactly as the public form does: a new row, or an
 * update of this season's row with the same email. Also used by the
 * test-registrations script.
 */
export async function saveRegistration(
  answers: RegistrationAnswers,
  options: { consentVersion?: string; marketingOptIn?: boolean; now?: Date } = {},
): Promise<void> {
  const now = options.now ?? new Date();
  const body = { consentVersion: options.consentVersion, marketingOptIn: options.marketingOptIn ?? false };
  await db.transaction(async (tx) => {
    const seasonId = await currentSeasonId(tx);
    const tier = await checkReferences(answers, tx);
    const key = registrationKey(seasonId, answers.email);
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`registration:${key}`}))`);
    const [existing] = await tx.select().from(membershipInterestSubmissionsTable)
      .where(eq(membershipInterestSubmissionsTable.registrationKey, key)).for("update");
    const values = {
      ...answerColumns(answers, tier.fee),
      consentedAt: now,
      consentVersion: body.consentVersion || CURRENT_CONSENT_VERSION,
      marketingOptIn: body.marketingOptIn,
      updatedAt: now,
    };
    if (existing) {
      // Same email again this season: update the first registration and send it back for review.
      await tx.update(membershipInterestSubmissionsTable).set({
        ...values,
        reviewStatus: "new",
        matchStatus: "pending",
        reviewLog: appendLog(existing.reviewLog, {
          by: "Applicant", action: "resubmitted",
          ...(existing.reviewStatus !== "new" ? { note: `Was ${existing.reviewStatus}` } : {}),
        }),
      }).where(eq(membershipInterestSubmissionsTable.id, existing.id));
    } else {
      await tx.insert(membershipInterestSubmissionsTable).values({
        ...values,
        seasonId,
        source: REGISTRATION_SOURCE,
        externalId: crypto.randomUUID(),
        registrationKey: key,
        matchStatus: "pending",
        reviewStatus: "new",
        submittedAt: now,
        reviewLog: appendLog([], { by: "Applicant", action: "submitted", at: now }),
      });
    }
  });
}

// ---------------------------------------------------------------------------
// Admin
// ---------------------------------------------------------------------------
const adminRouter = Router();
adminRouter.use(requireAdminAccess, noStore);

const listQuery = z.object({
  status: z.enum(REVIEW_STATUSES).optional(),
  section: z.enum(["men", "women"]).optional(),
  clubId: z.coerce.number().int().positive().optional(),
  wantsLeagueTeam: z.enum(["true", "false"]).optional().transform((v) => (v == null ? undefined : v === "true")),
});

type Flags = { under35: boolean; existingMember: boolean; sharedEmail: boolean; possibleDuplicate: boolean };

async function listRows(filters: z.infer<typeof listQuery>) {
  const seasonId = await currentSeasonId();
  const conditions = [
    eq(membershipInterestSubmissionsTable.seasonId, seasonId),
    eq(membershipInterestSubmissionsTable.source, REGISTRATION_SOURCE),
  ];
  if (filters.status) conditions.push(eq(membershipInterestSubmissionsTable.reviewStatus, filters.status));
  if (filters.section) conditions.push(eq(membershipInterestSubmissionsTable.membershipSection, filters.section));
  if (filters.clubId) conditions.push(eq(membershipInterestSubmissionsTable.clubId, filters.clubId));
  if (filters.wantsLeagueTeam !== undefined) conditions.push(eq(membershipInterestSubmissionsTable.wantsLeagueTeam, filters.wantsLeagueTeam));
  const rows = await db.select().from(membershipInterestSubmissionsTable)
    .where(and(...conditions)).orderBy(desc(membershipInterestSubmissionsTable.submittedAt));
  if (rows.length === 0) return { rows: [], flags: new Map<number, Flags>(), clubs: await clubNames() };

  const emails = [...new Set(rows.map((row) => row.submittedEmail.toLowerCase()))];
  const emailMatches = await db.select({ email: sql<string>`lower(trim(${playersTable.email}))`, count: sql<number>`count(*)::int` })
    .from(playersTable).where(inArray(sql`lower(trim(${playersTable.email}))`, emails))
    .groupBy(sql`lower(trim(${playersTable.email}))`);
  const emailCount = new Map(emailMatches.map((row) => [row.email, Number(row.count)]));
  // Same name and date of birth under a different email: a member, or another registration this season.
  const nameDob = rows.filter((row) => row.dateOfBirth).map((row) => `${row.submittedName.trim().toLowerCase()}|${row.dateOfBirth}`);
  const memberNameDob = nameDob.length === 0 ? [] : await db.select({
    key: sql<string>`lower(trim(${playersTable.name})) || '|' || ${playersTable.dateOfBirth}`,
    email: sql<string>`lower(trim(${playersTable.email}))`,
  }).from(playersTable).where(inArray(sql`lower(trim(${playersTable.name})) || '|' || ${playersTable.dateOfBirth}`, nameDob));
  const allThisSeason = await db.select({
    id: membershipInterestSubmissionsTable.id, name: membershipInterestSubmissionsTable.submittedName,
    dob: membershipInterestSubmissionsTable.dateOfBirth, email: membershipInterestSubmissionsTable.submittedEmail,
  }).from(membershipInterestSubmissionsTable).where(and(
    eq(membershipInterestSubmissionsTable.seasonId, seasonId),
    eq(membershipInterestSubmissionsTable.source, REGISTRATION_SOURCE),
  ));

  const flags = new Map<number, Flags>();
  for (const row of rows) {
    const email = row.submittedEmail.toLowerCase();
    const key = `${row.submittedName.trim().toLowerCase()}|${row.dateOfBirth}`;
    const age = ageOn(row.dateOfBirth);
    flags.set(row.id, {
      under35: age != null && age < MASTERS_MIN_AGE,
      existingMember: (emailCount.get(email) ?? 0) > 0,
      sharedEmail: (emailCount.get(email) ?? 0) > 1,
      possibleDuplicate: Boolean(row.dateOfBirth) && (
        memberNameDob.some((m) => m.key === key && m.email !== email) ||
        allThisSeason.some((other) => other.id !== row.id && other.dob === row.dateOfBirth &&
          other.name.trim().toLowerCase() === row.submittedName.trim().toLowerCase() &&
          other.email.toLowerCase() !== email)
      ),
    });
  }
  return { rows, flags, clubs: await clubNames() };
}

function summary(row: Submission, flags: Flags | undefined, clubs: Map<number, string>) {
  return {
    id: row.id,
    firstName: row.firstName,
    lastName: row.lastName,
    name: row.submittedName,
    email: row.submittedEmail,
    phone: row.submittedPhone,
    membershipSection: row.membershipSection,
    dateOfBirth: row.dateOfBirth,
    age: ageOn(row.dateOfBirth),
    positions: row.positions ?? [],
    clubId: row.clubId,
    clubName: row.clubId != null ? clubs.get(row.clubId) ?? null : row.clubOtherName,
    clubIsOther: row.clubId == null,
    currentDivisions: row.currentDivisions ?? [],
    wantsLeagueTeam: row.wantsLeagueTeam,
    feeCategoryKey: row.feeCategoryKey,
    feeAmount: row.feeAmount == null ? null : Number(row.feeAmount),
    reviewStatus: row.reviewStatus,
    matchedPlayerId: row.matchedPlayerId,
    submittedAt: row.submittedAt.toISOString(),
    updatedAt: row.updatedAt?.toISOString() ?? null,
    reviewedAt: row.reviewedAt?.toISOString() ?? null,
    reviewedBy: row.reviewedBy,
    flags: flags ?? { under35: false, existingMember: false, sharedEmail: false, possibleDuplicate: false },
  };
}

adminRouter.get("/", async (req, res) => {
  const { rows, flags, clubs } = await listRows(listQuery.parse(req.query));
  res.json(rows.map((row) => summary(row, flags.get(row.id), clubs)));
});

adminRouter.get("/export.csv", async (req, res) => {
  const { rows, flags, clubs } = await listRows(listQuery.parse(req.query));
  const header = [
    "ID", "Status", "Submitted", "First name", "Last name", "Email", "Phone", "Section", "Date of birth", "Age",
    "Positions", "Club", "Current divisions", "Wants league team", "Fee tier", "Fee (HK$)", "Interests",
    "Availability", "Playing experience", "Heard about us", "Applicant notes", "Marketing opt-in",
    "Consented at", "Consent version", "Existing member", "Possible duplicate", "Under 35", "Admin notes",
  ];
  const data = rows.map((row) => {
    const s = summary(row, flags.get(row.id), clubs);
    return [
      row.id, row.reviewStatus, s.submittedAt, row.firstName, row.lastName, row.submittedEmail, row.submittedPhone,
      row.membershipSection === "women" ? "Ladies" : row.membershipSection === "men" ? "Mens" : row.membershipSection,
      row.dateOfBirth, s.age, row.positions, s.clubName, row.currentDivisions,
      row.wantsLeagueTeam ? "Yes" : "No", row.feeCategoryKey, s.feeAmount, row.interests, row.availability,
      row.playingExperience, row.heardAboutUs, row.applicantNotes, row.marketingOptIn ? "Yes" : "No",
      row.consentedAt?.toISOString(), row.consentVersion, s.flags.existingMember ? "Yes" : "No",
      s.flags.possibleDuplicate ? "Yes" : "No", s.flags.under35 ? "Yes" : "No", row.adminNotes,
    ];
  });
  const date = new Date().toISOString().slice(0, 10);
  res.set("Content-Type", "text/csv; charset=utf-8");
  res.set("Content-Disposition", `attachment; filename="${date}_registrations.csv"`);
  res.send(`﻿${toCsv(header, data)}`);
});

const idParam = z.object({ id: z.coerce.number().int().positive() });

async function loadRegistration(id: number, reader: Pick<typeof db, "select"> = db): Promise<Submission> {
  const [row] = await reader.select().from(membershipInterestSubmissionsTable)
    .where(and(eq(membershipInterestSubmissionsTable.id, id), eq(membershipInterestSubmissionsTable.source, REGISTRATION_SOURCE)));
  if (!row) throw new RegistrationError(404, "Registration not found.");
  return row;
}

async function detail(row: Submission) {
  const { flags, clubs } = await listRows({});
  const members = await membersWithEmail(row.submittedEmail);
  const linked = row.matchedPlayerId && !members.some((m) => m.id === row.matchedPlayerId)
    ? await db.select().from(playersTable).where(eq(playersTable.id, row.matchedPlayerId))
    : [];
  const describe = (player: Player) => ({
    id: player.id,
    name: player.name,
    email: player.email,
    memberStatus: player.memberStatus,
    membershipSection: player.currentMembershipSection,
    membershipTier: player.currentMembershipTier,
    differences: profileDifferences(registrationProfile(row), memberProfile(player), clubs),
  });
  return {
    ...summary(row, flags.get(row.id), clubs),
    clubOtherName: row.clubOtherName,
    interests: row.interests ?? [],
    availability: row.availability ?? [],
    playingExperience: row.playingExperience,
    heardAboutUs: row.heardAboutUs,
    applicantNotes: row.applicantNotes,
    consent: {
      consentedAt: row.consentedAt?.toISOString() ?? null,
      consentVersion: row.consentVersion,
      marketingOptIn: row.marketingOptIn ?? false,
    },
    adminNotes: row.adminNotes,
    reviewLog: Array.isArray(row.reviewLog) ? row.reviewLog : [],
    emailMatches: members.map(describe),
    linkedMember: linked[0] ? describe(linked[0]) : null,
  };
}

// Test data for trying the page: six "TEST ..." people with example.com emails.
adminRouter.post("/test-data", async (_req, res) => {
  const added = await addTestRegistrations((answers) => saveRegistration(answers));
  res.status(201).json({ added });
});

// Removes only the test registrations, and members approved from them.
adminRouter.delete("/test-data", async (_req, res) => {
  res.json(await removeTestRegistrations());
});

adminRouter.get("/:id", async (req, res) => {
  const { id } = idParam.parse(req.params);
  res.json(await detail(await loadRegistration(id)));
});

const patchBody = z.object({
  answers: z.unknown().optional(),
  adminNotes: z.string().trim().max(5000).nullable().optional(),
}).strict();

adminRouter.patch("/:id", async (req, res) => {
  const { id } = idParam.parse(req.params);
  const body = patchBody.parse(req.body);
  const by = await reviewerName(req);
  await db.transaction(async (tx) => {
    const [row] = await tx.select().from(membershipInterestSubmissionsTable)
      .where(and(eq(membershipInterestSubmissionsTable.id, id), eq(membershipInterestSubmissionsTable.source, REGISTRATION_SOURCE)))
      .for("update");
    if (!row) throw new RegistrationError(404, "Registration not found.");
    const updates: Partial<typeof membershipInterestSubmissionsTable.$inferInsert> = { updatedAt: new Date() };
    let log = row.reviewLog;
    if (body.answers !== undefined) {
      if (row.reviewStatus !== "new") throw new RegistrationError(409, "Only new registrations can be edited. Reopen it first.");
      // Partial edits: start from the stored answers.
      const merged = { ...answersOf(row), ...(body.answers as Record<string, unknown>) };
      const answers = registrationAnswers.parse(merged);
      const tier = await checkReferences(answers, tx);
      const key = registrationKey(row.seasonId, answers.email);
      if (key !== row.registrationKey) {
        const [clash] = await tx.select({ id: membershipInterestSubmissionsTable.id }).from(membershipInterestSubmissionsTable)
          .where(eq(membershipInterestSubmissionsTable.registrationKey, key));
        if (clash) throw new RegistrationError(409, "Another registration this season already uses that email.");
      }
      const next = answerColumns(answers, tier.fee);
      const before = answersOf(row);
      const changed = Object.keys(merged).filter((field) =>
        JSON.stringify(before[field] ?? null) !== JSON.stringify((answers as Record<string, unknown>)[field] ?? null));
      Object.assign(updates, next, { registrationKey: key });
      if (changed.length) log = appendLog(log, { by, action: "edited", fields: changed });
    }
    if (body.adminNotes !== undefined && (body.adminNotes || null) !== row.adminNotes) {
      updates.adminNotes = body.adminNotes || null;
      log = appendLog(log, { by, action: "notes_updated" });
    }
    updates.reviewLog = log;
    await tx.update(membershipInterestSubmissionsTable).set(updates).where(eq(membershipInterestSubmissionsTable.id, id));
  });
  res.json(await detail(await loadRegistration(id)));
});

const approveBody = z.object({
  /** Approve onto this member instead of matching by email (needed when the email is shared). */
  playerId: z.number().int().positive().optional(),
  /** Force a new member even though the email already belongs to one. */
  createNew: z.boolean().optional(),
  /** For each field where the member already holds a different value: keep the member's or take the registration's. */
  fieldChoices: z.record(z.enum(PROFILE_FIELDS), z.enum(["registration", "member"])).optional(),
  /** Leave the member's amount due as it is instead of setting it from the fee tier. */
  keepCurrentFee: z.boolean().optional(),
  note: z.string().trim().max(2000).optional(),
}).strict();

adminRouter.post("/:id/approve", async (req, res) => {
  const { id } = idParam.parse(req.params);
  const body = approveBody.parse(req.body ?? {});
  const by = await reviewerName(req);
  const result = await db.transaction(async (tx) => {
    const foundation = await ensureMembershipFoundation(tx);
    await lockCategories(tx);
    const [row] = await tx.select().from(membershipInterestSubmissionsTable)
      .where(and(eq(membershipInterestSubmissionsTable.id, id), eq(membershipInterestSubmissionsTable.source, REGISTRATION_SOURCE)))
      .for("update");
    if (!row) throw new RegistrationError(404, "Registration not found.");
    if (row.reviewStatus !== "new") throw new RegistrationError(409, `This registration is already ${row.reviewStatus?.replace("_", " ")}.`);
    if (!row.consentedAt) throw new RegistrationError(409, "This registration has no consent recorded.");

    let member: Player | null = null;
    if (body.playerId) {
      [member] = await tx.select().from(playersTable).where(eq(playersTable.id, body.playerId)).for("update");
      if (!member) throw new RegistrationError(404, "Member not found.");
    } else if (!body.createNew) {
      const candidates = await membersWithEmail(row.submittedEmail, tx);
      if (candidates.length > 1) {
        throw new RegistrationError(409, "More than one member uses this email. Choose which member to update.", {
          code: "ambiguous_email", candidates: candidates.map((c) => ({ id: c.id, name: c.name })),
        });
      }
      if (candidates[0]) [member] = await tx.select().from(playersTable).where(eq(playersTable.id, candidates[0].id)).for("update");
    }
    if (member?.memberStatus === "archived") {
      throw new RegistrationError(409, "That member is archived. Restore them first, or create a new member.");
    }

    const now = new Date();
    const status = row.wantsLeagueTeam || member?.currentMembershipTier === "trials" ? "trials" : "awaiting_selection";
    const feeDue = body.keepCurrentFee || row.feeAmount == null ? undefined : Number(row.feeAmount);
    let created = false;
    let updatedFields: ProfileField[] = [];

    if (member) {
      const plan = planProfileUpdate(registrationProfile(row), memberProfile(member), body.fieldChoices ?? {});
      if (plan.unresolved.length) {
        throw new RegistrationError(409, "This member already has different details. Choose which value to keep for each.", {
          code: "differences", playerId: member.id, differences: plan.unresolved,
        });
      }
      updatedFields = plan.fields;
      const updates = memberUpdates(row, plan.fields);
      if (Object.keys(updates).length) await tx.update(playersTable).set(updates).where(eq(playersTable.id, member.id));
      const [participation] = await tx.select({ id: playerParticipationsTable.id }).from(playerParticipationsTable)
        .where(and(eq(playerParticipationsTable.playerId, member.id), eq(playerParticipationsTable.seasonId, foundation.currentSeasonId)));
      const section = updates.currentMembershipSection ?? member.currentMembershipSection;
      if (participation) {
        await tx.update(playerParticipationsTable).set({ membershipSection: section, updatedAt: now })
          .where(eq(playerParticipationsTable.id, participation.id));
      } else {
        await tx.insert(playerParticipationsTable).values({
          playerId: member.id, seasonId: foundation.currentSeasonId, teamId: member.teamId,
          participationStatus: member.memberStatus === "active" ? "active" : member.memberStatus,
          membershipSection: section, membershipTier: member.currentMembershipTier, source: REGISTRATION_SOURCE,
        });
      }
    } else {
      const holdingTeamId = await ensureHoldingTeam(tx);
      [member] = await tx.insert(playersTable).values({
        teamId: holdingTeamId,
        accessToken: crypto.randomUUID(),
        name: fullName(row.firstName, row.lastName) || row.submittedName,
        email: row.submittedEmail,
        phone: row.submittedPhone,
        dateOfBirth: row.dateOfBirth,
        position: (row.positions ?? []).join(", ") || null,
        clubId: row.clubId,
        clubOtherName: row.clubId != null ? null : row.clubOtherName,
        currentDivisions: row.currentDivisions,
        memberStatus: "active",
        currentMembershipTier: status,
        currentMembershipSection: row.membershipSection,
        membershipTierUpdatedAt: now,
        notes: "Joined via the registration form.",
      }).returning();
      await tx.insert(playerParticipationsTable).values({
        playerId: member.id, seasonId: foundation.currentSeasonId, teamId: holdingTeamId,
        participationStatus: "active", membershipTier: status, membershipSection: row.membershipSection,
        amountDue: feeDue == null ? null : feeDue.toFixed(2), source: REGISTRATION_SOURCE,
      });
      created = true;
    }

    // Status (Trials / Awaiting Selection) only applies when the member holds no real category;
    // a member already in e.g. League Player keeps their categories. The fee due follows the tier picked.
    const previous = (await categoryKeysByPlayer(foundation.currentSeasonId, [member.id], tx)).get(member.id) ?? [];
    const categories = await setMemberCategories(tx, {
      playerId: member.id, seasonId: foundation.currentSeasonId, requested: [...previous, status],
      explicitDue: feeDue, statusHint: status,
    });

    await tx.update(membershipInterestSubmissionsTable).set({
      reviewStatus: "approved",
      matchStatus: "matched",
      matchedPlayerId: member.id,
      reviewedAt: now,
      reviewedBy: by,
      updatedAt: now,
      reviewLog: appendLog(row.reviewLog, {
        by, action: created ? "approved_new_member" : "approved_existing_member",
        ...(body.note ? { note: body.note } : {}),
        ...(updatedFields.length ? { fields: updatedFields } : {}),
      }),
    }).where(eq(membershipInterestSubmissionsTable.id, row.id));
    return {
      playerId: member.id, created, updatedFields,
      membershipTier: categories?.mainCategory ?? status, amountDue: categories?.amountDue ?? feeDue ?? null,
    };
  });
  res.json({ ...result, registration: await detail(await loadRegistration(id)) });
});

const notEligibleBody = z.object({ note: z.string().trim().max(2000).optional() }).strict();
adminRouter.post("/:id/not-eligible", async (req, res) => {
  const { id } = idParam.parse(req.params);
  const body = notEligibleBody.parse(req.body ?? {});
  await setStatus(id, "not_eligible", await reviewerName(req), body.note);
  res.json(await detail(await loadRegistration(id)));
});

const duplicateBody = z.object({ playerId: z.number().int().positive(), note: z.string().trim().max(2000).optional() }).strict();
adminRouter.post("/:id/duplicate", async (req, res) => {
  const { id } = idParam.parse(req.params);
  const body = duplicateBody.parse(req.body ?? {});
  const by = await reviewerName(req);
  await db.transaction(async (tx) => {
    const [row] = await tx.select().from(membershipInterestSubmissionsTable)
      .where(and(eq(membershipInterestSubmissionsTable.id, id), eq(membershipInterestSubmissionsTable.source, REGISTRATION_SOURCE)))
      .for("update");
    if (!row) throw new RegistrationError(404, "Registration not found.");
    if (row.reviewStatus !== "new") throw new RegistrationError(409, "Only new registrations can be marked as duplicate.");
    const [member] = await tx.select().from(playersTable).where(eq(playersTable.id, body.playerId)).for("update");
    if (!member) throw new RegistrationError(404, "Member not found.");
    // Merge: fill in only what the member does not have yet. Never overwrite.
    const fields = blankFieldsOnly(registrationProfile(row), memberProfile(member)).filter((f) => f !== "membershipSection");
    const updates = memberUpdates(row, fields);
    if (Object.keys(updates).length) await tx.update(playersTable).set(updates).where(eq(playersTable.id, member.id));
    const now = new Date();
    await tx.update(membershipInterestSubmissionsTable).set({
      reviewStatus: "duplicate", matchStatus: "matched", matchedPlayerId: member.id,
      reviewedAt: now, reviewedBy: by, updatedAt: now,
      reviewLog: appendLog(row.reviewLog, {
        by, action: "marked_duplicate", ...(body.note ? { note: body.note } : {}), ...(fields.length ? { fields } : {}),
      }),
    }).where(eq(membershipInterestSubmissionsTable.id, row.id));
  });
  res.json(await detail(await loadRegistration(id)));
});

adminRouter.post("/:id/reopen", async (req, res) => {
  const { id } = idParam.parse(req.params);
  const body = notEligibleBody.parse(req.body ?? {});
  await setStatus(id, "new", await reviewerName(req), body.note);
  res.json(await detail(await loadRegistration(id)));
});

async function setStatus(id: number, status: "not_eligible" | "new", by: string, note?: string) {
  await db.transaction(async (tx) => {
    const [row] = await tx.select().from(membershipInterestSubmissionsTable)
      .where(and(eq(membershipInterestSubmissionsTable.id, id), eq(membershipInterestSubmissionsTable.source, REGISTRATION_SOURCE)))
      .for("update");
    if (!row) throw new RegistrationError(404, "Registration not found.");
    if (status === "not_eligible" && row.reviewStatus !== "new") {
      throw new RegistrationError(409, "Only new registrations can be marked not eligible.");
    }
    if (status === "new" && !["not_eligible", "duplicate"].includes(row.reviewStatus ?? "")) {
      throw new RegistrationError(409, row.reviewStatus === "approved"
        ? "An approved registration cannot be reopened: the member already exists."
        : "This registration is already open.");
    }
    const now = new Date();
    await tx.update(membershipInterestSubmissionsTable).set({
      reviewStatus: status,
      matchStatus: status === "new" ? "pending" : "dismissed",
      ...(status === "new" ? { matchedPlayerId: null, reviewedAt: null, reviewedBy: null } : { reviewedAt: now, reviewedBy: by }),
      updatedAt: now,
      reviewLog: appendLog(row.reviewLog, { by, action: status === "new" ? "reopened" : "marked_not_eligible", ...(note ? { note } : {}) }),
    }).where(eq(membershipInterestSubmissionsTable.id, row.id));
  });
}

router.use(adminRouter);

router.use((error: unknown, _req: Request, res: Response, next: NextFunction) => {
  if (error instanceof RegistrationError) {
    res.status(error.status).json({ error: error.message, ...(error.details ?? {}) });
    return;
  }
  if (error instanceof CategoryError) {
    res.status(error.status).json({ error: error.message });
    return;
  }
  if (error instanceof z.ZodError) {
    const fieldErrors: Record<string, string> = {};
    for (const issue of error.issues) {
      const field = issue.path.join(".") || "form";
      fieldErrors[field] ??= issue.message;
    }
    res.status(400).json({ error: error.issues[0]?.message ?? "Please check the form.", fieldErrors });
    return;
  }
  next(error);
});

export default router;
