import type { ReadableSpan } from "@opentelemetry/sdk-trace-base";

// Dipanggil Next.js sekali saat server boot.
//
// World lokal (dev / self-host satu proses) dan World Postgres perlu
// `world.start()` saat boot: di situlah run yang masih aktif ketika proses
// sebelumnya mati dimasukkan kembali ke antrean, sehingga workflow lanjut
// dari step terakhir. Tanpa ini, run yang terputus baru pulih saat World
// kebetulan dipakai lagi.
//
// Di Vercel tidak perlu (World Vercel memulihkan run sendiri, dan mengimpor
// workflow/runtime di sini hanya menambah waktu cold start).
//
// Tracing Langfuse aktif bila LANGFUSE_SECRET_KEY, LANGFUSE_PUBLIC_KEY dan
// LANGFUSE_BASE_URL diisi. Setiap panggilan model AI SDK (chat, mode agen,
// calon & juri "Jawaban terbaik", memori proyek, story, media) tercatat.
// LANGFUSE_RECORD_CONTENT=false: hanya metadata (model, token, waktu, error)
// yang dikirim, isi prompt dan jawaban disembunyikan.
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;

  if (process.env.LANGFUSE_SECRET_KEY && process.env.LANGFUSE_PUBLIC_KEY) {
    await registerLangfuse();
  }

  if (!process.env.VERCEL) {
    const { getWorld } = await import("workflow/runtime");
    const world = await getWorld();
    await world.start?.();
  }
}

async function registerLangfuse() {
  const [{ registerTelemetry }, { LangfuseSpanProcessor }, { LangfuseVercelAiSdkIntegration }, { NodeTracerProvider }, { waitUntil }] =
    await Promise.all([
      import("ai"),
      import("@langfuse/otel"),
      import("@langfuse/vercel-ai-sdk"),
      import("@opentelemetry/sdk-trace-node"),
      import("@vercel/functions"),
    ]);

  const hideContent = process.env.LANGFUSE_RECORD_CONTENT === "false";

  // Fungsi Vercel bisa dibekukan begitu respons selesai; span dikirim segera
  // dan pengirimannya didaftarkan ke waitUntil supaya tidak terpotong.
  class VercelLangfuseSpanProcessor extends LangfuseSpanProcessor {
    override onEnd(span: ReadableSpan) {
      super.onEnd(span);
      try {
        waitUntil(this.forceFlush());
      } catch {
        // Di luar konteks request (mis. saat boot): biarkan terkirim sendiri.
      }
    }
  }

  const processor = new VercelLangfuseSpanProcessor({
    exportMode: "immediate",
    environment: process.env.VERCEL_ENV ?? "development",
    ...(hideContent ? { mask: () => "[disembunyikan]" } : {}),
  });
  new NodeTracerProvider({ spanProcessors: [processor] }).register();
  registerTelemetry(new LangfuseVercelAiSdkIntegration());
  console.log(`[langfuse] tracing aktif${hideContent ? " (tanpa isi pesan)" : ""}`);
}
