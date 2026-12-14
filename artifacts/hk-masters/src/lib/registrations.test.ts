import assert from "node:assert/strict"
import {
  DEFAULT_FILTERS, changedAnswers, filterRegistrations, formatHkd, sectionLabel, statusCounts,
  type RegistrationAnswers, type RegistrationSummary,
} from "./registrations"

const row = (overrides: Partial<RegistrationSummary>): RegistrationSummary => ({
  id: 1, firstName: "Anna", lastName: "Jansen", name: "Anna Jansen", email: "anna@example.com", phone: "91234567",
  membershipSection: "women", dateOfBirth: "1980-01-01", age: 46, positions: ["Defender"], clubId: 1, clubName: "HKFC",
  clubIsOther: false, currentDivisions: ["Division 2"], wantsLeagueTeam: true, feeCategoryKey: "social_player",
  feeAmount: 300, reviewStatus: "new", matchedPlayerId: null, submittedAt: "2026-12-14T00:00:00Z", updatedAt: null,
  reviewedAt: null, reviewedBy: null,
  flags: { under35: false, existingMember: false, sharedEmail: false, possibleDuplicate: false },
  ...overrides,
})

  const rows = [
    row({ id: 1 }),
    row({ id: 2, name: "Ben Smit", email: "ben@x.com", membershipSection: "men", wantsLeagueTeam: false, clubId: 2, clubName: "Valley" }),
    row({ id: 3, reviewStatus: "approved" }),
  ]

{
    assert.deepEqual(filterRegistrations(rows, DEFAULT_FILTERS).map((r) => r.id), [1, 2])
    assert.deepEqual(filterRegistrations(rows, { ...DEFAULT_FILTERS, status: "all" }).map((r) => r.id), [1, 2, 3])
    assert.deepEqual(filterRegistrations(rows, { ...DEFAULT_FILTERS, section: "men" }).map((r) => r.id), [2])
    assert.deepEqual(filterRegistrations(rows, { ...DEFAULT_FILTERS, clubId: 1 }).map((r) => r.id), [1])
    assert.deepEqual(filterRegistrations(rows, { ...DEFAULT_FILTERS, league: "no" }).map((r) => r.id), [2])
    assert.deepEqual(filterRegistrations(rows, { ...DEFAULT_FILTERS, search: "valley ben" }).map((r) => r.id), [2])
}

{
    assert.deepEqual(statusCounts(rows), { all: 3, new: 2, approved: 1, not_eligible: 0, duplicate: 0 })
}

{
    assert.equal(sectionLabel("women"), "Ladies")
    assert.equal(sectionLabel("men"), "Mens")
    assert.equal(formatHkd(500), "HK$500")
    assert.equal(formatHkd(null), "—")
}

{
    const before = { firstName: "A", positions: ["Defender"], clubId: 1 } as unknown as RegistrationAnswers
    const after = { firstName: "A", positions: ["Defender", "Forward"], clubId: 1 } as unknown as RegistrationAnswers
    assert.deepEqual(changedAnswers(before, after), { positions: ["Defender", "Forward"] })
}

console.log("registrations helpers: ok")
