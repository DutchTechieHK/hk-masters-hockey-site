import { getStoredAdminToken } from "./admin-auth"
import { formatMembershipCurrency } from "./utils"

/** Player registrations (Admin App side). API: artifacts/api-server/src/routes/registrations.ts */

export type ReviewStatus = "new" | "approved" | "not_eligible" | "duplicate"
export type ProfileField = "name" | "phone" | "dateOfBirth" | "position" | "membershipSection" | "club" | "currentDivisions"
export type FieldChoice = "registration" | "member"

export type RegistrationFlags = { under35: boolean; existingMember: boolean; sharedEmail: boolean; possibleDuplicate: boolean }

export type RegistrationSummary = {
  id: number
  firstName: string | null
  lastName: string | null
  name: string
  email: string
  phone: string | null
  membershipSection: string
  dateOfBirth: string | null
  age: number | null
  positions: string[]
  clubId: number | null
  clubName: string | null
  clubIsOther: boolean
  currentDivisions: string[]
  wantsLeagueTeam: boolean | null
  feeCategoryKey: string | null
  feeAmount: number | null
  reviewStatus: ReviewStatus
  matchedPlayerId: number | null
  submittedAt: string
  updatedAt: string | null
  reviewedAt: string | null
  reviewedBy: string | null
  flags: RegistrationFlags
}

export type ProfileDifference = { field: ProfileField; memberValue: string | null; registrationValue: string | null }
export type MatchedMember = {
  id: number
  name: string
  email: string
  memberStatus: string
  membershipSection: string
  membershipTier: string
  differences: ProfileDifference[]
}
export type ReviewLogEntry = { at: string; by: string; action: string; note?: string; fields?: string[] }

export type RegistrationDetail = RegistrationSummary & {
  clubOtherName: string | null
  interests: string[]
  availability: string[]
  playingExperience: string | null
  heardAboutUs: string | null
  applicantNotes: string | null
  consent: { consentedAt: string | null; consentVersion: string | null; marketingOptIn: boolean }
  adminNotes: string | null
  reviewLog: ReviewLogEntry[]
  emailMatches: MatchedMember[]
  linkedMember: MatchedMember | null
}

export type RegistrationOptions = {
  clubs: { id: number; name: string }[]
  feeTiers: { key: string; name: string; fee: number }[]
  positions: string[]
  divisions: string[]
  availability: string[]
  interests: string[]
  mastersMinimumAge: number
}

export type Club = { id: number; name: string; sortOrder: number; active: boolean; memberCount: number; registrationCount: number }

export type RegistrationAnswers = {
  firstName: string
  lastName: string
  email: string
  phone: string
  membershipSection: "men" | "women"
  dateOfBirth: string
  positions: string[]
  clubId: number | null
  clubOtherName: string | null
  currentDivisions: string[]
  wantsLeagueTeam: boolean
  feeCategoryKey: string
  interests: string[]
  availability: string[]
  playingExperience: string | null
  heardAboutUs: string | null
  applicantNotes: string | null
}

export type ApproveBody = {
  playerId?: number
  createNew?: boolean
  fieldChoices?: Partial<Record<ProfileField, FieldChoice>>
  keepCurrentFee?: boolean
  note?: string
}

/** An API error with the extra details the server sends (code, differences, candidates). */
export class RegistrationApiError extends Error {
  constructor(message: string, public status: number, public details: Record<string, unknown> = {}) { super(message) }
  get code(): string | undefined { return typeof this.details.code === "string" ? this.details.code : undefined }
}

function headers(json: boolean): Record<string, string> {
  const token = getStoredAdminToken()
  return { ...(token ? { "x-session-token": token } : {}), ...(json ? { "Content-Type": "application/json" } : {}) }
}

async function request<T>(url: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(url, { cache: "no-store", ...init, headers: headers(Boolean(init.body)) })
  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>
    throw new RegistrationApiError(typeof data.error === "string" ? data.error : `Request failed (${res.status})`, res.status, data)
  }
  return res.json() as Promise<T>
}
const post = <T,>(url: string, body: unknown) => request<T>(url, { method: "POST", body: JSON.stringify(body ?? {}) })

export const fetchRegistrations = () => request<RegistrationSummary[]>("/api/registrations")
export const fetchRegistration = (id: number) => request<RegistrationDetail>(`/api/registrations/${id}`)
export const fetchRegistrationOptions = () => request<RegistrationOptions>("/api/registrations/options")
export const updateRegistration = (id: number, body: { answers?: Partial<RegistrationAnswers>; adminNotes?: string | null }) =>
  request<RegistrationDetail>(`/api/registrations/${id}`, { method: "PATCH", body: JSON.stringify(body) })
export const approveRegistration = (id: number, body: ApproveBody) =>
  post<{ playerId: number; created: boolean; membershipTier: string; amountDue: number | null; registration: RegistrationDetail }>(
    `/api/registrations/${id}/approve`, body)
export const markNotEligible = (id: number, note?: string) => post<RegistrationDetail>(`/api/registrations/${id}/not-eligible`, note ? { note } : {})
export const markDuplicate = (id: number, playerId: number, note?: string) =>
  post<RegistrationDetail>(`/api/registrations/${id}/duplicate`, { playerId, ...(note ? { note } : {}) })
export const reopenRegistration = (id: number) => post<RegistrationDetail>(`/api/registrations/${id}/reopen`, {})

/** Six fake "TEST ..." registrations for trying the page, and their removal. */
export const addTestRegistrations = () => post<{ added: string[] }>("/api/registrations/test-data", {})
export const removeTestRegistrations = () =>
  request<{ registrations: number; members: string[] }>("/api/registrations/test-data", { method: "DELETE" })

export const fetchClubs = () => request<Club[]>("/api/clubs")
export const createClub = (name: string) => post<Club>("/api/clubs", { name })
export const updateClub = (id: number, body: Partial<Pick<Club, "name" | "active" | "sortOrder">>) =>
  request<Club>(`/api/clubs/${id}`, { method: "PATCH", body: JSON.stringify(body) })

/** Downloads the CSV with the admin session (a plain link would not send it). */
export async function downloadRegistrationsCsv(): Promise<void> {
  const res = await fetch("/api/registrations/export.csv", { cache: "no-store", headers: headers(false) })
  if (!res.ok) throw new Error(`Export failed (${res.status})`)
  const blob = await res.blob()
  const match = /filename="([^"]+)"/.exec(res.headers.get("Content-Disposition") ?? "")
  const url = URL.createObjectURL(blob)
  const link = document.createElement("a")
  link.href = url
  link.download = match?.[1] ?? "registrations.csv"
  document.body.appendChild(link)
  link.click()
  link.remove()
  URL.revokeObjectURL(url)
}

// ---------------------------------------------------------------------------
// Display helpers (pure, tested in registrations.test.ts)
// ---------------------------------------------------------------------------
export const STATUS_LABELS: Record<ReviewStatus, string> = {
  new: "New", approved: "Approved", not_eligible: "Not eligible", duplicate: "Duplicate",
}
export const FIELD_LABELS: Record<ProfileField, string> = {
  name: "Name", phone: "Phone", dateOfBirth: "Date of birth", position: "Position(s)",
  membershipSection: "Section", club: "Club", currentDivisions: "Current division(s)",
}
const ACTION_LABELS: Record<string, string> = {
  submitted: "Registered", resubmitted: "Registered again (answers updated)", edited: "Edited answers",
  notes_updated: "Updated admin notes", approved_new_member: "Approved: new member created",
  approved_existing_member: "Approved: existing member updated", marked_not_eligible: "Marked not eligible",
  marked_duplicate: "Marked duplicate", reopened: "Reopened",
}

export function sectionLabel(section: string | null | undefined): string {
  return section === "women" ? "Ladies" : section === "men" ? "Mens" : "Not set"
}
export function actionLabel(action: string): string {
  return ACTION_LABELS[action] ?? action.replace(/_/g, " ")
}
export function fieldListLabel(fields: string[] | undefined): string {
  return (fields ?? []).map((f) => FIELD_LABELS[f as ProfileField] ?? f).join(", ")
}
export function formatHkd(amount: number | null | undefined): string {
  return amount == null ? "—" : formatMembershipCurrency(amount)
}

export type RegistrationFilters = {
  status: ReviewStatus | "all"
  section: "all" | "men" | "women"
  clubId: "all" | number
  league: "all" | "yes" | "no"
  search: string
}
export const DEFAULT_FILTERS: RegistrationFilters = { status: "new", section: "all", clubId: "all", league: "all", search: "" }

export function filterRegistrations(rows: RegistrationSummary[], filters: RegistrationFilters): RegistrationSummary[] {
  const words = filters.search.trim().toLowerCase().split(/\s+/).filter(Boolean)
  return rows.filter((row) => {
    if (filters.status !== "all" && row.reviewStatus !== filters.status) return false
    if (filters.section !== "all" && row.membershipSection !== filters.section) return false
    if (filters.clubId !== "all" && row.clubId !== filters.clubId) return false
    if (filters.league !== "all" && Boolean(row.wantsLeagueTeam) !== (filters.league === "yes")) return false
    if (words.length) {
      const haystack = `${row.name} ${row.email} ${row.phone ?? ""} ${row.clubName ?? ""}`.toLowerCase()
      if (!words.every((word) => haystack.includes(word))) return false
    }
    return true
  })
}

export function statusCounts(rows: RegistrationSummary[]): Record<ReviewStatus | "all", number> {
  const counts = { all: rows.length, new: 0, approved: 0, not_eligible: 0, duplicate: 0 }
  for (const row of rows) counts[row.reviewStatus]++
  return counts
}

/** Turn the stored answers into the shape the edit form and the API use. */
export function answersFromDetail(detail: RegistrationDetail): RegistrationAnswers {
  return {
    firstName: detail.firstName ?? "",
    lastName: detail.lastName ?? "",
    email: detail.email,
    phone: detail.phone ?? "",
    membershipSection: detail.membershipSection === "men" ? "men" : "women",
    dateOfBirth: detail.dateOfBirth ?? "",
    positions: detail.positions,
    clubId: detail.clubId,
    clubOtherName: detail.clubOtherName,
    currentDivisions: detail.currentDivisions,
    wantsLeagueTeam: Boolean(detail.wantsLeagueTeam),
    feeCategoryKey: detail.feeCategoryKey ?? "",
    interests: detail.interests,
    availability: detail.availability,
    playingExperience: detail.playingExperience,
    heardAboutUs: detail.heardAboutUs,
    applicantNotes: detail.applicantNotes,
  }
}

/** Only the answers that changed, so the server logs exactly what was edited. */
export function changedAnswers(before: RegistrationAnswers, after: RegistrationAnswers): Partial<RegistrationAnswers> {
  const changes: Partial<RegistrationAnswers> = {}
  for (const key of Object.keys(after) as (keyof RegistrationAnswers)[]) {
    if (JSON.stringify(before[key]) !== JSON.stringify(after[key])) (changes as Record<string, unknown>)[key] = after[key]
  }
  return changes
}
