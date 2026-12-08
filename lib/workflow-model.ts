import type { LanguageModelV4 } from "@ai-sdk/provider";
import { WORKFLOW_DESERIALIZE, WORKFLOW_SERIALIZE } from "@ai-sdk/provider-utils";
import { createOpenRouter } from "@openrouter/ai-sdk-provider";

/**
 * Model OpenRouter yang bisa diserialisasi oleh Workflow SDK.
 *
 * WorkflowAgent memanggil model di dalam step, jadi objek model harus bisa
 * diserialisasi lalu dibuat ulang di proses lain. Provider OpenRouter belum
 * mengimplementasikan WORKFLOW_SERIALIZE, jadi kelas ini membungkusnya.
 *
 * Yang diserialisasi HANYA daftar ID model (tersimpan di event log workflow).
 * API key dibaca dari env saat model dipakai di dalam step, sehingga tidak
 * pernah ikut tersimpan.
 *
 * Fallback: daftar `models` dikirim ke OpenRouter, yang mencoba model
 * berikutnya jika model pertama gagal (dalam satu request).
 */
export class OpenRouterWorkflowModel implements LanguageModelV4 {
  readonly specificationVersion = "v4";
  readonly provider = "openrouter";
  readonly modelId: string;
  private inner?: LanguageModelV4;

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

  private model(): LanguageModelV4 {
    if (!this.inner) {
      const apiKey = process.env.OPENROUTER_API_KEY;
      if (!apiKey) throw new Error("OPENROUTER_API_KEY belum diisi");
      const openrouter = createOpenRouter({
        apiKey,
        baseURL: process.env.OPENROUTER_BASE_URL || undefined,
        headers: process.env.APP_URL ? { "HTTP-Referer": process.env.APP_URL, "X-Title": "llm-agent" } : undefined,
      });
      const [primary, ...rest] = this.models;
      this.inner = openrouter.chat(primary, {
        ...(rest.length > 0 ? { models: this.models } : {}),
        usage: { include: true },
      }) as unknown as LanguageModelV4;
    }
    return this.inner;
  }

  // Statis (bukan dari provider) supaya tidak membuat client atau membaca env
  // di konteks workflow. Kosong = file URL diunduh oleh SDK; app ini tidak
  // mengirim file ke model.
  readonly supportedUrls = {};

  doGenerate(options: Parameters<LanguageModelV4["doGenerate"]>[0]) {
    return this.model().doGenerate(options);
  }

  doStream(options: Parameters<LanguageModelV4["doStream"]>[0]) {
    return this.model().doStream(options);
  }
}
