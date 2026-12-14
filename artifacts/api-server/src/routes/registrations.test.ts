import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import crypto from "crypto";
import { readFileSync } from "fs";
import { PAGE_TEXT_DEFAULTS } from "../data/pageTextDefaults";
import { and, eq, inArray, like } from "drizzle-orm";
import {
  db, clubsTable, membershipInterestSubmissionsTable, playerParticipationsTable, playersTable,
  playerCategoriesTable, teamsTable,
} from "@workspace/db";
import { siteContentTable } from "@workspace/db/schema";
import app from "../app";
import { createSession } from "../middleware/adminSession";
import { ensureMembershipFoundation } from "./players";
import { ensureRegistrationStorage } from "../utils/registrationStorage";
import { ensureCategoryListStorage, setMemberCategories } from "../utils/memberCategories";

const tag = `reg-${crypto.randomBytes(4).toString("hex")}`;
const email = (name: string) => `${tag}-${name}@example.invalid`;
let adminToken: string;
let clubId: number;
let seasonId: number;
let visitor = 0;

const submit = (answers: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
  request(app).post("/api/registrations")
    // A different visitor per call so the per-visitor limit does not trip in tests.
    .set("x-nf-client-connection-ip", `10.0.0.${++visitor}`)
    .send({ answers, consent: true, ...extra });
const admin = (method: "get" | "post" | "patch", path: string) =>
  request(app)[method](`/api/registrations${path}`).set("x-session-token", adminToken);

function answers(overrides: Record<string, unknown> = {}) {
  return {
    firstName: "Anna",
    lastName: "Jansen",
    email: email("anna"),
    phone: "+852 9123 4567",
    membershipSection: "women",
    dateOfBirth: "1980-05-01",
    positions: ["Defender", "Midfielder"],
    clubId,
    currentDivisions: ["Division 2"],
    wantsLeagueTeam: true,
    feeCategoryKey: "social_player",
    interests: ["League Games"],
    availability: ["Weekend mornings"],
    playingExperience: "20 years",
    heardAboutUs: "Friend",
    applicantNotes: null,
    ...overrides,
  };
}

async function registrationFor(address: string) {
  const [row] = await db.select().from(membershipInterestSubmissionsTable)
    .where(and(eq(membershipInterestSubmissionsTable.source, "web_form"), eq(membershipInterestSubmissionsTable.submittedEmail, address)));
  return row;
}

beforeAll(async () => {
  expect(await ensureRegistrationStorage()).toBe(true);
  await ensureCategoryListStorage(true);
  seasonId = (await ensureMembershipFoundation()).currentSeasonId;
  const [club] = await db.insert(clubsTable).values({ name: `${tag} Club`, sortOrder: 1 }).returning();
  clubId = club.id;
  adminToken = await createSession("Test Admin");
});

afterAll(async () => {
  const players = await db.select({ id: playersTable.id }).from(playersTable).where(like(playersTable.email, `${tag}-%`));
  const ids = players.map((p) => p.id);
  await db.delete(membershipInterestSubmissionsTable).where(like(membershipInterestSubmissionsTable.submittedEmail, `${tag}-%`));
  if (ids.length) {
    await db.delete(playerCategoriesTable).where(inArray(playerCategoriesTable.playerId, ids));
    await db.delete(playerParticipationsTable).where(inArray(playerParticipationsTable.playerId, ids));
    await db.delete(playersTable).where(inArray(playersTable.id, ids));
  }
  await db.delete(clubsTable).where(like(clubsTable.name, `${tag}%`));
});

describe("public registration form API", () => {
  it("offers clubs, fee tiers and answer options", async () => {
    const res = await request(app).get("/api/registrations/options");
    expect(res.status).toBe(200);
    expect(res.body.clubs.some((c: { id: number }) => c.id === clubId)).toBe(true);
    expect(res.body.clubs.length).toBeGreaterThan(1);
    expect(res.body.feeTiers.map((t: { fee: number }) => t.fee)).toEqual(expect.arrayContaining([100, 300, 500]));
    expect(res.body.feeTiers.some((t: { key: string }) => t.key === "trials" || t.key === "awaiting_selection")).toBe(false);
    expect(res.body.positions).toContain("Goalkeeper");
  });

  it("requires consent", async () => {
    const res = await request(app).post("/api/registrations").set("x-nf-client-connection-ip", "10.1.0.1")
      .send({ answers: answers({ email: email("noconsent") }), consent: false });
    expect(res.status).toBe(400);
    expect(await registrationFor(email("noconsent"))).toBeUndefined();
  });

  it("explains missing answers in plain words", async () => {
    const res = await submit(answers({ email: email("noclub"), clubId: null, clubOtherName: "", positions: [] }));
    expect(res.status).toBe(400);
    expect(res.body.fieldErrors.positions).toBe("Choose at least one position.");
    expect(res.body.fieldErrors.clubId).toMatch(/club/i);
  });

  it("rejects fee tiers that are not offered", async () => {
    const res = await submit(answers({ email: email("tier"), feeCategoryKey: "trials" }));
    expect(res.status).toBe(400);
    expect(res.body.field).toBe("feeCategoryKey");
  });

  it("silently drops submissions that fill the spam trap", async () => {
    const res = await submit(answers({ email: email("bot") }), { website: "http://spam" });
    expect(res.status).toBe(201);
    expect(await registrationFor(email("bot"))).toBeUndefined();
  });

  it("stores a registration as New without creating a member", async () => {
    const res = await submit(answers(), { marketingOptIn: true });
    expect(res.status).toBe(201);
    expect(res.body).toEqual({ status: "received" });
    const row = await registrationFor(email("anna"));
    expect(row).toMatchObject({
      reviewStatus: "new", matchStatus: "pending", seasonId, submittedName: "Anna Jansen", firstName: "Anna",
      lastName: "Jansen", membershipSection: "women", membershipTier: "trials", positions: ["Defender", "Midfielder"],
      clubId, currentDivisions: ["Division 2"], wantsLeagueTeam: true, feeCategoryKey: "social_player",
      feeAmount: "300.00", marketingOptIn: true,
    });
    expect(row.consentVersion).toMatch(/^2026-12-v1-[0-9a-f]{8}$/);
    expect(row.consentedAt).toBeInstanceOf(Date);
    const members = await db.select().from(playersTable).where(eq(playersTable.email, email("anna")));
    expect(members).toHaveLength(0);
  });

  it("updates the first registration when the same email registers again", async () => {
    const res = await submit(answers({ email: email("anna").toUpperCase(), phone: "+852 5555 0000" }));
    expect(res.status).toBe(201);
    const rows = await db.select().from(membershipInterestSubmissionsTable)
      .where(like(membershipInterestSubmissionsTable.submittedEmail, email("anna")));
    expect(rows).toHaveLength(1);
    expect(rows[0].submittedPhone).toBe("+852 5555 0000");
    expect((rows[0].reviewLog as Array<{ action: string }>).map((e) => e.action)).toEqual(["submitted", "resubmitted"]);
  });

  it("keeps form registrations out of the old Notion review panel", async () => {
    const row = await registrationFor(email("anna"));
    const list = await request(app).get("/api/players/membership/interest-submissions").set("x-session-token", adminToken);
    expect(list.status).toBe(200);
    expect(list.body.some((s: { id: number }) => s.id === row.id)).toBe(false);
    const patch = await request(app).patch(`/api/players/membership/interest-submissions/${row.id}`)
      .set("x-session-token", adminToken).send({ dismiss: true, membershipTier: "awaiting_selection" });
    expect(patch.status).toBe(404);
  });
});

describe("admin registrations API", () => {
  it("is admin only", async () => {
    expect((await request(app).get("/api/registrations")).status).toBe(401);
    expect((await request(app).get("/api/clubs")).status).toBe(401);
  });

  it("lists this season's registrations with flags and filters", async () => {
    await submit(answers({ email: email("young"), firstName: "Young", dateOfBirth: "2000-01-01", membershipSection: "men" }));
    const res = await admin("get", "?section=women");
    expect(res.status).toBe(200);
    const anna = res.body.find((r: { email: string }) => r.email === email("anna"));
    expect(anna).toMatchObject({ reviewStatus: "new", clubName: `${tag} Club`, feeAmount: 300 });
    expect(anna.flags).toMatchObject({ under35: false, existingMember: false });
    expect(res.body.some((r: { email: string }) => r.email === email("young"))).toBe(false);
    const men = await admin("get", "?section=men&status=new");
    expect(men.body.find((r: { email: string }) => r.email === email("young")).flags.under35).toBe(true);
  });

  it("approves a new person into a new member with status and fee", async () => {
    const row = await registrationFor(email("anna"));
    const res = await admin("post", `/${row.id}/approve`).send({});
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ created: true, membershipTier: "trials", amountDue: 300 });
    const [member] = await db.select().from(playersTable).where(eq(playersTable.id, res.body.playerId));
    expect(member).toMatchObject({
      name: "Anna Jansen", email: email("anna"), currentMembershipTier: "trials", currentMembershipSection: "women",
      dateOfBirth: "1980-05-01", position: "Defender, Midfielder", clubId, currentDivisions: ["Division 2"],
    });
    const [participation] = await db.select().from(playerParticipationsTable).where(and(
      eq(playerParticipationsTable.playerId, member.id), eq(playerParticipationsTable.seasonId, seasonId)));
    expect(participation).toMatchObject({ membershipTier: "trials", amountDue: "300.00", source: "web_form" });
    expect(res.body.registration).toMatchObject({ reviewStatus: "approved", matchedPlayerId: member.id, reviewedBy: "Test Admin" });
    // A second approve is refused.
    expect((await admin("post", `/${row.id}/approve`).send({})).status).toBe(409);
  });

  it("asks which value to keep when an existing member has different details", async () => {
    const [team] = await db.select({ id: teamsTable.id }).from(teamsTable).limit(1);
    const [existing] = await db.insert(playersTable).values({
      teamId: team.id, name: "Ben de Vries", email: email("ben"), dateOfBirth: "1975-02-02", position: "Forward",
      currentMembershipSection: "men", memberStatus: "active",
    }).returning();
    await db.insert(playerParticipationsTable).values({ playerId: existing.id, seasonId, membershipSection: "men" });
    await db.transaction((tx) => setMemberCategories(tx, { playerId: existing.id, seasonId, requested: ["masters_division_one"] }));

    await submit(answers({ email: email("ben"), firstName: "Ben", lastName: "de Vries", membershipSection: "men",
      dateOfBirth: "1975-03-03", positions: ["Forward"], wantsLeagueTeam: false, feeCategoryKey: "community_member" }));
    const row = await registrationFor(email("ben"));
    const detail = await admin("get", `/${row.id}`);
    expect(detail.body.flags.existingMember).toBe(true);
    expect(detail.body.emailMatches[0].differences).toEqual([
      { field: "dateOfBirth", memberValue: "1975-02-02", registrationValue: "1975-03-03" },
    ]);

    const refused = await admin("post", `/${row.id}/approve`).send({});
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe("differences");

    const res = await admin("post", `/${row.id}/approve`).send({ fieldChoices: { dateOfBirth: "member" }, keepCurrentFee: true });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ created: false, playerId: existing.id, membershipTier: "masters_division_one", amountDue: 500 });
    const [member] = await db.select().from(playersTable).where(eq(playersTable.id, existing.id));
    // Kept the member's date of birth, filled the empty club and phone, kept the League Player category.
    expect(member).toMatchObject({ dateOfBirth: "1975-02-02", clubId, phone: "+852 9123 4567", currentMembershipTier: "masters_division_one" });
  });

  it("asks which member to use when two members share the email", async () => {
    const [team] = await db.select({ id: teamsTable.id }).from(teamsTable).limit(1);
    await db.insert(playersTable).values([
      { teamId: team.id, name: "Partner One", email: email("shared") },
      { teamId: team.id, name: "Partner Two", email: email("shared") },
    ]);
    await submit(answers({ email: email("shared"), firstName: "Partner", lastName: "Two" }));
    const row = await registrationFor(email("shared"));
    const list = await admin("get", "");
    expect(list.body.find((r: { id: number }) => r.id === row.id).flags.sharedEmail).toBe(true);
    const res = await admin("post", `/${row.id}/approve`).send({});
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("ambiguous_email");
    expect(res.body.candidates).toHaveLength(2);
  });

  it("flags a possible duplicate with the same name and date of birth under another email", async () => {
    await submit(answers({ email: email("anna-alt") }));
    const list = await admin("get", "");
    expect(list.body.find((r: { email: string }) => r.email === email("anna-alt")).flags.possibleDuplicate).toBe(true);
  });

  it("marks a duplicate: links the member and only fills empty fields", async () => {
    const row = await registrationFor(email("anna-alt"));
    const [anna] = await db.select().from(playersTable).where(eq(playersTable.email, email("anna")));
    await db.update(playersTable).set({ phone: null }).where(eq(playersTable.id, anna.id));
    const res = await admin("post", `/${row.id}/duplicate`).send({ playerId: anna.id, note: "Second email" });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ reviewStatus: "duplicate", matchedPlayerId: anna.id });
    const [after] = await db.select().from(playersTable).where(eq(playersTable.id, anna.id));
    expect(after.phone).toBe("+852 9123 4567");
    expect(after.email).toBe(email("anna"));
  });

  it("marks not eligible and reopens", async () => {
    const row = await registrationFor(email("young"));
    const ne = await admin("post", `/${row.id}/not-eligible`).send({ note: "Under 35" });
    expect(ne.status).toBe(200);
    expect(ne.body.reviewStatus).toBe("not_eligible");
    expect((await admin("patch", `/${row.id}`).send({ answers: { phone: "12345678" } })).status).toBe(409);
    const re = await admin("post", `/${row.id}/reopen`).send({});
    expect(re.body.reviewStatus).toBe("new");
    expect(re.body.reviewLog.map((e: { action: string }) => e.action)).toEqual(["submitted", "marked_not_eligible", "reopened"]);
    const approved = await registrationFor(email("anna"));
    expect((await admin("post", `/${approved.id}/reopen`).send({})).status).toBe(409);
  });

  it("lets an admin edit answers and notes, and logs who did it", async () => {
    const row = await registrationFor(email("young"));
    const res = await admin("patch", `/${row.id}`).send({ answers: { dateOfBirth: "1985-01-01" }, adminNotes: "Checked ID" });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ dateOfBirth: "1985-01-01", adminNotes: "Checked ID" });
    expect(res.body.flags.under35).toBe(false);
    const last = res.body.reviewLog.slice(-2);
    expect(last).toEqual([
      expect.objectContaining({ by: "Test Admin", action: "edited", fields: ["dateOfBirth"] }),
      expect.objectContaining({ by: "Test Admin", action: "notes_updated" }),
    ]);
  });

  it("exports CSV safely", async () => {
    await submit(answers({ email: email("csv"), firstName: "=HYPERLINK(\"x\")", lastName: "Comma, Name" }));
    const res = await admin("get", "/export.csv");
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toMatch(/text\/csv/);
    expect(res.text).toContain("First name,Last name");
    expect(res.text).toContain(`"'=HYPERLINK(""x"")"`);
    expect(res.text).toContain(`"Comma, Name"`);
  });
});

describe("clubs list", () => {
  it("lets admins add, rename and hide clubs", async () => {
    const created = await request(app).post("/api/clubs").set("x-session-token", adminToken).send({ name: `${tag} New Club` });
    expect(created.status).toBe(201);
    const dupe = await request(app).post("/api/clubs").set("x-session-token", adminToken).send({ name: `${tag} new club` });
    expect(dupe.status).toBe(400);
    const hidden = await request(app).patch(`/api/clubs/${created.body.id}`).set("x-session-token", adminToken).send({ active: false });
    expect(hidden.body.active).toBe(false);
    const options = await request(app).get("/api/registrations/options");
    expect(options.body.clubs.some((c: { id: number }) => c.id === created.body.id)).toBe(false);
    const rejected = await submit(answers({ email: email("hidden-club"), clubId: created.body.id }));
    expect(rejected.status).toBe(400);
    const list = await request(app).get("/api/clubs").set("x-session-token", adminToken);
    const testClub = list.body.find((c: { id: number }) => c.id === clubId);
    expect(testClub.registrationCount).toBeGreaterThan(0);
    expect(testClub.memberCount).toBeGreaterThan(0);
  });
});

describe("test registrations", () => {
  it("adds six TEST registrations and removes them with members approved from them, nothing else", async () => {
    const realBefore = await db.select({ id: playersTable.id }).from(playersTable);
    const added = await request(app).post("/api/registrations/test-data").set("x-session-token", adminToken);
    expect(added.status).toBe(201);
    expect(added.body.added).toHaveLength(6);
    // Adding again refreshes the same six rows.
    await request(app).post("/api/registrations/test-data").set("x-session-token", adminToken);
    const list = await admin("get", "?status=new");
    const tests = list.body.filter((r: { email: string }) => r.email.startsWith("test-") && r.email.endsWith("@example.com"));
    expect(tests).toHaveLength(6);
    expect(tests.some((r: { flags: { under35: boolean } }) => r.flags.under35)).toBe(true);
    expect(tests.filter((r: { flags: { possibleDuplicate: boolean } }) => r.flags.possibleDuplicate)).toHaveLength(2);

    const anna = tests.find((r: { email: string }) => r.email === "test-anna.lee@example.com");
    const approved = await admin("post", `/${anna.id}/approve`).send({ createNew: true });
    expect(approved.status).toBe(200);

    const removed = await request(app).delete("/api/registrations/test-data").set("x-session-token", adminToken);
    expect(removed.status).toBe(200);
    expect(removed.body.registrations).toBe(6);
    expect(removed.body.members).toEqual(["TEST Anna Lee"]);
    const realAfter = await db.select({ id: playersTable.id }).from(playersTable);
    expect(realAfter.map((p) => p.id).sort()).toEqual(realBefore.map((p) => p.id).sort());
    expect(await registrationFor("test-anna.lee@example.com")).toBeUndefined();

    const noAuth = await request(app).delete("/api/registrations/test-data");
    expect(noAuth.status).toBe(401);
  });
});

describe("register page wording", () => {
  it("ships the same default wording on the public site as in the API", async () => {
    const fallback = JSON.parse(readFileSync(new URL("../../../hk-masters-web/src/content/register.json", import.meta.url), "utf8"));
    expect(PAGE_TEXT_DEFAULTS.register).toEqual(fallback);
  });

  it("gives new registrations a new consent version when the consent wording is edited", async () => {
    const [original] = await db.select().from(siteContentTable).limit(1);
    try {
      await submit(answers({ email: email("consent-a") }));
      const before = (await registrationFor(email("consent-a"))).consentVersion;
      const texts = await request(app).get("/api/site-content/page-texts");
      const saved = await request(app).put("/api/site-content/page-texts").set("x-session-token", adminToken)
        .send({ page: "register", texts: { consent_label: "I agree (edited wording)." }, updatedAt: texts.body.updatedAt });
      expect(saved.status).toBe(200);
      await submit(answers({ email: email("consent-b") }));
      const after = (await registrationFor(email("consent-b"))).consentVersion;
      expect(after).toMatch(/^2026-12-v1-[0-9a-f]{8}$/);
      expect(after).not.toBe(before);
    } finally {
      if (original) {
        await db.update(siteContentTable).set({ pageTexts: original.pageTexts, pageTextsUpdatedAt: original.pageTextsUpdatedAt })
          .where(eq(siteContentTable.id, original.id));
      }
    }
  });
});
