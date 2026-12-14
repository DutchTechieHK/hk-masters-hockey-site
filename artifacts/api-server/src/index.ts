import app from "./app";
import { db } from "@workspace/db";
import { playersTable } from "@workspace/db/schema";
import { isNull, isNotNull, sql } from "drizzle-orm";
import { scheduleDailyPledgeDigest } from "./jobs/dailyPledgeDigest";
import { scheduleNotionMemberSync } from "./jobs/notionMemberSync";
import { ensureMembershipFoundation } from "./routes/players";
import { ensureSquadStorage } from "./utils/squads";
import { ensureRegistrationStorage } from "./utils/registrationStorage";
import { ensureCategoryListStorage } from "./utils/memberCategories";
import { ensureTeamSetupStorage, autoLinkTypedStaffNames } from "./utils/teamSetup";

const rawPort = process.env["PORT"];

if (!rawPort) {
  throw new Error(
    "PORT environment variable is required but was not provided.",
  );
}

const port = Number(rawPort);

if (Number.isNaN(port) || port <= 0) {
  throw new Error(`Invalid PORT value: "${rawPort}"`);
}

async function backfillPortalAccess() {
  try {
    const result = await db
      .update(playersTable)
      .set({ lastPortalAccessAt: sql`passport_copy_uploaded_at` })
      .where(
        sql`last_portal_access_at IS NULL AND passport_copy_uploaded_at IS NOT NULL`,
      );
    console.log("[backfill] last_portal_access_at from passport uploads done");
  } catch (err) {
    console.error("[backfill] last_portal_access_at backfill failed:", err);
  }
}

async function start() {
  // Registration columns and clubs list. Must run before anything selects
  // members or registrations; logs and carries on if it cannot.
  await ensureRegistrationStorage();
  await backfillPortalAccess();
  // Never blocks start-up: without the squad table the app runs with one team per member.
  await ensureSquadStorage(true);
  await ensureCategoryListStorage(true);
  // Team categories and linked staff. Typed staff names that match exactly
  // one member are linked once here; failures never block start-up.
  if (await ensureTeamSetupStorage(true)) {
    await autoLinkTypedStaffNames().catch((error) => console.error("[team-setup] auto-link failed:", error));
  }
  await ensureMembershipFoundation();
  app.listen(port, () => {
    console.log(`Server listening on port ${port}`);
    scheduleDailyPledgeDigest();
    scheduleNotionMemberSync();
  });
}

start().catch((error) => {
  console.error("[startup] Failed to initialize membership foundation:", error);
  process.exit(1);
});
