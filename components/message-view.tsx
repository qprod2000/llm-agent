"use client";

import { getToolOrDynamicToolName, isToolUIPart } from "ai";
import { useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { AppUIMessage } from "@/lib/chats";
import { isAttachment, parseAttachment } from "@/lib/attachments";

// Tampilan satu pesan: dipakai di halaman chat dan halaman chat yang dibagikan.
function imageUrl(output: unknown): string | null {
  if (output && typeof output === "object" && "url" in output) {
    const url = (output as { url: unknown }).url;
    if (typeof url === "string" && url.startsWith("/api/files/")) return url;
  }
  return null;
}

export function messageText(message: AppUIMessage): string {
  return message.parts
    .map((p) => (p.type === "text" ? p.text : ""))
    .filter(Boolean)
    .join("\n\n")
    .trim();
}

function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // Cadangan untuk browser yang menolak Clipboard API.
      const ta = document.createElement("textarea");
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      ta.remove();
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }
  return (
    <button type="button" className="copy-btn" onClick={() => void copy()} title="Salin jawaban (Markdown)">
      {copied ? "✓ Tersalin" : "⧉ Salin"}
    </button>
  );
}

export function MessageView({
  message,
  metaOverride,
  fileBase,
}: {
  message: AppUIMessage;
  metaOverride?: string | null;
  /** Ganti awalan /api/files/ (halaman berbagi menyajikan gambar lewat rute lain). */
  fileBase?: string;
}) {
  if (message.role === "user") {
    const texts = message.parts.flatMap((p) => (p.type === "text" ? [p.text] : []));
    const own = texts.filter((t) => !isAttachment(t)).join("");
    const files = texts.filter(isAttachment).map(parseAttachment);
    return (
      <div className="msg user">
        {files.length > 0 && (
          <div className="att-list sent">
            {files.map((f, i) => (
              <details key={i} className="att-chip">
                <summary title="Lihat isi yang dikirim ke AI">📎 {f.name}</summary>
                <pre>{f.content.slice(0, 6000)}{f.content.length > 6000 ? "\n…" : ""}</pre>
              </details>
            ))}
          </div>
        )}
        {own && <div className="bubble">{own}</div>}
      </div>
    );
  }

  const tools = message.parts.filter(isToolUIPart).map((p) => getToolOrDynamicToolName(p));
  const meta = [metaOverride ?? message.metadata?.model, tools.length > 0 ? `tool: ${[...new Set(tools)].join(", ")}` : null]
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
              {img && <img src={fileBase ? img.replace("/api/files/", fileBase) : img} alt="Gambar hasil tool" />}
            </details>
          );
        }
        return null;
      })}
      <div className="meta">
        {meta && <span>{meta}</span>}
        {messageText(message) && <CopyButton text={messageText(message)} />}
      </div>
    </div>
  );
}

/** Seluruh chat sebagai Markdown (untuk disalin atau diunduh). */
export function chatToMarkdown(title: string, messages: AppUIMessage[]): string {
  const out = [`# ${title || "Chat"}`, ""];
  for (const m of messages) {
    if (m.role === "user") {
      const texts = m.parts.flatMap((p) => (p.type === "text" ? [p.text] : []));
      const own = texts.filter((t) => !isAttachment(t)).join("").trim();
      const files = texts.filter(isAttachment).map((t) => parseAttachment(t).name);
      out.push("## 🧑 Anda", "");
      if (files.length) out.push(...files.map((f) => `📎 ${f}`), "");
      if (own) out.push(own, "");
    } else if (m.role === "assistant") {
      const text = messageText(m);
      if (!text) continue;
      out.push(`## 🤖 AI${m.metadata?.model ? ` (${m.metadata.model})` : ""}`, "", text, "");
    }
  }
  return out.join("\n").trimEnd() + "\n";
}
