import { cookies } from "next/headers";
import { notFound } from "next/navigation";
import { ProjectView } from "@/components/project-view";
import { env } from "@/lib/env";
import { getProject, listProjectChats, listProjectFiles } from "@/lib/projects";
import { SESSION_COOKIE, verifyUid } from "@/lib/session";

export const dynamic = "force-dynamic";

export default async function ProjectPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const userId = await verifyUid((await cookies()).get(SESSION_COOKIE)?.value);
  const project = userId ? await getProject(id, userId) : null;
  if (!project) notFound();

  const [files, chats] = await Promise.all([listProjectFiles(id), listProjectChats(id)]);
  return (
    <ProjectView
      key={id}
      project={{
        id: project.id,
        name: project.name,
        description: project.description,
        instructions: project.instructions,
        memory: project.memory,
        memoryUpdatedAt: project.memoryUpdatedAt?.toISOString() ?? null,
      }}
      initialFiles={files.map((f) => ({ id: f.id, name: f.name, chars: f.chars }))}
      chats={chats.map((c) => ({ id: c.id, title: c.title, updatedAt: c.updatedAt.toISOString() }))}
      knowledgeMaxChars={env.projectKnowledgeMaxChars}
      contextMaxChars={env.projectContextMaxChars}
      memoryMaxChars={env.projectMemoryMaxChars}
    />
  );
}
