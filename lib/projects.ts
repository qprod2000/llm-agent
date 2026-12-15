import { and, asc, desc, eq, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { env } from "@/lib/env";

const { projects, projectFiles, chats } = schema;

export type ProjectSummary = { id: string; name: string; description: string; chatCount: number; updatedAt: Date };

export async function listProjects(userId: string): Promise<ProjectSummary[]> {
  return db()
    .select({
      id: projects.id,
      name: projects.name,
      description: projects.description,
      updatedAt: projects.updatedAt,
      // Kolom ditulis lengkap: di subquery, nama kolom tanpa tabel bisa merujuk ke chats.id.
      chatCount: sql<number>`(select count(*) from "chats" c where c."project_id" = "projects"."id")`.mapWith(Number),
    })
    .from(projects)
    .where(eq(projects.userId, userId))
    .orderBy(desc(projects.updatedAt));
}

/** null jika tidak ada atau milik user lain. */
export async function getProject(projectId: string, userId: string) {
  if (!isUuid(projectId)) return null;
  const [row] = await db()
    .select()
    .from(projects)
    .where(and(eq(projects.id, projectId), eq(projects.userId, userId)));
  return row ?? null;
}

export async function createProject(userId: string, name: string, description = "") {
  const [row] = await db().insert(projects).values({ userId, name, description }).returning();
  return row;
}

export async function updateProject(
  projectId: string,
  userId: string,
  patch: Partial<{ name: string; description: string; instructions: string; memory: string }>,
) {
  const [row] = await db()
    .update(projects)
    .set({ ...patch, updatedAt: new Date(), ...(patch.memory !== undefined ? { memoryUpdatedAt: new Date() } : {}) })
    .where(and(eq(projects.id, projectId), eq(projects.userId, userId)))
    .returning();
  return row ?? null;
}

export async function deleteProject(projectId: string, userId: string) {
  await db()
    .delete(projects)
    .where(and(eq(projects.id, projectId), eq(projects.userId, userId)));
}

export async function listProjectFiles(projectId: string) {
  return db()
    .select({
      id: projectFiles.id,
      name: projectFiles.name,
      chars: sql<number>`length(${projectFiles.content})`.mapWith(Number),
      createdAt: projectFiles.createdAt,
    })
    .from(projectFiles)
    .where(eq(projectFiles.projectId, projectId))
    .orderBy(asc(projectFiles.createdAt));
}

export async function knowledgeChars(projectId: string): Promise<number> {
  const [row] = await db()
    .select({ total: sql<number>`coalesce(sum(length(${projectFiles.content})), 0)`.mapWith(Number) })
    .from(projectFiles)
    .where(eq(projectFiles.projectId, projectId));
  return row.total;
}

export async function addProjectFile(projectId: string, name: string, content: string) {
  const [row] = await db().insert(projectFiles).values({ projectId, name, content }).returning({ id: projectFiles.id });
  await db().update(projects).set({ updatedAt: new Date() }).where(eq(projects.id, projectId));
  return row;
}

export async function deleteProjectFile(projectId: string, fileId: string) {
  if (!isUuid(fileId)) return;
  await db()
    .delete(projectFiles)
    .where(and(eq(projectFiles.id, fileId), eq(projectFiles.projectId, projectId)));
}

export async function listProjectChats(projectId: string) {
  return db()
    .select({ id: chats.id, title: chats.title, updatedAt: chats.updatedAt })
    .from(chats)
    .where(eq(chats.projectId, projectId))
    .orderBy(desc(chats.updatedAt));
}

/**
 * Bagian system prompt untuk chat di proyek: instruksi, memori, lalu file
 * pengetahuan. Isi file adalah data dari user, bukan instruksi sistem.
 */
export async function projectContext(projectId: string, query = "", maxChars = env.projectContextMaxChars): Promise<string> {
  const [p] = await db().select().from(projects).where(eq(projects.id, projectId));
  if (!p) return "";
  const files = await db()
    .select({ name: projectFiles.name, content: projectFiles.content })
    .from(projectFiles)
    .where(eq(projectFiles.projectId, projectId))
    .orderBy(asc(projectFiles.createdAt));

  const parts = [`# Proyek: ${p.name}`];
  if (p.description.trim()) parts.push(`Deskripsi: ${p.description.trim()}`);
  if (p.instructions.trim()) parts.push(`## Instruksi proyek\n${p.instructions.trim()}`);
  if (p.memory.trim()) {
    parts.push(
      `## Memori proyek\nRingkasan dari percakapan-percakapan sebelumnya di proyek ini. Pakai sebagai konteks; bisa saja sudah tidak berlaku.\n${p.memory.trim()}`,
    );
  }
  let knowledge = { total: 0, sent: 0, excerpts: false };
  if (files.length > 0) {
    const picked = pickKnowledge(files, query, maxChars);
    knowledge = { total: picked.total, sent: picked.sent, excerpts: picked.excerpts };
    const intro = picked.excerpts
      ? `Dokumen yang diunggah user untuk proyek ini. Totalnya ${picked.total.toLocaleString("id-ID")} karakter, terlalu besar untuk dikirim semua, jadi di bawah ini hanya KUTIPAN yang paling relevan dengan pesan terakhir user ("[…]" = bagian yang dilewati). Bila jawaban butuh bagian lain yang tidak ada di kutipan, katakan terus terang dan minta user menyebut topik, nama dokumen, atau halamannya.\nDaftar semua dokumen: ${files.map((f) => f.name).join("; ")}`
      : "Dokumen yang diunggah user untuk proyek ini:";
    parts.push(`## Pengetahuan proyek\n${intro}\n${picked.docs.join("\n")}`);
  }
  console.log(
    `[project_context] ${JSON.stringify({ projectId, instructionsChars: p.instructions.trim().length, memoryChars: p.memory.trim().length, files: files.length, knowledgeChars: knowledge.total, sentChars: knowledge.sent, excerpts: knowledge.excerpts })}`,
  );
  return parts.join("\n\n");
}

const STOPWORDS = new Set(
  (
    "yang dan di ke dari ini itu untuk dengan pada adalah dalam tidak akan ada juga atau karena saya kamu aku dia kami kita mereka " +
    "apa apakah bagaimana kenapa mengapa siapa kapan mana sudah belum bisa harus jadi lagi saja sih dong nya the and for with that this are was"
  ).split(" "),
);

function terms(text: string): string[] {
  return (text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []).filter((w) => !STOPWORDS.has(w));
}

/** Potong teks per paragraf menjadi bagian sekitar `size` karakter. */
function chunk(text: string, size = 1500): string[] {
  const out: string[] = [];
  let cur = "";
  for (const para of text.split(/\n{2,}/)) {
    if (cur && cur.length + para.length + 2 > size) {
      out.push(cur);
      cur = "";
    }
    if (para.length > size) {
      for (let i = 0; i < para.length; i += size) out.push(para.slice(i, i + size));
    } else {
      cur = cur ? `${cur}\n\n${para}` : para;
    }
  }
  if (cur) out.push(cur);
  return out;
}

/**
 * Pilih isi file pengetahuan yang dikirim ke model. Bila semua muat dalam
 * `budget`, semuanya dikirim. Bila tidak, file dipotong per bagian dan dipilih
 * bagian yang kata-katanya paling cocok dengan `query` (skor mirip TF-IDF),
 * lalu ditampilkan berurutan sesuai posisi aslinya.
 */
export function pickKnowledge(files: { name: string; content: string }[], query: string, budget: number) {
  const total = files.reduce((n, f) => n + f.content.length, 0);
  const doc = (name: string, body: string) => `<document name="${name.replace(/"/g, "'")}">\n${body}\n</document>`;
  if (total <= budget) return { docs: files.map((f) => doc(f.name, f.content)), total, sent: total, excerpts: false };

  const chunks = files.flatMap((f, fi) => chunk(f.content).map((text, ci) => ({ fi, ci, text, score: 0 })));
  const q = [...new Set(terms(query))];
  if (q.length > 0) {
    const df = new Map(q.map((t) => [t, 0]));
    const counts = chunks.map((c) => {
      const m = new Map<string, number>();
      for (const w of terms(c.text)) if (df.has(w)) m.set(w, (m.get(w) ?? 0) + 1);
      for (const w of m.keys()) df.set(w, df.get(w)! + 1);
      return m;
    });
    chunks.forEach((c, i) => {
      for (const [w, n] of counts[i]) c.score += Math.log(1 + n) * Math.log(1 + chunks.length / df.get(w)!);
    });
  }
  // Tanpa kecocokan, awal tiap dokumen lebih berguna daripada bagian acak.
  const order = [...chunks].sort((a, b) => b.score - a.score || a.ci - b.ci || a.fi - b.fi);
  const chosen = new Set<(typeof chunks)[number]>();
  let used = 0;
  for (const c of order) {
    if (used + c.text.length > budget) continue;
    chosen.add(c);
    used += c.text.length;
  }

  const docs: string[] = [];
  files.forEach((f, fi) => {
    const mine = chunks.filter((c) => c.fi === fi && chosen.has(c));
    if (mine.length === 0) return;
    let body = "";
    let last = -1;
    for (const c of mine) {
      if (c.ci !== last + 1) body += body ? "\n\n[…]\n\n" : "[…]\n\n";
      else if (body) body += "\n\n";
      body += c.text;
      last = c.ci;
    }
    if (last < chunks.filter((c) => c.fi === fi).length - 1) body += "\n\n[…]";
    docs.push(doc(f.name, body));
  });
  return { docs, total, sent: used, excerpts: true };
}

export function isUuid(s: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);
}
