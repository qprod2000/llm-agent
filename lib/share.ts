import { eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { getChat, loadMessages, type AppUIMessage } from "@/lib/chats";

const { sharedChats } = schema;

function newToken(): string {
  // 16 byte acak → 22 karakter base64url: tidak bisa ditebak.
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export async function getShareOfChat(chatId: string) {
  const [row] = await db()
    .select({ token: sharedChats.token, updatedAt: sharedChats.updatedAt })
    .from(sharedChats)
    .where(eq(sharedChats.chatId, chatId));
  return row ?? null;
}

/**
 * Buat (atau perbarui) salinan chat untuk dibagikan. Token lama dipertahankan
 * supaya tautan yang sudah dikirim tetap jalan. null = chat bukan milik user.
 */
export async function shareChat(chatId: string, userId: string) {
  const chat = await getChat(chatId);
  if (!chat || chat.userId !== userId) return null;
  const messages = (await loadMessages(chatId)).filter((m) => m.role !== "system");
  if (messages.length === 0) return null;
  const now = new Date();
  const [row] = await db()
    .insert(sharedChats)
    .values({ token: newToken(), chatId, userId, title: chat.title ?? "", messages })
    .onConflictDoUpdate({ target: sharedChats.chatId, set: { title: chat.title ?? "", messages, updatedAt: now } })
    .returning({ token: sharedChats.token, updatedAt: sharedChats.updatedAt });
  return row;
}

export async function unshareChat(chatId: string, userId: string) {
  const chat = await getChat(chatId);
  if (!chat || chat.userId !== userId) return false;
  await db().delete(sharedChats).where(eq(sharedChats.chatId, chatId));
  return true;
}

export async function getSharedChat(token: string) {
  const [row] = await db().select().from(sharedChats).where(eq(sharedChats.token, token));
  if (!row) return null;
  return { title: row.title, updatedAt: row.updatedAt, messages: row.messages as AppUIMessage[] };
}
