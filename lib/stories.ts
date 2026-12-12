import { and, count, desc, eq, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";

const { stories } = schema;

// Cerita Storyboard disimpan per user (uid dari Cloudflare Access = sama di
// semua perangkat). Isi cerita adalah satu dokumen JSON dari client.

export const MAX_STORIES_PER_USER = 100;
/** Batas ukuran satu cerita (JSON), supaya satu request tidak membebani DB. */
export const MAX_STORY_BYTES = 2_000_000;

export type StoryListItem = { id: string; title: string; updatedAt: Date };

export async function listStories(userId: string): Promise<StoryListItem[]> {
  return db()
    .select({ id: stories.id, title: stories.title, updatedAt: stories.updatedAt })
    .from(stories)
    .where(eq(stories.userId, userId))
    .orderBy(desc(stories.updatedAt))
    .limit(MAX_STORIES_PER_USER);
}

export async function getStory(userId: string, id: string) {
  const [row] = await db()
    .select({ data: stories.data, updatedAt: stories.updatedAt })
    .from(stories)
    .where(and(eq(stories.userId, userId), eq(stories.id, id)));
  return row ?? null;
}

/** Simpan (buat atau timpa). null = batas jumlah cerita tercapai. */
export async function saveStory(userId: string, id: string, title: string, data: unknown): Promise<Date | null> {
  const existing = await getStory(userId, id);
  if (!existing) {
    const [{ n }] = await db().select({ n: count() }).from(stories).where(eq(stories.userId, userId));
    if (n >= MAX_STORIES_PER_USER) return null;
  }
  const [row] = await db()
    .insert(stories)
    .values({ userId, id, title, data })
    .onConflictDoUpdate({
      target: [stories.userId, stories.id],
      set: { title, data, updatedAt: sql`now()` },
    })
    .returning({ updatedAt: stories.updatedAt });
  return row.updatedAt;
}

export async function deleteStory(userId: string, id: string) {
  await db().delete(stories).where(and(eq(stories.userId, userId), eq(stories.id, id)));
}
