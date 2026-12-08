import {
  convertToModelMessages,
  createUIMessageStreamResponse,
  isStepCount,
  safeValidateUIMessages,
  streamText,
  toUIMessageStream,
} from "ai";
import { and, eq } from "drizzle-orm";
import { after } from "next/server";
import { z } from "zod";
import {
  type AppUIMessage,
  deleteMessage,
  getOrCreateChat,
  loadMessages,
  saveUserMessage,
  titleFrom,
  upsertAssistantMessage,
} from "@/lib/chats";
import { db, schema } from "@/lib/db";
import { env } from "@/lib/env";
import { checkLimits, expireStaleRuns } from "@/lib/limits";
import { chatModel } from "@/lib/model";
import { uidFromRequest } from "@/lib/session";
import { buildTools } from "@/lib/tools";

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

function json(status: number, error: string, headers?: Record<string, string>) {
  return Response.json({ error }, { status, headers });
}

function isUniqueViolation(e: unknown): boolean {
  const err = e as { code?: string; cause?: { code?: string } };
  return err?.code === "23505" || err?.cause?.code === "23505";
}

class Conflict extends Error {}

function errorText(e: unknown): string {
  return (e instanceof Error ? e.message : String(e)).slice(0, 2000);
}

export async function POST(req: Request) {
  const userId = await uidFromRequest(req);
  if (!userId) return json(401, "Sesi tidak valid. Muat ulang halaman.");

  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return json(400, "Body tidak valid");
  const { id: chatId, trigger, messageId } = parsed.data;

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
  const { model, primary } = chatModel();
  let runId: string;
  let history: AppUIMessage[];
  try {
    ({ runId, history } = await db().transaction(async (tx) => {
      const [run] = await tx
        .insert(runs)
        .values({ chatId, userId, triggerMessageId: userMessage?.id ?? "-", modelRequested: primary })
        .returning({ id: runs.id });

      if (userMessage) await saveUserMessage(chatId, userMessage, tx);
      if (trigger === "regenerate-message" && messageId) await deleteMessage(chatId, messageId, tx);

      let h = await loadMessages(chatId, tx);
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

  // Update status akhir hanya jika run masih "running" (status pertama menang).
  const finishRun = (patch: Partial<typeof runs.$inferInsert>) =>
    db()
      .update(runs)
      .set({ ...patch, finishedAt: new Date() })
      .where(and(eq(runs.id, runId), eq(runs.status, "running")));

  let toolset: Awaited<ReturnType<typeof buildTools>>;
  let modelMessages: Awaited<ReturnType<typeof convertToModelMessages>>;
  try {
    toolset = await buildTools({ userId, runId });
    // AI SDK 6+: convertToModelMessages async.
    modelMessages = await convertToModelMessages(history, {
      tools: toolset.tools,
      ignoreIncompleteToolCalls: true,
    });
  } catch (e) {
    await finishRun({ status: "failed", error: errorText(e) });
    throw e;
  }
  const { tools, close } = toolset;

  const result = streamText({
    model,
    instructions: env.systemPrompt,
    messages: modelMessages,
    tools,
    stopWhen: isStepCount(env.maxSteps),
    // Mengulang request ke model yang SAMA untuk error sementara. Fallback ke
    // model lain diurus OpenRouter (lib/model.ts).
    maxRetries: 1,
    // Sengaja TANPA abortSignal: req.signal. Jika koneksi user putus, run tetap
    // selesai di server (stream dibaca habis di bawah) dan statusnya tercatat.
    onStepEnd: async (step) => {
      await db()
        .update(runs)
        .set({ steps: step.stepNumber + 1, modelServed: step.response.modelId })
        .where(eq(runs.id, runId));
    },
    onEnd: async (e) => {
      await finishRun({
        status: "done",
        modelServed: e.response.modelId,
        steps: e.steps.length,
        inputTokens: e.totalUsage.inputTokens ?? 0,
        outputTokens: e.totalUsage.outputTokens ?? 0,
        totalTokens: e.totalUsage.totalTokens ?? 0,
      });
    },
    onError: async ({ error }) => {
      console.error("[chat] stream error", error);
      await finishRun({ status: "failed", error: errorText(error) });
    },
    onAbort: async ({ steps }) => {
      await finishRun({ status: "aborted", steps: steps.length });
    },
  });

  const uiStream = toUIMessageStream<typeof tools, AppUIMessage>({
    stream: result.stream,
    tools,
    originalMessages: history,
    generateMessageId: () => crypto.randomUUID(),
    messageMetadata: ({ part }) => {
      if (part.type === "finish-step") return { model: part.response.modelId };
      if (part.type === "finish") return { totalTokens: part.totalUsage.totalTokens };
      return undefined;
    },
    onError: (error) => {
      const msg = errorText(error);
      if (/429|rate.?limit/i.test(msg)) return "Model sedang sibuk atau kena rate limit. Coba lagi sebentar.";
      return "Terjadi kesalahan saat membuat jawaban.";
    },
    onEnd: async ({ responseMessage }) => {
      try {
        if (responseMessage.parts.length > 0) await upsertAssistantMessage(chatId, responseMessage);
      } finally {
        await close();
      }
    },
  });

  // Satu cabang ke browser, satu cabang dibaca habis oleh server. Jika browser
  // putus, cabang server tetap menarik stream sampai selesai sehingga onEnd
  // (simpan pesan + catat usage) tetap jalan. after() menjaga fungsi tetap
  // hidup sampai itu selesai.
  const [toClient, toServer] = uiStream.tee();
  const drained = (async () => {
    const reader = toServer.getReader();
    while (!(await reader.read()).done) {
      /* buang */
    }
  })().catch(async (e) => {
    console.error("[chat] drain error", e);
    await finishRun({ status: "failed", error: errorText(e) });
  });
  after(() => drained);

  const headers: Record<string, string> = {};
  if (toolset.errors.length > 0) headers["X-MCP-Errors"] = String(toolset.errors.length);
  return createUIMessageStreamResponse({ stream: toClient, headers });
}
