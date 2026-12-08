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

const EXPANDED_KEY = "sidebar-expanded-projects";

export function Sidebar({
  chats,
  projects,
  activeChatId,
  activeProjectId,
  activeStory,
  onMoved,
}: {
  chats: ChatListItem[];
  projects: ProjectListItem[];
  activeChatId?: string;
  activeProjectId?: string | null;
  /** Halaman Storyboard sedang dibuka. */
  activeStory?: boolean;
  /** Dipanggil setelah chat dipindahkan lewat menu ⋯ (untuk refresh data). */
  onMoved?: (chatId: string, projectId: string | null) => void;
}) {
  const router = useRouter();
  const projectName = new Map(projects.map((p) => [p.id, p.name]));
  const [menuFor, setMenuFor] = useState<string | null>(null);
  // Proyek yang daftar chatnya sedang dibuka di sidebar. Disimpan per tab
  // supaya tetap terbuka saat pindah halaman (sidebar dirender ulang).
  const [expanded, setExpanded] = useState<string[]>([]);
  useEffect(() => {
    try {
      setExpanded(JSON.parse(sessionStorage.getItem(EXPANDED_KEY) ?? "[]") as string[]);
    } catch {}
  }, []);
  function setOpen(projectId: string, open: boolean) {
    setExpanded((prev) => {
      const next = open ? [...new Set([...prev, projectId])] : prev.filter((x) => x !== projectId);
      sessionStorage.setItem(EXPANDED_KEY, JSON.stringify(next));
      return next;
    });
  }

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

  function renderChat(c: ChatListItem, nested = false) {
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
      <Link href="/story" className={activeStory ? "active" : undefined}>
        📖 Storyboard
      </Link>

      <div className="side-head">
        <span>Proyek</span>
        <button type="button" className="link" onClick={() => void newProject()} title="Buat proyek baru">
          + Baru
        </button>
      </div>
      {projects.length === 0 && <div className="side-empty">Belum ada proyek.</div>}
      {projects.map((p) => {
        const open = expanded.includes(p.id);
        return (
          <div key={p.id}>
            <div className="project-row">
              <button
                type="button"
                className="caret"
                aria-label={open ? "Tutup daftar chat" : "Buka daftar chat"}
                aria-expanded={open}
                onClick={() => setOpen(p.id, !open)}
              >
                {open ? "▾" : "▸"}
              </button>
              {/* Klik proyek: buka halamannya sekaligus daftar chatnya. Klik lagi di halaman itu: tutup. */}
              <Link
                href={`/project/${p.id}`}
                className={p.id === activeProjectId ? "active" : undefined}
                onClick={() => setOpen(p.id, !(open && p.id === activeProjectId && !activeChatId))}
              >
                📁 {p.name} <span className="count">{p.chatCount}</span>
              </Link>
            </div>
            {open &&
              (chats.some((c) => c.projectId === p.id) ? (
                chats.filter((c) => c.projectId === p.id).map((c) => renderChat(c, true))
              ) : (
                <div className="side-empty nested">Belum ada chat.</div>
              ))}
          </div>
        );
      })}

      <div className="side-head">
        <span>Chat</span>
      </div>
      {looseChats.length === 0 && <div className="side-empty">Belum ada chat di luar proyek.</div>}
      {looseChats.map((c) => renderChat(c))}
    </aside>
  );
}
