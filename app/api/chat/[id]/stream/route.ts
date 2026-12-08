import { createUIMessageStreamResponse } from "ai";
import { and, desc, eq, isNotNull } from "drizzle-orm";
import { getRun } from "workflow/api";
import { getChat } from "@/lib/chats";
import { db, schema } from "@/lib/db";
import { uidFromRequest } from "@/lib/session";
import { uiStreamFromRun } from "@/lib/workflow-stream";

export const maxDuration = 300;

const { runs } = schema;

/**
 * Sambung ulang ke stream run terakhir sebuah chat (dipanggil
 * WorkflowChatTransport saat koneksi putus, function timeout, atau halaman
 * dimuat ulang ketika run masih berjalan).
 *
 * Kuncinya chatId, bukan workflow run id, sehingga kepemilikan dicek dari
 * tabel chats dan client tidak perlu menyimpan run id di localStorage.
 * `startIndex` = jumlah chunk UI yang sudah diterima client.
 */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const userId = await uidFromRequest(req);
  if (!userId) return Response.json({ error: "Sesi tidak valid" }, { status: 401 });

  const { id: chatId } = await params;
  const chat = await getChat(chatId);
  if (!chat || chat.userId !== userId) return Response.json({ error: "Tidak ditemukan" }, { status: 404 });

  const startIndex = Number(new URL(req.url).searchParams.get("startIndex") ?? "0");
  if (!Number.isSafeInteger(startIndex) || startIndex < 0) {
    return Response.json({ error: "startIndex tidak valid" }, { status: 400 });
  }

  const [last] = await db()
    .select({ workflowRunId: runs.workflowRunId })
    .from(runs)
    .where(and(eq(runs.chatId, chatId), isNotNull(runs.workflowRunId)))
    .orderBy(desc(runs.startedAt))
    .limit(1);
  if (!last?.workflowRunId) return Response.json({ error: "Tidak ada run" }, { status: 404 });

  return createUIMessageStreamResponse({
    stream: uiStreamFromRun(getRun(last.workflowRunId), startIndex),
    headers: { "x-workflow-run-id": last.workflowRunId },
  });
}
