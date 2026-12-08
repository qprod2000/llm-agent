import { deleteChat, getChat, loadMessages } from "@/lib/chats";
import { uidFromRequest } from "@/lib/session";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(req: Request, { params }: Ctx) {
  const userId = await uidFromRequest(req);
  if (!userId) return Response.json({ error: "Sesi tidak valid" }, { status: 401 });
  const { id } = await params;
  const chat = await getChat(id);
  if (!chat || chat.userId !== userId) return Response.json({ error: "Tidak ditemukan" }, { status: 404 });
  return Response.json({ chat, messages: await loadMessages(id) });
}

export async function DELETE(req: Request, { params }: Ctx) {
  const userId = await uidFromRequest(req);
  if (!userId) return Response.json({ error: "Sesi tidak valid" }, { status: 401 });
  const { id } = await params;
  // Catatan: gambar di Blob tidak ikut terhapus di sini.
  await deleteChat(id, userId);
  return new Response(null, { status: 204 });
}
