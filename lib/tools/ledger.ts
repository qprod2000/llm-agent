import { and, eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { env } from "@/lib/env";

const { toolCalls } = schema;

/** Potong output tool yang besar (hasil scrape, dsb.) sebelum masuk konteks model. */
export function truncateOutput(value: unknown, max = env.toolOutputMaxChars): unknown {
  if (max <= 0) return value;
  if (typeof value === "string") {
    return value.length > max ? `${value.slice(0, max)}\n…[dipotong, ${value.length - max} karakter lagi]` : value;
  }
  // Hasil MCP: { content: [{ type: "text", text }], ... }
  if (value && typeof value === "object" && Array.isArray((value as { content?: unknown }).content)) {
    let budget = max;
    const content = (value as { content: Array<Record<string, unknown>> }).content.map((part) => {
      if (part.type === "text" && typeof part.text === "string") {
        const text = budget > 0 ? (truncateOutput(part.text, budget) as string) : "…[dipotong]";
        budget -= part.text.length;
        return { ...part, text };
      }
      // Gambar/biner dari MCP tidak diteruskan ke model sebagai base64.
      if (part.type === "image" || part.type === "audio" || part.type === "resource") {
        return { type: "text", text: `[${String(part.type)} dihilangkan dari konteks]` };
      }
      return part;
    });
    return { ...(value as object), content };
  }
  const json = JSON.stringify(value);
  if (json !== undefined && json.length > max) return truncateOutput(json, max);
  return value;
}

function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/**
 * Jalankan satu tool call dengan "ledger" di tabel tool_calls.
 *
 * Dipanggil dari step workflow. Workflow SDK mengulang step yang gagal, dan
 * sebuah step bisa saja selesai menjalankan tool tetapi prosesnya mati sebelum
 * hasilnya tercatat di event log workflow. Ledger mencegah efek samping ganda:
 *
 * - baris ditulis SEBELUM eksekusi (running), diperbarui sesudahnya;
 * - jika (runId, toolCallId) sudah `done`, hasil tersimpan dikembalikan tanpa
 *   menjalankan tool lagi;
 * - jika masih `running` (percobaan sebelumnya mati di tengah), tool
 *   dijalankan ulang. Tool yang tidak aman diulang sebaiknya idempoten di
 *   sisi server tujuannya.
 * - setiap tool call dicatat, termasuk tool call paralel dalam satu step.
 */
export async function runWithLedger(
  args: { runId: string; toolCallId: string; toolName: string; input: unknown },
  fn: () => Promise<unknown>,
): Promise<unknown> {
  const { runId, toolCallId, toolName, input } = args;
  const key = and(eq(toolCalls.runId, runId), eq(toolCalls.toolCallId, toolCallId));

  const inserted = await db()
    .insert(toolCalls)
    .values({ runId, toolCallId, toolName, input: input as object, status: "running" })
    .onConflictDoNothing()
    .returning({ id: toolCalls.toolCallId });

  if (inserted.length === 0) {
    const [prev] = await db().select().from(toolCalls).where(key);
    if (prev?.status === "done") return prev.output;
    await db().update(toolCalls).set({ status: "running", error: null }).where(key);
  }

  try {
    const output = truncateOutput(await fn());
    await db().update(toolCalls).set({ status: "done", output: output as object, finishedAt: new Date() }).where(key);
    return output;
  } catch (e) {
    await db()
      .update(toolCalls)
      .set({ status: "error", error: errorMessage(e).slice(0, 2000), finishedAt: new Date() })
      .where(key);
    throw e;
  }
}
