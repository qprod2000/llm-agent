import type { Tool, ToolSet } from "ai";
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
 * Bungkus setiap tool dengan "ledger" di tabel tool_calls:
 *
 * - SETIAP tool call dicatat, termasuk beberapa tool call paralel dalam satu
 *   step (bukan hanya toolCalls[0]).
 * - Baris ditulis SEBELUM eksekusi (status running) lalu diperbarui sesudahnya.
 * - Jika toolCallId yang sama dieksekusi ulang dalam run yang sama (misalnya
 *   step diulang oleh streamRetries) dan sudah `done`, hasil tersimpan
 *   dikembalikan tanpa menjalankan tool lagi. Ini mencegah efek samping ganda
 *   seperti membuat gambar dua kali.
 *
 * Batasan: ini tidak melanjutkan run setelah fungsi serverless mati. Untuk itu
 * perlu durable execution (WorkflowAgent dari @ai-sdk/workflow), lihat README.
 */
export function withLedger(tools: ToolSet, runId: string): ToolSet {
  const wrapped: ToolSet = {};
  for (const [name, t] of Object.entries(tools)) {
    const execute = t.execute;
    if (!execute) {
      wrapped[name] = t;
      continue;
    }
    wrapped[name] = {
      ...t,
      execute: async (input: unknown, options: Parameters<NonNullable<Tool["execute"]>>[1]) => {
        const key = and(eq(toolCalls.runId, runId), eq(toolCalls.toolCallId, options.toolCallId));
        const inserted = await db()
          .insert(toolCalls)
          .values({ runId, toolCallId: options.toolCallId, toolName: name, input: input as object, status: "running" })
          .onConflictDoNothing()
          .returning({ id: toolCalls.toolCallId });

        if (inserted.length === 0) {
          const [prev] = await db().select().from(toolCalls).where(key);
          if (prev?.status === "done") return prev.output;
          if (prev?.status === "running") {
            throw new Error(`Tool call ${options.toolCallId} masih berjalan, tidak dijalankan ulang`);
          }
          // status error: boleh dicoba lagi.
          await db().update(toolCalls).set({ status: "running", error: null }).where(key);
        }

        try {
          const raw = await execute(input as never, options as never);
          const output = truncateOutput(raw);
          await db()
            .update(toolCalls)
            .set({ status: "done", output: output as object, finishedAt: new Date() })
            .where(key);
          return output;
        } catch (e) {
          await db()
            .update(toolCalls)
            .set({ status: "error", error: errorMessage(e).slice(0, 2000), finishedAt: new Date() })
            .where(key);
          throw e;
        }
      },
    } as Tool;
  }
  return wrapped;
}
