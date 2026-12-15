import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import type { LanguageModelV4 } from "@ai-sdk/provider";
import { WORKFLOW_DESERIALIZE, WORKFLOW_SERIALIZE } from "@ai-sdk/provider-utils";
import { createOpenRouter } from "@openrouter/ai-sdk-provider";

/** Awalan ID model yang dikirim langsung ke API Venice, bukan lewat OpenRouter. */
export const VENICE_PREFIX = "venice:";

/**
 * Model chat yang bisa diserialisasi oleh Workflow SDK.
 *
 * WorkflowAgent memanggil model di dalam step, jadi objek model harus bisa
 * diserialisasi lalu dibuat ulang di proses lain. Provider-nya belum
 * mengimplementasikan WORKFLOW_SERIALIZE, jadi kelas ini membungkusnya.
 *
 * Yang diserialisasi HANYA daftar ID model (tersimpan di event log workflow).
 * API key dibaca dari env saat model dipakai di dalam step, sehingga tidak
 * pernah ikut tersimpan.
 *
 * Daftar model dibagi menjadi kelompok berurutan:
 * - ID biasa yang berurutan = satu request OpenRouter; fallback di antara
 *   mereka diurus OpenRouter lewat `models`.
 * - `venice:<id>` = satu request ke API Venice (butuh VENICE_API_KEY).
 * Jika request sebuah kelompok gagal sebelum streaming dimulai (HTTP error,
 * key kosong), kelompok berikutnya dicoba.
 */
export class OpenRouterWorkflowModel implements LanguageModelV4 {
  readonly specificationVersion = "v4";
  readonly provider = "llm-agent";
  readonly modelId: string;
  private groups?: (() => LanguageModelV4)[];

  static [WORKFLOW_SERIALIZE](model: OpenRouterWorkflowModel) {
    return { models: model.models };
  }

  static [WORKFLOW_DESERIALIZE](data: { models: string[] }) {
    return new OpenRouterWorkflowModel(data.models);
  }

  constructor(private readonly models: string[]) {
    if (models.length === 0) throw new Error("LLM_MODELS belum diisi");
    this.modelId = models[0];
  }

  private chain(): (() => LanguageModelV4)[] {
    if (this.groups) return this.groups;
    const groups: (() => LanguageModelV4)[] = [];
    let pending: string[] = [];
    const flush = () => {
      if (pending.length === 0) return;
      const ids = pending;
      pending = [];
      groups.push(lazy(() => openRouterModel(ids)));
    };
    for (const id of this.models) {
      if (id.startsWith(VENICE_PREFIX)) {
        flush();
        const veniceId = id.slice(VENICE_PREFIX.length);
        groups.push(lazy(() => veniceModel(veniceId)));
      } else {
        // Satu request OpenRouter paling banyak 3 model (batas parameter `models`).
        if (pending.length === 3) flush();
        pending.push(id);
      }
    }
    flush();
    this.groups = groups;
    return groups;
  }

  private async tryEach<T>(call: (m: LanguageModelV4) => PromiseLike<T>): Promise<T> {
    const groups = this.chain();
    let lastError: unknown;
    for (const [i, get] of groups.entries()) {
      try {
        return await call(get());
      } catch (e) {
        lastError = e;
        if (i < groups.length - 1) {
          console.warn(`[model] kelompok ${i + 1}/${groups.length} gagal, coba berikutnya: ${errMsg(e)}`);
        }
      }
    }
    throw lastError;
  }

  // Statis (bukan dari provider) supaya tidak membuat client atau membaca env
  // di konteks workflow. Kosong = file URL diunduh oleh SDK; app ini tidak
  // mengirim file ke model.
  readonly supportedUrls = {};

  doGenerate(options: Parameters<LanguageModelV4["doGenerate"]>[0]) {
    return this.tryEach((m) => m.doGenerate(options));
  }

  doStream(options: Parameters<LanguageModelV4["doStream"]>[0]) {
    return this.tryEach((m) => m.doStream(options));
  }
}

function lazy<T>(make: () => T): () => T {
  let value: T | undefined;
  return () => (value ??= make());
}

function errMsg(e: unknown): string {
  return (e instanceof Error ? e.message : String(e)).slice(0, 200);
}

function openRouterModel(ids: string[]): LanguageModelV4 {
  const apiKey = process.env.OPENROUTER_API_KEY;
  if (!apiKey) throw new Error("OPENROUTER_API_KEY belum diisi");
  const openrouter = createOpenRouter({
    apiKey,
    baseURL: process.env.OPENROUTER_BASE_URL || undefined,
    headers: process.env.APP_URL ? { "HTTP-Referer": process.env.APP_URL, "X-Title": "llm-agent" } : undefined,
  });
  const [primary, ...rest] = ids;
  return openrouter.chat(primary, {
    ...(rest.length > 0 ? { models: ids } : {}),
    usage: { include: true },
  }) as unknown as LanguageModelV4;
}

function veniceModel(id: string): LanguageModelV4 {
  const apiKey = process.env.VENICE_API_KEY;
  if (!apiKey) throw new Error("VENICE_API_KEY belum diisi");
  const venice = createOpenAICompatible({
    name: "venice",
    apiKey,
    baseURL: process.env.VENICE_BASE_URL || "https://api.venice.ai/api/v1",
    includeUsage: true,
    // Pakai system prompt app saja, tanpa system prompt bawaan Venice.
    // venice_parameters dari providerOptions.venice (mis. disable_thinking) digabung.
    transformRequestBody: (body) => ({
      ...body,
      venice_parameters: {
        ...(body.venice_parameters as Record<string, unknown> | undefined),
        include_venice_system_prompt: false,
      },
    }),
  });
  return venice.chatModel(id);
}
