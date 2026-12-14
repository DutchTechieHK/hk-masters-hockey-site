import { pgTable, serial, text, boolean, integer, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

/**
 * Hong Kong hockey clubs, editable by admins. Used by the registration
 * form's club pick list ("Other" is handled by a free-text field next to it)
 * and stored on members as their current club.
 */
export const clubsTable = pgTable("clubs", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  sortOrder: integer("sort_order").default(0).notNull(),
  active: boolean("active").default(true).notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (t) => ({
  nameUnique: uniqueIndex("clubs_name_lower_unique").on(sql`lower(${t.name})`),
}));

export type Club = typeof clubsTable.$inferSelect;
