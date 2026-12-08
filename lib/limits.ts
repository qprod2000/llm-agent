import { and, eq, gte, sql } from "drizzle-orm";
import { getRun } from "workflow/api";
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
 * Lepaskan kunci "satu run aktif per chat" dari run yang sudah tidak hidup.
 *
 * Dengan Workflow SDK, run yang lama belum tentu mati: workflow bisa sedang
 * mengulang step. Karena itu status workflow-nya dicek dulu:
 * - workflow failed/cancelled (atau tidak ditemukan) -> run ditandai failed;
 * - workflow masih jalan tapi melewati MAX_RUN_SECONDS -> dibatalkan, lalu failed;
 * - selain itu dibiarkan (chat tetap terkunci sampai run selesai).
 */
export async function expireStaleRuns(chatId: string): Promise<void> {
  const active = await db()
    .select({ id: runs.id, workflowRunId: runs.workflowRunId, startedAt: runs.startedAt })
    .from(runs)
    .where(and(eq(runs.chatId, chatId), eq(runs.status, "running")));

  for (const r of active) {
    const tooOld = Date.now() - r.startedAt.getTime() > env.maxRunSeconds * 1000;
    let reason: string | null = null;

    if (!r.workflowRunId) {
      // Transaksi sudah commit tetapi start() gagal / belum tercatat.
      if (Date.now() - r.startedAt.getTime() > 60_000) reason = "workflow tidak pernah dimulai";
    } else {
      const run = getRun(r.workflowRunId);
      const status = await run.status.catch(() => "missing" as const);
      if (status === "failed" || status === "cancelled" || status === "missing") {
        reason = `workflow ${status}`;
      } else if (status === "completed") {
        // Workflow selesai tetapi step akhir tidak menulis status (seharusnya tidak terjadi).
        reason = "workflow selesai tanpa status akhir";
      } else if (tooOld) {
        await run.cancel().catch(() => {});
        reason = `timeout: melewati ${env.maxRunSeconds} detik`;
      }
    }

    if (reason) {
      await db()
        .update(runs)
        .set({ status: "failed", error: reason, finishedAt: new Date() })
        .where(and(eq(runs.id, r.id), eq(runs.status, "running")));
    }
  }
}
