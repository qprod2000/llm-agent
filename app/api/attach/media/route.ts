import { z } from "zod";
import { checkLimits } from "@/lib/limits";
import { describeMedia } from "@/lib/media";
import { uidFromRequest } from "@/lib/session";

// Lampiran chat berupa gambar/video/halaman PDF hasil scan: dibaca model vision
// lalu dikembalikan sebagai teks. Tidak ada yang disimpan; teksnya ikut di pesan.
export const maxDuration = 120;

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
  pages: z.array(z.number().int().min(1)).max(8).optional(),
});

export async function POST(req: Request) {
  const userId = await uidFromRequest(req);
  if (!userId) return Response.json({ error: "Sesi tidak valid" }, { status: 401 });
  const body = bodySchema.safeParse(await req.json().catch(() => null));
  if (!body.success) return Response.json({ error: "Gambar tidak valid atau terlalu besar" }, { status: 400 });
  const limit = await checkLimits(userId);
  if (!limit.ok) return Response.json({ error: limit.reason }, { status: limit.status, headers: { "Retry-After": String(limit.retryAfter) } });
  try {
    const text = await describeMedia({ userId, ...body.data });
    return Response.json({ text });
  } catch {
    return Response.json({ error: "Model gagal membaca file. Coba lagi." }, { status: 502 });
  }
}
