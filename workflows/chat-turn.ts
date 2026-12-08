import { type ModelCallStreamPart, WorkflowAgent } from "@ai-sdk/workflow";
import { convertToModelMessages, isStepCount, jsonSchema, type ToolSet } from "ai";
import { getWritable } from "workflow";
import { buildAssistantMessage } from "@/lib/assistant-message";
import type { AppUIMessage } from "@/lib/chats";
import { IMAGE_TOOL } from "@/lib/tools/image-def";
import { OpenRouterWorkflowModel } from "@/lib/workflow-model";
import {
  callMcpToolStep,
  finishTurnStep,
  generateImageStep,
  listMcpToolsStep,
  recordStepStep,
} from "./steps";

export type ChatTurnInput = {
  runId: string;
  chatId: string;
  userId: string;
  history: AppUIMessage[];
  models: string[];
  maxSteps: number;
  systemPrompt: string;
  imageEnabled: boolean;
};

/**
 * Satu giliran chat = satu workflow run (pola "single-turn").
 *
 * Kode di fungsi ini berjalan di sandbox workflow yang deterministik dan
 * di-replay dari event log: tidak boleh ada I/O langsung di sini. Semua I/O
 * lewat step (./steps.ts). Panggilan model dijalankan WorkflowAgent sebagai
 * step juga. Jika proses mati di tengah run, workflow dilanjutkan dari step
 * terakhir yang tercatat: panggilan model dan tool yang sudah selesai tidak
 * diulang.
 *
 * Konfigurasi (model, batas step, prompt) dikirim sebagai argumen dari route,
 * bukan dibaca dari process.env di sini.
 */
export async function chatTurn(input: ChatTurnInput) {
  "use workflow";

  const { runId, chatId, userId } = input;

  // Daftar tool MCP diambil di step (I/O). Hasilnya tercatat, jadi saat
  // replay daftar tool yang sama dipakai lagi.
  const defs = await listMcpToolsStep();

  const tools: ToolSet = {};
  for (const d of defs) {
    tools[d.key] = {
      description: d.description,
      inputSchema: jsonSchema(d.inputSchema),
      execute: (toolInput: unknown, opts: { toolCallId: string }) =>
        callMcpToolStep({ runId, toolCallId: opts.toolCallId, key: d.key, server: d.server, tool: d.tool, input: toolInput }),
    };
  }
  if (input.imageEnabled) {
    tools[IMAGE_TOOL.name] = {
      description: IMAGE_TOOL.description,
      inputSchema: jsonSchema(IMAGE_TOOL.inputSchema),
      execute: (toolInput: unknown, opts: { toolCallId: string }) =>
        generateImageStep({ runId, toolCallId: opts.toolCallId, userId, input: toolInput }),
    };
  }

  const agent = new WorkflowAgent({
    model: new OpenRouterWorkflowModel(input.models),
    instructions: input.systemPrompt,
    tools,
    stopWhen: isStepCount(input.maxSteps),
    // Mengulang request ke model yang sama untuk error sementara. Fallback ke
    // model lain diurus OpenRouter lewat daftar `models`.
    maxRetries: 1,
  });

  const zeroUsage = { inputTokens: 0, outputTokens: 0, totalTokens: 0 };
  let result: Awaited<ReturnType<typeof agent.stream>>;
  try {
    result = await agent.stream({
      messages: await convertToModelMessages(input.history, { ignoreIncompleteToolCalls: true }),
      writable: getWritable<ModelCallStreamPart>(),
      onStepEnd: async (step) => {
        await recordStepStep({ runId, steps: step.stepNumber + 1, modelServed: step.response.modelId });
      },
    });
  } catch (e) {
    await finishTurnStep({
      runId,
      chatId,
      message: null,
      status: "failed",
      error: e instanceof Error ? e.message : String(e),
      steps: 0,
      usage: zeroUsage,
    });
    throw e;
  }

  const modelServed = result.steps.at(-1)?.response.modelId;
  const usage = {
    inputTokens: result.totalUsage.inputTokens ?? 0,
    outputTokens: result.totalUsage.outputTokens ?? 0,
    totalTokens: result.totalUsage.totalTokens ?? 0,
  };
  const status = result.error ? "failed" : "done";

  await finishTurnStep({
    runId,
    chatId,
    // ID deterministik dari runId: penyimpanan ulang (retry) menjadi upsert.
    message: buildAssistantMessage(`asst-${runId}`, result.steps, { model: modelServed, totalTokens: usage.totalTokens }),
    status,
    error: result.error ? String(result.error) : undefined,
    modelServed,
    steps: result.steps.length,
    usage,
    toolCalls: result.steps.flatMap((s) => s.toolCalls.map((c) => c.toolName)),
  });

  return { status, steps: result.steps.length };
}
