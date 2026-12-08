import { createModelCallToUIChunkTransform, type ModelCallStreamPart } from "@ai-sdk/workflow";
import type { UIMessageChunk } from "ai";
import type { Run } from "workflow/api";

function friendlyError(error: unknown): string {
  const msg = error instanceof Error ? error.message : String(error);
  if (/429|rate.?limit/i.test(msg)) return "Model sedang sibuk atau kena rate limit. Coba lagi sebentar.";
  return "Terjadi kesalahan saat membuat jawaban.";
}

/**
 * Ubah stream mentah workflow (ModelCallStreamPart) menjadi UI message chunks
 * untuk useChat.
 *
 * Stream mentah selalu dibaca dari indeks 0 karena indeks part mentah dan
 * indeks chunk UI tidak sama. `uiStartIndex` membuang chunk UI yang sudah
 * diterima client sebelum koneksi putus.
 *
 * Model yang benar-benar menjawab (bisa model fallback) diambil dari part
 * `model-call-response-metadata` lalu ditempel sebagai metadata pada chunk `finish`.
 */
export function uiStreamFromRun(run: Run<unknown>, uiStartIndex = 0, modelSuffix = ""): ReadableStream<UIMessageChunk> {
  let model: string | undefined;

  const captureModel = new TransformStream<ModelCallStreamPart, ModelCallStreamPart>({
    transform(part, controller) {
      if (part.type === "model-call-response-metadata" && part.modelId) model = part.modelId;
      controller.enqueue(part);
    },
  });

  const addMetadata = new TransformStream<UIMessageChunk, UIMessageChunk>({
    transform(chunk, controller) {
      if (chunk.type === "finish" && model) {
        controller.enqueue({ ...chunk, messageMetadata: { ...(chunk.messageMetadata as object), model: model + modelSuffix } });
      } else {
        controller.enqueue(chunk);
      }
    },
  });

  return run
    .getReadable<ModelCallStreamPart>({ startIndex: 0 })
    .pipeThrough(captureModel)
    .pipeThrough(createModelCallToUIChunkTransform({ uiStartIndex, onError: friendlyError }))
    .pipeThrough(addMetadata);
}
