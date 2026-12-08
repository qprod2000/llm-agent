import { z } from "zod";
import { env } from "@/lib/env";
import { addProjectFile, getProject, knowledgeChars } from "@/lib/projects";
import { uidFromRequest } from "@/lib/session";

type Ctx = { params: Promise<{ id: string }> };

// File dibaca sebagai teks di browser lalu dikirim sebagai JSON.
const fileSchema = z.object({
  name: z.string().trim().min(1).max(200),
  content: z.string().min(1),
});

export async function POST(req: Request, { params }: Ctx) {
  const userId = await uidFromRequest(req);
  if (!userId) return Response.json({ error: "Sesi tidak valid" }, { status: 401 });
  const { id } = await params;
  if (!(await getProject(id, userId))) return Response.json({ error: "Tidak ditemukan" }, { status: 404 });

  const body = fileSchema.safeParse(await req.json().catch(() => null));
  if (!body.success) return Response.json({ error: "File kosong atau tidak valid" }, { status: 400 });
  // Karakter NUL = hampir pasti file biner (PDF, gambar, docx).
  if (body.data.content.includes("\u0000")) {
    return Response.json({ error: "Hanya file teks (txt, md, csv, json, kode) yang didukung" }, { status: 400 });
  }
  const used = await knowledgeChars(id);
  const max = env.projectKnowledgeMaxChars;
  if (used + body.data.content.length > max) {
    return Response.json(
      { error: `Pengetahuan proyek melebihi batas ${max.toLocaleString("id-ID")} karakter (terpakai ${used.toLocaleString("id-ID")}).` },
      { status: 413 },
    );
  }
  const file = await addProjectFile(id, body.data.name, body.data.content);
  return Response.json({ file }, { status: 201 });
}
