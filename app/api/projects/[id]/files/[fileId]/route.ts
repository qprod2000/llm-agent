import { deleteProjectFile, getProject } from "@/lib/projects";
import { uidFromRequest } from "@/lib/session";

type Ctx = { params: Promise<{ id: string; fileId: string }> };

export async function DELETE(req: Request, { params }: Ctx) {
  const userId = await uidFromRequest(req);
  if (!userId) return Response.json({ error: "Sesi tidak valid" }, { status: 401 });
  const { id, fileId } = await params;
  if (!(await getProject(id, userId))) return Response.json({ error: "Tidak ditemukan" }, { status: 404 });
  await deleteProjectFile(id, fileId);
  return new Response(null, { status: 204 });
}
