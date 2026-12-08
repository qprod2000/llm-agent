import { cookies } from "next/headers";
import { notFound } from "next/navigation";
import { Chat } from "@/components/chat";
import { getChat, loadMessages } from "@/lib/chats";
import { SESSION_COOKIE, verifyUid } from "@/lib/session";

export const dynamic = "force-dynamic";

export default async function ChatPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[\w-]{8,64}$/.test(id)) notFound();

  const userId = await verifyUid((await cookies()).get(SESSION_COOKIE)?.value);
  const chat = await getChat(id);
  if (chat && chat.userId !== userId) notFound();

  const messages = chat ? await loadMessages(id) : [];
  return <Chat key={id} id={id} initialMessages={messages} />;
}
