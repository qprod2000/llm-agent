import { createUIMessageStreamResponse, safeValidateUIMessages } from "ai";
import { eq } from "drizzle-orm";
import { start } from "workflow/api";
import { z } from "zod";
import {
  type AppUIMessage,
  deleteMessage,
  getOrCreateChat,
  loadMessages,
  saveUserMessage,
  titleFrom,
} from "@/lib/chats";
import { db, schema } from "@/lib/db";
import { env } from "@/lib/env";
import { checkLimits, expireStaleRuns } from "@/lib/limits";
import { uidFromRequest } from "@/lib/session";
import { imageToolEnabled } from "@/lib/tools/image";
import { uiStreamFromRun } from "@/lib/workflow-stream";
import { chatTurn } from "@/workflows/chat-turn";

// Route ini hanya memulai workflow dan meneruskan stream-nya. Jika function
// ini timeout atau browser putus, workflow tetap jalan; client menyambung lagi
// lewat /api/chat/[id]/stream.
export const maxDuration = 300;

const { runs } = schema;

// Client hanya mengirim pesan TERAKHIR. Riwayat dimuat dari DB, yang menjadi
// sumber kebenaran (client tidak bisa menyisipkan riwayat palsu).
const bodySchema = z.object({
  id: z.string().regex(/^[\w-]{8,64}$/),
  trigger: z.enum(["submit-message", "regenerate-message"]),
  messageId: z.string().max(128).optional(),
  message: z.unknown().optional(),
});

class Conflict extends Error {}

function json(status: number, error: string, headers?: Record<string, string>) {
  return Response.json({ error }, { status, headers });
}

function isUniqueViolation(e: unknown): boolean {
  const err = e as { code?: string; cause?: { code?: string } };
  return err?.code === "23505" || err?.cause?.code === "23505";
}

function errorText(e: unknown): string {
  return (e instanceof Error ? e.message : String(e)).slice(0, 2000);
}

export async function POST(req: Request) {
  const userId = await uidFromRequest(req);
  if (!userId) return json(401, "Sesi tidak valid. Muat ulang halaman.");

  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return json(400, "Body tidak valid");
  const { id: chatId, trigger } = parsed.data;

  const [primary] = env.models;
  if (!primary) return json(500, "LLM_MODELS belum diisi");

  const limit = await checkLimits(userId);
  if (!limit.ok) return json(limit.status, limit.reason, { "Retry-After": String(limit.retryAfter) });

  // --- Validasi pesan user (wajib untuk submit, opsional untuk regenerate) --
  let userMessage: AppUIMessage | undefined;
  if (trigger === "submit-message" && parsed.data.message === undefined) return json(400, "Pesan wajib diisi");
  if (parsed.data.message !== undefined) {
    const v = await safeValidateUIMessages<AppUIMessage>({ messages: [parsed.data.message] });
    if (!v.success || v.data[0].role !== "user") return json(400, "Pesan tidak valid");
    userMessage = v.data[0];
    if (!userMessage.parts.some((p) => p.type === "text" && p.text.trim())) return json(400, "Pesan kosong");
  }

  const chat = await getOrCreateChat(chatId, userId, userMessage ? titleFrom(userMessage) : "Chat baru");
  if (!chat) return json(404, "Chat tidak ditemukan");

  await expireStaleRuns(chatId);

  // --- Run + pesan user dalam SATU transaksi -------------------------------
  // Unique index runs_one_active_per_chat menolak run kedua di chat yang sama.
  // Karena pesan user disimpan di transaksi yang sama, pesan dari request
  // yang ditolak ikut dibatalkan dan riwayat tidak rusak.
  let runId: string;
  let history: AppUIMessage[];
  try {
    ({ runId, history } = await db().transaction(async (tx) => {
      const [run] = await tx
        .insert(runs)
        .values({ chatId, userId, triggerMessageId: userMessage?.id ?? "-", modelRequested: primary })
        .returning({ id: runs.id });

      if (userMessage) await saveUserMessage(chatId, userMessage, tx);

      let h = await loadMessages(chatId, tx);
      if (trigger === "regenerate-message") {
        // Hapus jawaban assistant di ujung riwayat. ID pesan di client bisa
        // berbeda dengan ID di DB (pesan disimpan oleh workflow), jadi yang
        // dihapus ditentukan dari DB, bukan dari messageId client.
        while (h.at(-1)?.role === "assistant") {
          await deleteMessage(chatId, h.at(-1)!.id, tx);
          h = h.slice(0, -1);
        }
      }
      if (h.length > env.historyMaxMessages) {
        h = h.slice(-env.historyMaxMessages);
        while (h.length > 0 && h[0].role !== "user") h.shift();
      }
      const last = h.at(-1);
      // Pesan terakhir bukan dari user = pesan ini sudah dijawab (submit
      // ganda / retry jaringan). Jangan jalankan model lagi.
      if (!last || last.role !== "user") throw new Conflict("Pesan ini sudah dijawab");

      await tx.update(runs).set({ triggerMessageId: last.id }).where(eq(runs.id, run.id));
      return { runId: run.id, history: h };
    }));
  } catch (e) {
    if (e instanceof Conflict) return json(409, e.message);
    if (isUniqueViolation(e)) return json(409, "Chat ini sedang memproses pesan lain");
    throw e;
  }

  // --- Mulai workflow durable ---------------------------------------------
  let run: Awaited<ReturnType<typeof start>>;
  try {
    run = await start(chatTurn, [
      {
        runId,
        chatId,
        userId,
        history,
        models: env.models,
        maxSteps: env.maxSteps,
        systemPrompt: env.systemPrompt,
        imageEnabled: imageToolEnabled(),
      },
    ]);
  } catch (e) {
    await db()
      .update(runs)
      .set({ status: "failed", error: `start gagal: ${errorText(e)}`, finishedAt: new Date() })
      .where(eq(runs.id, runId));
    throw e;
  }
  await db().update(runs).set({ workflowRunId: run.runId }).where(eq(runs.id, runId));

  return createUIMessageStreamResponse({
    stream: uiStreamFromRun(run),
    headers: { "x-workflow-run-id": run.runId },
  });
}
