import { z } from "zod";
import { deleteStory, getStory, MAX_STORIES_PER_USER, MAX_STORY_BYTES, saveStory } from "@/lib/stories";
import { uidFromRequest } from "@/lib/session";

// ID dibuat client (lihat newId di components/story-app.tsx).
const idSchema = z.string().regex(/^[a-z0-9]{6,40}$/i);

type Ctx = { params: Promise<{ id: string }> };

async function auth(req: Request, ctx: Ctx) {
  const userId = await uidFromRequest(req);
  const id = idSchema.safeParse((await ctx.params).id);
  return { userId, id: id.success ? id.data : null };
}

export async function GET(req: Request, ctx: Ctx) {
  const { userId, id } = await auth(req, ctx);
  if (!userId) return Response.json({ error: "Sesi tidak valid" }, { status: 401 });
  if (!id) return Response.json({ error: "ID cerita tidak valid" }, { status: 400 });
  const row = await getStory(userId, id);
  if (!row) return Response.json({ error: "Cerita tidak ditemukan" }, { status: 404 });
  return Response.json(
    { story: row.data, updatedAt: row.updatedAt.toISOString() },
    { headers: { "cache-control": "no-store" } },
  );
}

// Isi cerita divalidasi seperlunya: harus objek dengan id yang sama dan judul.
const storySchema = z
  .object({ id: z.string(), title: z.string().max(300), turns: z.array(z.unknown()) })
  .passthrough();

export async function PUT(req: Request, ctx: Ctx) {
  const { userId, id } = await auth(req, ctx);
  if (!userId) return Response.json({ error: "Sesi tidak valid" }, { status: 401 });
  if (!id) return Response.json({ error: "ID cerita tidak valid" }, { status: 400 });
  const raw = await req.text();
  if (raw.length > MAX_STORY_BYTES) {
    return Response.json({ error: "Cerita terlalu besar untuk disimpan di server" }, { status: 413 });
  }
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return Response.json({ error: "Data cerita tidak valid" }, { status: 400 });
  }
  const story = storySchema.safeParse((json as { story?: unknown } | null)?.story);
  if (!story.success || story.data.id !== id) return Response.json({ error: "Data cerita tidak valid" }, { status: 400 });
  const updatedAt = await saveStory(userId, id, story.data.title, story.data);
  if (!updatedAt) {
    return Response.json({ error: `Maksimal ${MAX_STORIES_PER_USER} cerita. Hapus cerita lama dulu.` }, { status: 409 });
  }
  return Response.json({ updatedAt: updatedAt.toISOString() });
}

export async function DELETE(req: Request, ctx: Ctx) {
  const { userId, id } = await auth(req, ctx);
  if (!userId) return Response.json({ error: "Sesi tidak valid" }, { status: 401 });
  if (!id) return Response.json({ error: "ID cerita tidak valid" }, { status: 400 });
  await deleteStory(userId, id);
  return Response.json({ ok: true });
}
