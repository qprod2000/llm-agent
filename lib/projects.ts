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
export async function projectContext(projectId: string): Promise<string> {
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
  if (files.length > 0) {
    let budget = env.projectKnowledgeMaxChars;
    const docs: string[] = [];
    for (const f of files) {
      if (budget <= 0) break;
      const content = f.content.slice(0, budget);
      budget -= content.length;
      docs.push(`<document name="${f.name.replace(/"/g, "'")}">\n${content}\n</document>`);
    }
    parts.push(`## Pengetahuan proyek\nDokumen yang diunggah user untuk proyek ini:\n${docs.join("\n")}`);
  }
  console.log(
    `[project_context] ${JSON.stringify({ projectId, instructionsChars: p.instructions.trim().length, memoryChars: p.memory.trim().length, files: files.length })}`,
  );
  return parts.join("\n\n");
}

export function isUuid(s: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);
}
