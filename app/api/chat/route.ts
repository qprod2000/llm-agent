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
import { BEST_JUDGE_PROMPT } from "@/lib/best";
import { isAttachment, MAX_USER_MESSAGE_CHARS } from "@/lib/attachments";
import { getSettings } from "@/lib/settings";
import { personalPrompt, STYLES } from "@/lib/styles";
import { checkLimits, expireStaleRuns } from "@/lib/limits";
import { getProject, projectContext } from "@/lib/projects";
import { availableModes, CHAT_MODES, type ChatMode, isChatMode, modeConfig } from "@/lib/modes";
import { uidFromRequest } from "@/lib/session";
import { imageToolEnabled } from "@/lib/tools/image";
import { uiStreamFromRun } from "@/lib/workflow-stream";
import { chatTurn } from "@/workflows/chat-turn";

// Route ini hanya memulai workflow dan meneruskan stream-nya. Jika function
// ini timeout atau browser putus, workflow tetap jalan; client menyambung lagi
// lewat /api/chat/[id]/stream.
export const maxDuration = 300;

const { runs, chats } = schema;

// Client hanya mengirim pesan TERAKHIR. Riwayat dimuat dari DB, yang menjadi
// sumber kebenaran (client tidak bisa menyisipkan riwayat palsu).
const bodySchema = z.object({
  id: z.string().regex(/^[\w-]{8,64}$/),
  trigger: z.enum(["submit-message", "regenerate-message"]),
  messageId: z.string().max(128).optional(),
  message: z.unknown().optional(),
  mode: z.enum(CHAT_MODES).optional(),
  // Hanya dipakai jika chat belum masuk proyek (chat baru dari halaman proyek).
  projectId: z.string().uuid().optional(),
  // Gaya jawaban; tanpa nilai = gaya bawaan di pengaturan user.
  style: z.enum(STYLES).optional(),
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

  const modes = availableModes();
  if (modes.length === 0) return json(500, "LLM_MODELS belum diisi");
  if (parsed.data.mode && !modes.includes(parsed.data.mode)) return json(400, "Mode ini tidak tersedia");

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
    const chars = userMessage.parts.reduce((n, p) => n + (p.type === "text" ? p.text.length : 0), 0);
    if (chars > MAX_USER_MESSAGE_CHARS) return json(413, "Pesan dan lampiran terlalu panjang. Kurangi atau pecah lampirannya.");
  }

  const chat = await getOrCreateChat(chatId, userId, userMessage ? titleFrom(userMessage) : "Chat baru");
  if (!chat) return json(404, "Chat tidak ditemukan");

  // Mode: pilihan di request, lalu mode terakhir chat, lalu mode pertama yang
  // tersedia. Mode chat yang sudah tidak tersedia (env dikosongkan) diabaikan.
  const stored: ChatMode | undefined = isChatMode(chat.mode) && modes.includes(chat.mode) ? chat.mode : undefined;
  const cfg = modeConfig(parsed.data.mode ?? stored ?? modes[0]);
  const primary = cfg.models[0];
  if (cfg.mode !== chat.mode) await db().update(chats).set({ mode: cfg.mode }).where(eq(chats.id, chatId));

  let projectId = chat.projectId;
  if (!projectId && parsed.data.projectId && (await getProject(parsed.data.projectId, userId))) {
    projectId = parsed.data.projectId;
    await db().update(chats).set({ projectId }).where(eq(chats.id, chatId));
  }
  // Pesan terakhir user dipakai untuk memilih kutipan pengetahuan proyek yang relevan.
  const query = userMessage
    ? userMessage.parts.map((p) => (p.type === "text" && !isAttachment(p.text) ? p.text : "")).join(" ").slice(0, 4000)
    : (chat.title ?? "");
  const context = projectId ? await projectContext(projectId, query) : "";
  // Instruksi pribadi + gaya jawaban berlaku di semua chat user ini.
  const settings = await getSettings(userId);
  const personal = personalPrompt(settings.instructions, parsed.data.style ?? settings.style);
  const base = personal ? `${cfg.systemPrompt}\n\n${personal}` : cfg.systemPrompt;
  const systemPrompt = context ? `${base}\n\n${context}` : base;
  // Mode jawaban terbaik: model calon (dipanggil berkali-kali) mendapat kutipan
  // proyek yang lebih ringkas; juri tetap mendapat kutipan penuh.
  const candidateContext =
    cfg.best && projectId ? await projectContext(projectId, query, env.bestCandidateContextMaxChars) : context;
  const best = cfg.best
    ? {
        candidates: cfg.best.candidates,
        candidateSystemPrompt: candidateContext ? `${base}\n\n${candidateContext}` : base,
        judgeSystemPrompt: [BEST_JUDGE_PROMPT, personal, context].filter(Boolean).join("\n\n"),
        timeoutMs: env.bestCandidateTimeoutMs,
        discussionRounds: cfg.best.discussionRounds,
        candidateHistoryMessages: env.bestCandidateHistoryMessages,
        heavyJudgeModels: cfg.best.heavyJudgeModels,
        classifierModels: env.classifierModels,
        heavyCandidates: cfg.best.heavyCandidates,
        webSearch: cfg.best.webSearch
          ? { tool: env.webSearchTool, perQuery: env.webSearchResults, maxChars: env.webSearchMaxChars }
          : undefined,
      }
    : undefined;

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
        .values({ chatId, userId, triggerMessageId: userMessage?.id ?? "-", mode: cfg.mode, modelRequested: primary })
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
        mode: cfg.mode,
        models: cfg.models,
        maxSteps: env.maxSteps,
        systemPrompt,
        toolsEnabled: cfg.tools,
        imageEnabled: cfg.tools && imageToolEnabled(),
        projectId,
        projectMemoryMaxChars: env.projectMemoryMaxChars,
        best,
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
    // Jumlah calon baru diketahui di workflow; label lengkap tersimpan di DB.
    stream: uiStreamFromRun(run, 0, best ? " · jawaban terbaik" : ""),
    headers: { "x-workflow-run-id": run.runId },
  });
}
