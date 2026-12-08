import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { requireEnv } from "@/lib/env";
import * as schema from "./schema";

// Satu koneksi per instance fungsi. `prepare: false` agar aman dipakai
// lewat connection pooler (PgBouncer/Supavisor/Neon pooler) mode transaksi.
const globalForDb = globalThis as unknown as { __sql?: ReturnType<typeof postgres> };

function client() {
  globalForDb.__sql ??= postgres(requireEnv("DATABASE_URL"), { prepare: false, max: 5 });
  return globalForDb.__sql;
}

let _db: ReturnType<typeof drizzle<typeof schema>> | undefined;

export function db() {
  _db ??= drizzle(client(), { schema });
  return _db;
}

export { schema };
