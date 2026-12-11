import { checkLimits } from "@/lib/limits";
import { transcribe } from "@/lib/media";
import { getProject } from "@/lib/projects";
import { uidFromRequest } from "@/lib/session";

// Satu potongan audio (WAV, maks. ~60 detik) dari video yang diunggah ke proyek.
export const maxDuration = 120;

type Ctx = { params: Promise<{ id: string }> };

const MAX_BYTES = 4 * 1024 * 1024;

export async function POST(req: Request, { params }: Ctx) {
  const userId = await uidFromRequest(req);
  if (!userId) return Response.json({ error: "Sesi tidak valid" }, { status: 401 });
  const { id } = await params;
  if (!(await getProject(id, userId))) return Response.json({ error: "Tidak ditemukan" }, { status: 404 });

  const audio = await req.blob();
  if (audio.size === 0) return Response.json({ error: "Audio kosong" }, { status: 400 });
  if (audio.size > MAX_BYTES) return Response.json({ error: "Potongan audio terlalu besar" }, { status: 413 });

  const limit = await checkLimits(userId);
  if (!limit.ok) return Response.json({ error: limit.reason }, { status: limit.status, headers: { "Retry-After": String(limit.retryAfter) } });

  try {
    const text = await transcribe(new Blob([audio], { type: "audio/wav" }));
    return Response.json({ text });
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    console.error(`[project_file] transkripsi gagal: ${message}`);
    return Response.json({ error: "Transkripsi audio gagal. Coba lagi." }, { status: 502 });
  }
}
