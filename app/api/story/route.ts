import { streamText } from "ai";
import { z } from "zod";
import { db, schema } from "@/lib/db";
import { env } from "@/lib/env";
import { checkLimits } from "@/lib/limits";
import { availableModes, CHAT_MODES, modeConfig } from "@/lib/modes";
import { uidFromRequest } from "@/lib/session";
import { STORY_PRESETS } from "@/lib/story-presets";
import { OpenRouterWorkflowModel } from "@/lib/workflow-model";

// Halaman Storyboard (dipindahkan dari aplikasi Storyboard AI). Tidak memakai
// workflow: satu permintaan = satu jawaban yang di-stream langsung. Pemakaian
// token dicatat di tabel runs (tanpa chat) supaya ikut kuota harian.
export const maxDuration = 300;

const { runs } = schema;

const bodySchema = z.object({
  messages: z
    .array(z.object({ role: z.enum(["user", "assistant"]), content: z.string() }))
    .min(1)
    .max(40),
  preset: z.string().max(40),
  // Mode model AI Chat: "agent" atau "uncensored".
  mode: z.enum(CHAT_MODES).exclude(["best", "best_uncensored"]).optional(),
  temperature: z.number().optional(),
  notes: z.string().optional(),
});

function json(status: number, error: string, headers?: Record<string, string>) {
  return Response.json({ error }, { status, headers });
}

export async function POST(req: Request) {
  const userId = await uidFromRequest(req);
  if (!userId) return json(401, "Sesi tidak valid. Muat ulang halaman.");

  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return json(400, "Permintaan tidak valid.");
  const body = parsed.data;

  const modes = availableModes();
  if (modes.length === 0) return json(500, "LLM_MODELS belum diisi");
  const mode = body.mode && modes.includes(body.mode) ? body.mode : modes[0];
  // "Model standar" di Storyboard boleh memakai daftar sendiri (LLM_MODELS_STORY),
  // mis. model yang lebih cepat untuk jawaban panjang; mode tanpa sensor tetap.
  const models = mode === "agent" && env.modelsStory.length > 0 ? env.modelsStory : modeConfig(mode).models;

  const preset = STORY_PRESETS.find((p) => p.id === body.preset) ?? STORY_PRESETS[0];
  const t = body.temperature ?? 0.8;
  const temperature = Number.isFinite(t) ? Math.min(1.5, Math.max(0, t)) : 0.8;

  const messages = body.messages
    .filter((m) => m.content.trim())
    .slice(-20)
    .map((m) => ({ role: m.role, content: m.content }));
  if (messages.length === 0 || messages[messages.length - 1].role !== "user") return json(400, "Pesan tidak valid.");
  if (messages.reduce((n, m) => n + m.content.length, 0) > 24000) {
    return json(400, "Percakapan terlalu panjang. Mulai chat baru.");
  }

  const limit = await checkLimits(userId);
  if (!limit.ok) return json(limit.status, limit.reason, { "Retry-After": String(limit.retryAfter) });

  // Catatan cerita (ringkasan tokoh dan alur) hanya untuk preset yang memintanya.
  const notes = preset.useNotes && body.notes ? body.notes.trim().slice(0, 2000) : "";
  const system = notes
    ? `${preset.system}\n\nCATATAN CERITA SEJAK AWAL (pegangan agar tokoh dan alur tetap konsisten; perbarui di blok [CATATAN]):\n${notes}`
    : preset.system;

  const startedAt = new Date();
  const result = streamText({
    model: new OpenRouterWorkflowModel(models),
    system,
    messages,
    temperature,
    maxRetries: 1,
    abortSignal: req.signal,
    // Tanpa batas eksplisit sebagian provider memakai batas bawaan 4.096 token,
    // sehingga storyboard panjang terpotong.
    maxOutputTokens: preset.quick ? 2500 : 12000,
    ...(preset.quick
      ? {
          providerOptions: {
            venice: { venice_parameters: { disable_thinking: true } },
            openrouter: { reasoning: { enabled: false } },
          },
        }
      : {}),
  });

  // Format SSE sama dengan aplikasi Storyboard lama (gaya OpenAI), ditambah
  // event {model} berisi model yang benar-benar menjawab.
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const send = (obj: unknown) => controller.enqueue(encoder.encode(`data: ${JSON.stringify(obj)}\n\n`));
      let status: "done" | "failed" | "aborted" = "done";
      let error: string | null = null;
      let modelServed: string | null = null;
      try {
        for await (const part of result.fullStream) {
          if (part.type === "text-delta") {
            send({ choices: [{ delta: { content: part.text } }] });
          } else if (part.type === "finish-step") {
            modelServed = part.response.modelId;
            send({ model: modelServed });
          } else if (part.type === "error") {
            throw part.error;
          } else if (part.type === "abort") {
            status = "aborted";
          }
        }
        send("[DONE]");
      } catch (e) {
        status = req.signal.aborted ? "aborted" : "failed";
        error = (e instanceof Error ? e.message : String(e)).slice(0, 500);
        if (status === "failed") send({ error: { message: error } });
      }

      // Catat pemakaian token (juga untuk jawaban yang terputus) SEBELUM stream
      // ditutup: di Vercel fungsi bisa dihentikan begitu respons selesai, jadi
      // kode setelah close() belum tentu sempat jalan. [DONE] sudah terkirim.
      const usage = await Promise.resolve(result.totalUsage).catch(() => null);
      const input = usage?.inputTokens ?? 0;
      const output = usage?.outputTokens ?? 0;
      const total = usage?.totalTokens ?? input + output;
      await db()
        .insert(runs)
        .values({
          userId,
          chatId: null,
          triggerMessageId: `story:${preset.id}`,
          status,
          mode: "story",
          modelRequested: models[0],
          modelServed,
          steps: 1,
          inputTokens: input,
          outputTokens: output,
          totalTokens: total,
          error,
          startedAt,
          finishedAt: new Date(),
        })
        .catch((e) => console.error(`[story_run] gagal mencatat: ${e instanceof Error ? e.message : e}`));
      (status === "failed" ? console.error : console.log)(
        `[story_run] ${JSON.stringify({ userId, preset: preset.id, mode, status, model: modelServed, inputTokens: input, outputTokens: output, durationMs: Date.now() - startedAt.getTime(), ...(error ? { error } : {}) })}`,
      );
      try {
        controller.close();
      } catch {
        // Stream sudah dibatalkan client.
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      "X-Accel-Buffering": "no",
    },
  });
}
