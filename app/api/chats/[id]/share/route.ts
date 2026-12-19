import { getChat } from "@/lib/chats";
import { uidFromRequest } from "@/lib/session";
import { getShareOfChat, shareChat, unshareChat } from "@/lib/share";

type Ctx = { params: Promise<{ id: string }> };

/** Status berbagi chat ini: { token, updatedAt } atau { token: null }. */
export async function GET(req: Request, { params }: Ctx) {
  const userId = await uidFromRequest(req);
  if (!userId) return Response.json({ error: "Sesi tidak valid" }, { status: 401 });
  const { id } = await params;
  const chat = await getChat(id);
  if (!chat || chat.userId !== userId) return Response.json({ token: null });
  const share = await getShareOfChat(id);
  return Response.json(share ?? { token: null }, { headers: { "cache-control": "no-store" } });
}

/** Buat tautan, atau perbarui isinya dengan pesan terbaru. */
export async function POST(req: Request, { params }: Ctx) {
  const userId = await uidFromRequest(req);
  if (!userId) return Response.json({ error: "Sesi tidak valid" }, { status: 401 });
  const { id } = await params;
  const share = await shareChat(id, userId);
  if (!share) return Response.json({ error: "Chat tidak ditemukan atau masih kosong" }, { status: 404 });
  return Response.json(share);
}

/** Hentikan berbagi: tautan lama tidak bisa dibuka lagi. */
export async function DELETE(req: Request, { params }: Ctx) {
  const userId = await uidFromRequest(req);
  if (!userId) return Response.json({ error: "Sesi tidak valid" }, { status: 401 });
  const { id } = await params;
  if (!(await unshareChat(id, userId))) return Response.json({ error: "Tidak ditemukan" }, { status: 404 });
  return new Response(null, { status: 204 });
}
