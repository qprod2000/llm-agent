import { z } from "zod";
import { createProject, listProjects } from "@/lib/projects";
import { uidFromRequest } from "@/lib/session";

export async function GET(req: Request) {
  const userId = await uidFromRequest(req);
  if (!userId) return Response.json({ error: "Sesi tidak valid" }, { status: 401 });
  return Response.json({ projects: await listProjects(userId) });
}

const createSchema = z.object({
  name: z.string().trim().min(1).max(100),
  description: z.string().max(1000).optional(),
});

export async function POST(req: Request) {
  const userId = await uidFromRequest(req);
  if (!userId) return Response.json({ error: "Sesi tidak valid" }, { status: 401 });
  const body = createSchema.safeParse(await req.json().catch(() => null));
  if (!body.success) return Response.json({ error: "Nama proyek wajib diisi (maks. 100 karakter)" }, { status: 400 });
  const project = await createProject(userId, body.data.name, body.data.description ?? "");
  return Response.json({ project }, { status: 201 });
}
