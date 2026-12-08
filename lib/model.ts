import { createOpenRouter } from "@openrouter/ai-sdk-provider";
import { env, requireEnv } from "@/lib/env";

/**
 * Model utama + fallback lewat fitur routing OpenRouter (`models`).
 *
 * Fallback terjadi DI SISI OPENROUTER: jika model pertama error, kena rate
 * limit, atau down, OpenRouter mencoba model berikutnya dalam satu request.
 * Ini berbeda dengan `maxRetries`, yang hanya mengulang request yang sama.
 * Model yang akhirnya menjawab terbaca di `response.modelId` tiap step dan
 * dicatat di runs.model_served.
 */
export function chatModel() {
  const [primary, ...rest] = env.models;
  if (!primary) throw new Error("LLM_MODELS belum diisi");

  const openrouter = createOpenRouter({
    apiKey: requireEnv("OPENROUTER_API_KEY"),
    // Opsional: untuk proxy/pengujian. Default endpoint resmi OpenRouter.
    baseURL: process.env.OPENROUTER_BASE_URL || undefined,
    // Opsional, untuk atribusi di dashboard OpenRouter.
    headers: process.env.APP_URL ? { "HTTP-Referer": process.env.APP_URL, "X-Title": "llm-agent" } : undefined,
  });

  return {
    primary,
    model: openrouter.chat(primary, {
      // Daftar lengkap (utama dulu) agar urutannya eksplisit.
      ...(rest.length > 0 ? { models: [primary, ...rest] } : {}),
      usage: { include: true },
    }),
  };
}
