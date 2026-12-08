import { and, eq, gte, lt, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { env } from "@/lib/env";

const { runs } = schema;

export type LimitResult = { ok: true } | { ok: false; status: 429; reason: string; retryAfter: number };

function startOfUtcDay(): Date {
  const d = new Date();
  d.setUTCHours(0, 0, 0, 0);
  return d;
}

/**
 * Rate limit dan budget token, dihitung dari tabel runs (tanpa Redis).
 * Token dicatat dari `totalUsage` saat run selesai, jadi run yang sedang
 * berjalan belum terhitung: budget bisa terlampaui sedikit, tidak lebih dari
 * satu run per user.
 */
export async function checkLimits(userId: string): Promise<LimitResult> {
  const minuteAgo = new Date(Date.now() - 60_000);
  const today = startOfUtcDay();
  // Date mentah di template sql ditolak driver postgres-js; kirim sebagai ISO string.
  const todayIso = today.toISOString();
  const secondsToMidnight = Math.ceil((today.getTime() + 86_400_000 - Date.now()) / 1000);

  const [row] = await db()
    .select({
      lastMinute: sql<number>`count(*) filter (where ${runs.userId} = ${userId} and ${runs.startedAt} >= ${minuteAgo.toISOString()})`.mapWith(Number),
      userTokens: sql<number>`coalesce(sum(${runs.totalTokens}) filter (where ${runs.userId} = ${userId} and ${runs.startedAt} >= ${todayIso}), 0)`.mapWith(Number),
      globalTokens: sql<number>`coalesce(sum(${runs.totalTokens}) filter (where ${runs.startedAt} >= ${todayIso}), 0)`.mapWith(Number),
    })
    .from(runs)
    .where(gte(runs.startedAt, today < minuteAgo ? today : minuteAgo));

  if (env.rateLimitPerMinute > 0 && row.lastMinute >= env.rateLimitPerMinute) {
    return { ok: false, status: 429, reason: "Terlalu banyak permintaan. Coba lagi sebentar.", retryAfter: 60 };
  }
  if (env.dailyTokenBudgetPerUser > 0 && row.userTokens >= env.dailyTokenBudgetPerUser) {
    return { ok: false, status: 429, reason: "Kuota token harianmu habis.", retryAfter: secondsToMidnight };
  }
  if (env.dailyTokenBudgetGlobal > 0 && row.globalTokens >= env.dailyTokenBudgetGlobal) {
    return { ok: false, status: 429, reason: "Kuota harian aplikasi habis.", retryAfter: secondsToMidnight };
  }
  return { ok: true };
}

/**
 * Run yang masih "running" melewati MAX_RUN_SECONDS berarti fungsinya mati
 * (timeout/crash) tanpa sempat menulis status akhir. Tandai gagal supaya chat
 * tidak terkunci oleh unique index runs_one_active_per_chat.
 */
export async function expireStaleRuns(chatId: string): Promise<void> {
  const cutoff = new Date(Date.now() - env.maxRunSeconds * 1000);
  await db()
    .update(runs)
    .set({ status: "failed", error: "timeout: run tidak selesai", finishedAt: new Date() })
    .where(and(eq(runs.chatId, chatId), eq(runs.status, "running"), lt(runs.startedAt, cutoff)));
}
