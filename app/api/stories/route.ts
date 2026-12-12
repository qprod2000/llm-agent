import { listStories } from "@/lib/stories";
import { uidFromRequest } from "@/lib/session";

// Daftar cerita Storyboard milik user (tanpa isi), terbaru dulu.
export async function GET(req: Request) {
  const userId = await uidFromRequest(req);
  if (!userId) return Response.json({ error: "Sesi tidak valid" }, { status: 401 });
  const list = await listStories(userId);
  return Response.json(
    { stories: list.map((s) => ({ id: s.id, title: s.title, updatedAt: s.updatedAt.toISOString() })) },
    { headers: { "cache-control": "no-store" } },
  );
}
