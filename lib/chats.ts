import { isAttachment, parseAttachment } from "@/lib/attachments";
import type { UIMessage } from "ai";
import { and, asc, desc, eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";

const { chats, messages } = schema;

/** db() atau transaksi (tx) dari db().transaction(). */
type Executor = Pick<ReturnType<typeof db>, "select" | "insert" | "update" | "delete">;

export type ChatMeta = { model?: string; totalTokens?: number };
export type AppUIMessage = UIMessage<ChatMeta>;

export async function getChat(chatId: string) {
  const [row] = await db().select().from(chats).where(eq(chats.id, chatId));
  return row ?? null;
}

/** null = chat milik user lain (perlakukan sebagai 404). */
export async function getOrCreateChat(chatId: string, userId: string, title: string) {
  await db().insert(chats).values({ id: chatId, userId, title }).onConflictDoNothing();
  const chat = await getChat(chatId);
  return chat && chat.userId === userId ? chat : null;
}

export async function listChats(userId: string, limit = 50) {
  return db()
    .select({ id: chats.id, title: chats.title, updatedAt: chats.updatedAt, projectId: chats.projectId })
    .from(chats)
    .where(eq(chats.userId, userId))
    .orderBy(desc(chats.updatedAt))
    .limit(limit);
}

export async function loadMessages(chatId: string, q: Executor = db()): Promise<AppUIMessage[]> {
  const rows = await q
    .select()
    .from(messages)
    .where(eq(messages.chatId, chatId))
    .orderBy(asc(messages.seq));
  return rows.map((r) => ({
    id: r.id,
    role: r.role,
    parts: r.parts as AppUIMessage["parts"],
    ...(r.metadata ? { metadata: r.metadata as ChatMeta } : {}),
  }));
}

/** Idempoten: pesan dengan id yang sama tidak disimpan dua kali. */
export async function saveUserMessage(chatId: string, msg: AppUIMessage, q: Executor = db()): Promise<boolean> {
  const rows = await q
    .insert(messages)
    .values({ id: msg.id, chatId, role: "user", parts: msg.parts })
    .onConflictDoNothing()
    .returning({ id: messages.id });
  return rows.length > 0;
}

export async function upsertAssistantMessage(chatId: string, msg: AppUIMessage) {
  await db()
    .insert(messages)
    .values({ id: msg.id, chatId, role: "assistant", parts: msg.parts, metadata: msg.metadata ?? null })
    .onConflictDoUpdate({
      target: [messages.chatId, messages.id],
      set: { parts: msg.parts, metadata: msg.metadata ?? null },
    });
  await db().update(chats).set({ updatedAt: new Date() }).where(eq(chats.id, chatId));
}

/** Untuk regenerate: hapus pesan assistant terakhir milik chat ini. */
export async function deleteMessage(chatId: string, messageId: string, q: Executor = db()) {
  await q
    .delete(messages)
    .where(and(eq(messages.chatId, chatId), eq(messages.id, messageId), eq(messages.role, "assistant")));
}

export async function deleteChat(chatId: string, userId: string) {
  await db().delete(chats).where(and(eq(chats.id, chatId), eq(chats.userId, userId)));
}

export function titleFrom(msg: AppUIMessage): string {
  const texts = msg.parts.map((p) => (p.type === "text" ? p.text : "")).filter(Boolean);
  const own = texts.filter((t) => !isAttachment(t));
  const text = (own.length ? own : texts.map((t) => `📎 ${parseAttachment(t).name}`))
    .join(" ")
    .trim()
    .replace(/\s+/g, " ");
  return text.slice(0, 60) || "Chat baru";
}

/** null = lepas dari proyek. Pemanggil wajib memastikan proyek milik user. */
export async function setChatProject(chatId: string, userId: string, projectId: string | null) {
  const rows = await db()
    .update(chats)
    .set({ projectId })
    .where(and(eq(chats.id, chatId), eq(chats.userId, userId)))
    .returning({ id: chats.id });
  return rows.length > 0;
}
