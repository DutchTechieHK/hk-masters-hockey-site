import { describe, expect, it } from "vitest";
import { ageOn, csvCell, planProfileUpdate, profileDifferences, registrationAnswers, type MemberProfileValues, type RegistrationProfileValues } from "./registrations";

const registration: RegistrationProfileValues = {
  firstName: "Anna", lastName: "Jansen", submittedName: "Anna Jansen", submittedPhone: "+852 9123 4567",
  dateOfBirth: "1980-05-01", positions: ["Midfielder", "Defender"], membershipSection: "women",
  clubId: 3, clubOtherName: null, currentDivisions: ["Division 2"],
};
const member: MemberProfileValues = {
  name: "anna  jansen", phone: "91234567", dateOfBirth: "1980-05-01", position: "Defender, Midfielder",
  currentMembershipSection: "not_set", clubId: null, clubOtherName: null, currentDivisions: null,
};

describe("registration rules", () => {
  it("treats formatting differences as the same value", () => {
    expect(profileDifferences(registration, member)).toEqual([]);
  });

  it("fills empty member fields without asking", () => {
    expect(planProfileUpdate(registration, member, {})).toEqual({
      fields: ["membershipSection", "club", "currentDivisions"], unresolved: [],
    });
  });

  it("needs a choice for every real difference", () => {
    const other = { ...member, dateOfBirth: "1981-05-01", clubId: 4 };
    expect(planProfileUpdate(registration, other, {}).unresolved.map((d) => d.field)).toEqual(["dateOfBirth", "club"]);
    expect(planProfileUpdate(registration, other, { dateOfBirth: "registration", club: "member" })).toEqual({
      fields: ["dateOfBirth", "membershipSection", "currentDivisions"], unresolved: [],
    });
  });

  it("works out age on a date", () => {
    expect(ageOn("1991-12-15", new Date("2026-12-14T00:00:00Z"))).toBe(34);
    expect(ageOn("1991-12-14", new Date("2026-12-14T00:00:00Z"))).toBe(35);
    expect(ageOn(null)).toBeNull();
  });

  it("rejects impossible dates and normalises email", () => {
    const base = {
      firstName: "A", lastName: "B", email: " A@Example.COM ", phone: "12345678", membershipSection: "men",
      positions: ["Forward"], clubOtherName: "Some Club", currentDivisions: ["Division 1"], wantsLeagueTeam: false,
      feeCategoryKey: "community_member",
    };
    expect(registrationAnswers.safeParse({ ...base, dateOfBirth: "1980-02-30" }).success).toBe(false);
    const ok = registrationAnswers.parse({ ...base, dateOfBirth: "1980-02-28" });
    expect(ok.email).toBe("a@example.com");
    expect(ok.clubId).toBeNull();
  });

  it("escapes CSV cells and blocks formulas", () => {
    expect(csvCell("=1+1")).toBe("'=1+1");
    expect(csvCell('a "b", c')).toBe('"a ""b"", c"');
    expect(csvCell(["x", "y"])).toBe('"x, y"');
  });
});
