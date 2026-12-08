import { z } from "zod";
import { deleteChat, getChat, loadMessages, setChatProject } from "@/lib/chats";
import { getProject } from "@/lib/projects";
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

const patchSchema = z.object({ projectId: z.string().uuid().nullable() });

/** Pindahkan chat ke proyek lain (atau keluarkan dari proyek dengan null). */
export async function PATCH(req: Request, { params }: Ctx) {
  const userId = await uidFromRequest(req);
  if (!userId) return Response.json({ error: "Sesi tidak valid" }, { status: 401 });
  const { id } = await params;
  const body = patchSchema.safeParse(await req.json().catch(() => null));
  if (!body.success) return Response.json({ error: "Data tidak valid" }, { status: 400 });
  const { projectId } = body.data;
  if (projectId && !(await getProject(projectId, userId))) return Response.json({ error: "Proyek tidak ditemukan" }, { status: 404 });
  const ok = await setChatProject(id, userId, projectId);
  if (!ok) return Response.json({ error: "Chat tidak ditemukan (kirim pesan dulu)" }, { status: 404 });
  return Response.json({ ok: true });
}
