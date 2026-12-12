// Sinkronisasi cerita Storyboard antara browser (localStorage, cepat dan bisa
// offline) dan server (/api/stories, lintas perangkat). Dipakai di client.
//
// Setiap cerita di browser membawa dua penanda:
// - rev: updatedAt dari server saat terakhir sinkron.
// - sh : hash isi cerita saat terakhir sinkron.
// "Kotor" (perlu diunggah) = isi sekarang berbeda dari sh, atau belum pernah sinkron.

export type SyncMeta = { rev?: string; sh?: string };
type WithId = { id: string; title: string } & SyncMeta;

/** Isi cerita tanpa penanda sinkron (yang dikirim ke server). */
export function storyBody<T extends WithId>(s: T): Omit<T, "rev" | "sh"> {
  const { rev: _rev, sh: _sh, ...rest } = s;
  void _rev;
  void _sh;
  return rest;
}

/** Hash pendek (djb2) dari isi cerita. Cukup untuk mendeteksi perubahan. */
export function storyHash(s: WithId): string {
  const text = JSON.stringify(storyBody(s));
  let h = 5381;
  for (let i = 0; i < text.length; i++) h = ((h << 5) + h + text.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36) + text.length.toString(36);
}

export function isDirty(s: WithId): boolean {
  return !s.rev || s.sh !== storyHash(s);
}

export type ServerItem = { id: string; title: string; updatedAt: string };

export async function fetchStoryList(): Promise<ServerItem[]> {
  const res = await fetch("/api/stories", { cache: "no-store" });
  if (!res.ok) throw new Error(`Gagal memuat daftar cerita (${res.status})`);
  return ((await res.json()) as { stories: ServerItem[] }).stories;
}

/** Ambil satu cerita lengkap dari server, sudah diberi penanda sinkron. */
export async function fetchStory<T extends WithId>(id: string): Promise<T | null> {
  const res = await fetch(`/api/stories/${encodeURIComponent(id)}`, { cache: "no-store" });
  if (!res.ok) return null;
  const { story, updatedAt } = (await res.json()) as { story: T; updatedAt: string };
  const s = { ...story, rev: updatedAt } as T;
  return { ...s, sh: storyHash(s) };
}

/** Unggah; mengembalikan penanda sinkron baru, atau melempar error berisi pesan. */
export async function pushStory(s: WithId): Promise<SyncMeta> {
  const sh = storyHash(s);
  const res = await fetch(`/api/stories/${encodeURIComponent(s.id)}`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ story: storyBody(s) }),
  });
  const data = (await res.json().catch(() => ({}))) as { updatedAt?: string; error?: string };
  if (!res.ok || !data.updatedAt) throw new Error(data.error || `Gagal menyimpan ke server (${res.status})`);
  return { rev: data.updatedAt, sh };
}

export async function removeStory(id: string): Promise<boolean> {
  const res = await fetch(`/api/stories/${encodeURIComponent(id)}`, { method: "DELETE" }).catch(() => null);
  return Boolean(res?.ok);
}
