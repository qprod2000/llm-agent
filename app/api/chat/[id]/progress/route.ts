import { and, desc, eq, isNotNull } from "drizzle-orm";
import { getRun } from "workflow/api";
import { getChat } from "@/lib/chats";
import { db, schema } from "@/lib/db";
import { PROGRESS_NAMESPACE, type ProgressEvent } from "@/lib/progress";
import { uidFromRequest } from "@/lib/session";

export const maxDuration = 300;

const { runs } = schema;

/**
 * Progres run yang sedang berjalan di sebuah chat (mode jawaban terbaik),
 * sebagai NDJSON: satu ProgressEvent per baris, dari awal run. Stream selesai
 * saat workflow menutup stream progres. 204 = belum/tidak ada run berjalan.
 */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const userId = await uidFromRequest(req);
  if (!userId) return Response.json({ error: "Sesi tidak valid" }, { status: 401 });

  const { id: chatId } = await params;
  const chat = await getChat(chatId);
  if (!chat || chat.userId !== userId) return Response.json({ error: "Tidak ditemukan" }, { status: 404 });

  const [last] = await db()
    .select({ workflowRunId: runs.workflowRunId })
    .from(runs)
    .where(and(eq(runs.chatId, chatId), eq(runs.status, "running"), isNotNull(runs.workflowRunId)))
    .orderBy(desc(runs.startedAt))
    .limit(1);
  if (!last?.workflowRunId) return new Response(null, { status: 204 });

  const encoder = new TextEncoder();
  const body = getRun(last.workflowRunId)
    .getReadable<ProgressEvent>({ namespace: PROGRESS_NAMESPACE })
    .pipeThrough(
      new TransformStream<ProgressEvent, Uint8Array>({
        transform(ev, controller) {
          controller.enqueue(encoder.encode(`${JSON.stringify(ev)}\n`));
        },
      }),
    );
  return new Response(body, {
    headers: { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store" },
  });
}
