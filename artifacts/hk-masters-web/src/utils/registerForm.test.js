import { describe, expect, it } from "vitest";
import {
  NOT_PLAYING, OTHER_CLUB, ageOn, emptyRegistration, fieldErrorsFromApi, registrationPayload,
  toggleOption, validateRegistration,
} from "./registerForm";

const filled = () => ({
  ...emptyRegistration(),
  firstName: " Anna ", lastName: "Lee", email: "anna@example.com", phone: "+852 5000 0001",
  membershipSection: "women", dateOfBirth: "1980-06-15", positions: ["Midfielder"], club: "3",
  currentDivisions: ["Division 2"], wantsLeagueTeam: false, feeCategoryKey: "social_player", consent: true,
});

describe("registration form helpers", () => {
  it("works out age on a given day", () => {
    expect(ageOn("1990-06-15", new Date(2026, 5, 14))).toBe(35);
    expect(ageOn("1990-06-15", new Date(2026, 5, 15))).toBe(36);
    expect(ageOn("2026-02-30")).toBeNull();
    expect(ageOn("")).toBeNull();
  });

  it("keeps 'Not currently playing' on its own", () => {
    expect(toggleOption(["Division 2"], NOT_PLAYING, NOT_PLAYING)).toEqual([NOT_PLAYING]);
    expect(toggleOption([NOT_PLAYING], "Division 3", NOT_PLAYING)).toEqual(["Division 3"]);
    expect(toggleOption(["Division 2", "Division 3"], "Division 2", NOT_PLAYING)).toEqual(["Division 3"]);
  });

  it("asks for every required answer", () => {
    const errors = validateRegistration(emptyRegistration());
    expect(Object.keys(errors).sort()).toEqual([
      "clubId", "consent", "currentDivisions", "dateOfBirth", "email", "feeCategoryKey", "firstName",
      "lastName", "membershipSection", "phone", "positions", "wantsLeagueTeam",
    ]);
    expect(validateRegistration(filled())).toEqual({});
    expect(validateRegistration({ ...filled(), club: OTHER_CLUB }).clubId).toBeTruthy();
    expect(validateRegistration({ ...filled(), club: OTHER_CLUB, clubOtherName: "Lantau" })).toEqual({});
  });

  it("builds the body the API expects", () => {
    const body = registrationPayload({ ...filled(), marketingOptIn: true });
    expect(body.answers).toMatchObject({ firstName: "Anna", clubId: 3, clubOtherName: null, wantsLeagueTeam: false, playingExperience: null });
    expect(body).toMatchObject({ consent: true, marketingOptIn: true, website: "" });
    const other = registrationPayload({ ...filled(), club: OTHER_CLUB, clubOtherName: " Lantau " });
    expect(other.answers).toMatchObject({ clubId: null, clubOtherName: "Lantau" });
  });

  it("maps API field errors to form fields", () => {
    expect(fieldErrorsFromApi({ fieldErrors: { "answers.email": "Bad email" } })).toEqual({ email: "Bad email" });
    expect(fieldErrorsFromApi({ error: "Choose a club", field: "clubId" })).toEqual({ clubId: "Choose a club" });
  });
});
