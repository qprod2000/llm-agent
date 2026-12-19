import { checkLimits } from "@/lib/limits";
import { transcribe } from "@/lib/media";
import { uidFromRequest } from "@/lib/session";

// Satu potongan audio WAV (maks. ~60 detik): dari tombol mikrofon di chat atau
// dari audio video yang dilampirkan. Hasilnya teks; audionya tidak disimpan.
export const maxDuration = 120;

const MAX_BYTES = 4 * 1024 * 1024;

export async function POST(req: Request) {
  const userId = await uidFromRequest(req);
  if (!userId) return Response.json({ error: "Sesi tidak valid" }, { status: 401 });
  const audio = await req.blob();
  if (audio.size === 0) return Response.json({ error: "Audio kosong" }, { status: 400 });
  if (audio.size > MAX_BYTES) return Response.json({ error: "Potongan audio terlalu besar" }, { status: 413 });
  const limit = await checkLimits(userId);
  if (!limit.ok) return Response.json({ error: limit.reason }, { status: limit.status, headers: { "Retry-After": String(limit.retryAfter) } });
  try {
    return Response.json({ text: await transcribe(new Blob([audio], { type: "audio/wav" })) });
  } catch (e) {
    console.error(`[attach] transkripsi gagal: ${e instanceof Error ? e.message : String(e)}`);
    return Response.json({ error: "Transkripsi suara gagal. Coba lagi." }, { status: 502 });
  }
}
