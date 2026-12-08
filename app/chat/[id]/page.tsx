import { cookies } from "next/headers";
import { notFound } from "next/navigation";
import { Chat } from "@/components/chat";
import { and, eq } from "drizzle-orm";
import { getChat, loadMessages } from "@/lib/chats";
import { db, schema } from "@/lib/db";
import { availableModes, isChatMode } from "@/lib/modes";
import { SESSION_COOKIE, verifyUid } from "@/lib/session";

export const dynamic = "force-dynamic";

export default async function ChatPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[\w-]{8,64}$/.test(id)) notFound();

  const userId = await verifyUid((await cookies()).get(SESSION_COOKIE)?.value);
  const chat = await getChat(id);
  if (chat && chat.userId !== userId) notFound();

  const messages = chat ? await loadMessages(id) : [];

  // Run masih berjalan (misalnya halaman dimuat ulang di tengah jawaban):
  // client menyambung ke stream-nya. Jawaban yang belum selesai belum ada di
  // DB, jadi tidak tampil dobel.
  const active = chat
    ? await db()
        .select({ id: schema.runs.id })
        .from(schema.runs)
        .where(and(eq(schema.runs.chatId, id), eq(schema.runs.status, "running")))
        .limit(1)
    : [];

  const modes = availableModes();
  const initialMode = chat && isChatMode(chat.mode) && modes.includes(chat.mode) ? chat.mode : (modes[0] ?? "agent");

  return (
    <Chat
      key={id}
      id={id}
      initialMessages={messages}
      resume={active.length > 0}
      modes={modes}
      initialMode={initialMode}
    />
  );
}
