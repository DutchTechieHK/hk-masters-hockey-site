import crypto from "crypto";
import { Client, isFullDatabase, isFullPage } from "@notionhq/client";
import {
  db,
  pool,
  membershipInterestSubmissionsTable,
  membershipSyncRunsTable,
  playerParticipationsTable,
  playersTable,
  teamsTable,
} from "@workspace/db";
import { and, desc, eq, sql } from "drizzle-orm";
import { resolveCategory, seedMissingCategories } from "../utils/membershipCategories";

const SOURCE = "notion_join";
const HOLDING_TEAM_NAME = "Awaiting Selection";
const NOTION_API_VERSION = "2025-09-03";
const PROFILE_CONFLICT_RESOLVED_FOR_KEY = "_profileConflictResolvedForSourceUpdatedAt";
const PROFILE_FIELD_SOURCES_KEY = "_profileFieldSources";
export type ProfileField = "email" | "dateOfBirth" | "position" | "membershipSection";
export type ProfileFieldSources = Partial<Record<ProfileField, "app" | "notion">>;

export function getNotionFieldSources(rawData: unknown): ProfileFieldSources {
  if (!rawData || typeof rawData !== "object" || Array.isArray(rawData)) return {};
  const stored = (rawData as Record<string, unknown>)[PROFILE_FIELD_SOURCES_KEY];
  if (!stored || typeof stored !== "object" || Array.isArray(stored)) return {};
  const sources: ProfileFieldSources = {};
  for (const field of ["email", "dateOfBirth", "position", "membershipSection"] as const) {
    const source = (stored as Record<string, unknown>)[field];
    if (source === "app" || source === "notion") sources[field] = source;
  }
  return sources;
}

export function saveNotionFieldSources(rawData: unknown, sources: ProfileFieldSources): unknown {
  const stored = rawData && typeof rawData === "object" && !Array.isArray(rawData)
    ? rawData as Record<string, unknown>
    : {};
  return { ...stored, [PROFILE_FIELD_SOURCES_KEY]: { ...getNotionFieldSources(stored), ...sources } };
}
const REQUIRED_PROPERTIES: Record<string, string> = {
  "First Name": "title",
  "Last Name": "rich_text",
  Email: "email",
  "WhatsApp / Phone": "phone_number",
  "Year of Birth": "date",
  "Position(s)": "multi_select",
  Submitted: "created_time",
  "Consent to Be Contacted": "checkbox",
};

export type NotionApplicant = {
  externalId: string;
  sourceUpdatedAt: Date;
  submittedAt: Date;
  name: string;
  email: string;
  phone: string | null;
  dateOfBirth: string | null;
  position: string | null;
  membershipSection?: "men" | "women" | null;
  membershipTier: "awaiting_selection" | "trials";
  consent: boolean;
  rawData: Record<string, unknown>;
};

export type NotionMemberSyncResult = {
  imported: number;
  created: number;
  matched: number;
  needsReview: number;
  skipped: number;
};

export class NotionMemberSyncAlreadyRunningError extends Error {
  constructor() {
    super("A Notion membership sync is already running.");
    this.name = "NotionMemberSyncAlreadyRunningError";
  }
}

let syncInFlight: Promise<NotionMemberSyncResult> | null = null;
let cachedDataSourceId: string | null = null;

function configuration() {
  const token = process.env.NOTION_API_TOKEN?.trim() ?? "";
  const databaseId = process.env.NOTION_MEMBERS_DATABASE_ID?.trim() ?? "";
  if (!token || !databaseId) {
    throw new Error("Notion member sync is not configured. NOTION_API_TOKEN and NOTION_MEMBERS_DATABASE_ID are required.");
  }
  return { token, databaseId };
}

function textValue(property: any): string {
  if (!property) return "";
  const values = property.type === "title" ? property.title
    : property.type === "rich_text" ? property.rich_text
    : null;
  return Array.isArray(values)
    ? values.map((item: any) => item?.plain_text ?? "").join("").trim()
    : "";
}

function multiSelectValue(property: any): string[] {
  return property?.type === "multi_select" && Array.isArray(property.multi_select)
    ? property.multi_select.map((item: any) => String(item?.name ?? "")).filter(Boolean)
    : [];
}

function plainPropertyValue(property: any): unknown {
  if (!property) return null;
  if (property.type === "title" || property.type === "rich_text") return textValue(property);
  if (property.type === "email") return property.email ?? null;
  if (property.type === "phone_number") return property.phone_number ?? null;
  if (property.type === "checkbox") return Boolean(property.checkbox);
  if (property.type === "created_time") return property.created_time ?? null;
  if (property.type === "date") return property.date?.start ?? null;
  if (property.type === "select") return property.select?.name ?? null;
  if (property.type === "multi_select") return multiSelectValue(property);
  return null;
}

function membershipSectionValue(property: any): "men" | "women" | null {
  if (property?.type !== "select") return null;
  const normalized = String(property.select?.name ?? "").trim().toLowerCase();
  if (
    normalized === "men" ||
    normalized === "men's" ||
    normalized === "mens" ||
    normalized === "men's masters" ||
    normalized === "mens masters"
  ) return "men";
  if (
    normalized === "women" ||
    normalized === "women's" ||
    normalized === "womens" ||
    normalized === "women's masters" ||
    normalized === "womens masters" ||
    normalized === "ladies masters"
  ) return "women";
  return null;
}

function membershipTierValue(property: any): "awaiting_selection" | "trials" {
  const answers = multiSelectValue(property).map((value) => value.trim().toLowerCase());
  return answers.includes("yes") ? "trials" : "awaiting_selection";
}

export function validateNotionMemberProperties(properties: Record<string, any>): void {
  const invalid = Object.entries(REQUIRED_PROPERTIES)
    .filter(([name, type]) => properties[name]?.type !== type)
    .map(([name, type]) => `${name} (${type})`);
  if (invalid.length > 0) {
    throw new Error(
      `Notion join database property mapping is invalid or missing: ${invalid.join(", ")}.`,
    );
  }
}

export function pageToNotionApplicant(page: any): NotionApplicant | null {
  if (!isFullPage(page)) return null;
  const properties = (page.properties ?? {}) as Record<string, any>;
  const firstName = textValue(properties["First Name"]);
  const lastName = textValue(properties["Last Name"]);
  const name = `${firstName} ${lastName}`.trim();
  const email = String(properties["Email"]?.email ?? "").trim().toLowerCase();
  const phone = String(properties["WhatsApp / Phone"]?.phone_number ?? "").trim() || null;
  const rawDateOfBirth = properties["Year of Birth"]?.type === "date"
    ? String(properties["Year of Birth"].date?.start ?? "")
    : "";
  const dateOfBirth = /^\d{4}-\d{2}-\d{2}/.test(rawDateOfBirth)
    ? rawDateOfBirth.slice(0, 10)
    : null;
  const positionValues = multiSelectValue(properties["Position(s)"])
    .map((value) => value.trim())
    .filter(Boolean);
  const position = positionValues.length > 0 ? positionValues.join(", ") : null;
  const consent = properties["Consent to Be Contacted"]?.type === "checkbox"
    ? Boolean(properties["Consent to Be Contacted"].checkbox)
    : false;
  const membershipSection =
    membershipSectionValue(properties["Membership Section"]) ??
    membershipSectionValue(properties.Category);
  const membershipTier = membershipTierValue(properties["Play in Masters League Team"]);
  const submitted = properties["Submitted"]?.created_time ?? page.created_time;
  const rawData = Object.fromEntries(
    Object.entries(properties).map(([key, value]) => [key, plainPropertyValue(value)]),
  );
  return {
    externalId: page.id,
    sourceUpdatedAt: new Date(page.last_edited_time),
    submittedAt: new Date(submitted),
    name,
    email,
    phone,
    dateOfBirth,
    position,
    membershipSection,
    membershipTier,
    consent,
    rawData,
  };
}

async function resolveDataSourceId(client: Client, databaseId: string): Promise<string> {
  if (cachedDataSourceId) return cachedDataSourceId;
  try {
    const source = await (client as any).dataSources.retrieve({ data_source_id: databaseId });
    if (source?.id) {
      cachedDataSourceId = source.id;
      return source.id;
    }
  } catch {
    const database = await client.databases.retrieve({ database_id: databaseId });
    if (!isFullDatabase(database)) throw new Error("Notion member database returned a partial response.");
    const sources = (database as any).data_sources as Array<{ id: string }> | undefined;
    cachedDataSourceId = sources?.[0]?.id ?? databaseId;
    return cachedDataSourceId;
  }
  throw new Error("Could not resolve the Notion member data source.");
}

async function fetchApplicants(): Promise<NotionApplicant[]> {
  const { token, databaseId } = configuration();
  const client = new Client({ auth: token, notionVersion: NOTION_API_VERSION });
  const dataSourceId = await resolveDataSourceId(client, databaseId);
  const source = await (client as any).dataSources.retrieve({ data_source_id: dataSourceId });
  validateNotionMemberProperties(source?.properties ?? {});
  const applicants: NotionApplicant[] = [];
  let cursor: string | undefined;
  do {
    const response = await (client as any).dataSources.query({
      data_source_id: dataSourceId,
      page_size: 100,
      start_cursor: cursor,
      sorts: [{ property: "Submitted", direction: "ascending" }],
    });
    for (const page of response.results ?? []) {
      const applicant = pageToNotionApplicant(page);
      if (applicant) applicants.push(applicant);
    }
    cursor = response.has_more && response.next_cursor ? response.next_cursor : undefined;
  } while (cursor);
  return applicants;
}

export async function ensureHoldingTeam(tx: any): Promise<number> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('hk-masters-membership-foundation'))`);
  await seedMissingCategories(tx);
  const [existing] = await tx.select({ id: teamsTable.id }).from(teamsTable)
    .where(eq(teamsTable.name, HOLDING_TEAM_NAME)).limit(1);
  if (existing) {
    await tx.update(teamsTable).set({ isInternal: true }).where(eq(teamsTable.id, existing.id));
    return existing.id;
  }
  const [created] = await tx.insert(teamsTable).values({
    name: HOLDING_TEAM_NAME,
    category: "Awaiting Selection",
    managerName: "",
    managerEmail: "",
    managerPhone: "",
    description: "Holding team for new membership applicants awaiting selection.",
    isInternal: true,
  }).onConflictDoNothing().returning({ id: teamsTable.id });
  if (created) return created.id;
  const [concurrent] = await tx.select({ id: teamsTable.id }).from(teamsTable)
    .where(eq(teamsTable.name, HOLDING_TEAM_NAME)).limit(1);
  if (!concurrent) throw new Error("Failed to provision Awaiting Selection team");
  return concurrent.id;
}

export function isValidNotionApplicant(applicant: NotionApplicant): boolean {
  return applicant.consent &&
    applicant.name.length > 0 &&
    /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(applicant.email);
}

export function notionApplicantStorageData(applicant: NotionApplicant) {
  if (!applicant.consent) {
    return {
      submittedName: "(Consent not granted)",
      submittedEmail: "(Not retained)",
      submittedPhone: null,
      rawData: { reason: "consent_not_granted", notionPageId: applicant.externalId },
    };
  }
  return {
    submittedName: applicant.name || "(Missing name)",
    submittedEmail: applicant.email || "(Missing email)",
    submittedPhone: applicant.phone,
    rawData: applicant.rawData,
  };
}

export function markNotionProfileConflictResolved(
  rawData: unknown,
  sourceUpdatedAt: Date | null,
): unknown {
  if (!sourceUpdatedAt) return rawData;
  const stored = rawData && typeof rawData === "object" && !Array.isArray(rawData)
    ? rawData as Record<string, unknown>
    : {};
  return {
    ...stored,
    [PROFILE_CONFLICT_RESOLVED_FOR_KEY]: sourceUpdatedAt.toISOString(),
  };
}

export function isNotionProfileConflictResolved(
  rawData: unknown,
  sourceUpdatedAt: Date,
): boolean {
  if (!rawData || typeof rawData !== "object" || Array.isArray(rawData)) return false;
  return (rawData as Record<string, unknown>)[PROFILE_CONFLICT_RESOLVED_FOR_KEY] ===
    sourceUpdatedAt.toISOString();
}

export function shouldApplyImportedTier(source: string, currentTier: string): boolean {
  return source !== SOURCE || currentTier === "awaiting_selection" || currentTier === "trials";
}

export function isNotionSnapshotCurrent(stored: Date | null, incoming: Date): boolean {
  return Boolean(stored && stored.getTime() >= incoming.getTime());
}

type MemberProfile = {
  dateOfBirth: string | null;
  position: string | null;
  currentMembershipSection?: string;
  currentMembershipTier?: string;
};

export type NotionMemberConflict = {
  field: "email" | "dateOfBirth" | "position" | "membershipSection";
  kind: "identity" | "profile";
  existingValue: string | null;
  submittedValue: string | null;
};

function normalizedValue(value: string | null | undefined): string | null {
  return value?.trim() || null;
}

export function getNotionMemberConflicts(
  applicant: Pick<NotionApplicant, "consent" | "email" | "dateOfBirth" | "position" | "membershipSection">,
  current: MemberProfile & { email: string | null },
): NotionMemberConflict[] {
  if (!applicant.consent) return [];

  const conflicts: NotionMemberConflict[] = [];
  const existingEmail = normalizedValue(current.email)?.toLowerCase() ?? null;
  const submittedEmail = normalizedValue(applicant.email)?.toLowerCase() ?? null;
  if (!existingEmail || existingEmail !== submittedEmail) {
    conflicts.push({
      field: "email",
      kind: "identity",
      existingValue: existingEmail,
      submittedValue: submittedEmail,
    });
  }

  for (const field of ["dateOfBirth", "position"] as const) {
    const submittedValue = normalizedValue(applicant[field]);
    const existingValue = normalizedValue(current[field]);
    if (submittedValue && existingValue && submittedValue !== existingValue) {
      conflicts.push({
        field,
        kind: "profile",
        existingValue,
        submittedValue,
      });
    }
  }
  const submittedSection = applicant.membershipSection ?? null;
  if (
    submittedSection &&
    (current.currentMembershipSection ?? "not_set") !== "not_set" &&
    current.currentMembershipSection !== submittedSection
  ) {
    conflicts.push({
      field: "membershipSection",
      kind: "profile",
      existingValue: current.currentMembershipSection ?? "not_set",
      submittedValue: submittedSection,
    });
  }
  return conflicts;
}

export function resolveNotionMemberProfile(
  applicant: Pick<NotionApplicant, "consent" | "dateOfBirth" | "position" | "membershipSection"> & Partial<Pick<NotionApplicant, "membershipTier">>,
  current: MemberProfile,
  notionCreated: boolean,
  fieldSources: ProfileFieldSources = {},
): { updates: Partial<MemberProfile>; conflict: boolean } {
  if (!applicant.consent) return { updates: {}, conflict: false };

  const updates: Partial<MemberProfile> = {};
  let conflict = false;
  for (const field of ["dateOfBirth", "position"] as const) {
    if (fieldSources[field] === "app") continue;
    const incoming = applicant[field];
    const existing = current[field]?.trim() || null;
    if (notionCreated || fieldSources[field] === "notion") {
      if (incoming !== existing) updates[field] = incoming;
    } else if (incoming && !existing) {
      updates[field] = incoming;
    } else if (incoming && existing !== incoming) {
      conflict = true;
    }
  }
  if (applicant.membershipSection) {
    if (fieldSources.membershipSection === "app") {
      // A reviewed app value remains authoritative on later Notion syncs.
    } else if (notionCreated || fieldSources.membershipSection === "notion" || (current.currentMembershipSection ?? "not_set") === "not_set") {
      if (applicant.membershipSection !== (current.currentMembershipSection ?? "not_set")) {
        updates.currentMembershipSection = applicant.membershipSection;
      }
    } else if (applicant.membershipSection !== current.currentMembershipSection) {
      conflict = true;
    }
  }
  if (
    applicant.membershipTier &&
    shouldApplyImportedTier(SOURCE, current.currentMembershipTier ?? "awaiting_selection") &&
    applicant.membershipTier !== current.currentMembershipTier
  ) {
    updates.currentMembershipTier = applicant.membershipTier;
  }
  return { updates, conflict };
}

export function resolveProfileSubmissionStatus(
  currentStatus: string,
  profileConflict: boolean,
): "conflict" | "matched" | null {
  if (profileConflict && currentStatus !== "conflict") return "conflict";
  if (!profileConflict && currentStatus === "conflict") return "matched";
  return null;
}

export function hasNotionIdentityConflict(
  linkedEmail: string | null | undefined,
  applicantEmail: string,
): boolean {
  return !linkedEmail || linkedEmail.trim().toLowerCase() !== applicantEmail.trim().toLowerCase();
}

export function resolveNotionMemberSyncProfile(
  applicant: Pick<NotionApplicant, "consent" | "email" | "dateOfBirth" | "position" | "membershipSection"> & Partial<Pick<NotionApplicant, "membershipTier">>,
  current: MemberProfile & { email: string | null },
  notionCreated: boolean,
  fieldSources: ProfileFieldSources = {},
): { updates: Partial<MemberProfile>; conflict: boolean } {
  const resolution = resolveNotionMemberProfile(applicant, current, notionCreated, fieldSources);
  return {
    updates: resolution.updates,
    conflict: resolution.conflict || (fieldSources.email !== "app" && hasNotionIdentityConflict(current.email, applicant.email)),
  };
}

export function shouldSyncUnchangedNotionProfile(
  submission: { matchStatus: string; matchedPlayerId: number | null } | null | undefined,
  applicantValid: boolean,
): submission is { matchStatus: string; matchedPlayerId: number } {
  return applicantValid &&
    Boolean(submission?.matchedPlayerId) &&
    submission?.matchStatus !== "dismissed";
}

async function syncNotionMemberProfile(
  tx: any,
  applicant: NotionApplicant,
  playerId: number,
  currentSeasonId: number,
  fieldSources: ProfileFieldSources = {},
): Promise<{ updated: boolean; conflict: boolean }> {
  const [player] = await tx.select({
    email: playersTable.email,
    dateOfBirth: playersTable.dateOfBirth,
    position: playersTable.position,
    currentMembershipSection: playersTable.currentMembershipSection,
    currentMembershipTier: playersTable.currentMembershipTier,
  }).from(playersTable).where(eq(playersTable.id, playerId)).limit(1);
  if (!player) return { updated: false, conflict: true };

  const [notionParticipation] = await tx.select({ id: playerParticipationsTable.id })
    .from(playerParticipationsTable)
    .where(and(
      eq(playerParticipationsTable.playerId, playerId),
      eq(playerParticipationsTable.source, SOURCE),
    ))
    .limit(1);
  const resolution = resolveNotionMemberSyncProfile(
    applicant,
    player,
    Boolean(notionParticipation),
    fieldSources,
  );
  const updated = Object.keys(resolution.updates).length > 0;
  if (updated) {
    await tx.update(playersTable).set({
      ...resolution.updates,
      ...(resolution.updates.currentMembershipTier ? { membershipTierUpdatedAt: new Date() } : {}),
    }).where(eq(playersTable.id, playerId));
    if (resolution.updates.currentMembershipSection || resolution.updates.currentMembershipTier) {
      await tx.update(playerParticipationsTable).set({
        ...(resolution.updates.currentMembershipSection
          ? { membershipSection: resolution.updates.currentMembershipSection }
          : {}),
        ...(resolution.updates.currentMembershipTier
          ? { membershipTier: resolution.updates.currentMembershipTier,
              amountDue: (await resolveCategory(resolution.updates.currentMembershipTier, tx)).defaultFee }
          : {}),
        updatedAt: new Date(),
      }).where(and(
        eq(playerParticipationsTable.playerId, playerId),
        eq(playerParticipationsTable.seasonId, currentSeasonId),
      ));
    }
  }
  return {
    updated,
    conflict: resolution.conflict,
  };
}

async function performSync(currentSeasonId: number): Promise<NotionMemberSyncResult> {
  const lockClient = await pool.connect();
  let lockHeld = false;
  try {
    const lockResult = await lockClient.query<{ acquired: boolean }>(
      "SELECT pg_try_advisory_lock(hashtext($1)) AS acquired",
      ["notion_join_members_sync"],
    );
    if (!lockResult.rows[0]?.acquired) throw new NotionMemberSyncAlreadyRunningError();
    lockHeld = true;

    const [run] = await db.insert(membershipSyncRunsTable).values({
      source: SOURCE,
      status: "running",
    }).returning();
    try {
      const applicants = await fetchApplicants();
      const result = await db.transaction(async (tx) => {
      const holdingTeamId = await ensureHoldingTeam(tx);
      const counts: NotionMemberSyncResult = {
        imported: 0,
        created: 0,
        matched: 0,
        needsReview: 0,
        skipped: 0,
      };

      for (const applicant of applicants) {
        const [existingSubmission] = await tx.select()
          .from(membershipInterestSubmissionsTable)
          .where(and(
            eq(membershipInterestSubmissionsTable.source, SOURCE),
            eq(membershipInterestSubmissionsTable.externalId, applicant.externalId),
          ))
          .limit(1);
        if (isNotionSnapshotCurrent(existingSubmission?.sourceUpdatedAt ?? null, applicant.sourceUpdatedAt)) {
          if (shouldSyncUnchangedNotionProfile(existingSubmission, isValidNotionApplicant(applicant))) {
            const profile = await syncNotionMemberProfile(
              tx,
              applicant,
              existingSubmission.matchedPlayerId,
              currentSeasonId,
              getNotionFieldSources(existingSubmission.rawData),
            );
            const nextStatus = resolveProfileSubmissionStatus(
              existingSubmission.matchStatus,
              profile.conflict && !isNotionProfileConflictResolved(
                existingSubmission.rawData,
                applicant.sourceUpdatedAt,
              ),
            );
            if (nextStatus) {
              await tx.update(membershipInterestSubmissionsTable).set({
                matchStatus: nextStatus,
                reviewedAt: nextStatus === "matched" ? new Date() : null,
              }).where(eq(membershipInterestSubmissionsTable.id, existingSubmission.id));
              if (nextStatus === "conflict") counts.needsReview++;
              else counts.matched++;
              counts.imported++;
              continue;
            }
            if (profile.updated) {
              counts.imported++;
              continue;
            }
          }
          counts.skipped++;
          continue;
        }

        let matchedPlayerId = existingSubmission?.matchedPlayerId ?? null;
        const fieldSources = getNotionFieldSources(existingSubmission?.rawData);
        let matchStatus = "invalid";
        const valid = isValidNotionApplicant(applicant);

        if (!applicant.consent && matchedPlayerId) {
          const [notionParticipation] = await tx.select({ id: playerParticipationsTable.id })
            .from(playerParticipationsTable)
            .where(and(
              eq(playerParticipationsTable.playerId, matchedPlayerId),
              eq(playerParticipationsTable.seasonId, currentSeasonId),
              eq(playerParticipationsTable.source, SOURCE),
            ))
            .limit(1);
          if (notionParticipation) {
            await tx.update(playersTable).set({ memberStatus: "inactive" })
              .where(eq(playersTable.id, matchedPlayerId));
            await tx.update(playerParticipationsTable).set({
              participationStatus: "inactive",
              updatedAt: new Date(),
            }).where(eq(playerParticipationsTable.id, notionParticipation.id));
          }
        }

        if (valid && matchedPlayerId) {
          const [linkedPlayer] = await tx.select().from(playersTable)
            .where(eq(playersTable.id, matchedPlayerId)).limit(1);
          if (linkedPlayer && (linkedPlayer.email.trim().toLowerCase() === applicant.email || fieldSources.email === "app")) {
            matchStatus = "matched";
          } else {
            matchStatus = "conflict";
            counts.needsReview++;
          }
        } else if (valid) {
          const candidates = await tx.select().from(playersTable)
            .where(sql`lower(trim(${playersTable.email})) = ${applicant.email}`);
          if (candidates.length > 1) {
            matchStatus = "ambiguous";
            counts.needsReview++;
          } else if (candidates.length === 1) {
            matchedPlayerId = candidates[0].id;
            matchStatus = "matched";
            counts.matched++;
          } else {
            const [player] = await tx.insert(playersTable).values({
              teamId: holdingTeamId,
              accessToken: crypto.randomUUID(),
              name: applicant.name,
              email: applicant.email,
              phone: applicant.phone,
              dateOfBirth: applicant.dateOfBirth,
              position: applicant.position,
              memberStatus: "active",
              currentMembershipTier: applicant.membershipTier,
              currentMembershipSection: applicant.membershipSection ?? "not_set",
              membershipTierUpdatedAt: new Date(),
              notes: "Joined via the Notion membership form.",
            }).returning();
            matchedPlayerId = player.id;
            matchStatus = "matched";
            await tx.insert(playerParticipationsTable).values({
              playerId: player.id,
              seasonId: currentSeasonId,
              teamId: holdingTeamId,
              participationStatus: "active",
              membershipTier: applicant.membershipTier,
              membershipSection: applicant.membershipSection ?? "not_set",
              amountDue: (await resolveCategory(applicant.membershipTier, tx)).defaultFee,
              source: SOURCE,
            });
            counts.created++;
          }
        } else {
          counts.needsReview++;
        }

        if (valid && matchedPlayerId && matchStatus === "matched") {
          const profile = await syncNotionMemberProfile(tx, applicant, matchedPlayerId, currentSeasonId, fieldSources);
          if (profile.conflict) {
            matchStatus = "conflict";
            counts.needsReview++;
          }
        }

        const storedApplicant = notionApplicantStorageData(applicant);
        const values = {
          seasonId: currentSeasonId,
          submittedName: storedApplicant.submittedName,
          submittedEmail: storedApplicant.submittedEmail,
          submittedPhone: storedApplicant.submittedPhone,
          membershipTier: applicant.membershipTier,
          membershipSection: applicant.membershipSection ?? "not_set",
          matchedPlayerId,
          matchStatus,
          rawData: valid && Object.keys(fieldSources).length
            ? saveNotionFieldSources(storedApplicant.rawData, fieldSources)
            : storedApplicant.rawData,
          source: SOURCE,
          externalId: applicant.externalId,
          sourceUpdatedAt: applicant.sourceUpdatedAt,
          submittedAt: applicant.submittedAt,
          reviewedAt: matchStatus === "matched" ? new Date() : null,
        };
        if (existingSubmission) {
          await tx.update(membershipInterestSubmissionsTable).set(values)
            .where(eq(membershipInterestSubmissionsTable.id, existingSubmission.id));
        } else {
          await tx.insert(membershipInterestSubmissionsTable).values(values);
        }
        counts.imported++;
      }
        return counts;
      });

      await db.update(membershipSyncRunsTable).set({
        status: "succeeded",
        importedCount: result.imported,
        createdCount: result.created,
        matchedCount: result.matched,
        reviewCount: result.needsReview,
        skippedCount: result.skipped,
        completedAt: new Date(),
      }).where(eq(membershipSyncRunsTable.id, run.id));
      return result;
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown Notion sync error";
      await db.update(membershipSyncRunsTable).set({
        status: "failed",
        errorMessage: message.slice(0, 1000),
        completedAt: new Date(),
      }).where(eq(membershipSyncRunsTable.id, run.id));
      throw error;
    }
  } finally {
    if (lockHeld) {
      await lockClient.query("SELECT pg_advisory_unlock(hashtext($1))", ["notion_join_members_sync"]);
    }
    lockClient.release();
  }
}

export function syncNotionMembers(currentSeasonId: number): Promise<NotionMemberSyncResult> {
  if (syncInFlight) return syncInFlight;
  syncInFlight = performSync(currentSeasonId).finally(() => {
    syncInFlight = null;
  });
  return syncInFlight;
}

export async function getLatestNotionMemberSync() {
  const [latest] = await db.select().from(membershipSyncRunsTable)
    .where(eq(membershipSyncRunsTable.source, SOURCE))
    .orderBy(desc(membershipSyncRunsTable.startedAt))
    .limit(1);
  return latest ?? null;
}

export function isNotionMemberSyncConfigured(): boolean {
  return Boolean(process.env.NOTION_API_TOKEN?.trim() && process.env.NOTION_MEMBERS_DATABASE_ID?.trim());
}