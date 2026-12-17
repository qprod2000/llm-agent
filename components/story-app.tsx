"use client";

// Halaman Storyboard: cerita interaktif, penulis storyboard, brainstorming,
// dan editor kritis. Dipindahkan dari aplikasi Storyboard AI; tampilan
// disesuaikan dengan tema AI Chat. Cerita disimpan di browser dan disinkronkan
// ke server (lib/story-sync.ts) supaya bisa dibuka dari perangkat lain.
// Riwayat chat brainstorming tetap hanya di browser.

import { type FormEvent, useEffect, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkBreaks from "remark-breaks";
import remarkGfm from "remark-gfm";
import { useSearchParams } from "next/navigation";
import { STORIES_EVENT, STORIES_KEY, Sidebar, useSidebarData } from "@/components/sidebar";
import { fetchStory, fetchStoryList, isDirty, pushStory, removeStory, type SyncMeta } from "@/lib/story-sync";
import {
  END_ACTION,
  buildWindow,
  extractChoices,
  lastIndexOfRole,
  latestNotes,
  makeTitle,
  parseStoryReply,
  startMessage,
  storyToMarkdown,
  stripMarkers,
  type StorySetup,
} from "@/lib/story";
import { STORY_MODES, STORY_PRESET_ID, type StoryModeId } from "@/lib/story-options";

type ChatMode = "agent" | "uncensored";
const MODEL_MODE_LABEL: Record<ChatMode, string> = {
  agent: "Model standar",
  uncensored: "Model tanpa sensor",
};

type Message = { role: "user" | "assistant"; content: string; model?: string };

type Turn = {
  role: "user" | "assistant";
  content: string;
  label?: string;
  end?: boolean;
  choices?: string[];
  notes?: string;
  model?: string;
  ended?: boolean;
  original?: string;
};

type Storyboard = { id: string; from: number; to: number; content: string; model: string };

type Story = {
  id: string;
  title: string;
  setup: StorySetup;
  turns: Turn[];
  storyboards: Storyboard[];
  createdAt: number;
  updatedAt?: number;
} & SyncMeta;

type SyncState = { status: "idle" | "syncing" | "saved" | "error"; message?: string };

type Live = { kind: "story" | "polish" | "storyboard"; text: string; model: string; index?: number };

type Settings = { mode: ChatMode; temperature: number };

type StreamArgs = {
  body: Record<string, unknown>;
  settings: Settings;
  signal?: AbortSignal;
  onDelta?: (textSoFar: string, model: string) => void;
};

type StreamError = Error & { partial?: string; model?: string };

// Kunci localStorage diberi awalan "story:" supaya tidak bentrok dengan AI Chat.
const KEY = {
  chat: "story:chat-history",
  stories: STORIES_KEY,
  active: "story:active",
  storyMode: "story:mode",
  modelMode: "story:model-mode",
  temperature: "story:temperature",
};
// Salinan di browser (cache); server menyimpan hingga 100 cerita.
const MAX_STORIES = 100;

const now = () => Date.now();
const newId = () => Math.random().toString(36).slice(2, 10) + now().toString(36);

function saveFile(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: "text/markdown" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

function load<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw === null ? fallback : (JSON.parse(raw) as T);
  } catch {
    return fallback;
  }
}

function store(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {}
}

// Kirim permintaan ke /api/story dan baca streaming-nya.
// Jika terputus di tengah jalan, error membawa teks yang sudah diterima (err.partial).
async function streamStory({ body, settings, signal, onDelta }: StreamArgs) {
  const res = await fetch("/api/story", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...body, mode: settings.mode, temperature: body.temperature ?? settings.temperature }),
    signal,
  });
  if (!res.ok || !res.body) {
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(data.error || `Error ${res.status}`);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let full = "";
  let model = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed.startsWith("data:")) continue;
        let data: { error?: { message?: string }; model?: string; choices?: { delta?: { content?: string } }[] };
        try {
          data = JSON.parse(trimmed.slice(5).trim());
        } catch {
          continue;
        }
        if (typeof data !== "object" || data === null) continue;
        if (data.error) throw new Error(data.error.message || "Error dari model");
        if (data.model) model = data.model;
        const delta = data.choices?.[0]?.delta?.content;
        if (delta) {
          full += delta;
          onDelta?.(full, model);
        }
      }
    }
  } catch (e) {
    const err = e as StreamError;
    err.partial = full;
    err.model = model;
    throw err;
  }
  return { text: full, model };
}


// Model kadang memisahkan bagian storyboard hanya dengan satu baris baru.
// Label tebal ("**Dialog:**") dan judul adegan diberi baris kosong di depannya
// supaya keluar dari daftar sebelumnya, lalu baris baru tunggal ditampilkan apa adanya.
// Model sering menulis <br> di sel tabel; ubah jadi baris baru sungguhan (HTML lain tetap tidak dirender).
type MdNode = { type: string; value?: string; children?: MdNode[] };
function remarkHtmlBreaks() {
  const walk = (node: MdNode) => {
    if (!node.children) return;
    node.children = node.children.map((c) =>
      c.type === "html" && /^<br\s*\/?>$/i.test(c.value?.trim() ?? "") ? { type: "break" } : c,
    );
    node.children.forEach(walk);
  };
  return (tree: MdNode) => walk(tree);
}
const SB_PLUGINS = [remarkGfm, remarkBreaks, remarkHtmlBreaks];
function formatStoryboard(md: string) {
  return md.replace(/\n(?=[ \t]*(?:\*\*[^*\n]{1,60}?\*\*\s*:|\*\*[^*\n]{1,60}?:\*\*|#{1,6} |\*\*ADEGAN))/gi, "\n\n");
}

/* ------------------------------------------------------------------ */
/* Mode chat biasa (Penulis Storyboard, Brainstorming, Editor Kritis)  */
/* ------------------------------------------------------------------ */

function ChatView({ preset, settings }: { preset: StoryModeId; settings: Settings }) {
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [ready, setReady] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const saved = load<Message[]>(KEY.chat, []);
    if (Array.isArray(saved)) setMessages(saved);
    setReady(true);
  }, []);

  // Simpan riwayat (tidak saat streaming berlangsung)
  useEffect(() => {
    if (ready && !loading) store(KEY.chat, messages);
  }, [messages, ready, loading]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView?.({ behavior: "smooth" });
  }, [messages]);

  const send = async (e: FormEvent) => {
    e.preventDefault();
    const text = input.trim();
    if (!text || loading) return;
    const next: Message[] = [...messages, { role: "user", content: text }];
    setMessages([...next, { role: "assistant", content: "", model: "" }]);
    setInput("");
    setError("");
    setLoading(true);
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      const { text, model } = await streamStory({
        body: { messages: next.map(({ role, content }) => ({ role, content })), preset },
        settings,
        signal: controller.signal,
        onDelta: (full, model) =>
          setMessages((m) => {
            const copy = [...m];
            copy[copy.length - 1] = { role: "assistant", content: full, model };
            return copy;
          }),
      });
      // Nama model dikirim server setelah teks terakhir.
      setMessages((m) => {
        const copy = [...m];
        copy[copy.length - 1] = { role: "assistant", content: text, model };
        return copy;
      });
    } catch (err) {
      const e2 = err as StreamError;
      if (e2.name !== "AbortError") setError(e2.message || "Gagal terhubung ke server.");
    } finally {
      // Buang balasan kosong agar tidak ikut terkirim di percakapan berikutnya
      setMessages((m) =>
        m.length && m[m.length - 1].role === "assistant" && !m[m.length - 1].content ? m.slice(0, -1) : m,
      );
      setLoading(false);
      abortRef.current = null;
    }
  };

  const newChat = () => {
    abortRef.current?.abort();
    setMessages([]);
    setError("");
  };

  const download = () => {
    const md = messages.map((m) => `## ${m.role === "user" ? "Anda" : "AI"}\n\n${m.content}`).join("\n\n---\n\n");
    saveFile("storyboard.md", md);
  };

  return (
    <>
      <div className="story-row">
        <button type="button" onClick={newChat}>
          Chat baru
        </button>
        <button type="button" onClick={download} disabled={!messages.length}>
          Unduh .md
        </button>
      </div>

      <div className="story-chat">
        {messages.length === 0 && <p className="hint">Mulai dengan menulis ide cerita atau adegan Anda…</p>}
        {messages.map((m, i) => (
          <div key={i} className={`story-msg ${m.role}`}>
            <div className="bubble">
              {m.role === "assistant" && m.content ? (
                <div className="md">
                  <ReactMarkdown remarkPlugins={[remarkGfm]}>{m.content}</ReactMarkdown>
                </div>
              ) : (
                m.content || "…"
              )}
            </div>
            {m.role === "assistant" && m.model && <div className="meta">Dijawab oleh {m.model}</div>}
          </div>
        ))}
        {error && <p className="story-error">Error: {error}</p>}
        <div ref={bottomRef} />
      </div>

      <form onSubmit={send} className="story-form">
        <textarea
          rows={4}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) void send(e);
          }}
          placeholder="Tulis pesan… (Ctrl+Enter untuk kirim)"
          maxLength={4000}
        />
        {loading ? (
          <button type="button" onClick={() => abortRef.current?.abort()}>
            Berhenti
          </button>
        ) : (
          <button type="submit" className="primary">
            Kirim
          </button>
        )}
      </form>
    </>
  );
}

/* ------------------------------------------------------------------ */
/* Mode Cerita Interaktif                                              */
/* ------------------------------------------------------------------ */

const GENRES = ["Fantasi", "Misteri", "Fiksi ilmiah", "Petualangan", "Horor ringan", "Romansa", "Drama keluarga", "Komedi"];
const TONES = ["Hangat", "Tegang", "Kelam", "Jenaka", "Puitis", "Santai"];
const LATARS = [
  "desa nelayan di pesisir selatan",
  "kapal besar di tengah laut",
  "kota tua dengan pasar malam",
  "hutan hujan di kaki gunung",
  "stasiun kereta terakhir",
  "kampung di tepi sungai",
];
const EMPTY_SETUP: StorySetup = { genre: "", nada: "", latar: "", premis: "" };

function pick<T>(arr: T[]): T {
  return arr[Math.floor(Math.random() * arr.length)];
}

function StoryView({ settings, onActive }: { settings: Settings; onActive: (id: string) => void }) {
  const [stories, setStories] = useState<Story[]>([]);
  const [activeId, setActiveId] = useState("");
  const [setup, setSetup] = useState<StorySetup>(EMPTY_SETUP);
  const [action, setAction] = useState("");
  const [sbFrom, setSbFrom] = useState("");
  const [sbTo, setSbTo] = useState("");
  const [loading, setLoading] = useState("");
  const [live, setLive] = useState<Live | null>(null);
  const [error, setError] = useState("");
  const [ready, setReady] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const busyRef = useRef(false);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  const [sync, setSync] = useState<SyncState>({ status: "idle" });
  const pushingRef = useRef(new Set<string>());
  const activeIdRef = useRef("");
  useEffect(() => {
    activeIdRef.current = activeId;
  }, [activeId]);

  // Cerita yang dibuka dari sidebar: /story?s=<id>
  const wanted = useSearchParams().get("s") ?? "";

  useEffect(() => {
    const saved = load<Story[]>(KEY.stories, []);
    const local = Array.isArray(saved) ? saved : [];
    const fromUrl = new URLSearchParams(window.location.search).get("s") ?? "";
    setStories(local);
    const id = local.some((s) => s.id === fromUrl) ? fromUrl : load<string>(KEY.active, "");
    const s = local.find((x) => x.id === id);
    if (s) {
      setActiveId(id);
      setSetup(s.setup || EMPTY_SETUP);
    }
    setReady(true);
    void pullFromServer(local, fromUrl);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Tarik perubahan dari server: cerita baru/diubah di perangkat lain diambil,
  // yang dihapus di perangkat lain dibuang. Cerita yang berubah di sini dan
  // belum terunggah (kotor) tidak ditimpa; nanti diunggah oleh efek di bawah.
  async function pullFromServer(local: Story[], fromUrl: string) {
    setSync({ status: "syncing" });
    let list;
    try {
      list = await fetchStoryList();
    } catch (e) {
      setSync({ status: "error", message: e instanceof Error ? e.message : "Gagal memuat cerita dari server" });
      return;
    }
    const server = new Map(list.map((x) => [x.id, x.updatedAt]));
    const toFetch: string[] = [];
    const removed = new Set<string>();
    for (const s of local) {
      const rev = server.get(s.id);
      if (rev) {
        if (!isDirty(s) && s.rev !== rev) toFetch.push(s.id);
      } else if (s.rev && !isDirty(s)) {
        removed.add(s.id);
      }
    }
    for (const id of server.keys()) if (!local.some((s) => s.id === id)) toFetch.push(id);
    const fetched = (await Promise.all(toFetch.map((id) => fetchStory<Story>(id)))).filter((x): x is Story => x !== null);

    setStories((cur) => {
      let next = cur.filter((s) => !removed.has(s.id));
      for (const f of fetched) {
        const i = next.findIndex((s) => s.id === f.id);
        // Jangan timpa cerita yang sempat diubah di sini selama sinkron berjalan.
        if (i >= 0) next[i] = isDirty(next[i]) ? next[i] : f;
        else next = [...next, f];
      }
      return [...next].sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    });
    if (removed.has(activeIdRef.current)) setActiveId("");
    const opened = fetched.find((f) => f.id === fromUrl);
    if (opened && !activeIdRef.current) {
      setActiveId(opened.id);
      setSetup(opened.setup || EMPTY_SETUP);
    }
    setSync({ status: "saved" });
  }

  // Pindah cerita saat link di sidebar diklik.
  useEffect(() => {
    if (!ready || !wanted || wanted === activeId || busyRef.current) return;
    const s = stories.find((x) => x.id === wanted);
    if (!s) return;
    setActiveId(wanted);
    setSetup(s.setup || EMPTY_SETUP);
    setAction("");
    setSbFrom("");
    setSbTo("");
    setError("");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wanted, ready]);

  // Alamat halaman mengikuti cerita yang dibuka, dan sidebar diberi tahu.
  useEffect(() => {
    if (!ready) return;
    onActive(activeId);
    const url = activeId ? `/story?s=${encodeURIComponent(activeId)}` : "/story";
    if (window.location.pathname + window.location.search !== url) window.history.replaceState(null, "", url);
  }, [activeId, ready, onActive]);

  // Simpan (tidak saat streaming berlangsung), lalu perbarui daftar di sidebar.
  useEffect(() => {
    if (!ready || loading) return;
    store(KEY.stories, stories.slice(0, MAX_STORIES));
    store(KEY.active, activeId);
    window.dispatchEvent(new Event(STORIES_EVENT));
  }, [stories, activeId, ready, loading]);

  // Unggah cerita yang berubah ke server (sedikit ditunda supaya perubahan
  // beruntun cukup dikirim sekali).
  useEffect(() => {
    if (!ready || loading) return;
    const dirty = stories.filter((s) => isDirty(s) && !pushingRef.current.has(s.id));
    if (dirty.length === 0) return;
    const t = setTimeout(() => {
      setSync({ status: "syncing" });
      void Promise.all(
        dirty.map(async (s) => {
          pushingRef.current.add(s.id);
          try {
            const meta = await pushStory(s);
            // Penanda dipasang ke cerita yang ada sekarang; jika isinya sudah
            // berubah lagi, hash tidak cocok dan cerita diunggah ulang.
            setStories((cur) => cur.map((x) => (x.id === s.id ? { ...x, ...meta } : x)));
            return null;
          } catch (e) {
            return e instanceof Error ? e.message : "Gagal menyimpan ke server";
          } finally {
            pushingRef.current.delete(s.id);
          }
        }),
      ).then((errors) => {
        const err = errors.find(Boolean);
        setSync(err ? { status: "error", message: err } : { status: "saved" });
      });
    }, 1200);
    return () => clearTimeout(t);
  }, [stories, ready, loading]);

  const active = stories.find((s) => s.id === activeId) || null;
  const turns: Turn[] = active?.turns || [];
  const parts = turns.filter((t) => t.role === "assistant");
  const lastAssistantIdx = lastIndexOfRole(turns, "assistant");
  const lastTurn = turns[turns.length - 1];
  const lastPart = lastAssistantIdx >= 0 ? turns[lastAssistantIdx] : null;
  const hasStarted = turns.length > 0;

  useEffect(() => {
    bottomRef.current?.scrollIntoView?.({ behavior: "smooth" });
  }, [turns.length, live?.text?.length]);

  const updateStory = (id: string, fn: (s: Story) => Story) =>
    setStories((list) => list.map((s) => (s.id === id ? fn(s) : s)));

  // Pembungkus: satu pekerjaan pada satu waktu, dengan tombol Berhenti.
  const withLoading = async (kind: string, fn: (signal: AbortSignal) => Promise<void>) => {
    if (busyRef.current) return;
    busyRef.current = true;
    const controller = new AbortController();
    abortRef.current = controller;
    setLoading(kind);
    setError("");
    setLive(null);
    try {
      await fn(controller.signal);
    } catch (err) {
      const e = err as StreamError;
      if (e?.name !== "AbortError") setError(e?.message || "Gagal terhubung ke server.");
    } finally {
      setLoading("");
      setLive(null);
      abortRef.current = null;
      busyRef.current = false;
    }
  };

  // Jalankan satu giliran cerita: tambah giliran pengguna, minta bagian berikutnya.
  const runTurn = (story: Story, baseTurns: Turn[], userTurn: Turn) =>
    withLoading("story", async (signal) => {
      const nextTurns = [...baseTurns, userTurn];
      updateStory(story.id, (s) => ({ ...s, turns: nextTurns, updatedAt: Date.now() }));

      const finish = (text: string, used: string) => {
        const parsed = parseStoryReply(text);
        const content = parsed.story || text.trim();
        if (!content) return false;
        const part: Turn = {
          role: "assistant",
          content,
          choices: userTurn.end ? [] : parsed.choices,
          notes: parsed.notes,
          model: used,
          ended: !!userTurn.end,
        };
        updateStory(story.id, (s) => ({ ...s, turns: [...nextTurns, part], updatedAt: Date.now() }));
        return true;
      };
      const rollback = () => updateStory(story.id, (s) => ({ ...s, turns: baseTurns }));

      try {
        const { text, model } = await streamStory({
          settings,
          signal,
          body: { messages: buildWindow(nextTurns), preset: STORY_PRESET_ID, notes: latestNotes(baseTurns) },
          onDelta: (t, m) => setLive({ kind: "story", text: t, model: m }),
        });
        if (!finish(text, model)) {
          rollback();
          throw new Error("Model tidak menghasilkan cerita. Coba lagi.");
        }
      } catch (err) {
        const e = err as StreamError;
        // Teks yang sudah diterima sebelum terputus tetap disimpan.
        if (!(e.partial && finish(e.partial, e.model ?? ""))) rollback();
        throw err;
      }
    });

  const begin = () => {
    if (busyRef.current) return;
    const reuse = active && active.turns.length === 0;
    const story: Story = {
      ...(reuse ? active : { id: newId(), storyboards: [], createdAt: now() }),
      setup: { ...setup },
      title: makeTitle(setup),
      turns: [],
    };
    setStories((list) => (reuse ? list.map((s) => (s.id === story.id ? story : s)) : [story, ...list]));
    setActiveId(story.id);
    void runTurn(story, [], { role: "user", content: startMessage(setup), label: "Awal cerita" });
  };

  const choose = (text: string) => {
    const t = text.trim().slice(0, 500);
    if (!t || !active) return;
    setAction("");
    void runTurn(active, turns, { role: "user", content: `Aksi pilihanku: ${t}`, label: t });
  };

  const endStory = () => {
    if (!active) return;
    void runTurn(active, turns, { role: "user", content: `Aksi pilihanku: ${END_ACTION}`, label: "Akhiri cerita", end: true });
  };

  const regenerate = () => {
    const i = lastIndexOfRole(turns, "user");
    if (i < 0 || !active) return;
    void runTurn(active, turns.slice(0, i), turns[i]);
  };

  const undo = () => {
    const i = lastIndexOfRole(turns, "user");
    if (i < 0 || !active || busyRef.current) return;
    updateStory(active.id, (s) => ({ ...s, turns: s.turns.slice(0, i) }));
    if (i === 0) setSetup(active.setup || EMPTY_SETUP);
  };

  const moreChoices = () => {
    if (!active || !lastPart) return;
    const id = active.id;
    const idx = lastAssistantIdx;
    void withLoading("choices", async (signal) => {
      const { text } = await streamStory({
        settings,
        signal,
        body: { messages: [{ role: "user", content: lastPart.content }], preset: "pilihan", notes: latestNotes(turns) },
      });
      const choices = extractChoices(text);
      if (!choices.length) throw new Error("Model tidak memberi pilihan. Coba lagi.");
      updateStory(id, (s) => ({ ...s, turns: s.turns.map((t, i) => (i === idx ? { ...t, choices } : t)) }));
    });
  };

  const polish = () => {
    if (!active || !lastPart) return;
    const id = active.id;
    const idx = lastAssistantIdx;
    const original = lastPart.content;
    void withLoading("polish", async (signal) => {
      const { text } = await streamStory({
        settings,
        signal,
        body: {
          messages: [{ role: "user", content: original }],
          preset: "rapikan",
          temperature: Math.min(settings.temperature, 0.4),
        },
        onDelta: (t, m) => setLive({ kind: "polish", index: idx, text: stripMarkers(t), model: m }),
      });
      const out = stripMarkers(text);
      if (out.length < original.length * 0.6 || out.length > original.length * 1.5) {
        throw new Error("Hasil rapikan tidak wajar, jadi tidak diterapkan.");
      }
      updateStory(id, (s) => ({
        ...s,
        turns: s.turns.map((t, i) => (i === idx ? { ...t, content: out, original: t.original ?? original } : t)),
      }));
    });
  };

  const restoreOriginal = () => {
    if (!active || !lastPart?.original) return;
    const idx = lastAssistantIdx;
    updateStory(active.id, (s) => ({
      ...s,
      turns: s.turns.map((t, i) => {
        if (i !== idx || t.original === undefined) return t;
        const { original, ...rest } = t;
        return { ...rest, content: original };
      }),
    }));
  };

  // Rentang bagian untuk storyboard (bawaan: tiga bagian terakhir)
  const defFrom = String(Math.max(1, parts.length - 2));
  const defTo = String(parts.length);

  const makeStoryboard = () => {
    if (!active) return;
    const id = active.id;
    void withLoading("storyboard", async (signal) => {
      const a = parseInt(sbFrom || defFrom, 10);
      const b = parseInt(sbTo || defTo, 10);
      if (!(a >= 1 && b >= a && b <= parts.length)) throw new Error("Rentang bagian tidak valid.");
      const text = parts
        .slice(a - 1, b)
        .map((t, i) => `Bagian ${a + i}:\n${t.content}`)
        .join("\n\n");
      if (text.length > 18000) throw new Error("Bagian yang dipilih terlalu panjang. Pilih rentang yang lebih kecil.");
      const { text: out, model } = await streamStory({
        settings,
        signal,
        body: {
          messages: [{ role: "user", content: `Ubah cerita berikut menjadi storyboard per adegan, urut sesuai kejadian.\n\n${text}` }],
          preset: "storyboard",
          temperature: Math.min(settings.temperature, 0.7),
        },
        onDelta: (t, m) => setLive({ kind: "storyboard", text: t, model: m }),
      });
      if (!out.trim()) throw new Error("Model tidak menghasilkan storyboard. Coba lagi.");
      updateStory(id, (s) => ({
        ...s,
        storyboards: [...(s.storyboards || []), { id: newId(), from: a, to: b, content: out.trim(), model }],
      }));
    });
  };

  const deleteStory = () => {
    if (!active || busyRef.current) return;
    if (!window.confirm(`Hapus cerita "${active.title}"? Ini tidak bisa dibatalkan.`)) return;
    const id = active.id;
    setStories((list) => list.filter((s) => s.id !== id));
    setActiveId("");
    void removeStory(id).then((ok) => {
      if (!ok) setSync({ status: "error", message: "Cerita terhapus di sini, tapi gagal dihapus di server." });
    });
  };

  // Kembali ke formulir awal tanpa menghapus cerita yang sudah ada.
  const newStory = () => {
    if (busyRef.current) return;
    setActiveId("");
    setSetup(EMPTY_SETUP);
    setAction("");
    setSbFrom("");
    setSbTo("");
    setError("");
  };

  const jumpToEnd = () => bottomRef.current?.scrollIntoView?.({ behavior: "smooth" });

  // Cerita yang sudah tamat tetap bisa dilanjutkan.
  const continueStory = () => {
    const t = action.trim() || "Lanjutkan cerita ini dari bagian terakhir; ceritanya belum selesai.";
    choose(t);
  };

  const randomize = () => setSetup((s) => ({ ...s, genre: pick(GENRES), nada: pick(TONES), latar: pick(LATARS) }));

  const busy = !!loading;
  const storyLive = live?.kind === "story" ? parseStoryReply(live.text, { streaming: true }).story : "";

  return (
    <>
      <div className="story-row story-toolbar">
        <span className="story-current grow" title={active?.title}>
          {active ? active.title : "Cerita baru"}
        </span>
        <span
          className={`story-sync${sync.status === "error" ? " error" : ""}`}
          title={sync.message ?? "Cerita disimpan di server dan bisa dibuka dari perangkat lain"}
        >
          {sync.status === "syncing" ? "Menyinkronkan…" : sync.status === "error" ? "⚠ Belum tersimpan di server" : sync.status === "saved" ? "☁ Tersimpan" : ""}
        </span>
        <button type="button" onClick={newStory} disabled={busy || !active}>
          Cerita baru
        </button>
        {hasStarted && (
          <button type="button" onClick={jumpToEnd}>
            Lanjutkan ↓
          </button>
        )}
        {active && hasStarted && (
          <button
            type="button"
            onClick={() =>
              saveFile(`${active.title.replace(/[^\w-]+/g, "-").slice(0, 40) || "cerita"}.md`, storyToMarkdown(active))
            }
          >
            Unduh .md
          </button>
        )}
        {active && (
          <button type="button" onClick={deleteStory} disabled={busy}>
            Hapus
          </button>
        )}
      </div>

      {!hasStarted && (
        <div className="story-setup">
          <p className="hint">
            Isi seperlunya, atau kosongkan semuanya dan biarkan AI memilih. Tokoh akan muncul dari ceritanya, dan kamu
            mengarahkan alur lewat pilihan aksi.
          </p>
          <div className="story-grid">
            <input
              list="genre-list"
              value={setup.genre}
              onChange={(e) => setSetup({ ...setup, genre: e.target.value })}
              placeholder="Genre"
              maxLength={80}
            />
            <input
              list="nada-list"
              value={setup.nada}
              onChange={(e) => setSetup({ ...setup, nada: e.target.value })}
              placeholder="Nada"
              maxLength={80}
            />
            <datalist id="genre-list">
              {GENRES.map((g) => (
                <option key={g} value={g} />
              ))}
            </datalist>
            <datalist id="nada-list">
              {TONES.map((g) => (
                <option key={g} value={g} />
              ))}
            </datalist>
          </div>
          <input
            value={setup.latar}
            onChange={(e) => setSetup({ ...setup, latar: e.target.value })}
            placeholder="Latar (tempat dan zaman)"
            maxLength={200}
          />
          <textarea
            rows={3}
            value={setup.premis}
            onChange={(e) => setSetup({ ...setup, premis: e.target.value })}
            placeholder="Premis singkat (opsional)"
            maxLength={1000}
          />
          <div className="story-row">
            <button type="button" onClick={randomize}>
              Acak
            </button>
            <button type="button" className="primary grow" onClick={begin} disabled={busy}>
              Mulai cerita
            </button>
          </div>
        </div>
      )}

      {hasStarted && (
        <div className="story-body">
          {turns.map((t, i) => {
            if (t.role === "user") {
              if (i === 0) return null;
              return (
                <p key={i} className="story-choice-made">
                  Pilihanmu: {t.label || t.content}
                </p>
              );
            }
            const polishing = live?.kind === "polish" && live.index === i;
            return (
              <div key={i}>
                <div className="story-text">{polishing ? live.text || "…" : t.content}</div>
                <div className="meta">
                  {t.model ? `Dijawab oleh ${t.model}` : "Bagian cerita"}
                  {t.original && i === lastAssistantIdx && !busy && (
                    <button type="button" className="link" onClick={restoreOriginal}>
                      Kembalikan teks asli
                    </button>
                  )}
                </div>
              </div>
            );
          })}

          {live?.kind === "story" && <div className="story-text">{storyLive || "…"}</div>}
          {live?.kind === "storyboard" && (
            <section className="story-box">
              <p className="hint">Menyusun storyboard…</p>
              <div className="story-pre md">
                <ReactMarkdown remarkPlugins={SB_PLUGINS}>{formatStoryboard(live.text)}</ReactMarkdown>
              </div>
            </section>
          )}

          {(active?.storyboards || []).map((b) => (
            <details key={b.id} open className="story-box">
              <summary>
                Storyboard bagian {b.from} sampai {b.to}
              </summary>
              <div className="story-pre md">
                <ReactMarkdown remarkPlugins={SB_PLUGINS}>{formatStoryboard(b.content)}</ReactMarkdown>
              </div>
              <div className="meta">
                <span>Dijawab oleh {b.model || "-"}</span>
                <button
                  type="button"
                  className="link"
                  onClick={() =>
                    saveFile(
                      `storyboard-bagian-${b.from}-${b.to}.md`,
                      `# Storyboard bagian ${b.from}-${b.to}\n\n${b.content}\n`,
                    )
                  }
                >
                  Unduh .md
                </button>
                <button
                  type="button"
                  className="link"
                  onClick={() =>
                    active &&
                    updateStory(active.id, (s) => ({ ...s, storyboards: s.storyboards.filter((x) => x.id !== b.id) }))
                  }
                >
                  Hapus
                </button>
              </div>
            </details>
          ))}
          {loading === "story" && !live && <p className="hint">Menyusun cerita…</p>}
          {loading === "choices" && <p className="hint">Menyusun pilihan…</p>}

          {!busy && lastTurn?.role === "assistant" && lastPart && (
            <div className="story-choices">
              {lastPart.ended ? (
                <>
                  <p className="hint">
                    Cerita tamat. Kamu bisa menjadikannya storyboard, mengunduhnya, memulai cerita baru, atau
                    melanjutkannya.
                  </p>
                  <form
                    className="story-row"
                    onSubmit={(e) => {
                      e.preventDefault();
                      continueStory();
                    }}
                  >
                    <input
                      className="grow"
                      value={action}
                      onChange={(e) => setAction(e.target.value)}
                      placeholder="Arah kelanjutan (opsional)…"
                      maxLength={500}
                    />
                    <button type="submit" className="primary">
                      Lanjutkan cerita
                    </button>
                  </form>
                </>
              ) : (
                <>
                  {lastPart.choices && lastPart.choices.length > 0 ? (
                    lastPart.choices.map((c, i) => (
                      <button key={i} type="button" className="choice" onClick={() => choose(c)}>
                        {c}
                      </button>
                    ))
                  ) : (
                    <p className="hint">Belum ada pilihan aksi. Tekan Pilihan lain, atau tulis aksimu sendiri.</p>
                  )}
                  <form
                    className="story-row"
                    onSubmit={(e) => {
                      e.preventDefault();
                      choose(action);
                    }}
                  >
                    <input
                      className="grow"
                      value={action}
                      onChange={(e) => setAction(e.target.value)}
                      placeholder="Atau tulis aksimu sendiri…"
                      maxLength={500}
                    />
                    <button type="submit" className="primary">
                      Kirim
                    </button>
                  </form>
                </>
              )}
            </div>
          )}

          {!busy && lastTurn?.role === "user" && (
            <div className="story-choices">
              <p className="hint">Bagian berikutnya belum terbentuk (mungkin terputus). Coba lagi atau kembali satu langkah.</p>
              <div className="story-row small">
                <button type="button" className="primary" onClick={regenerate}>
                  Coba lagi
                </button>
                <button type="button" onClick={undo}>
                  Kembali satu langkah
                </button>
              </div>
            </div>
          )}

          {busy && (
            <button type="button" className="wide" onClick={() => abortRef.current?.abort()}>
              Berhenti
            </button>
          )}

          {lastTurn?.role === "assistant" && lastPart && (
            <div className="story-row small">
              <button type="button" onClick={regenerate} disabled={busy}>
                Ulangi bagian ini
              </button>
              {!lastPart.ended && (
                <button type="button" onClick={moreChoices} disabled={busy}>
                  Pilihan lain
                </button>
              )}
              <button type="button" onClick={polish} disabled={busy}>
                Rapikan bahasa
              </button>
              <button type="button" onClick={undo} disabled={busy}>
                Kembali satu langkah
              </button>
              {!lastPart.ended && (
                <button type="button" onClick={endStory} disabled={busy}>
                  Akhiri cerita
                </button>
              )}
            </div>
          )}


          {lastTurn?.role === "assistant" && (
            <section className="story-box">
              <h3>Jadikan storyboard</h3>
              <p className="hint">
                Pilih bagian cerita yang diubah (ada {parts.length} bagian). Sebaiknya 2 sampai 4 bagian sekali jalan
                agar hasilnya tidak terpotong.
              </p>
              <div className="story-row small">
                dari bagian
                <input
                  type="number"
                  min="1"
                  max={parts.length}
                  value={sbFrom}
                  onChange={(e) => setSbFrom(e.target.value)}
                  placeholder={defFrom}
                  className="num"
                />
                sampai
                <input
                  type="number"
                  min="1"
                  max={parts.length}
                  value={sbTo}
                  onChange={(e) => setSbTo(e.target.value)}
                  placeholder={defTo}
                  className="num"
                />
                <button type="button" className="primary" onClick={makeStoryboard} disabled={busy}>
                  Buat storyboard
                </button>
              </div>
            </section>
          )}
        </div>
      )}

      {error && <p className="story-error">Error: {error}</p>}
      <div ref={bottomRef} />
    </>
  );
}

/* ------------------------------------------------------------------ */
/* Halaman                                                             */
/* ------------------------------------------------------------------ */

export function StoryApp({ modes }: { modes: ChatMode[] }) {
  const side = useSidebarData();
  const [activeStoryId, setActiveStoryId] = useState("");
  const openedStory = useSearchParams().get("s");
  const [storyMode, setStoryMode] = useState<StoryModeId>(STORY_PRESET_ID);
  const [modelMode, setModelMode] = useState<ChatMode>(modes[0] ?? "agent");
  const [temperature, setTemperature] = useState(0.7);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const p = load<string>(KEY.storyMode, STORY_PRESET_ID);
    if (STORY_MODES.some((x) => x.id === p)) setStoryMode(p as StoryModeId);
    if (new URLSearchParams(window.location.search).get("s")) setStoryMode(STORY_PRESET_ID);
    const m = load<string>(KEY.modelMode, "");
    if (modes.includes(m as ChatMode)) setModelMode(m as ChatMode);
    const t = load<number>(KEY.temperature, 0.7);
    if (typeof t === "number" && t >= 0 && t <= 1.5) setTemperature(t);
    setReady(true);
  }, [modes]);

  useEffect(() => {
    if (!ready) return;
    store(KEY.storyMode, storyMode);
    store(KEY.modelMode, modelMode);
    store(KEY.temperature, temperature);
  }, [storyMode, modelMode, temperature, ready]);

  // Cerita dipilih dari sidebar saat mode lain terbuka: pindah ke Cerita Interaktif.
  useEffect(() => {
    if (openedStory) setStoryMode(STORY_PRESET_ID);
  }, [openedStory]);

  const settings: Settings = { mode: modelMode, temperature };

  return (
    <div className="app">
      <Sidebar
        chats={side.chats}
        projects={side.projects}
        activeStory
        activeStoryId={storyMode === STORY_PRESET_ID ? activeStoryId : undefined}
        onMoved={() => void side.refresh()}
        onDeleted={() => void side.refresh()}
      />
      <main className="main project">
        <div className="project-body story">
          <h2 className="story-title">Storyboard &amp; Penulis</h2>
          <div className="story-settings">
            <select value={storyMode} onChange={(e) => setStoryMode(e.target.value as StoryModeId)} aria-label="Mode">
              {STORY_MODES.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </select>
            <select value={modelMode} onChange={(e) => setModelMode(e.target.value as ChatMode)} aria-label="Model">
              {modes.map((m) => (
                <option key={m} value={m}>
                  {MODEL_MODE_LABEL[m]}
                </option>
              ))}
            </select>
            <label className="story-temp">
              Temperature {temperature.toFixed(1)}
              <input
                type="range"
                min="0"
                max="1.5"
                step="0.1"
                value={temperature}
                onChange={(e) => setTemperature(Number(e.target.value))}
              />
            </label>
          </div>

          {ready &&
            (storyMode === STORY_PRESET_ID ? (
              <StoryView settings={settings} onActive={setActiveStoryId} />
            ) : (
              <ChatView preset={storyMode} settings={settings} />
            ))}
        </div>
      </main>
    </div>
  );
}
