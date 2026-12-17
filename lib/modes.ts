// Mode chat. "agent": model dengan tool (MCP, gambar). "uncensored": model
// tanpa tool calling (mis. Venice Uncensored), jadi tool tidak dikirim sama
// sekali. "best": beberapa model menjawab paralel, lalu juri menulis satu
// jawaban akhir. "best_uncensored": sama, tapi calon dan jurinya model
// uncensored. Mode hanya tersedia jika daftar modelnya diisi di env.
// Server-only: membaca process.env lewat lib/env.

import { env } from "@/lib/env";

export const CHAT_MODES = ["agent", "uncensored", "best", "best_uncensored"] as const;
/** Mode yang memakai banyak model sekaligus (tidak dipakai Storyboard). */
export const MULTI_MODEL_MODES: readonly ChatMode[] = ["best", "best_uncensored"];
export type ChatMode = (typeof CHAT_MODES)[number];

export type ModeConfig = {
  mode: ChatMode;
  models: string[];
  tools: boolean;
  systemPrompt: string;
  /** Hanya mode "best": model calon (satu per entri) dan model juri. */
  best?: { candidates: string[]; judgeModels: string[]; heavyJudgeModels: string[]; discussionRounds: number };
};

export function modeConfig(mode: ChatMode): ModeConfig {
  if (mode === "best") {
    const judgeModels = env.judgeModels.length > 0 ? env.judgeModels : env.models;
    const ok = env.modelsBest.length >= 2 && judgeModels.length > 0;
    return {
      mode,
      // models = juri (dipakai juga untuk memori proyek). Kosong = mode tidak tersedia.
      models: ok ? judgeModels : [],
      tools: false,
      systemPrompt: env.systemPromptBest,
      best: { candidates: env.modelsBest, judgeModels, heavyJudgeModels: heavyJudges(judgeModels), discussionRounds: env.bestDiscussionRounds },
    };
  }
  if (mode === "best_uncensored") {
    const judgeModels = env.judgeModelsUncensored;
    const ok = env.modelsBestUncensored.length >= 2 && judgeModels.length > 0;
    return {
      mode,
      models: ok ? judgeModels : [],
      tools: false,
      systemPrompt: env.systemPromptUncensored,
      best: { candidates: env.modelsBestUncensored, judgeModels, heavyJudgeModels: [], discussionRounds: env.bestUncensoredDiscussionRounds },
    };
  }
  if (mode === "uncensored") {
    return { mode, models: env.modelsUncensored, tools: false, systemPrompt: env.systemPromptUncensored };
  }
  return { mode, models: env.models, tools: true, systemPrompt: env.systemPrompt };
}

/**
 * Juri untuk pertanyaan berat: LLM_JUDGE_MODELS_HEAVY, atau calon Claude/Grok
 * dari LLM_MODELS_BEST. Juri biasa ditambahkan di belakang sebagai cadangan.
 */
function heavyJudges(judgeModels: string[]): string[] {
  const set = env.judgeModelsHeavy;
  if (set.length === 1 && set[0].toLowerCase() === "off") return [];
  const heavy = set.length > 0 ? set : env.modelsBest.filter((m) => /^(anthropic\/claude-|x-ai\/grok-)/.test(m));
  if (heavy.length === 0) return [];
  return [...heavy, ...judgeModels.filter((m) => !heavy.includes(m))];
}

/** Mode yang bisa dipilih (daftar modelnya tidak kosong), "agent" lebih dulu. */
export function availableModes(): ChatMode[] {
  return CHAT_MODES.filter((m) => modeConfig(m).models.length > 0);
}

export function isChatMode(v: unknown): v is ChatMode {
  return typeof v === "string" && (CHAT_MODES as readonly string[]).includes(v);
}
