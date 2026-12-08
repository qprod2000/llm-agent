// Mode chat. "agent": model dengan tool (MCP, gambar). "uncensored": model
// tanpa tool calling (mis. Venice Uncensored), jadi tool tidak dikirim sama
// sekali. Mode hanya tersedia jika daftar modelnya diisi di env.
// Server-only: membaca process.env lewat lib/env.

import { env } from "@/lib/env";

export const CHAT_MODES = ["agent", "uncensored"] as const;
export type ChatMode = (typeof CHAT_MODES)[number];

export type ModeConfig = {
  mode: ChatMode;
  models: string[];
  tools: boolean;
  systemPrompt: string;
};

export function modeConfig(mode: ChatMode): ModeConfig {
  if (mode === "uncensored") {
    return { mode, models: env.modelsUncensored, tools: false, systemPrompt: env.systemPromptUncensored };
  }
  return { mode, models: env.models, tools: true, systemPrompt: env.systemPrompt };
}

/** Mode yang bisa dipilih (daftar modelnya tidak kosong), "agent" lebih dulu. */
export function availableModes(): ChatMode[] {
  return CHAT_MODES.filter((m) => modeConfig(m).models.length > 0);
}

export function isChatMode(v: unknown): v is ChatMode {
  return typeof v === "string" && (CHAT_MODES as readonly string[]).includes(v);
}
