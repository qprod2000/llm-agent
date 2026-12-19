import { isAttachment, parseAttachment } from "@/lib/attachments";
import { type ModelCallStreamPart, WorkflowAgent } from "@ai-sdk/workflow";
import { convertToModelMessages, isStepCount, isToolUIPart, jsonSchema, type ToolSet } from "ai";
import { getWritable } from "workflow";
import { buildAssistantMessage } from "@/lib/assistant-message";
import { BEST_CANDIDATE_NOTE, buildJudgeInput, shortModelName, type WebContext, webContextBlock } from "@/lib/best";
import type { AppUIMessage } from "@/lib/chats";
import { IMAGE_TOOL } from "@/lib/tools/image-def";
import { OpenRouterWorkflowModel } from "@/lib/workflow-model";
import {
  bestCandidatesStep,
  bestDiscussionStep,
  callMcpToolStep,
  classifyQuestionStep,
  finishTurnStep,
  generateImageStep,
  progressStep,
  updateProjectMemoryStep,
  webSearchStep,
  listMcpToolsStep,
  recordStepStep,
} from "./steps";

export type ChatTurnInput = {
  runId: string;
  chatId: string;
  userId: string;
  history: AppUIMessage[];
  /** Hanya untuk log; perilakunya ditentukan toolsEnabled dan models. */
  mode: string;
  models: string[];
  maxSteps: number;
  systemPrompt: string;
  /** false untuk model tanpa tool calling: tidak ada tool yang dikirim. */
  toolsEnabled: boolean;
  imageEnabled: boolean;
  /** Chat di dalam proyek: memori proyek diperbarui setelah jawaban selesai. */
  projectId?: string | null;
  projectMemoryMaxChars?: number;
  /**
   * Mode "Jawaban terbaik": model calon menjawab dulu (systemPrompt), lalu
   * juri (models) menulis jawaban akhir dengan judgeSystemPrompt.
   */
  best?: {
    candidates: string[];
    /** System prompt model calon (kutipan proyek lebih ringkas). Kosong = systemPrompt. */
    candidateSystemPrompt?: string;
    judgeSystemPrompt: string;
    timeoutMs: number;
    discussionRounds?: number;
    /** Jumlah pesan terakhir riwayat untuk calon & diskusi (0 = semua). Juri tetap penuh. */
    candidateHistoryMessages?: number;
    /** Juri untuk pertanyaan berat (analisis rumit, hukum, koding). Kosong = selalu juri biasa. */
    heavyJudgeModels?: string[];
    /** Model penilai berat/ringan. */
    classifierModels?: string[];
    /** Calon tambahan khusus pertanyaan berat (Claude/Grok). */
    heavyCandidates?: string[];
    /** Pencarian web otomatis ("<server>/<tool>"); kosong = mati. */
    webSearch?: { tool: string; perQuery: number; maxChars: number };
  };
};

/**
 * Satu giliran chat = satu workflow run (pola "single-turn").
 *
 * Kode di fungsi ini berjalan di sandbox workflow yang deterministik dan
 * di-replay dari event log: tidak boleh ada I/O langsung di sini. Semua I/O
 * lewat step (./steps.ts). Panggilan model dijalankan WorkflowAgent sebagai
 * step juga. Jika proses mati di tengah run, workflow dilanjutkan dari step
 * terakhir yang tercatat: panggilan model dan tool yang sudah selesai tidak
 * diulang.
 *
 * Konfigurasi (model, batas step, prompt) dikirim sebagai argumen dari route,
 * bukan dibaca dari process.env di sini.
 */
export async function chatTurn(input: ChatTurnInput) {
  "use workflow";

  const { runId, chatId, userId } = input;

  // Daftar tool MCP diambil di step (I/O). Hasilnya tercatat, jadi saat
  // replay daftar tool yang sama dipakai lagi.
  const defs = input.toolsEnabled ? await listMcpToolsStep() : [];

  const tools: ToolSet = {};
  for (const d of defs) {
    tools[d.key] = {
      description: d.description,
      inputSchema: jsonSchema(d.inputSchema),
      execute: (toolInput: unknown, opts: { toolCallId: string }) =>
        callMcpToolStep({ runId, toolCallId: opts.toolCallId, key: d.key, server: d.server, tool: d.tool, input: toolInput }),
    };
  }
  if (input.imageEnabled) {
    tools[IMAGE_TOOL.name] = {
      description: IMAGE_TOOL.description,
      inputSchema: jsonSchema(IMAGE_TOOL.inputSchema),
      execute: (toolInput: unknown, opts: { toolCallId: string }) =>
        generateImageStep({ runId, toolCallId: opts.toolCallId, userId, input: toolInput }),
    };
  }

  const zeroUsage = { inputTokens: 0, outputTokens: 0, totalTokens: 0 };
  const plainHistory = input.toolsEnabled ? input.history : withoutToolParts(input.history);

  // Mode "best": kumpulkan calon jawaban dulu. Jika semua calon gagal, juri
  // menjawab langsung dari riwayat seperti chat biasa.
  let bestUsage = zeroUsage;
  let bestCount = 0;
  let judgeMessages: Array<{ role: "user"; content: string }> | null = null;
  let heavy = false;
  let web: WebContext | null = null;
  if (input.best) {
    const candidateMessages = await convertToModelMessages(
      recentHistory(plainHistory, input.best.candidateHistoryMessages ?? 0),
      { ignoreIncompleteToolCalls: true },
    );
    // Penilai (~1 detik) jalan dulu: menentukan apakah Claude/Grok ikut menjawab
    // dan apakah perlu mencari di web sebelum calon menjawab.
    const heavyJudges = input.best.heavyJudgeModels ?? [];
    const heavyCandidates = input.best.heavyCandidates ?? [];
    const needVerdict = heavyJudges.length > 0 || heavyCandidates.length > 0 || Boolean(input.best.webSearch);
    const verdict =
      needVerdict && (input.best.classifierModels?.length ?? 0) > 0
        ? await classifyQuestionStep({
            runId,
            models: input.best.classifierModels ?? [],
            question: lastUserText(plainHistory),
            context: recentHistory(plainHistory, 3)
              .slice(0, -1)
              .map((m) => `${m.role}: ${messageText(m).slice(0, 600)}`)
              .join("\n"),
          })
        : null;
    heavy = verdict?.heavy === true;
    if (verdict?.web && verdict.queries.length > 0 && input.best.webSearch) {
      const found = await webSearchStep({ runId, queries: verdict.queries, ...input.best.webSearch });
      if (found.text) web = { today: verdict.today, text: found.text, sources: found.sources };
    }
    const candidateSystem = [
      input.best.candidateSystemPrompt ?? input.systemPrompt,
      verdict ? webContextBlock(web, verdict.today) : "",
      BEST_CANDIDATE_NOTE,
    ]
      .filter(Boolean)
      .join("\n\n");
    const cand = await bestCandidatesStep({
      runId,
      candidates: heavy ? [...input.best.candidates, ...heavyCandidates] : input.best.candidates,
      system: candidateSystem,
      messages: candidateMessages,
      timeoutMs: input.best.timeoutMs,
    });
    bestUsage = cand.usage;
    let results = cand.results;
    // Diskusi: tiap model menanggapi jawaban model lain (butuh minimal 2 peserta).
    const rounds = results.length >= 2 ? (input.best.discussionRounds ?? 0) : 0;
    for (let round = 1; round <= rounds; round++) {
      const disc = await bestDiscussionStep({
        runId,
        round,
        previous: results,
        system: candidateSystem,
        messages: candidateMessages,
        timeoutMs: input.best.timeoutMs,
      });
      results = disc.results;
      bestUsage = {
        inputTokens: bestUsage.inputTokens + disc.usage.inputTokens,
        outputTokens: bestUsage.outputTokens + disc.usage.outputTokens,
        totalTokens: bestUsage.totalTokens + disc.usage.totalTokens,
      };
    }
    bestCount = results.length;
    if (bestCount > 0) {
      judgeMessages = [{ role: "user", content: buildJudgeInput(plainHistory, results, rounds, web) }];
    }
  }

  // Pertanyaan berat: juri diganti model terkuat (Claude/Grok) dengan reasoning minimal.
  const useHeavyJudge = heavy && judgeMessages !== null && (input.best?.heavyJudgeModels?.length ?? 0) > 0;
  const agent = new WorkflowAgent({
    model: new OpenRouterWorkflowModel(useHeavyJudge ? (input.best?.heavyJudgeModels ?? input.models) : input.models),
    ...(useHeavyJudge ? { providerOptions: { openrouter: { reasoning: { effort: "low" } } } } : {}),
    instructions: judgeMessages && input.best ? input.best.judgeSystemPrompt : input.systemPrompt,
    tools,
    stopWhen: isStepCount(input.maxSteps),
    // Mengulang request ke model yang sama untuk error sementara. Fallback ke
    // model lain diurus OpenRouter lewat daftar `models`.
    maxRetries: 1,
  });

  if (input.best) {
    const judge = (useHeavyJudge ? input.best.heavyJudgeModels?.[0] : input.models[0]) ?? "";
    await progressStep({
      kind: "step",
      id: "judge",
      status: "run",
      text: judgeMessages ? `Menyusun jawaban akhir · ${shortModelName(judge)}` : `Menjawab langsung · ${shortModelName(judge)}`,
    });
  }

  let result: Awaited<ReturnType<typeof agent.stream>>;
  try {
    result = await agent.stream({
      messages: judgeMessages ?? (await convertToModelMessages(plainHistory, { ignoreIncompleteToolCalls: true })),
      writable: getWritable<ModelCallStreamPart>(),
      onStepEnd: async (step) => {
        await recordStepStep({ runId, steps: step.stepNumber + 1, modelServed: step.response.modelId });
      },
    });
  } catch (e) {
    await finishTurnStep({
      runId,
      chatId,
      message: null,
      status: "failed",
      error: e instanceof Error ? e.message : String(e),
      steps: 0,
      usage: bestUsage,
      mode: input.mode,
    });
    throw e;
  }

  const modelServed = result.steps.at(-1)?.response.modelId;
  const usage = {
    inputTokens: (result.totalUsage.inputTokens ?? 0) + bestUsage.inputTokens,
    outputTokens: (result.totalUsage.outputTokens ?? 0) + bestUsage.outputTokens,
    totalTokens: (result.totalUsage.totalTokens ?? 0) + bestUsage.totalTokens,
  };
  const discussed = input.best?.discussionRounds && bestCount >= 2 ? `, ${input.best.discussionRounds} putaran diskusi` : "";
  const heavyNote = (useHeavyJudge ? " · pertanyaan berat" : "") + (web ? ` · web ${web.sources.length} sumber` : "");
  const shownModel = input.best && modelServed ? `${modelServed} · terbaik dari ${bestCount} model${discussed}${heavyNote}` : modelServed;
  const status = result.error ? "failed" : "done";

  await finishTurnStep({
    runId,
    chatId,
    // ID deterministik dari runId: penyimpanan ulang (retry) menjadi upsert.
    message: buildAssistantMessage(`asst-${runId}`, result.steps, { model: shownModel, totalTokens: usage.totalTokens }),
    status,
    error: result.error ? String(result.error) : undefined,
    modelServed,
    steps: result.steps.length,
    usage,
    mode: input.mode,
    label: input.best ? shownModel : undefined,
    toolCalls: result.steps.flatMap((s) => s.toolCalls.map((c) => c.toolName)),
  });

  if (status === "done" && input.projectId) {
    const lastUser = input.history.findLast((m) => m.role === "user");
    const userText = lastUser ? lastUser.parts.map((p) => (p.type === "text" ? p.text : "")).join("\n").slice(0, 8000) : "";
    const assistantText = result.steps.map((s) => s.text).join("\n").trim();
    if (assistantText) {
      await updateProjectMemoryStep({
        runId,
        projectId: input.projectId,
        models: input.models,
        maxChars: input.projectMemoryMaxChars ?? 4000,
        userText,
        assistantText,
      });
    }
  }

  return { status, steps: result.steps.length };
}

/**
 * Riwayat untuk model tanpa tool calling: jejak tool dari giliran sebelumnya
 * (mis. chat yang tadinya mode agent) dibuang, karena pesan tool-call tanpa
 * definisi tool ditolak sebagian provider. Teks jawabannya tetap ada.
 */
function withoutToolParts(history: AppUIMessage[]): AppUIMessage[] {
  return history
    .map((m) => ({ ...m, parts: m.parts.filter((p) => !isToolUIPart(p)) }))
    .filter((m) => m.parts.some((p) => p.type === "text"));
}

function messageText(m: AppUIMessage): string {
  return m.parts
    .map((p) => (p.type === "text" ? p.text : ""))
    .join("\n")
    .trim();
}

/** Pertanyaan terakhir user; isi lampiran diganti namanya saja (untuk penilai pertanyaan). */
function lastUserText(history: AppUIMessage[]): string {
  const m = history.findLast((x) => x.role === "user");
  if (!m) return "";
  return m.parts
    .map((p) => (p.type !== "text" ? "" : isAttachment(p.text) ? `[lampiran: ${parseAttachment(p.text).name}]` : p.text))
    .join("\n")
    .trim();
}

/** N pesan terakhir riwayat, dimulai dari pesan user agar urutan giliran tetap valid. */
function recentHistory<T extends { role: string }>(history: T[], max: number): T[] {
  if (max <= 0 || history.length <= max) return history;
  let start = history.length - max;
  while (start < history.length - 1 && history[start].role !== "user") start++;
  return history.slice(start);
}
