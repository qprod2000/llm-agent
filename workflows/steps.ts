// Step functions: semua I/O (database, MCP, Venice, Blob) ada di sini.
// Setiap step dicatat di event log workflow dan diulang otomatis jika gagal
// (default 3 kali). Input dan output step harus bisa diserialisasi.

import { and, eq } from "drizzle-orm";
import { FatalError } from "workflow";
import { type AppUIMessage, upsertAssistantMessage } from "@/lib/chats";
import { db, schema } from "@/lib/db";
import { generateImageFile } from "@/lib/tools/image";
import { runWithLedger } from "@/lib/tools/ledger";
import { callMcpTool, listMcpTools, type McpToolDef } from "@/lib/tools/mcp";

const { runs } = schema;

export async function listMcpToolsStep(): Promise<McpToolDef[]> {
  "use step";
  const { tools, errors } = await listMcpTools();
  if (errors.length > 0) console.warn("[workflow] MCP server gagal:", errors);
  return tools;
}

export async function callMcpToolStep(args: {
  runId: string;
  toolCallId: string;
  key: string;
  server: string;
  tool: string;
  input: unknown;
}): Promise<unknown> {
  "use step";
  return runWithLedger({ runId: args.runId, toolCallId: args.toolCallId, toolName: args.key, input: args.input }, () =>
    callMcpTool(args.server, args.tool, args.input),
  );
}

export async function generateImageStep(args: {
  runId: string;
  toolCallId: string;
  userId: string;
  input: unknown;
}): Promise<unknown> {
  "use step";
  return runWithLedger(
    { runId: args.runId, toolCallId: args.toolCallId, toolName: "generate_image", input: args.input },
    async () => {
      try {
        return await generateImageFile(args.userId, args.input);
      } catch (e) {
        // Input tidak valid tidak akan sembuh dengan retry.
        if (e instanceof Error && e.name === "ZodError") throw new FatalError(e.message);
        throw e;
      }
    },
  );
}

export async function recordStepStep(args: { runId: string; steps: number; modelServed?: string }) {
  "use step";
  await db()
    .update(runs)
    .set({ steps: args.steps, ...(args.modelServed ? { modelServed: args.modelServed } : {}) })
    .where(eq(runs.id, args.runId));
}

/**
 * Simpan jawaban + status akhir run. Idempoten: id pesan assistant
 * diturunkan dari runId (upsert), dan status hanya diubah jika masih running.
 */
export async function finishTurnStep(args: {
  runId: string;
  chatId: string;
  message: AppUIMessage | null;
  status: "done" | "failed";
  error?: string;
  modelServed?: string;
  steps: number;
  usage: { inputTokens: number; outputTokens: number; totalTokens: number };
  /** Nama tool yang dipanggil, berurutan (boleh berulang). Hanya untuk log. */
  toolCalls?: string[];
  mode?: string;
}) {
  "use step";
  if (args.message && args.message.parts.length > 0) {
    await upsertAssistantMessage(args.chatId, args.message);
  }
  const updated = await db()
    .update(runs)
    .set({
      status: args.status,
      error: args.error?.slice(0, 2000) ?? null,
      modelServed: args.modelServed,
      steps: args.steps,
      inputTokens: args.usage.inputTokens,
      outputTokens: args.usage.outputTokens,
      totalTokens: args.usage.totalTokens,
      finishedAt: new Date(),
    })
    .where(and(eq(runs.id, args.runId), eq(runs.status, "running")))
    .returning({ startedAt: runs.startedAt, userId: runs.userId });

  // Satu baris log per run, hanya saat status benar-benar berubah (retry step
  // tidak mencetak dua kali). Tanpa isi pesan atau output tool.
  if (updated.length > 0) {
    const line = {
      event: "chat_run",
      runId: args.runId,
      chatId: args.chatId,
      userId: updated[0].userId,
      status: args.status,
      mode: args.mode ?? null,
      model: args.modelServed ?? null,
      steps: args.steps,
      tools: args.toolCalls ?? [],
      inputTokens: args.usage.inputTokens,
      outputTokens: args.usage.outputTokens,
      durationMs: Date.now() - updated[0].startedAt.getTime(),
      ...(args.error ? { error: args.error.slice(0, 300) } : {}),
    };
    (args.status === "failed" ? console.error : console.log)(`[chat_run] ${JSON.stringify(line)}`);
  }
}
