import { Router, type Request, type Response, type NextFunction } from "express";
import { z } from "zod";
import { db, clubsTable, membershipInterestSubmissionsTable, playersTable } from "@workspace/db";
import { asc, eq, sql } from "drizzle-orm";
import { requireAdminAccess } from "../middleware/adminAuth";

/**
 * HK clubs list used by the registration form's club pick list.
 * Admin only. Clubs are never deleted (members and registrations point at
 * them); set active=false to hide one from the form.
 */
const router = Router();
router.use(requireAdminAccess);
router.use((_req, res, next) => { res.set("Cache-Control", "private, no-store"); next(); });

const clubInput = z.object({
  name: z.string().trim().min(1, "Enter the club name.").max(100),
  sortOrder: z.number().int().min(0).max(100000).optional(),
  active: z.boolean().optional(),
}).strict();

router.get("/", async (_req, res) => {
  const rows = await db.select({
    id: clubsTable.id, name: clubsTable.name, sortOrder: clubsTable.sortOrder, active: clubsTable.active,
    memberCount: sql<number>`(SELECT count(*)::int FROM ${playersTable} WHERE ${playersTable.clubId} = ${clubsTable.id})`,
    registrationCount: sql<number>`(SELECT count(*)::int FROM ${membershipInterestSubmissionsTable} WHERE ${membershipInterestSubmissionsTable.clubId} = ${clubsTable.id})`,
  }).from(clubsTable).orderBy(asc(clubsTable.sortOrder), asc(clubsTable.name));
  res.json(rows);
});

router.post("/", async (req, res) => {
  const input = clubInput.parse(req.body);
  const [row] = await db.insert(clubsTable).values({
    name: input.name,
    sortOrder: input.sortOrder ?? sql`coalesce((SELECT max(sort_order) FROM clubs), 0) + 10`,
    active: input.active ?? true,
  }).returning();
  res.status(201).json(row);
});

router.patch("/:id", async (req, res) => {
  const id = z.coerce.number().int().positive().parse(req.params.id);
  const input = clubInput.partial().parse(req.body);
  const [row] = await db.update(clubsTable).set({ ...input, updatedAt: new Date() })
    .where(eq(clubsTable.id, id)).returning();
  if (!row) { res.status(404).json({ error: "Club not found." }); return; }
  res.json(row);
});

router.use((error: unknown, _req: Request, res: Response, next: NextFunction) => {
  if (error instanceof z.ZodError) { res.status(400).json({ error: error.issues.map((i) => i.message).join(" ") }); return; }
  const databaseError = error as { code?: string; cause?: { code?: string } } | null;
  if (databaseError?.code === "23505" || databaseError?.cause?.code === "23505") {
    res.status(400).json({ error: "A club with that name already exists." }); return;
  }
  next(error);
});

export default router;
