"use client";

// Mengubah file yang diunggah ke proyek menjadi bahan yang bisa dikirim ke server:
// - teks biasa: dibaca apa adanya;
// - Word (.docx), Excel (.xlsx), PowerPoint (.pptx): teksnya diambil di browser;
// - gambar: diperkecil lalu dikirim ke model vision di server untuk dideskripsikan;
// - video: beberapa frame + audio (16 kHz mono, potongan 60 detik) untuk
//   dideskripsikan dan ditranskripsikan di server.
// - PDF: teks diambil di browser (pdf.js); halaman hasil scan dibaca model vision.
// Format lama (.doc, .xls, .ppt) tidak didukung: simpan ulang sebagai format baru.

import JSZip from "jszip";

export type Extracted =
  | { kind: "text"; content: string; note?: string }
  | { kind: "image"; images: string[] }
  /** Teks per halaman; halaman tanpa teks (hasil scan) dikirim sebagai gambar di `scans`. */
  | { kind: "pdf"; pages: (string | null)[]; scans: { page: number; image: string }[]; skipped: number; blank: number }
  | { kind: "video"; images: string[]; audio: Blob[]; durationSec: number };

const TEXT_EXT = /\.(txt|md|markdown|csv|tsv|json|xml|html?|ya?ml|log|ini|toml|js|jsx|ts|tsx|py|java|go|rs|sql|sh|c|cpp|h|cs|php|rb|kt|swift|css)$/i;
const IMAGE_EXT = /\.(png|jpe?g|webp|gif|bmp|heic|heif|avif)$/i;
const VIDEO_EXT = /\.(mp4|m4v|mov|webm|mkv)$/i;

/** Nilai atribut accept untuk input file di halaman proyek. */
export const ACCEPT =
  ".txt,.md,.markdown,.csv,.tsv,.json,.xml,.html,.htm,.yaml,.yml,.log,.ini,.toml,.js,.jsx,.ts,.tsx,.py,.java,.go,.rs,.sql,.sh,.c,.cpp,.h,.cs,.php,.rb,.kt,.swift,.css," +
  ".docx,.xlsx,.pptx,.pdf,application/pdf,image/*,video/*,text/*";

const MAX_VIDEO_FRAMES = 8;
const MAX_AUDIO_SECONDS = 15 * 60;
const AUDIO_CHUNK_SECONDS = 60;

export class UnsupportedFile extends Error {}

export async function extractFile(file: File): Promise<Extracted> {
  const name = file.name.toLowerCase();
  if (/\.(doc|xls|ppt)$/.test(name)) {
    throw new UnsupportedFile("format lama tidak didukung; simpan ulang sebagai .docx, .xlsx, atau .pptx");
  }
  if (name.endsWith(".pdf") || file.type === "application/pdf") return await pdfParts(file);
  if (name.endsWith(".docx")) return { kind: "text", content: await docxText(file), note: "Word" };
  if (name.endsWith(".xlsx")) return { kind: "text", content: await xlsxText(file), note: "Excel" };
  if (name.endsWith(".pptx")) return { kind: "text", content: await pptxText(file), note: "PowerPoint" };
  if (file.type.startsWith("image/") || IMAGE_EXT.test(name)) return { kind: "image", images: [await imageToJpeg(file, 1568, 0.85)] };
  if (file.type.startsWith("video/") || VIDEO_EXT.test(name)) return await videoParts(file);
  if (file.type.startsWith("text/") || TEXT_EXT.test(name) || !file.type) return { kind: "text", content: await file.text() };
  throw new UnsupportedFile(`jenis file ${file.type || "ini"} tidak didukung`);
}

/* ---------------------------- Office (OOXML) ---------------------------- */

function xml(text: string): Document {
  return new DOMParser().parseFromString(text, "application/xml");
}

/** Elemen turunan langsung dengan nama lokal tertentu (namespace diabaikan). */
function kids(el: Element, local: string): Element[] {
  return Array.from(el.children).filter((c) => c.localName === local);
}

function all(el: Element | Document, local: string): Element[] {
  return Array.from(el.getElementsByTagNameNS("*", local));
}

async function zipOf(file: File) {
  try {
    return await JSZip.loadAsync(await file.arrayBuffer());
  } catch {
    throw new UnsupportedFile("file rusak atau bukan dokumen Office");
  }
}

async function docxText(file: File): Promise<string> {
  const zip = await zipOf(file);
  const doc = await zip.file("word/document.xml")?.async("string");
  if (!doc) throw new UnsupportedFile("isi dokumen Word tidak ditemukan");
  const body = all(xml(doc), "body")[0];
  if (!body) return "";

  const para = (p: Element) => {
    let out = "";
    for (const n of all(p, "*")) {
      if (n.localName === "t") out += n.textContent ?? "";
      else if (n.localName === "tab") out += "\t";
      else if (n.localName === "br" || n.localName === "cr") out += "\n";
    }
    return out;
  };
  const lines: string[] = [];
  for (const el of Array.from(body.children)) {
    if (el.localName === "p") lines.push(para(el));
    else if (el.localName === "tbl") {
      for (const tr of all(el, "tr")) {
        lines.push(
          "| " +
            kids(tr, "tc")
              .map((tc) => kids(tc, "p").map(para).join(" ").replace(/\|/g, "/").trim())
              .join(" | ") +
            " |",
        );
      }
      lines.push("");
    }
  }
  return tidy(lines.join("\n"));
}

function colIndex(ref: string): number {
  const letters = ref.replace(/\d+/g, "");
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

async function xlsxText(file: File): Promise<string> {
  const zip = await zipOf(file);
  const shared: string[] = [];
  const ss = await zip.file("xl/sharedStrings.xml")?.async("string");
  if (ss) for (const si of all(xml(ss), "si")) shared.push(all(si, "t").map((t) => t.textContent ?? "").join(""));

  const wb = await zip.file("xl/workbook.xml")?.async("string");
  const rels = await zip.file("xl/_rels/workbook.xml.rels")?.async("string");
  if (!wb || !rels) throw new UnsupportedFile("isi workbook Excel tidak ditemukan");
  const target = new Map(
    all(xml(rels), "Relationship").map((r) => [r.getAttribute("Id") ?? "", r.getAttribute("Target") ?? ""]),
  );

  const out: string[] = [];
  for (const sheet of all(xml(wb), "sheet")) {
    const rid = sheet.getAttributeNS("http://schemas.openxmlformats.org/officeDocument/2006/relationships", "id") ?? sheet.getAttribute("r:id") ?? "";
    let path = target.get(rid) ?? "";
    path = path.startsWith("/") ? path.slice(1) : `xl/${path}`;
    const data = await zip.file(path)?.async("string");
    if (!data) continue;
    out.push(`## Sheet: ${sheet.getAttribute("name") ?? path}`);
    for (const row of all(xml(data), "row")) {
      const cells: string[] = [];
      for (const c of kids(row, "c")) {
        const type = c.getAttribute("t");
        const v = kids(c, "v")[0]?.textContent ?? "";
        let val = v;
        if (type === "s") val = shared[Number(v)] ?? "";
        else if (type === "inlineStr") val = all(c, "t").map((t) => t.textContent ?? "").join("");
        else if (type === "b") val = v === "1" ? "TRUE" : "FALSE";
        const i = colIndex(c.getAttribute("r") ?? "");
        if (i >= 0) cells[i] = val.replace(/\t|\n/g, " ");
        else cells.push(val);
      }
      if (cells.some((x) => x)) out.push(Array.from(cells, (x) => x ?? "").join("\t"));
    }
    out.push("");
  }
  return tidy(out.join("\n"));
}

async function pptxText(file: File): Promise<string> {
  const zip = await zipOf(file);
  const slides = Object.keys(zip.files)
    .map((p) => /^ppt\/slides\/slide(\d+)\.xml$/.exec(p))
    .filter((m): m is RegExpExecArray => !!m)
    .sort((a, b) => Number(a[1]) - Number(b[1]));
  if (slides.length === 0) throw new UnsupportedFile("slide PowerPoint tidak ditemukan");
  const out: string[] = [];
  for (const m of slides) {
    const doc = xml(await zip.file(m[0])!.async("string"));
    const lines = all(doc, "p")
      .map((p) => all(p, "t").map((t) => t.textContent ?? "").join(""))
      .filter((l) => l.trim());
    const notesXml = await zip.file(`ppt/notesSlides/notesSlide${m[1]}.xml`)?.async("string");
    const notes = notesXml
      ? all(xml(notesXml), "p")
          .map((p) => all(p, "t").map((t) => t.textContent ?? "").join(""))
          .filter((l) => l.trim() && !/^\d+$/.test(l.trim()))
      : [];
    out.push(`## Slide ${m[1]}`, ...lines);
    if (notes.length) out.push("Catatan pembicara:", ...notes);
    out.push("");
  }
  return tidy(out.join("\n"));
}

function tidy(s: string) {
  return s.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

/* ------------------------------- Gambar -------------------------------- */

function canvasJpeg(source: CanvasImageSource, w: number, h: number, max: number, quality: number): string {
  const scale = Math.min(1, max / Math.max(w, h));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(w * scale));
  canvas.height = Math.max(1, Math.round(h * scale));
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas tidak tersedia");
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL("image/jpeg", quality);
}

async function imageToJpeg(file: File, max: number, quality: number): Promise<string> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new UnsupportedFile("gambar tidak bisa dibuka browser ini");
  }
  try {
    return canvasJpeg(bitmap, bitmap.width, bitmap.height, max, quality);
  } finally {
    bitmap.close();
  }
}

/* -------------------------------- Video -------------------------------- */

function once(el: HTMLMediaElement, event: string, timeoutMs = 15000): Promise<void> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new UnsupportedFile("video tidak bisa dibuka browser ini")), timeoutMs);
    el.addEventListener(event, () => (clearTimeout(t), resolve()), { once: true });
    el.addEventListener("error", () => (clearTimeout(t), reject(new UnsupportedFile("video tidak bisa dibuka browser ini"))), { once: true });
  });
}

async function videoParts(file: File): Promise<Extracted> {
  const url = URL.createObjectURL(file);
  try {
    const video = document.createElement("video");
    video.muted = true;
    video.preload = "auto";
    video.src = url;
    await once(video, "loadeddata");
    const duration = Number.isFinite(video.duration) ? video.duration : 0;
    const count = duration > 0 ? Math.min(MAX_VIDEO_FRAMES, Math.max(2, Math.ceil(duration / 10))) : 1;
    const images: string[] = [];
    for (let i = 0; i < count; i++) {
      const at = duration > 0 ? (duration * (i + 0.5)) / count : 0;
      video.currentTime = at;
      await once(video, "seeked");
      images.push(canvasJpeg(video, video.videoWidth, video.videoHeight, 768, 0.75));
    }
    const audio = await audioChunks(file, duration).catch(() => []);
    return { kind: "video", images, audio, durationSec: Math.round(duration) };
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Audio video sebagai WAV 16 kHz mono, dipotong per 60 detik. Kosong bila tidak ada audio. */
export async function audioChunks(file: Blob, duration: number): Promise<Blob[]> {
  const ctx = new AudioContext();
  let decoded: AudioBuffer;
  try {
    decoded = await ctx.decodeAudioData(await file.arrayBuffer());
  } finally {
    void ctx.close();
  }
  const seconds = Math.min(decoded.duration || duration, MAX_AUDIO_SECONDS);
  const rate = 16000;
  const offline = new OfflineAudioContext(1, Math.max(1, Math.ceil(seconds * rate)), rate);
  const src = offline.createBufferSource();
  src.buffer = decoded;
  src.connect(offline.destination);
  src.start();
  const mono = (await offline.startRendering()).getChannelData(0);

  // Lewati audio yang hening total.
  let peak = 0;
  for (let i = 0; i < mono.length; i += 64) peak = Math.max(peak, Math.abs(mono[i]));
  if (peak < 0.01) return [];

  const chunks: Blob[] = [];
  const size = AUDIO_CHUNK_SECONDS * rate;
  for (let start = 0; start < mono.length; start += size) chunks.push(wav(mono.subarray(start, start + size), rate));
  return chunks;
}

function wav(samples: Float32Array, rate: number): Blob {
  const buf = new ArrayBuffer(44 + samples.length * 2);
  const v = new DataView(buf);
  const str = (o: number, s: string) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  str(0, "RIFF");
  v.setUint32(4, 36 + samples.length * 2, true);
  str(8, "WAVE");
  str(12, "fmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  str(36, "data");
  v.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    v.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return new Blob([buf], { type: "audio/wav" });
}

/* --------------------------------- PDF --------------------------------- */

/** Halaman hasil scan maksimum yang dibaca model vision per PDF. */
export const MAX_SCAN_PAGES = 24;

async function pdfParts(file: File): Promise<Extracted> {
  const pdfjs = await import("pdfjs-dist");
  if (!pdfjs.GlobalWorkerOptions.workerPort) {
    pdfjs.GlobalWorkerOptions.workerPort = new Worker(new URL("pdfjs-dist/build/pdf.worker.min.mjs", import.meta.url), {
      type: "module",
    });
  }
  const task = pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) });
  let doc;
  try {
    doc = await task.promise;
  } catch (e) {
    const msg = e instanceof Error ? e.message : "";
    throw new UnsupportedFile(/password/i.test(msg) ? "PDF dikunci kata sandi" : "PDF rusak atau tidak bisa dibuka");
  }
  try {
    const pages: (string | null)[] = [];
    const scans: { page: number; image: string }[] = [];
    let skipped = 0;
    let blank = 0;
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n);
      const content = await page.getTextContent();
      let text = "";
      for (const item of content.items) {
        if (!("str" in item)) continue;
        text += item.str + (item.hasEOL ? "\n" : "");
      }
      text = tidy(text);
      if (text.replace(/\s/g, "").length >= 30) {
        pages.push(text);
      } else if (scans.length < MAX_SCAN_PAGES) {
        // Halaman tanpa lapisan teks: render jadi gambar untuk dibaca model vision.
        const base = page.getViewport({ scale: 1 });
        const viewport = page.getViewport({ scale: Math.min(2, 1400 / Math.max(base.width, base.height)) });
        const canvas = document.createElement("canvas");
        canvas.width = Math.ceil(viewport.width);
        canvas.height = Math.ceil(viewport.height);
        await page.render({ canvas, viewport }).promise;
        if (isBlank(canvas)) {
          // Halaman putih (mis. sisa halaman di akhir PDF hasil cetak browser): tidak perlu dibaca AI.
          blank++;
          pages.push(null);
        } else {
          scans.push({ page: n, image: canvas.toDataURL("image/jpeg", 0.8) });
          pages.push(null);
        }
      } else {
        skipped++;
        pages.push(text || null);
      }
      page.cleanup();
    }
    return { kind: "pdf", pages, scans, skipped, blank };
  } finally {
    void task.destroy();
  }
}

/** Halaman (hampir) kosong: kurang dari 0,3% piksel yang tidak putih. */
function isBlank(canvas: HTMLCanvasElement): boolean {
  const w = 200;
  const h = Math.max(1, Math.round((canvas.height / canvas.width) * w));
  const small = document.createElement("canvas");
  small.width = w;
  small.height = h;
  const ctx = small.getContext("2d", { willReadFrequently: true });
  if (!ctx) return false;
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(canvas, 0, 0, w, h);
  const px = ctx.getImageData(0, 0, w, h).data;
  let ink = 0;
  for (let i = 0; i < px.length; i += 4) if (px[i] < 230 || px[i + 1] < 230 || px[i + 2] < 230) ink++;
  return ink / (w * h) < 0.003;
}
