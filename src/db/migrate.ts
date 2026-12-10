import "dotenv/config";
import { getDb, INITIAL_DDL, seedRbac } from "./index";
import { sql } from "drizzle-orm";

async function main() {
  const db = await getDb();
  // Ensure DDL is applied for Postgres targets as well
  const statements = INITIAL_DDL.split(";").filter((s) => s.trim().length > 0);
  for (const stmt of statements) {
    try {
      await db.execute(sql.raw(stmt));
    } catch {
      // Ignore idempotent DDL errors when statements contain DO $$ blocks
    }
  }
  await seedRbac(db);
  console.log("Database migration and RBAC seed completed.");
  process.exit(0);
}

main().catch((err) => {
  console.error("Migration failed:", err);
  process.exit(1);
});
