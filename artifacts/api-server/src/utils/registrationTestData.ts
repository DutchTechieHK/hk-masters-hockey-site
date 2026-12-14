/**
 * Fake registrations so admins can try the Registrations page
 * (admin "Test data" menu: POST / DELETE /api/registrations/test-data).
 *
 * Adding saves six registrations through the same code as the public form.
 * Every test person has a name starting with "TEST" and an email
 * test-...@example.com, so they are easy to spot and nothing is ever mailed.
 *
 * Removing deletes those registrations, plus any member that was created
 * from one of them by approving it (only members whose name starts with
 * "TEST" AND whose email is test-...@example.com). Real data is never touched.
 */
import { and, eq, ilike, inArray, like, sql } from "drizzle-orm";
import {
  db,
  clubsTable,
  membershipCategoriesTable,
  membershipInterestSubmissionsTable,
  playerParticipationsTable,
  playersTable,
} from "@workspace/db";
import { REGISTRATION_SOURCE, registrationAnswers, type RegistrationAnswers } from "./registrations";

const EMAIL_PATTERN = "test-%@example.com";
const NAME_PATTERN = "TEST %";

async function clubId(name: string): Promise<number | null> {
  const [club] = await db.select({ id: clubsTable.id }).from(clubsTable).where(eq(clubsTable.name, name));
  return club?.id ?? null;
}

/** Fee tiers as the form offers them, cheapest first: Community, Social, League. */
async function feeKeys(): Promise<string[]> {
  const rows = await db.select().from(membershipCategoriesTable).where(and(
    eq(membershipCategoriesTable.retired, false),
    eq(membershipCategoriesTable.protected, false),
    sql`${membershipCategoriesTable.defaultFee} IS NOT NULL`,
  ));
  return rows.sort((a, b) => Number(a.defaultFee) - Number(b.defaultFee)).map((row) => row.key);
}

function yearsAgo(years: number, monthDay = "06-15"): string {
  return `${new Date().getFullYear() - years}-${monthDay}`;
}

export async function addTestRegistrations(
  save: (answers: RegistrationAnswers) => Promise<void>,
): Promise<string[]> {
  const fees = await feeKeys();
  if (fees.length === 0) throw new Error("No membership fees found. Set up the membership categories first.");
  const cheapest = fees[0];
  const middle = fees[Math.min(1, fees.length - 1)];
  const highest = fees[fees.length - 1];
  const club = async (name: string) => {
    const id = await clubId(name);
    return id ? { clubId: id, clubOtherName: null } : { clubId: null, clubOtherName: name };
  };

  const people = [
    {
      note: "Ladies, wants a league team, highest fee",
      answers: {
        firstName: "TEST Anna", lastName: "Lee", email: "test-anna.lee@example.com", phone: "+852 5000 0001",
        membershipSection: "women", dateOfBirth: yearsAgo(46), positions: ["Midfielder"],
        ...(await club("HKCC")), currentDivisions: ["Division 2"], wantsLeagueTeam: true, feeCategoryKey: highest,
        interests: ["League Games", "Social Games"], availability: ["Weekend mornings"],
        playingExperience: "Test registration. Played in the Netherlands for 20 years.",
        heardAboutUs: "Friend", applicantNotes: "Test registration, safe to remove.",
      },
    },
    {
      note: "Mens, wants a league team, highest fee",
      answers: {
        firstName: "TEST Mark", lastName: "de Vries", email: "test-mark.devries@example.com", phone: "+852 5000 0002",
        membershipSection: "men", dateOfBirth: yearsAgo(52), positions: ["Defender", "Midfielder"],
        ...(await club("Valley")), currentDivisions: ["Division 3"], wantsLeagueTeam: true, feeCategoryKey: highest,
        interests: ["League Games", "Touring / Tournament Games"], availability: ["Weekend afternoons"],
        playingExperience: "Test registration.", heardAboutUs: "Website", applicantNotes: null,
      },
    },
    {
      note: "Mens, under 35 (flagged)",
      answers: {
        firstName: "TEST Sam", lastName: "Wong", email: "test-sam.wong@example.com", phone: "+852 5000 0003",
        membershipSection: "men", dateOfBirth: yearsAgo(29), positions: ["Forward"],
        ...(await club("KCC")), currentDivisions: ["Premier League"], wantsLeagueTeam: false, feeCategoryKey: middle,
        interests: ["Social Games"], availability: ["Flexible"],
        playingExperience: "Test registration. Too young for Masters on purpose.", heardAboutUs: "Instagram", applicantNotes: null,
      },
    },
    {
      note: "Ladies, club typed under Other, not currently playing, cheapest fee",
      answers: {
        firstName: "TEST Karen", lastName: "Chan", email: "test-karen.chan@example.com", phone: "+852 5000 0004",
        membershipSection: "women", dateOfBirth: yearsAgo(58), positions: ["Goalkeeper"],
        clubId: null, clubOtherName: "TEST Lantau Hockey", currentDivisions: ["Not currently playing"],
        wantsLeagueTeam: false, feeCategoryKey: cheapest,
        interests: ["Social Games"], availability: ["Weekday evenings"],
        playingExperience: "Test registration. Returning after a long break.", heardAboutUs: null,
        applicantNotes: "Test registration, safe to remove.",
      },
    },
    {
      note: "Mens, first of a pair",
      answers: {
        firstName: "TEST Peter", lastName: "Ho", email: "test-peter.ho@example.com", phone: "+852 5000 0005",
        membershipSection: "men", dateOfBirth: yearsAgo(61, "03-02"), positions: ["Midfielder"],
        ...(await club("HKFC")), currentDivisions: ["Division 5"], wantsLeagueTeam: true, feeCategoryKey: highest,
        interests: ["League Games"], availability: ["Weekend mornings"],
        playingExperience: "Test registration.", heardAboutUs: "Club notice board", applicantNotes: null,
      },
    },
    {
      note: "Same name and date of birth as TEST Peter Ho, other email (flagged as possible duplicate)",
      answers: {
        firstName: "TEST Peter", lastName: "Ho", email: "test-peter.ho.work@example.com", phone: "+852 5000 0006",
        membershipSection: "men", dateOfBirth: yearsAgo(61, "03-02"), positions: ["Midfielder"],
        ...(await club("HKFC")), currentDivisions: ["Division 5"], wantsLeagueTeam: false, feeCategoryKey: middle,
        interests: ["Social Games"], availability: ["Weekend mornings"],
        playingExperience: "Test registration, sent twice with a work email.", heardAboutUs: null, applicantNotes: null,
      },
    },
  ];

  const added: string[] = [];
  for (const person of people) {
    await save(registrationAnswers.parse(person.answers));
    added.push(`${person.answers.firstName} ${person.answers.lastName} (${person.note})`);
  }
  return added;
}

export async function removeTestRegistrations(): Promise<{ registrations: number; members: string[] }> {
  const result = await db.transaction(async (tx) => {
    const members = await tx.select({ id: playersTable.id, name: playersTable.name }).from(playersTable)
      .where(and(like(playersTable.name, NAME_PATTERN), ilike(playersTable.email, EMAIL_PATTERN)));
    const memberIds = members.map((row) => row.id);

    const registrations = await tx.delete(membershipInterestSubmissionsTable).where(and(
      eq(membershipInterestSubmissionsTable.source, REGISTRATION_SOURCE),
      ilike(membershipInterestSubmissionsTable.submittedEmail, EMAIL_PATTERN),
    )).returning({ id: membershipInterestSubmissionsTable.id });

    if (memberIds.length > 0) {
      // Any other row still pointing at a test member just loses the link.
      await tx.update(membershipInterestSubmissionsTable).set({ matchedPlayerId: null })
        .where(inArray(membershipInterestSubmissionsTable.matchedPlayerId, memberIds));
      await tx.delete(playerParticipationsTable).where(inArray(playerParticipationsTable.playerId, memberIds));
      // Categories, groups, squads etc. are removed with the member (cascade).
      await tx.delete(playersTable).where(inArray(playersTable.id, memberIds));
    }

    return { registrations: registrations.length, members };
  });

  return { registrations: result.registrations, members: result.members.map((row) => row.name) };
}
