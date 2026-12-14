import { z } from "zod";

/**
 * Player registration (replaces the Notion sign-up form).
 *
 * Registrations are stored in membership_interest_submissions with
 * source "web_form". Nobody becomes a member until an admin approves.
 * This file holds the pure rules; routes/registrations.ts does the I/O.
 */

export const REGISTRATION_SOURCE = "web_form";
export const CURRENT_CONSENT_VERSION = "2026-12-v1";
export const MASTERS_MIN_AGE = 35;

export const REVIEW_STATUSES = ["new", "approved", "not_eligible", "duplicate"] as const;
export type ReviewStatus = (typeof REVIEW_STATUSES)[number];

// Same answer options as the Notion form, so imported and new answers line up.
export const POSITION_OPTIONS = ["Goalkeeper", "Defender", "Midfielder", "Forward", "Flexible / Any"] as const;
export const DIVISION_OPTIONS = [
  "Premier League", "Division 1", "Division 2", "Division 3", "Division 4", "Division 5", "Division 6",
  "Not currently playing",
] as const;
export const AVAILABILITY_OPTIONS = ["Weekday evenings", "Weekend mornings", "Weekend afternoons", "Flexible"] as const;
export const INTEREST_OPTIONS = ["League Games", "Touring / Tournament Games", "Social Games"] as const;

const trimmed = (max: number) => z.string().trim().max(max);
const optionalText = (max: number) => trimmed(max).optional().nullable()
  .transform((value) => (value ? value : null));
const uniqueList = <T extends readonly [string, ...string[]]>(options: T) =>
  z.array(z.enum(options)).max(options.length).transform((values) => [...new Set(values)]);

export function isValidIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

const dateOfBirth = z.string().trim().refine(isValidIsoDate, "Enter a valid date of birth (YYYY-MM-DD).")
  .refine((value) => value >= "1920-01-01" && value <= new Date().toISOString().slice(0, 10),
    "Enter a valid date of birth.");

/** The answers a person (or an admin editing them) can give. */
export const registrationAnswers = z.object({
  firstName: trimmed(100).min(1, "First name is required."),
  lastName: trimmed(100).min(1, "Last name is required."),
  email: trimmed(254).toLowerCase().pipe(z.string().email("Enter a valid email address.")),
  phone: trimmed(40).min(5, "WhatsApp / phone is required."),
  membershipSection: z.enum(["men", "women"]),
  dateOfBirth,
  positions: uniqueList(POSITION_OPTIONS).refine((v) => v.length > 0, "Choose at least one position."),
  clubId: z.number().int().positive().optional().nullable().transform((v) => v ?? null),
  clubOtherName: optionalText(100),
  currentDivisions: uniqueList(DIVISION_OPTIONS).refine((v) => v.length > 0, "Choose your current division."),
  wantsLeagueTeam: z.boolean(),
  feeCategoryKey: trimmed(100).min(1, "Choose a membership fee."),
  interests: uniqueList(INTEREST_OPTIONS).optional().transform((v) => v ?? []),
  availability: uniqueList(AVAILABILITY_OPTIONS).optional().transform((v) => v ?? []),
  playingExperience: optionalText(2000),
  heardAboutUs: optionalText(500),
  applicantNotes: optionalText(2000),
}).refine((value) => value.clubId != null || value.clubOtherName != null, {
  message: "Choose your club, or type its name under Other.", path: ["clubId"],
});
export type RegistrationAnswers = z.infer<typeof registrationAnswers>;

/** The public form body: the answers plus consent and the spam trap. */
export const publicRegistrationBody = z.object({
  answers: z.unknown(),
  consent: z.literal(true, { message: "Please agree to the use of your details for registration." }),
  marketingOptIn: z.boolean().optional().default(false),
  consentVersion: trimmed(40).optional(),
  // Hidden field real people never fill in. Bots usually do.
  website: z.string().optional(),
});

export function fullName(firstName: string | null | undefined, lastName: string | null | undefined): string {
  return `${firstName ?? ""} ${lastName ?? ""}`.trim().replace(/\s+/g, " ");
}

export function registrationKey(seasonId: number, email: string): string {
  return `${seasonId}:${email.trim().toLowerCase()}`;
}

/** Whole years between the date of birth and `on` (default today). */
export function ageOn(dateOfBirthValue: string | null | undefined, on: Date = new Date()): number | null {
  if (!dateOfBirthValue || !isValidIsoDate(dateOfBirthValue.slice(0, 10))) return null;
  const [y, m, d] = dateOfBirthValue.slice(0, 10).split("-").map(Number);
  let age = on.getUTCFullYear() - y;
  if (on.getUTCMonth() + 1 < m || (on.getUTCMonth() + 1 === m && on.getUTCDate() < d)) age--;
  return age;
}

export type ReviewLogEntry = { at: string; by: string; action: string; note?: string; fields?: string[] };

export function appendLog(log: unknown, entry: Omit<ReviewLogEntry, "at"> & { at?: Date }): ReviewLogEntry[] {
  const existing = Array.isArray(log) ? (log as ReviewLogEntry[]) : [];
  const { at, ...rest } = entry;
  return [...existing, { at: (at ?? new Date()).toISOString(), ...rest }];
}

// ---------------------------------------------------------------------------
// Comparing a registration with an existing member
// ---------------------------------------------------------------------------
export const PROFILE_FIELDS = ["name", "phone", "dateOfBirth", "position", "membershipSection", "club", "currentDivisions"] as const;
export type ProfileField = (typeof PROFILE_FIELDS)[number];
export type FieldChoice = "registration" | "member";

export type MemberProfileValues = {
  name: string | null;
  phone: string | null;
  dateOfBirth: string | null;
  position: string | null;
  currentMembershipSection: string | null;
  clubId: number | null;
  clubOtherName: string | null;
  currentDivisions: string[] | null;
};

export type RegistrationProfileValues = {
  firstName: string | null;
  lastName: string | null;
  submittedName: string;
  submittedPhone: string | null;
  dateOfBirth: string | null;
  positions: string[] | null;
  membershipSection: string;
  clubId: number | null;
  clubOtherName: string | null;
  currentDivisions: string[] | null;
};

type Comparable = { display: string | null; key: string | null };
const listKey = (values: readonly string[] | null | undefined) => {
  const clean = (values ?? []).map((v) => v.trim()).filter(Boolean);
  return clean.length ? [...new Set(clean.map((v) => v.toLowerCase()))].sort().join("|") : null;
};
const textKey = (value: string | null | undefined) => value?.trim() ? value.trim().toLowerCase().replace(/\s+/g, " ") : null;
const phoneKey = (value: string | null | undefined) => {
  const digits = (value ?? "").replace(/\D/g, "");
  return digits ? digits.replace(/^852(?=\d{8}$)/, "") : null;
};
const clubKey = (id: number | null, other: string | null) => id != null ? `id:${id}` : textKey(other) ? `other:${textKey(other)}` : null;
const clubDisplay = (id: number | null, other: string | null, clubNames: Map<number, string>) =>
  id != null ? clubNames.get(id) ?? `Club #${id}` : other?.trim() || null;

function comparables(
  registration: RegistrationProfileValues, member: MemberProfileValues, clubNames: Map<number, string>,
): Record<ProfileField, { registration: Comparable; member: Comparable }> {
  const regName = fullName(registration.firstName, registration.lastName) || registration.submittedName;
  const regPositions = registration.positions ?? [];
  const memberPositions = (member.position ?? "").split(",").map((v) => v.trim()).filter(Boolean);
  const section = (value: string | null) => (value && value !== "not_set" ? value : null);
  return {
    name: { registration: { display: regName || null, key: textKey(regName) }, member: { display: member.name, key: textKey(member.name) } },
    phone: {
      registration: { display: registration.submittedPhone, key: phoneKey(registration.submittedPhone) },
      member: { display: member.phone, key: phoneKey(member.phone) },
    },
    dateOfBirth: {
      registration: { display: registration.dateOfBirth, key: registration.dateOfBirth?.slice(0, 10) ?? null },
      member: { display: member.dateOfBirth, key: member.dateOfBirth?.slice(0, 10) || null },
    },
    position: {
      registration: { display: regPositions.join(", ") || null, key: listKey(regPositions) },
      member: { display: member.position, key: listKey(memberPositions) },
    },
    membershipSection: {
      registration: { display: section(registration.membershipSection), key: section(registration.membershipSection) },
      member: { display: section(member.currentMembershipSection), key: section(member.currentMembershipSection) },
    },
    club: {
      registration: {
        display: clubDisplay(registration.clubId, registration.clubOtherName, clubNames),
        key: clubKey(registration.clubId, registration.clubOtherName),
      },
      member: { display: clubDisplay(member.clubId, member.clubOtherName, clubNames), key: clubKey(member.clubId, member.clubOtherName) },
    },
    currentDivisions: {
      registration: { display: (registration.currentDivisions ?? []).join(", ") || null, key: listKey(registration.currentDivisions) },
      member: { display: (member.currentDivisions ?? []).join(", ") || null, key: listKey(member.currentDivisions) },
    },
  };
}

export type ProfileDifference = {
  field: ProfileField;
  memberValue: string | null;
  registrationValue: string | null;
};

/**
 * Fields where the member already has a different value from the registration.
 * Fields the member has left empty are not differences: approval fills them in.
 */
export function profileDifferences(
  registration: RegistrationProfileValues, member: MemberProfileValues, clubNames: Map<number, string> = new Map(),
): ProfileDifference[] {
  const values = comparables(registration, member, clubNames);
  return PROFILE_FIELDS.flatMap((field) => {
    const { registration: reg, member: mem } = values[field];
    if (!reg.key || !mem.key || reg.key === mem.key) return [];
    return [{ field, memberValue: mem.display, registrationValue: reg.display }];
  });
}

/**
 * Which member fields approval writes: every field the member has empty, and
 * every differing field the admin chose the registration's value for.
 * Throws a list of unresolved differences when a choice is missing.
 */
export function planProfileUpdate(
  registration: RegistrationProfileValues,
  member: MemberProfileValues,
  choices: Partial<Record<ProfileField, FieldChoice>>,
): { fields: ProfileField[]; unresolved: ProfileDifference[] } {
  const values = comparables(registration, member, new Map());
  const fields: ProfileField[] = [];
  const unresolved: ProfileDifference[] = [];
  for (const field of PROFILE_FIELDS) {
    const { registration: reg, member: mem } = values[field];
    if (!reg.key || reg.key === mem.key) continue;
    if (!mem.key) { fields.push(field); continue; }
    const choice = choices[field];
    if (choice === "registration") fields.push(field);
    else if (choice !== "member") unresolved.push({ field, memberValue: mem.display, registrationValue: reg.display });
  }
  return { fields, unresolved };
}

/** Only fill in fields the member has empty (used for "Mark duplicate"). */
export function blankFieldsOnly(registration: RegistrationProfileValues, member: MemberProfileValues): ProfileField[] {
  const values = comparables(registration, member, new Map());
  return PROFILE_FIELDS.filter((field) => values[field].registration.key && !values[field].member.key);
}

// ---------------------------------------------------------------------------
// CSV export
// ---------------------------------------------------------------------------
export function csvCell(value: unknown): string {
  if (value == null) return "";
  let text = Array.isArray(value) ? value.join(", ") : String(value);
  // Stop spreadsheet apps from running a cell as a formula.
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function toCsv(header: string[], rows: unknown[][]): string {
  return [header, ...rows].map((row) => row.map(csvCell).join(",")).join("\r\n") + "\r\n";
}
