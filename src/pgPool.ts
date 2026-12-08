import { Pool } from "pg";
import "dotenv/config";

const connectionString =
  process.env.DATABASE_URL ||
  "postgresql://postgres:dipak2374@localhost:5432/peers_automate";

export const pool = new Pool({
  connectionString,
});
