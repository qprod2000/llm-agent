import { z } from "zod";
import { deleteProject, getProject, listProjectChats, listProjectFiles, updateProject } from "@/lib/projects";
import { env } from "@/lib/env";
import { uidFromRequest } from "@/lib/session";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(req: Request, { params }: Ctx) {
  const userId = await uidFromRequest(req);
  if (!userId) return Response.json({ error: "Sesi tidak valid" }, { status: 401 });
  const { id } = await params;
  const project = await getProject(id, userId);
  if (!project) return Response.json({ error: "Tidak ditemukan" }, { status: 404 });
  return Response.json({ project, files: await listProjectFiles(id), chats: await listProjectChats(id) });
}

const patchSchema = z
  .object({
    name: z.string().trim().min(1).max(100),
    description: z.string().max(1000),
    instructions: z.string().max(20_000),
    memory: z.string().max(env.projectMemoryMaxChars * 2),
  })
  .partial();

export async function PATCH(req: Request, { params }: Ctx) {
  const userId = await uidFromRequest(req);
  if (!userId) return Response.json({ error: "Sesi tidak valid" }, { status: 401 });
  const { id } = await params;
  const body = patchSchema.safeParse(await req.json().catch(() => null));
  if (!body.success) return Response.json({ error: "Data tidak valid" }, { status: 400 });
  if (!(await getProject(id, userId))) return Response.json({ error: "Tidak ditemukan" }, { status: 404 });
  const project = await updateProject(id, userId, body.data);
  return Response.json({ project });
}

export async function DELETE(req: Request, { params }: Ctx) {
  const userId = await uidFromRequest(req);
  if (!userId) return Response.json({ error: "Sesi tidak valid" }, { status: 401 });
  const { id } = await params;
  // Chat di proyek ini tidak ikut terhapus (project_id menjadi null).
  if (await getProject(id, userId)) await deleteProject(id, userId);
  return new Response(null, { status: 204 });
}
