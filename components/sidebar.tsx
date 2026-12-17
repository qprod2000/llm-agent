"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { BookOpen, PanelLeftClose, PanelLeftOpen, Plus, Server } from "lucide-react";
import { HubPanels, HubRail } from "@/hubkit/HubPanels";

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

/** Hapus chat beserta pesannya. Mengembalikan pesan error atau null. */
export async function removeChat(chatId: string): Promise<string | null> {
  const res = await fetch(`/api/chats/${encodeURIComponent(chatId)}`, { method: "DELETE" });
  if (res.ok) return null;
  return ((await res.json().catch(() => ({}))) as { error?: string }).error ?? "Gagal menghapus chat";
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
/** Sidebar desktop dilipat ("1") atau dibuka. Dibaca juga oleh skrip di app/layout.tsx. */
export const SIDEBAR_COLLAPSED_KEY = "sidebar-collapsed";
/** Halaman muka server (daftar semua layanan). */
const FRONTPAGE_URL = "https://server.adua.my.id";
const MOBILE_QUERY = "(max-width: 760px)";

/** Desktop: lipat/buka sidebar (disimpan). Layar kecil: buka/tutup laci. */
function toggleSidebar() {
  const root = document.documentElement;
  if (window.matchMedia(MOBILE_QUERY).matches) {
    root.classList.toggle("sb-open");
    return;
  }
  const collapsed = root.classList.toggle("sb-collapsed");
  try {
    localStorage.setItem(SIDEBAR_COLLAPSED_KEY, collapsed ? "1" : "0");
  } catch {}
}

function closeDrawer() {
  document.documentElement.classList.remove("sb-open");
}
/** Penanda "daftar cerita terbuka" di daftar expanded (bukan ID proyek). */
const STORIES_OPEN = "__stories__";

/** Kunci localStorage cerita Storyboard dan event saat daftarnya berubah. */
export const STORIES_KEY = "story:stories-v1";
export const STORIES_EVENT = "story:changed";
type StoryListItem = { id: string; title: string };

/**
 * Daftar cerita Storyboard. Awalnya gabungan salinan di browser dan daftar di
 * server (cerita dari perangkat lain). Setelah itu mengikuti salinan di browser,
 * yang diperbarui halaman Storyboard setiap kali cerita disimpan/disinkronkan.
 */
function useStoryList() {
  const [list, setList] = useState<StoryListItem[]>([]);
  useEffect(() => {
    const readLocal = (): StoryListItem[] => {
      try {
        const raw = JSON.parse(localStorage.getItem(STORIES_KEY) ?? "[]") as { id?: unknown; title?: unknown }[];
        return Array.isArray(raw)
          ? raw
              .filter((x) => typeof x?.id === "string")
              .map((x) => ({ id: x.id as string, title: typeof x.title === "string" && x.title ? x.title : "Tanpa judul" }))
          : [];
      } catch {
        return [];
      }
    };
    const read = () => setList(readLocal());
    read();
    let cancelled = false;
    fetch("/api/stories", { cache: "no-store" })
      .then((r) => (r.ok ? (r.json() as Promise<{ stories: StoryListItem[] }>) : null))
      .then((data) => {
        if (cancelled || !data) return;
        const local = readLocal();
        const known = new Set(local.map((x) => x.id));
        const extra = data.stories
          .filter((x) => !known.has(x.id))
          .map((x) => ({ id: x.id, title: x.title || "Tanpa judul" }));
        setList([...local, ...extra]);
      })
      .catch(() => {});
    window.addEventListener(STORIES_EVENT, read);
    window.addEventListener("storage", read);
    return () => {
      cancelled = true;
      window.removeEventListener(STORIES_EVENT, read);
      window.removeEventListener("storage", read);
    };
  }, []);
  return list;
}

export function Sidebar({
  chats,
  projects,
  activeChatId,
  activeProjectId,
  activeStory,
  activeStoryId,
  onMoved,
  onDeleted,
}: {
  chats: ChatListItem[];
  projects: ProjectListItem[];
  activeChatId?: string;
  activeProjectId?: string | null;
  /** Halaman Storyboard sedang dibuka. */
  activeStory?: boolean;
  /** Cerita Storyboard yang sedang dibuka. */
  activeStoryId?: string;
  /** Dipanggil setelah chat dipindahkan lewat menu ⋯ (untuk refresh data). */
  onMoved?: (chatId: string, projectId: string | null) => void;
  /** Dipanggil setelah chat dihapus lewat menu ⋯. */
  onDeleted?: (chatId: string) => void;
}) {
  const router = useRouter();
  const pathname = usePathname();
  // Laci di layar kecil ditutup setiap pindah halaman.
  useEffect(() => closeDrawer(), [pathname]);
  const projectName = new Map(projects.map((p) => [p.id, p.name]));
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const stories = useStoryList();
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

  async function remove(c: ChatListItem) {
    setMenuFor(null);
    if (!window.confirm(`Hapus chat "${c.title || "Tanpa judul"}"? Semua pesannya ikut terhapus dan tidak bisa dikembalikan.`)) return;
    const err = await removeChat(c.id);
    if (err) return window.alert(err);
    onDeleted?.(c.id);
    if (c.id === activeChatId) router.push(c.projectId ? `/project/${c.projectId}` : "/");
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

  const storiesOpen = expanded.includes(STORIES_OPEN);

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
          aria-label="Opsi chat"
          title="Pindahkan atau hapus chat"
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
            <div className="menu-sep" />
            <button type="button" className="danger" onClick={() => void remove(c)}>
              🗑 Hapus chat
            </button>
          </div>
        )}
      </div>
    );
  }

  return (
    <>
    <aside className="sidebar">
      <div className="sb-top">
        <a className="sb-home" href={FRONTPAGE_URL} title="Kembali ke CloudHub (server.adua.my.id)" aria-label="Kembali ke CloudHub">
          <span className="hub-icon" aria-hidden="true">
            <Server size={16} />
          </span>
          <span className="sb-label sb-brand">
            <span className="sb-brand-title">CloudHub</span>
            <span className="sb-brand-sub">AI Chat · adua.my.id</span>
          </span>
        </a>
        <button type="button" className="sb-toggle" onClick={toggleSidebar} title="Lipat / buka sidebar" aria-label="Lipat atau buka sidebar">
          <PanelLeftClose size={16} className="sb-ico-close" />
          <PanelLeftOpen size={16} className="sb-ico-open" />
        </button>
      </div>
      {/* Rel ikon saat sidebar dilipat. */}
      <div className="sb-rail">
        <a href="/" title="Chat baru" aria-label="Chat baru">
          <Plus size={16} />
        </a>
        <Link href="/story" title="Storyboard" aria-label="Storyboard" className={activeStory ? "active" : undefined}>
          <BookOpen size={16} />
        </Link>
      </div>
      <div className="sb-full">
      <a href="/">+ Chat baru</a>
      <div className="project-row">
        <button
          type="button"
          className="caret"
          aria-label={storiesOpen ? "Tutup daftar cerita" : "Buka daftar cerita"}
          aria-expanded={storiesOpen}
          onClick={() => setOpen(STORIES_OPEN, !storiesOpen)}
        >
          {storiesOpen ? "▾" : "▸"}
        </button>
        <Link
          href="/story"
          className={activeStory && !activeStoryId ? "active" : undefined}
          onClick={() => setOpen(STORIES_OPEN, true)}
        >
          📖 Storyboard <span className="count">{stories.length}</span>
        </Link>
      </div>
      {storiesOpen &&
        (stories.length > 0 ? (
          stories.map((st) => (
            <div key={st.id} className="chat-item nested">
              <Link href={`/story?s=${encodeURIComponent(st.id)}`} className={st.id === activeStoryId ? "active" : undefined}>
                {st.title}
              </Link>
            </div>
          ))
        ) : (
          <div className="side-empty nested">Belum ada cerita.</div>
        ))}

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
      </div>
      {/* Layanan Aktif, Penyimpanan, Uptime: sama dengan sidebar server.adua.my.id. */}
      <div className="sb-hub">
        <HubPanels current="ai-chat" />
      </div>
      <div className="sb-hubrail">
        <HubRail current="ai-chat" onExpand={toggleSidebar} />
      </div>
    </aside>
    <div className="sb-backdrop" onClick={closeDrawer} aria-hidden="true" />
    </>
  );
}
