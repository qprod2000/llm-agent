"use client";

import { useChat } from "@ai-sdk/react";
import { WorkflowChatTransport } from "@ai-sdk/workflow/client";
import { getToolOrDynamicToolName, isToolUIPart } from "ai";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { AppUIMessage } from "@/lib/chats";

type ChatListItem = { id: string; title: string | null };

// Sama dengan CHAT_MODES di lib/modes.ts (modul itu server-only).
type ChatMode = "agent" | "uncensored";
const MODE_LABEL: Record<ChatMode, string> = {
  agent: "Agent (pakai tool)",
  uncensored: "Uncensored (tanpa tool)",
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

function imageUrl(output: unknown): string | null {
  if (output && typeof output === "object" && "url" in output) {
    const url = (output as { url: unknown }).url;
    if (typeof url === "string" && url.startsWith("/api/files/")) return url;
  }
  return null;
}

function MessageView({ message }: { message: AppUIMessage }) {
  if (message.role === "user") {
    const text = message.parts.map((p) => (p.type === "text" ? p.text : "")).join("");
    return (
      <div className="msg user">
        <div className="bubble">{text}</div>
      </div>
    );
  }

  const tools = message.parts.filter(isToolUIPart).map((p) => getToolOrDynamicToolName(p));
  const meta = [message.metadata?.model, tools.length > 0 ? `tool: ${[...new Set(tools)].join(", ")}` : null]
    .filter(Boolean)
    .join(" · ");

  return (
    <div className="msg assistant">
      {message.parts.map((part, i) => {
        if (part.type === "text") {
          return (
            <div className="md" key={i}>
              {/* react-markdown tidak merender HTML mentah secara default. */}
              <ReactMarkdown remarkPlugins={[remarkGfm]}>{part.text}</ReactMarkdown>
            </div>
          );
        }
        if (isToolUIPart(part)) {
          const name = getToolOrDynamicToolName(part);
          const img = part.state === "output-available" ? imageUrl(part.output) : null;
          return (
            <details className="tool" key={i}>
              <summary>
                {name} · {part.state === "output-available" ? "selesai" : part.state === "output-error" ? "gagal" : "berjalan…"}
              </summary>
              {"input" in part && part.input !== undefined && <pre>{JSON.stringify(part.input, null, 2)}</pre>}
              {part.state === "output-error" && <pre>{part.errorText}</pre>}
              {part.state === "output-available" && !img && <pre>{JSON.stringify(part.output, null, 2).slice(0, 4000)}</pre>}
              {img && <img src={img} alt="Gambar hasil tool" />}
            </details>
          );
        }
        return null;
      })}
      {meta && <div className="meta">{meta}</div>}
    </div>
  );
}

export function Chat({
  id,
  initialMessages,
  resume,
  modes,
  initialMode,
}: {
  id: string;
  initialMessages: AppUIMessage[];
  /** true jika server mendapati run yang masih berjalan untuk chat ini. */
  resume: boolean;
  /** Mode yang tersedia di server. Pemilih hanya tampil jika lebih dari satu. */
  modes: ChatMode[];
  initialMode: ChatMode;
}) {
  const [input, setInput] = useState("");
  const [mode, setMode] = useState<ChatMode>(initialMode);
  // Transport dibuat sekali (useMemo); mode dibaca lewat ref saat request.
  const modeRef = useRef(mode);
  modeRef.current = mode;
  const [chats, setChats] = useState<ChatListItem[]>([]);
  const bottomRef = useRef<HTMLDivElement>(null);

  const refreshChats = useCallback(async () => {
    const res = await fetch("/api/chats");
    if (res.ok) setChats(((await res.json()) as { chats: ChatListItem[] }).chats);
  }, []);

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
    void refreshChats();
  }, [refreshChats]);
  useEffect(() => {
    // Kurung kurawal wajib: scrollIntoView() di browser baru mengembalikan
    // Promise, dan effect tidak boleh mengembalikan selain fungsi cleanup.
    void bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

  const busy = status === "submitted" || status === "streaming";

  function submit(e?: React.FormEvent) {
    e?.preventDefault();
    const text = input.trim();
    if (!text || busy) return;
    void sendMessage({ text });
    setInput("");
  }

  return (
    <div className="app">
      <aside className="sidebar">
        <a href="/">+ Chat baru</a>
        {chats.map((c) => (
          <Link key={c.id} href={`/chat/${c.id}`} className={c.id === id ? "active" : undefined}>
            {c.title || "Tanpa judul"}
          </Link>
        ))}
      </aside>
      <main className="main">
        <div className="messages">
          {messages.length === 0 && <div className="empty">Mulai percakapan.</div>}
          {messages.map((m) => (
            <MessageView key={m.id} message={m} />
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
          {modes.length > 1 && (
            <select
              aria-label="Mode"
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
          )}
          <textarea
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) submit(e);
            }}
            placeholder="Tulis pesan…  (Enter kirim, Shift+Enter baris baru)"
            rows={1}
          />
          {busy ? (
            // stop() hanya berhenti membaca di browser; run di server tetap
            // selesai dan tersimpan (lihat app/api/chat/route.ts).
            <button type="button" onClick={() => void stop()}>
              Berhenti
            </button>
          ) : (
            <button type="submit" disabled={!input.trim()}>
              Kirim
            </button>
          )}
        </form>
      </main>
    </div>
  );
}
