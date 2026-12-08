import type { StepResult, ToolSet } from "ai";
import type { AppUIMessage, ChatMeta } from "@/lib/chats";

/**
 * Susun UIMessage assistant dari hasil step WorkflowAgent, untuk disimpan di DB.
 *
 * WorkflowAgent mengembalikan ModelMessage[] dan StepResult[], bukan UIMessage.
 * Fungsi ini murni (tanpa I/O) sehingga aman dipanggil di konteks workflow.
 * Tool dari MCP bersifat dinamis, jadi disimpan sebagai part `dynamic-tool`.
 */
export function buildAssistantMessage(
  id: string,
  steps: Array<StepResult<ToolSet>>,
  metadata: ChatMeta,
): AppUIMessage {
  const parts: AppUIMessage["parts"] = [];

  steps.forEach((step, i) => {
    if (i > 0) parts.push({ type: "step-start" });

    const results = new Map<string, { output?: unknown; error?: unknown }>();
    for (const c of step.content) {
      if (c.type === "tool-result") results.set(c.toolCallId, { output: c.output });
      if (c.type === "tool-error") results.set(c.toolCallId, { error: c.error });
    }

    for (const c of step.content) {
      if (c.type === "text") {
        if (!c.text) continue;
        const last = parts.at(-1);
        if (last?.type === "text") last.text += c.text;
        else parts.push({ type: "text", text: c.text, state: "done" });
      } else if (c.type === "tool-call") {
        const r = results.get(c.toolCallId);
        if (r && "error" in r) {
          parts.push({
            type: "dynamic-tool",
            toolName: c.toolName,
            toolCallId: c.toolCallId,
            state: "output-error",
            input: c.input,
            errorText: r.error instanceof Error ? r.error.message : String(r.error),
          });
        } else if (r) {
          parts.push({
            type: "dynamic-tool",
            toolName: c.toolName,
            toolCallId: c.toolCallId,
            state: "output-available",
            input: c.input,
            output: r.output,
          });
        }
        // Tool call tanpa hasil (run berhenti di tengah) tidak disimpan:
        // convertToModelMessages akan menolaknya di giliran berikutnya.
      }
    }
  });

  return { id, role: "assistant", parts, metadata };
}
