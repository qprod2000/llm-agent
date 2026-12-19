"use client";

import { useChat } from "@ai-sdk/react";
import { WorkflowChatTransport } from "@ai-sdk/workflow/client";
import Link from "next/link";
import { moveChat, Sidebar, useSidebarData } from "@/components/sidebar";
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import type { AppUIMessage } from "@/lib/chats";
import { attachmentText, MAX_ATTACH_CHARS } from "@/lib/attachments";
import { DisplayControls } from "@/components/display-controls";
import { chatToMarkdown, MessageView } from "@/components/message-view";
import { pickSuggestions, SUGGESTIONS, type Suggestion } from "@/lib/suggestions";
import { fileToText, transcribeRecording } from "@/lib/attach-client";
import { ACCEPT } from "@/lib/file-extract";
import { MAX_INSTRUCTIONS_CHARS, STYLE_HINT, STYLE_LABEL, STYLES, type Style } from "@/lib/styles";
import type { ProgressEvent } from "@/lib/progress";

// Sama dengan CHAT_MODES di lib/modes.ts (modul itu server-only).
type ChatMode = "agent" | "uncensored" | "best" | "best_uncensored";
const MODE_LABEL: Record<ChatMode, string> = {
  agent: "Agent (pakai tool)",
  uncensored: "Uncensored (tanpa tool)",
  best: "Jawaban terbaik (beberapa model)",
  best_uncensored: "Jawaban terbaik uncensored",
};

function errorFromResponse(message: string): string {
  // Error dari route (4xx) berbentuk JSON { error }. WorkflowChatTransport
  // membungkusnya menjadi "Failed to fetch chat: <status> <body>".
  const start = message.indexOf("{");
  if (start >= 0) {
    try {
      const parsed = JSON.parse(message.slice(start)) as { error?: string };
      if (parsed.error) return parsed.error;
    } catch {}
  }
  return message || "Terjadi kesalahan.";
}

type Step = { id: string; text: string; status: "run" | "ok" | "fail" };

/**
 * Progres run yang sedang berjalan (mode jawaban terbaik): dibaca dari
 * /api/chat/[id]/progress selama jawaban disiapkan. Mulai ulang setiap kali
 * chat mulai sibuk; tidak diputus saat jawaban selesai agar label akhir
 * (dikirim saat stream progres ditutup) tetap terbaca.
 */
function useProgress(chatId: string, busy: boolean) {
  const [steps, setSteps] = useState<Step[]>([]);
  const [label, setLabel] = useState<string | null>(null);
  const [runKey, setRunKey] = useState(0);
  const wasBusy = useRef(false);

  useEffect(() => {
    if (busy && !wasBusy.current) setRunKey((k) => k + 1);
    wasBusy.current = busy;
  }, [busy]);

  useEffect(() => {
    if (runKey === 0) return;
    setSteps([]);
    setLabel(null);
    const ctrl = new AbortController();
    const handle = (ev: ProgressEvent) => {
      if (ev.kind === "label") return setLabel(ev.text);
      setSteps((prev) => {
        const i = prev.findIndex((s) => s.id === ev.id);
        const step = { id: ev.id, text: ev.text, status: ev.status };
        if (i < 0) return [...prev, step];
        const next = prev.slice();
        next[i] = step;
        return next;
      });
    };
    void (async () => {
      // Run baru belum tentu terdaftar saat request pertama: coba lagi sebentar.
      for (let attempt = 0; attempt < 40 && !ctrl.signal.aborted; attempt++) {
        const res = await fetch(`/api/chat/${encodeURIComponent(chatId)}/progress`, {
          signal: ctrl.signal,
          cache: "no-store",
        });
        if (res.status === 204) {
          await new Promise((r) => setTimeout(r, 750));
          continue;
        }
        if (!res.ok || !res.body) return;
        const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
        let buf = "";
        for (;;) {
          const { value, done } = await reader.read();
          if (done) return;
          buf += value;
          let nl = buf.indexOf("\n");
          while (nl >= 0) {
            const line = buf.slice(0, nl).trim();
            buf = buf.slice(nl + 1);
            if (line) handle(JSON.parse(line) as ProgressEvent);
            nl = buf.indexOf("\n");
          }
        }
      }
    })().catch(() => {});
    return () => ctrl.abort();
  }, [runKey, chatId]);

  return { steps, label, runKey };
}

function StepIcon({ status, active }: { status: Step["status"]; active: boolean }) {
  if (status === "run" && active) return <span className="step-spin" aria-label="berjalan" />;
  if (status === "fail") return <span className="step-icon fail">✕</span>;
  return <span className="step-icon ok">✓</span>;
}

function ProgressPanel({ steps, busy }: { steps: Step[]; busy: boolean }) {
  const main = steps.filter((s) => !s.id.startsWith("cand:"));
  const models = steps.filter((s) => s.id.startsWith("cand:"));
  const current = [...main].reverse().find((s) => s.status === "run");
  const list = (
    <ul className="steps">
      {main.map((s) => (
        <li key={s.id} className={s.status === "run" && busy ? "active" : undefined}>
          <StepIcon status={s.status} active={busy} />
          <span>{s.text}</span>
          {s.id === "cand" && models.length > 0 && (
            <ul className="steps sub">
              {models.map((m) => (
                <li key={m.id}>
                  <StepIcon status={m.status} active={busy} />
                  <span>{m.text}</span>
                </li>
              ))}
            </ul>
          )}
        </li>
      ))}
    </ul>
  );
  if (busy) {
    return (
      <div className="progress">
        <div className="progress-head">
          <span className="step-spin" />
          <span className="shimmer">{current?.text ?? "Menyiapkan jawaban…"}</span>
        </div>
        {main.length > 0 && list}
      </div>
    );
  }
  return (
    <details className="progress done">
      <summary>Langkah pengerjaan ({main.length})</summary>
      {list}
    </details>
  );
}

type Attachment = { id: string; name: string; status: "busy" | "ok" | "error"; note: string; content?: string };

function InstructionsDialog({
  initial,
  onClose,
  onSaved,
}: {
  initial: string;
  onClose: () => void;
  onSaved: (text: string) => void;
}) {
  const [text, setText] = useState(initial);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  async function save() {
    setSaving(true);
    setErr(null);
    const res = await fetch("/api/settings", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ instructions: text }),
    }).catch(() => null);
    setSaving(false);
    if (!res?.ok) {
      const j = (await res?.json().catch(() => null)) as { error?: string } | null;
      setErr(j?.error ?? "Gagal menyimpan");
      return;
    }
    onSaved(text);
  }
  return (
    <div className="modal-back" onClick={onClose}>
      <div className="modal" role="dialog" aria-label="Instruksi pribadi" onClick={(e) => e.stopPropagation()}>
        <h3>Instruksi pribadi</h3>
        <p className="muted">
          Berlaku di semua chat Anda, termasuk chat di proyek. Contoh: siapa Anda, bahasa dan nada yang disukai, format jawaban,
          atau hal yang perlu selalu diingat.
        </p>
        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          rows={10}
          maxLength={MAX_INSTRUCTIONS_CHARS}
          placeholder={"Contoh:\nSaya analis keuangan di Jakarta.\nJawab dalam bahasa Indonesia santai, pakai poin-poin.\nSertakan angka dan sumber bila ada."}
          autoFocus
        />
        <div className="modal-foot">
          <span className="muted">
            {text.length.toLocaleString("id-ID")}/{MAX_INSTRUCTIONS_CHARS.toLocaleString("id-ID")}
          </span>
          {err && <span className="error-inline">{err}</span>}
          <button type="button" onClick={onClose}>
            Batal
          </button>
          <button type="button" className="primary" onClick={() => void save()} disabled={saving}>
            {saving ? "Menyimpan…" : "Simpan"}
          </button>
        </div>
      </div>
    </div>
  );
}

function ShareDialog({ chatId, title, messages, onClose }: { chatId: string; title: string; messages: AppUIMessage[]; onClose: () => void }) {
  const [token, setToken] = useState<string | null>(null);
  const [updatedAt, setUpdatedAt] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [working, setWorking] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const url = token ? `${location.origin}/share/${token}` : "";
  const canNativeShare = typeof navigator !== "undefined" && typeof navigator.share === "function";

  useEffect(() => {
    fetch(`/api/chats/${encodeURIComponent(chatId)}/share`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((j: { token: string | null; updatedAt?: string } | null) => {
        setToken(j?.token ?? null);
        setUpdatedAt(j?.updatedAt ?? null);
      })
      .catch(() => {})
      .finally(() => setLoading(false));
  }, [chatId]);

  async function call(method: "POST" | "DELETE") {
    setWorking(true);
    setErr(null);
    const res = await fetch(`/api/chats/${encodeURIComponent(chatId)}/share`, { method }).catch(() => null);
    setWorking(false);
    if (!res?.ok) {
      const j = (await res?.json().catch(() => null)) as { error?: string } | null;
      setErr(j?.error ?? "Gagal, coba lagi.");
      return;
    }
    if (method === "DELETE") {
      setToken(null);
      setUpdatedAt(null);
      return;
    }
    const j = (await res.json()) as { token: string; updatedAt: string };
    setToken(j.token);
    setUpdatedAt(j.updatedAt);
  }

  async function copy(text: string, what: string) {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const ta = document.createElement("textarea");
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      ta.remove();
    }
    setCopied(what);
    setTimeout(() => setCopied(null), 1500);
  }

  function download() {
    const blob = new Blob([chatToMarkdown(title, messages)], { type: "text/markdown;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${(title || "chat").replace(/[\\/:*?"<>|]+/g, " ").trim().slice(0, 60) || "chat"}.md`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  return (
    <div className="modal-back" onClick={onClose}>
      <div className="modal" role="dialog" aria-label="Bagikan chat" onClick={(e) => e.stopPropagation()}>
        <h3>Bagikan chat</h3>
        {loading ? (
          <p className="muted">Memuat…</p>
        ) : token ? (
          <>
            <p className="muted">
              Siapa pun yang punya tautan ini bisa membaca salinan chat (baca-saja). Pesan setelah{" "}
              {updatedAt ? new Date(updatedAt).toLocaleString("id-ID", { dateStyle: "medium", timeStyle: "short" }) : "dibagikan"} tidak ikut
              sampai Anda menekan Perbarui.
            </p>
            <div className="share-link">
              <input readOnly value={url} onFocus={(e) => e.target.select()} aria-label="Tautan berbagi" />
              <button type="button" className="primary" onClick={() => void copy(url, "link")}>
                {copied === "link" ? "✓ Tersalin" : "Salin tautan"}
              </button>
            </div>
          </>
        ) : (
          <p className="muted">
            Buat tautan baca-saja untuk chat ini. Yang dibagikan adalah salinan pesan saat ini; instruksi pribadi dan file proyek tidak
            ikut.
          </p>
        )}
        {err && <p className="error-inline">{err}</p>}
        <div className="modal-foot">
          <span className="share-extra">
            <button type="button" onClick={() => void copy(chatToMarkdown(title, messages), "md")} title="Salin seluruh chat sebagai Markdown">
              {copied === "md" ? "✓ Tersalin" : "Salin teks"}
            </button>
            <button type="button" onClick={download} title="Unduh seluruh chat sebagai file Markdown (.md)">
              Unduh .md
            </button>
          </span>
          {token && (
            <button type="button" className="danger" onClick={() => void call("DELETE")} disabled={working}>
              Hentikan berbagi
            </button>
          )}
          {token && canNativeShare && (
            <button type="button" onClick={() => void navigator.share({ title: title || "Chat", url }).catch(() => {})}>
              Bagikan…
            </button>
          )}
          {!loading && (
            <button type="button" className={token ? undefined : "primary"} onClick={() => void call("POST")} disabled={working}>
              {working ? "Memproses…" : token ? "Perbarui" : "Buat tautan"}
            </button>
          )}
          <button type="button" onClick={onClose}>
            Tutup
          </button>
        </div>
      </div>
    </div>
  );
}

function Welcome({ onPick }: { onPick: (s: Suggestion) => void }) {
  // Render awal tetap (sama di server dan client), lalu diacak setelah mount.
  const [cards, setCards] = useState<Suggestion[]>(() => SUGGESTIONS.slice(0, 4));
  useEffect(() => setCards(pickSuggestions(4)), []);
  return (
    <div className="welcome">
      <h2>Ada yang bisa dibantu?</h2>
      <p className="muted">Pilih contoh pertanyaan di bawah, atau tulis pesan sendiri.</p>
      <div className="suggest-grid">
        {cards.map((s) => (
          <button key={s.title} type="button" className="suggest-card" onClick={() => onPick(s)} title={s.prompt}>
            <span className="suggest-icon" aria-hidden>
              {s.icon}
            </span>
            <span className="suggest-title">{s.title}</span>
            <span className="suggest-prompt">{s.prompt}</span>
          </button>
        ))}
      </div>
      <button type="button" className="tool-btn shuffle-btn" onClick={() => setCards((cur) => pickSuggestions(4, cur))}>
        🔀 Acak
      </button>
    </div>
  );
}

export function Chat({
  id,
  initialMessages,
  resume,
  modes,
  initialMode,
  initialProjectId,
  chatExists,
}: {
  id: string;
  initialMessages: AppUIMessage[];
  /** true jika server mendapati run yang masih berjalan untuk chat ini. */
  resume: boolean;
  /** Mode yang tersedia di server. Pemilih hanya tampil jika lebih dari satu. */
  modes: ChatMode[];
  initialMode: ChatMode;
  /** Proyek chat ini (atau proyek tujuan untuk chat baru dari halaman proyek). */
  initialProjectId: string | null;
  /** false = chat belum tersimpan (belum ada pesan). */
  chatExists: boolean;
}) {
  const [input, setInput] = useState("");
  const [mode, setMode] = useState<ChatMode>(initialMode);
  // Transport dibuat sekali (useMemo); mode dibaca lewat ref saat request.
  const modeRef = useRef(mode);
  modeRef.current = mode;
  const [projectId, setProjectId] = useState<string | null>(initialProjectId);
  const projectRef = useRef(projectId);
  projectRef.current = projectId;
  const [moveError, setMoveError] = useState<string | null>(null);
  const [style, setStyle] = useState<Style>("balanced");
  const styleRef = useRef(style);
  styleRef.current = style;
  const [instructions, setInstructions] = useState("");
  const [showInstructions, setShowInstructions] = useState(false);
  const [showShare, setShowShare] = useState(false);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const fileRef = useRef<HTMLInputElement>(null);
  const [recording, setRecording] = useState(false);
  const [voiceNote, setVoiceNote] = useState<string | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const recordTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    fetch("/api/settings", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((s: { instructions: string; style: Style } | null) => {
        if (!s) return;
        setInstructions(s.instructions);
        setStyle(s.style);
      })
      .catch(() => {});
  }, []);

  function changeStyle(next: Style) {
    setStyle(next);
    void fetch("/api/settings", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ style: next }),
    }).catch(() => {});
  }

  async function addFiles(list: FileList | null) {
    if (!list) return;
    for (const file of Array.from(list)) {
      const id = crypto.randomUUID();
      setAttachments((prev) => [...prev, { id, name: file.name, status: "busy", note: "membaca file…" }]);
      const update = (patch: Partial<Attachment>) =>
        setAttachments((prev) => prev.map((a) => (a.id === id ? { ...a, ...patch } : a)));
      try {
        const content = await fileToText(file, (note) => update({ note }));
        update({ status: "ok", content, note: `${content.length.toLocaleString("id-ID")} karakter` });
      } catch (e) {
        update({ status: "error", note: e instanceof Error ? e.message : "gagal dibaca" });
      }
    }
  }

  async function toggleRecording() {
    if (recording) {
      recorderRef.current?.stop();
      return;
    }
    setVoiceNote(null);
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      setVoiceNote("Izin mikrofon ditolak. Aktifkan mikrofon untuk situs ini di pengaturan browser.");
      return;
    }
    const rec = new MediaRecorder(stream);
    const chunks: Blob[] = [];
    rec.ondataavailable = (e) => e.data.size > 0 && chunks.push(e.data);
    rec.onstop = async () => {
      stream.getTracks().forEach((t) => t.stop());
      if (recordTimer.current) clearTimeout(recordTimer.current);
      setRecording(false);
      recorderRef.current = null;
      try {
        const text = await transcribeRecording(new Blob(chunks, { type: rec.mimeType }), setVoiceNote);
        if (text) setInput((cur) => (cur.trim() ? `${cur.trimEnd()} ${text}` : text));
        setVoiceNote(text ? null : "Tidak ada suara yang terdengar.");
      } catch (e) {
        setVoiceNote(e instanceof Error ? e.message : "Transkripsi suara gagal.");
      }
    };
    recorderRef.current = rec;
    rec.start();
    setRecording(true);
    setVoiceNote("Merekam… tekan ■ untuk selesai (maks. 5 menit).");
    recordTimer.current = setTimeout(() => rec.state === "recording" && rec.stop(), 5 * 60 * 1000);
  }
  const { chats, projects, refresh: refreshChats } = useSidebarData();
  const bottomRef = useRef<HTMLDivElement>(null);

  const transport = useMemo(
    () =>
      new WorkflowChatTransport<AppUIMessage>({
        api: "/api/chat",
        // Stream putus sebelum chunk `finish` (jaringan, function timeout,
        // reload halaman): transport menyambung ke endpoint ini dan
        // melanjutkan dari chunk terakhir yang diterima. Kuncinya chatId,
        // jadi tidak perlu menyimpan run id di localStorage.
        prepareReconnectToStreamRequest: ({ id }) => ({
          api: `/api/chat/${encodeURIComponent(id)}/stream`,
          credentials: "same-origin",
        }),
        // Kirim pesan terakhir saja; server memuat riwayat dari database.
        // Saat regenerate, pesan user terakhir tetap dikirim: jika request
        // sebelumnya ditolak sebelum pesan tersimpan, server menyimpannya
        // sekarang (insert idempoten berdasarkan id pesan).
        prepareSendMessagesRequest: ({ id, messages, trigger, messageId }) => {
          const last = messages.at(-1);
          return {
            body: {
              id,
              trigger,
              messageId,
              message: last?.role === "user" ? last : undefined,
              mode: modeRef.current,
              style: styleRef.current,
              projectId: projectRef.current ?? undefined,
            },
          };
        },
      }),
    [],
  );

  const { messages, sendMessage, regenerate, status, error, stop } = useChat<AppUIMessage>({
    id,
    messages: initialMessages,
    transport,
    resume,
    onFinish: () => void refreshChats(),
  });

  useEffect(() => {
    // Kurung kurawal wajib: scrollIntoView() di browser baru mengembalikan
    // Promise, dan effect tidak boleh mengembalikan selain fungsi cleanup.
    void bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

  const busy = status === "submitted" || status === "streaming";
  const progress = useProgress(id, busy);
  // Pesan user yang memicu run yang sedang/terakhir dipantau: panel langkah
  // ditampilkan tepat di bawahnya (di atas jawabannya).
  const anchorRef = useRef<{ key: number; userId: string | null }>({ key: 0, userId: null });
  if (progress.runKey !== anchorRef.current.key) {
    anchorRef.current = { key: progress.runKey, userId: messages.findLast((m) => m.role === "user")?.id ?? null };
  }
  const anchorId = anchorRef.current.userId;
  const anchorIdx = anchorId ? messages.findIndex((m) => m.id === anchorId) : -1;
  const answerIdx = anchorIdx >= 0 && messages[anchorIdx + 1]?.role === "assistant" ? anchorIdx + 1 : -1;
  const showPanel = anchorIdx >= 0 && (progress.steps.length > 0 || (busy && answerIdx < 0));
  const project = projects.find((p) => p.id === projectId);
  const saved = chatExists || messages.length > 0;

  async function moveTo(next: string | null) {
    setMoveError(null);
    if (!saved) {
      // Chat belum ada di DB: proyek dikirim bersama pesan pertama.
      setProjectId(next);
      return;
    }
    const err = await moveChat(id, next);
    if (err) {
      setMoveError(err);
      return;
    }
    setProjectId(next);
    void refreshChats();
  }

  const readyFiles = attachments.filter((a) => a.status === "ok" && a.content);
  const filesBusy = attachments.some((a) => a.status === "busy");
  const attachChars = readyFiles.reduce((n, a) => n + (a.content?.length ?? 0), 0);
  const tooLong = attachChars > MAX_ATTACH_CHARS;

  function submit(e?: React.FormEvent) {
    e?.preventDefault();
    const text = input.trim();
    if ((!text && readyFiles.length === 0) || busy || filesBusy || tooLong || recording) return;
    void sendMessage({
      parts: [
        { type: "text", text: text || "Tolong baca lampiran berikut." },
        ...readyFiles.map((a) => ({ type: "text" as const, text: attachmentText(a.name, a.content!) })),
      ],
    });
    setInput("");
    setAttachments([]);
  }

  return (
    <div className="app">
      <Sidebar
        chats={chats}
        projects={projects}
        activeChatId={id}
        activeProjectId={projectId}
        onMoved={(chatId, next) => {
          if (chatId === id) setProjectId(next);
          void refreshChats();
        }}
        onDeleted={() => void refreshChats()}
      />
      <main className="main">
        <div className="chat-head">
          {project ? (
            <Link href={`/project/${project.id}`}>📁 {project.name}</Link>
          ) : (
            <span className="muted">Tanpa proyek</span>
          )}
          {projects.length > 0 && (
            <label className="move-label" htmlFor="chat-project">
              Proyek:
            </label>
          )}
          {projects.length > 0 && (
            <select
              id="chat-project"
              aria-label="Proyek"
              value={projectId ?? ""}
              onChange={(e) => void moveTo(e.target.value || null)}
              disabled={busy}
              title="Chat di dalam proyek memakai instruksi, file, dan memori proyek itu"
            >
              <option value="">— Tanpa proyek —</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          )}
          {moveError && <span className="error-inline">{moveError}</span>}
          <div className="head-actions">
            <button
              type="button"
              className="tool-btn"
              onClick={() => setShowShare(true)}
              disabled={!saved || messages.length === 0}
              title={messages.length === 0 ? "Kirim pesan dulu untuk membagikan chat" : "Bagikan chat lewat tautan, salin, atau unduh"}
            >
              ↗ Bagikan
            </button>
            <DisplayControls />
          </div>
        </div>
        <div className="messages">
          {messages.length === 0 && (
            <Welcome
              onPick={(s) => {
                setInput(s.prompt);
                requestAnimationFrame(() => {
                  const el = inputRef.current;
                  if (!el) return;
                  el.focus();
                  el.setSelectionRange(el.value.length, el.value.length);
                });
              }}
            />
          )}
          {messages.map((m, i) => (
            <Fragment key={m.id}>
              <MessageView message={m} metaOverride={i === answerIdx && !busy ? progress.label : null} />
              {i === anchorIdx && showPanel && (
                <div className="msg assistant">
                  <ProgressPanel steps={progress.steps} busy={busy} />
                </div>
              )}
            </Fragment>
          ))}
          {error && (
            <div className="error">
              {errorFromResponse(error.message)}{" "}
              <button type="button" onClick={() => void regenerate()} disabled={busy}>
                Coba lagi
              </button>
            </div>
          )}
          <div ref={bottomRef} />
        </div>
        <form className="composer" onSubmit={submit}>
          {(attachments.length > 0 || voiceNote) && (
            <div className="att-list">
              {attachments.map((a) => (
                <span key={a.id} className={`att-chip ${a.status}`} title={a.note}>
                  {a.status === "busy" ? <span className="step-spin" /> : a.status === "error" ? "⚠" : "📎"} {a.name}
                  <span className="muted"> · {a.note}</span>
                  <button
                    type="button"
                    aria-label={`Hapus lampiran ${a.name}`}
                    onClick={() => setAttachments((prev) => prev.filter((x) => x.id !== a.id))}
                  >
                    ✕
                  </button>
                </span>
              ))}
              {tooLong && (
                <span className="error-inline">
                  Lampiran {attachChars.toLocaleString("id-ID")} karakter, maks. {MAX_ATTACH_CHARS.toLocaleString("id-ID")}. Hapus sebagian.
                </span>
              )}
              {voiceNote && <span className="muted voice-note">{voiceNote}</span>}
            </div>
          )}
          <div className="composer-row">
            <input
              ref={fileRef}
              type="file"
              multiple
              accept={ACCEPT}
              hidden
              onChange={(e) => {
                void addFiles(e.target.files);
                e.target.value = "";
              }}
            />
            <button
              type="button"
              className="icon-btn"
              onClick={() => fileRef.current?.click()}
              disabled={busy}
              title="Lampirkan file: PDF, Word, Excel, PowerPoint, teks/CSV, gambar, atau video"
              aria-label="Lampirkan file"
            >
              📎
            </button>
            <textarea
              ref={inputRef}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) submit(e);
              }}
              placeholder="Tulis pesan…  (Enter kirim, Shift+Enter baris baru)"
              rows={1}
            />
            <button
              type="button"
              className={`icon-btn${recording ? " rec" : ""}`}
              onClick={() => void toggleRecording()}
              disabled={busy || (!recording && voiceNote?.startsWith("meng") === true)}
              title={recording ? "Selesai merekam" : "Bicara: suara diubah menjadi teks"}
              aria-label={recording ? "Selesai merekam" : "Rekam suara"}
            >
              {recording ? "■" : "🎤"}
            </button>
            {busy ? (
              // stop() hanya berhenti membaca di browser; run di server tetap
              // selesai dan tersimpan (lihat app/api/chat/route.ts).
              <button type="button" onClick={() => void stop()}>
                Berhenti
              </button>
            ) : (
              <button
                type="submit"
                disabled={(!input.trim() && readyFiles.length === 0) || filesBusy || tooLong || recording}
                title={filesBusy ? "Tunggu lampiran selesai dibaca" : undefined}
              >
                Kirim
              </button>
            )}
          </div>
          <div className="composer-tools">
            <label>
              Gaya
              <select value={style} onChange={(e) => changeStyle(e.target.value as Style)} title={STYLE_HINT[style]}>
                {STYLES.map((st) => (
                  <option key={st} value={st} title={STYLE_HINT[st]}>
                    {STYLE_LABEL[st]}
                  </option>
                ))}
              </select>
            </label>
            {modes.length > 1 && (
              <label>
                Mode
                <select
                  value={mode}
                  onChange={(e) => setMode(e.target.value as ChatMode)}
                  disabled={busy}
                  title="Mode Uncensored memakai model tanpa tool: tidak bisa mencari di web."
                >
                  {modes.map((m) => (
                    <option key={m} value={m}>
                      {MODE_LABEL[m]}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <button type="button" className={`tool-btn${instructions.trim() ? " on" : ""}`} onClick={() => setShowInstructions(true)}>
              Instruksi{instructions.trim() ? " ✓" : ""}
            </button>
          </div>
        </form>
        {showShare && (
          <ShareDialog chatId={id} title={chats.find((c) => c.id === id)?.title ?? ""} messages={messages} onClose={() => setShowShare(false)} />
        )}
        {showInstructions && (
          <InstructionsDialog
            initial={instructions}
            onClose={() => setShowInstructions(false)}
            onSaved={(t) => {
              setInstructions(t);
              setShowInstructions(false);
            }}
          />
        )}
      </main>
    </div>
  );
}
