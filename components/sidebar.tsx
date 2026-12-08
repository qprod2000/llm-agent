"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";

export type ChatListItem = { id: string; title: string | null; projectId: string | null };
export type ProjectListItem = { id: string; name: string; chatCount: number };

/** Data sidebar (chat dan proyek milik user). refresh() dipanggil setelah ada perubahan. */
export function useSidebarData() {
  const [chats, setChats] = useState<ChatListItem[]>([]);
  const [projects, setProjects] = useState<ProjectListItem[]>([]);
  const refresh = useCallback(async () => {
    const [c, p] = await Promise.all([fetch("/api/chats"), fetch("/api/projects")]);
    if (c.ok) setChats(((await c.json()) as { chats: ChatListItem[] }).chats);
    if (p.ok) setProjects(((await p.json()) as { projects: ProjectListItem[] }).projects);
  }, []);
  useEffect(() => {
    void refresh();
  }, [refresh]);
  return { chats, projects, refresh };
}

/** Pindahkan chat ke proyek (null = keluarkan). Mengembalikan pesan error atau null. */
export async function moveChat(chatId: string, projectId: string | null): Promise<string | null> {
  const res = await fetch(`/api/chats/${encodeURIComponent(chatId)}`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ projectId }),
  });
  if (res.ok) return null;
  return ((await res.json().catch(() => ({}))) as { error?: string }).error ?? "Gagal memindahkan chat";
}

export function Sidebar({
  chats,
  projects,
  activeChatId,
  activeProjectId,
  onMoved,
}: {
  chats: ChatListItem[];
  projects: ProjectListItem[];
  activeChatId?: string;
  activeProjectId?: string | null;
  /** Dipanggil setelah chat dipindahkan lewat menu ⋯ (untuk refresh data). */
  onMoved?: (chatId: string, projectId: string | null) => void;
}) {
  const router = useRouter();
  const projectName = new Map(projects.map((p) => [p.id, p.name]));
  const [menuFor, setMenuFor] = useState<string | null>(null);

  async function move(chatId: string, projectId: string | null) {
    setMenuFor(null);
    const err = await moveChat(chatId, projectId);
    if (err) return window.alert(err);
    onMoved?.(chatId, projectId);
  }

  async function newProject() {
    const name = window.prompt("Nama proyek baru:")?.trim();
    if (!name) return;
    const res = await fetch("/api/projects", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name }),
    });
    if (!res.ok) return window.alert(((await res.json().catch(() => ({}))) as { error?: string }).error ?? "Gagal membuat proyek");
    const { project } = (await res.json()) as { project: { id: string } };
    router.push(`/project/${project.id}`);
  }

  // Chat yang sudah masuk proyek tidak diulang di daftar Chat.
  const looseChats = chats.filter((c) => !c.projectId || !projectName.has(c.projectId));

  function renderChat(c: ChatListItem, nested: boolean) {
    return (
      <div key={c.id} className={nested ? "chat-item nested" : "chat-item"}>
        <Link href={`/chat/${c.id}`} className={c.id === activeChatId ? "active" : undefined}>
          {c.title || "Tanpa judul"}
        </Link>
        <button
          type="button"
          className="more"
          aria-label="Pindahkan ke proyek"
          title="Pindahkan ke proyek"
          onClick={() => setMenuFor(menuFor === c.id ? null : c.id)}
        >
          ⋯
        </button>
        {menuFor === c.id && (
          <div className="menu">
            <div className="menu-title">Pindahkan ke proyek</div>
            {projects.length === 0 && <div className="menu-empty">Buat proyek dulu (Proyek → + Baru).</div>}
            {projects.map((p) => (
              <button key={p.id} type="button" disabled={p.id === c.projectId} onClick={() => void move(c.id, p.id)}>
                📁 {p.name}
                {p.id === c.projectId ? " ✓" : ""}
              </button>
            ))}
            {c.projectId && (
              <button type="button" onClick={() => void move(c.id, null)}>
                Keluarkan dari proyek
              </button>
            )}
          </div>
        )}
      </div>
    );
  }

  return (
    <aside className="sidebar">
      <a href="/">+ Chat baru</a>

      <div className="side-head">
        <span>Proyek</span>
        <button type="button" className="link" onClick={() => void newProject()} title="Buat proyek baru">
          + Baru
        </button>
      </div>
      {projects.length === 0 && <div className="side-empty">Belum ada proyek.</div>}
      {projects.map((p) => (
        <div key={p.id}>
          <Link href={`/project/${p.id}`} className={p.id === activeProjectId && !activeChatId ? "active" : undefined}>
            📁 {p.name} <span className="count">{p.chatCount}</span>
          </Link>
          {/* Chat proyek tampil di bawah proyek yang sedang dibuka. */}
          {p.id === activeProjectId && chats.filter((c) => c.projectId === p.id).map((c) => renderChat(c, true))}
        </div>
      ))}

      <div className="side-head">
        <span>Chat</span>
      </div>
      {looseChats.length === 0 && <div className="side-empty">Belum ada chat di luar proyek.</div>}
      {looseChats.map((c) => renderChat(c, false))}
    </aside>
  );
}
