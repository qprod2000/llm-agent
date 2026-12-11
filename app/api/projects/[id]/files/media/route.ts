import { z } from "zod";
import { env } from "@/lib/env";
import { checkLimits } from "@/lib/limits";
import { describeMedia } from "@/lib/media";
import { addProjectFile, getProject, knowledgeChars } from "@/lib/projects";
import { uidFromRequest } from "@/lib/session";

// Gambar/video (dan halaman PDF hasil scan) untuk pengetahuan proyek: dideskripsikan model vision, lalu
// deskripsinya (dan transkrip audio video) disimpan sebagai file teks.
export const maxDuration = 120;

type Ctx = { params: Promise<{ id: string }> };

const dataUrl = z
  .string()
  .max(1_500_000)
  .regex(/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/);

const bodySchema = z.object({
  name: z.string().trim().min(1).max(200),
  kind: z.enum(["image", "video", "pdf"]),
  images: z.array(dataUrl).min(1).max(8),
  transcript: z.string().max(60_000).optional(),
  durationSec: z.number().min(0).max(24 * 3600).optional(),
  /** Nomor halaman tiap gambar untuk PDF hasil scan. */
  pages: z.array(z.number().int().min(1)).max(8).optional(),
});

export async function POST(req: Request, { params }: Ctx) {
  const userId = await uidFromRequest(req);
  if (!userId) return Response.json({ error: "Sesi tidak valid" }, { status: 401 });
  const { id } = await params;
  if (!(await getProject(id, userId))) return Response.json({ error: "Tidak ditemukan" }, { status: 404 });

  const body = bodySchema.safeParse(await req.json().catch(() => null));
  if (!body.success) return Response.json({ error: "Gambar tidak valid atau terlalu besar" }, { status: 400 });
  const { name, kind, images, transcript, durationSec, pages } = body.data;

  const used = await knowledgeChars(id);
  const max = env.projectKnowledgeMaxChars;
  if (used >= max) {
    return Response.json({ error: `Pengetahuan proyek sudah penuh (${max.toLocaleString("id-ID")} karakter).` }, { status: 413 });
  }
  const limit = await checkLimits(userId);
  if (!limit.ok) return Response.json({ error: limit.reason }, { status: limit.status, headers: { "Retry-After": String(limit.retryAfter) } });

  let description: string;
  try {
    description = await describeMedia({ userId, kind, name, images, transcript, durationSec, pages });
  } catch {
    return Response.json({ error: "Model gagal membaca file. Coba lagi." }, { status: 502 });
  }
  // PDF hasil scan dibaca per kelompok halaman; teksnya digabung dan disimpan oleh client.
  if (kind === "pdf") return Response.json({ text: description });

  const label = kind === "image" ? "Gambar" : "Video";
  const parts = [`[${label}: ${name} — deskripsi dibuat otomatis oleh AI]`, description];
  if (kind === "video" && transcript?.trim()) parts.push(`TRANSKRIP AUDIO:\n${transcript.trim()}`);
  let content = parts.join("\n\n");
  const room = max - used;
  if (content.length > room) content = `${content.slice(0, Math.max(0, room - 40))}\n\n[…dipotong karena batas pengetahuan]`;

  const file = await addProjectFile(id, name, content);
  return Response.json({ file, chars: content.length }, { status: 201 });
}
