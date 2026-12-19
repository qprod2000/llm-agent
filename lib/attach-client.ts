"use client";

// Mengubah file yang dilampirkan di chat menjadi teks (memakai lib/file-extract)
// dan merekam suara untuk ditranskripsi. Gambar, video, dan halaman PDF hasil
// scan dibaca model vision lewat /api/attach/media.

import { audioChunks, extractFile, MAX_SCAN_PAGES, UnsupportedFile } from "@/lib/file-extract";

async function errorOf(res: Response, fallback: string): Promise<string> {
  const j = (await res.json().catch(() => null)) as { error?: string } | null;
  return j?.error ?? `${fallback} (${res.status})`;
}

async function transcribeChunk(chunk: Blob): Promise<string> {
  const res = await fetch("/api/attach/transcribe", { method: "POST", headers: { "content-type": "audio/wav" }, body: chunk });
  if (!res.ok) throw new Error(await errorOf(res, "transkripsi gagal"));
  return ((await res.json()) as { text: string }).text;
}

async function media(body: Record<string, unknown>): Promise<string> {
  const res = await fetch("/api/attach/media", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(await errorOf(res, "AI gagal membaca file"));
  return ((await res.json()) as { text: string }).text;
}

const mmss = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

/** Isi file sebagai teks. Melempar Error berisi pesan untuk user. */
export async function fileToText(file: File, onStatus: (s: string) => void): Promise<string> {
  onStatus("membaca file…");
  let data;
  try {
    data = await extractFile(file);
  } catch (e) {
    throw new Error(e instanceof UnsupportedFile ? e.message : "file tidak bisa dibaca");
  }
  if (data.kind === "text") {
    if (!data.content.trim()) throw new Error("tidak ada teks yang bisa dibaca");
    if (data.content.includes("\u0000")) throw new Error("file biner tidak didukung");
    return data.content;
  }
  if (data.kind === "image") {
    onStatus("AI sedang membaca gambar…");
    return `[Deskripsi gambar dibuat otomatis oleh AI]\n${await media({ name: file.name, kind: "image", images: data.images })}`;
  }
  if (data.kind === "video") {
    let transcript = "";
    for (const [i, chunk] of data.audio.entries()) {
      onStatus(`mentranskripsi audio ${i + 1}/${data.audio.length}…`);
      const t = await transcribeChunk(chunk);
      if (t) transcript += (transcript ? "\n" : "") + `[${mmss(i * 60)}] ${t}`;
    }
    onStatus("AI sedang menonton video…");
    const desc = await media({ name: file.name, kind: "video", images: data.images, transcript, durationSec: data.durationSec });
    return [`[Deskripsi video dibuat otomatis oleh AI]`, desc, transcript ? `TRANSKRIP AUDIO:\n${transcript}` : ""].filter(Boolean).join("\n\n");
  }
  // PDF: teks per halaman; halaman hasil scan dibaca AI per 6 halaman.
  const ocr = new Map<number, string>();
  for (let i = 0; i < data.scans.length; i += 6) {
    const g = data.scans.slice(i, i + 6);
    onStatus(`AI membaca halaman hasil scan ${Math.floor(i / 6) + 1}/${Math.ceil(data.scans.length / 6)}…`);
    const text = await media({ name: file.name, kind: "pdf", images: g.map((x) => x.image), pages: g.map((x) => x.page) });
    ocr.set(g[0].page, `[Halaman ${g[0].page}–${g[g.length - 1].page}: hasil scan, dibaca AI]\n${text}`);
  }
  const parts: string[] = [];
  data.pages.forEach((t, i) => {
    if (t) parts.push(`## Halaman ${i + 1}\n${t}`);
    else if (ocr.has(i + 1)) parts.push(ocr.get(i + 1)!);
  });
  if (data.skipped > 0) parts.push(`[${data.skipped} halaman hasil scan lain tidak dibaca: batas ${MAX_SCAN_PAGES} halaman per PDF]`);
  const content = parts.join("\n\n").trim();
  if (!content) throw new Error("tidak ada teks yang bisa dibaca");
  return content;
}

/** Rekaman mikrofon (webm/ogg) → teks lewat transkripsi per 60 detik. */
export async function transcribeRecording(blob: Blob, onStatus: (s: string) => void): Promise<string> {
  onStatus("mengolah suara…");
  const chunks = await audioChunks(blob, 0);
  if (!chunks.length) return "";
  const out: string[] = [];
  for (const [i, c] of chunks.entries()) {
    onStatus(chunks.length > 1 ? `mengubah suara jadi teks ${i + 1}/${chunks.length}…` : "mengubah suara jadi teks…");
    const t = (await transcribeChunk(c)).trim();
    if (t) out.push(t);
  }
  return out.join(" ");
}
