"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { moveChat, Sidebar, useSidebarData } from "@/components/sidebar";
import { ACCEPT, extractFile, MAX_SCAN_PAGES, UnsupportedFile } from "@/lib/file-extract";

type Project = {
  id: string;
  name: string;
  description: string;
  instructions: string;
  memory: string;
  memoryUpdatedAt: string | null;
};
type FileItem = { id: string; name: string; chars: number };
type ChatItem = { id: string; title: string | null; updatedAt: string };

const fmt = (n: number) => n.toLocaleString("id-ID");
// Perkiraan kasar: ~4 karakter per token.
const tokens = (chars: number) => fmt(Math.ceil(chars / 4));

function fmtTime(sec: number) {
  return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")}`;
}

function fileIcon(name: string) {
  const n = name.toLowerCase();
  if (/\.(png|jpe?g|webp|gif|bmp|heic|heif|avif)$/.test(n)) return "🖼️";
  if (/\.(mp4|m4v|mov|webm|mkv)$/.test(n)) return "🎬";
  if (n.endsWith(".docx")) return "📝";
  if (n.endsWith(".xlsx")) return "📊";
  if (n.endsWith(".pptx")) return "📽️";
  if (n.endsWith(".pdf")) return "📕";
  return "📄";
}

async function errorOf(res: Response, fallback: string) {
  return ((await res.json().catch(() => ({}))) as { error?: string }).error ?? fallback;
}

export function ProjectView({
  project,
  initialFiles,
  chats: initialChats,
  knowledgeMaxChars,
  contextMaxChars,
  memoryMaxChars,
}: {
  project: Project;
  initialFiles: FileItem[];
  chats: ChatItem[];
  knowledgeMaxChars: number;
  contextMaxChars: number;
  memoryMaxChars: number;
}) {
  const router = useRouter();
  const side = useSidebarData();
  const [name, setName] = useState(project.name);
  const [description, setDescription] = useState(project.description);
  const [instructions, setInstructions] = useState(project.instructions);
  const [memory, setMemory] = useState(project.memory);
  const [saved, setSaved] = useState(project);
  const [files, setFiles] = useState(initialFiles);
  const [status, setStatus] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadStatus, setUploadStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [chats, setChats] = useState(initialChats);
  const [pick, setPick] = useState("");
  const candidates = side.chats.filter((c) => c.projectId !== project.id);

  async function addChat(chatId: string) {
    if (!chatId) return;
    const err = await moveChat(chatId, project.id);
    if (err) return setStatus(err);
    const c = side.chats.find((x) => x.id === chatId);
    setChats((prev) => [{ id: chatId, title: c?.title ?? null, updatedAt: new Date().toISOString() }, ...prev]);
    setPick("");
    void side.refresh();
  }

  async function removeChat(chatId: string) {
    const err = await moveChat(chatId, null);
    if (err) return setStatus(err);
    setChats((prev) => prev.filter((c) => c.id !== chatId));
    void side.refresh();
  }

  const used = files.reduce((a, f) => a + f.chars, 0);
  const dirty =
    name !== saved.name || description !== saved.description || instructions !== saved.instructions || memory !== saved.memory;

  // Hanya kolom yang berubah yang dikirim, supaya memori yang baru diperbarui
  // model di latar belakang tidak tertimpa nilai lama dari halaman ini.
  const current = { name, description, instructions, memory };
  const currentRef = useRef(current);
  currentRef.current = current;
  const savedRef = useRef(saved);
  savedRef.current = saved;
  const saving = useRef(false);

  async function save() {
    if (saving.current) return;
    const cur = currentRef.current;
    const base = savedRef.current;
    if (!cur.name.trim()) return;
    const patch: Partial<typeof cur> = {};
    for (const k of ["name", "description", "instructions", "memory"] as const) if (cur[k] !== base[k]) patch[k] = cur[k];
    if (Object.keys(patch).length === 0) return;
    saving.current = true;
    setBusy(true);
    setStatus("Menyimpan…");
    try {
      const res = await fetch(`/api/projects/${project.id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(patch),
        keepalive: true,
      });
      if (!res.ok) return setStatus(await errorOf(res, "Gagal menyimpan"));
      setSaved((prev) => ({ ...prev, ...patch }));
      setStatus("Tersimpan.");
      if (patch.name !== undefined) void side.refresh();
    } catch {
      setStatus("Gagal menyimpan (koneksi).");
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }

  // Simpan otomatis 1 detik setelah berhenti mengetik.
  useEffect(() => {
    if (!dirty) return;
    const t = setTimeout(() => void save(), 1000);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [name, description, instructions, memory, saved, dirty]);

  // Peringatkan bila halaman ditutup sebelum sempat tersimpan.
  useEffect(() => {
    if (!dirty) return;
    const onLeave = (e: BeforeUnloadEvent) => {
      void save();
      e.preventDefault();
    };
    window.addEventListener("beforeunload", onLeave);
    return () => window.removeEventListener("beforeunload", onLeave);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dirty]);

  // Simpan juga saat pindah halaman di dalam aplikasi (mis. klik chat di sidebar).
  useEffect(() => () => void save(), []); // eslint-disable-line react-hooks/exhaustive-deps

  async function upload(list: FileList | null) {
    if (!list) return;
    setUploading(true);
    setUploadStatus(null);
    for (const file of Array.from(list)) {
      const err = await uploadOne(file).catch((e: unknown) =>
        e instanceof UnsupportedFile ? e.message : `gagal diproses (${e instanceof Error ? e.message : "error"})`,
      );
      if (err) {
        setUploadStatus(`${file.name}: ${err}`);
        break;
      }
      setUploadStatus(null);
    }
    setUploading(false);
  }

  // Mengembalikan pesan error, atau null bila berhasil.
  async function uploadOne(file: File): Promise<string | null> {
    setUploadStatus(`${file.name}: membaca file…`);
    let data = await extractFile(file);
    if (data.kind === "pdf") {
      const text = await pdfText(file.name, data);
      if (typeof text !== "string") return text.error;
      data = { kind: "text", content: text };
    }
    let res: Response;
    if (data.kind === "text") {
      if (!data.content.trim()) return "tidak ada teks yang bisa dibaca";
      res = await fetch(`/api/projects/${project.id}/files`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: file.name, content: data.content }),
      });
    } else {
      let transcript = "";
      if (data.kind === "video") {
        for (const [i, chunk] of data.audio.entries()) {
          setUploadStatus(`${file.name}: mentranskripsi audio ${i + 1}/${data.audio.length}…`);
          const t = await fetch(`/api/projects/${project.id}/files/transcribe`, {
            method: "POST",
            headers: { "content-type": "audio/wav" },
            body: chunk,
          });
          if (!t.ok) return errorOf(t, "transkripsi audio gagal");
          const { text } = (await t.json()) as { text: string };
          if (text) transcript += (transcript ? "\n" : "") + `[${fmtTime(i * 60)}] ${text}`;
        }
      }
      setUploadStatus(`${file.name}: AI sedang membaca ${data.kind === "image" ? "gambar" : "video"}…`);
      res = await fetch(`/api/projects/${project.id}/files/media`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: file.name,
          kind: data.kind,
          images: data.images,
          ...(data.kind === "video" ? { transcript, durationSec: data.durationSec } : {}),
        }),
      });
    }
    if (!res.ok) return errorOf(res, "gagal diunggah");
    const out = (await res.json()) as { file: { id: string }; chars?: number };
    const chars = out.chars ?? (data.kind === "text" ? data.content.length : 0);
    setFiles((prev) => [...prev, { id: out.file.id, name: file.name, chars }]);
    return null;
  }

  // Gabungkan teks PDF; halaman hasil scan dibaca AI per kelompok 6 halaman.
  async function pdfText(
    name: string,
    data: { pages: (string | null)[]; scans: { page: number; image: string }[]; skipped: number; blank: number },
  ): Promise<string | { error: string }> {
    const ocr = new Map<number, string>();
    const groups: { page: number; image: string }[][] = [];
    for (let i = 0; i < data.scans.length; i += 6) groups.push(data.scans.slice(i, i + 6));
    for (const [i, g] of groups.entries()) {
      setUploadStatus(`${name}: AI membaca halaman hasil scan ${i + 1}/${groups.length}…`);
      const res = await fetch(`/api/projects/${project.id}/files/media`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name, kind: "pdf", images: g.map((x) => x.image), pages: g.map((x) => x.page) }),
      });
      if (!res.ok) return { error: await errorOf(res, "halaman hasil scan gagal dibaca") };
      const { text } = (await res.json()) as { text: string };
      ocr.set(g[0].page, `[Halaman ${g[0].page}–${g[g.length - 1].page}: hasil scan, dibaca AI]\n${text}`);
    }
    const parts: string[] = [];
    data.pages.forEach((t, i) => {
      const n = i + 1;
      if (t) parts.push(`## Halaman ${n}\n${t}`);
      else if (ocr.has(n)) parts.push(ocr.get(n)!);
    });
    if (data.skipped > 0) parts.push(`[${data.skipped} halaman hasil scan lain tidak dibaca: batas ${MAX_SCAN_PAGES} halaman per PDF]`);
    const content = parts.join("\n\n").trim();
    return content || { error: "tidak ada teks yang bisa dibaca" };
  }

  async function removeFile(fileId: string) {
    const res = await fetch(`/api/projects/${project.id}/files/${fileId}`, { method: "DELETE" });
    if (res.ok) setFiles((prev) => prev.filter((f) => f.id !== fileId));
  }

  async function removeProject() {
    if (!window.confirm(`Hapus proyek "${saved.name}"? Chat di dalamnya tidak ikut terhapus.`)) return;
    const res = await fetch(`/api/projects/${project.id}`, { method: "DELETE" });
    if (res.ok) router.push("/");
  }

  function newChat() {
    router.push(`/chat/${crypto.randomUUID()}?project=${project.id}`);
  }

  return (
    <div className="app">
      <Sidebar
        chats={side.chats}
        projects={side.projects}
        activeProjectId={project.id}
        onMoved={(chatId, next) => {
          if (next === project.id) {
            const c = side.chats.find((x) => x.id === chatId);
            setChats((prev) => [{ id: chatId, title: c?.title ?? null, updatedAt: new Date().toISOString() }, ...prev.filter((x) => x.id !== chatId)]);
          } else {
            setChats((prev) => prev.filter((x) => x.id !== chatId));
          }
          void side.refresh();
        }}
        onDeleted={(chatId) => {
          setChats((prev) => prev.filter((x) => x.id !== chatId));
          void side.refresh();
        }}
      />
      <main className="main project">
        <div className="project-body">
          <div className="project-title">
            <input className="title-input" value={name} onChange={(e) => setName(e.target.value)} onBlur={() => void save()} aria-label="Nama proyek" maxLength={100} />
            <button type="button" className="primary" onClick={newChat}>
              + Chat baru di proyek ini
            </button>
          </div>
          <input
            className="desc-input"
            value={description}
            onChange={(e) => setDescription(e.target.value)} onBlur={() => void save()}
            placeholder="Deskripsi singkat (opsional)"
            maxLength={1000}
          />

          <section>
            <h3>Instruksi proyek</h3>
            <p className="hint">Selalu dikirim ke model di setiap chat proyek ini: peran, gaya jawaban, fakta yang harus diingat.</p>
            <textarea
              rows={6}
              value={instructions}
              onChange={(e) => setInstructions(e.target.value)} onBlur={() => void save()}
              placeholder="Contoh: Kamu membantu aku menulis novel fantasi. Tokoh utama bernama Sari…"
            />
          </section>

          <section>
            <h3>Memori proyek</h3>
            <p className="hint">
              Diperbarui otomatis setelah setiap jawaban di chat proyek ini, sehingga chat berikutnya tahu isi chat sebelumnya.
              Boleh diedit atau dikosongkan.{" "}
              {saved.memoryUpdatedAt && `Terakhir diperbarui ${new Date(saved.memoryUpdatedAt).toLocaleString("id-ID")}.`}
            </p>
            <textarea
              rows={8}
              value={memory}
              onChange={(e) => setMemory(e.target.value)} onBlur={() => void save()}
              placeholder="Belum ada memori. Akan terisi setelah ada percakapan di proyek ini."
            />
            <div className="hint">
              {fmt(memory.length)} / {fmt(memoryMaxChars)} karakter
            </div>
          </section>

          <div className="save-row">
            <button type="button" className="primary" onClick={() => void save()} disabled={!dirty || busy || !name.trim()}>
              Simpan perubahan
            </button>
            <span className="hint">{dirty ? (busy ? "Menyimpan…" : status?.startsWith("Gagal") ? status : "Belum tersimpan — tersimpan otomatis sebentar lagi.") : (status ?? "Perubahan tersimpan otomatis.")}</span>
          </div>

          <section>
            <h3>Pengetahuan proyek</h3>
            <p className="hint">
              File yang menjadi pengetahuan chat proyek ini: teks dan kode, Word (.docx), Excel (.xlsx),
              PowerPoint (.pptx), PDF, gambar, dan video. Gambar dan video dibaca AI sekali saat diunggah, lalu yang disimpan
              adalah deskripsinya (video: juga transkrip suaranya; PDF hasil scan: teks hasil bacaan AI). Terpakai {fmt(used)} /{" "}
              {fmt(knowledgeMaxChars)} karakter.{" "}
              {used <= contextMaxChars
                ? `Semua isinya ikut di setiap pesan (≈ ${tokens(used)} token per pesan).`
                : `Lebih dari ${fmt(contextMaxChars)} karakter, jadi setiap pesan hanya membawa bagian yang paling relevan dengan pertanyaan (≈ ${tokens(contextMaxChars)} token per pesan). Sebut topik, nama dokumen, atau halaman agar bagian yang tepat ikut terkirim.`}
            </p>
            <div className="meter">
              <div style={{ width: `${Math.min(100, (used / knowledgeMaxChars) * 100)}%` }} />
            </div>
            <ul className="file-list">
              {files.map((f) => (
                <li key={f.id}>
                  <span>
                    {fileIcon(f.name)} {f.name}
                  </span>
                  <span className="hint">{fmt(f.chars)} karakter</span>
                  <button type="button" onClick={() => void removeFile(f.id)}>
                    Hapus
                  </button>
                </li>
              ))}
            </ul>
            <label className="upload">
              + Tambah file
              <input
                type="file"
                multiple
                accept={ACCEPT}
                onChange={(e) => {
                  void upload(e.target.files);
                  e.target.value = "";
                }}
                disabled={uploading}
              />
            </label>
            {uploadStatus && <p className="hint">{uploadStatus}</p>}
          </section>

          <section>
            <h3>Chat di proyek ini ({chats.length})</h3>
            <div className="add-chat">
              <select value={pick} onChange={(e) => setPick(e.target.value)} aria-label="Pilih chat yang sudah ada">
                <option value="">Tambahkan chat yang sudah ada…</option>
                {candidates.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.title || "Tanpa judul"}
                  </option>
                ))}
              </select>
              <button type="button" onClick={() => void addChat(pick)} disabled={!pick}>
                Tambahkan
              </button>
            </div>
            {chats.length === 0 && <p className="hint">Belum ada chat di proyek ini.</p>}
            <ul className="chat-list">
              {chats.map((c) => (
                <li key={c.id}>
                  <Link href={`/chat/${c.id}`}>{c.title || "Tanpa judul"}</Link>
                  <span className="hint">{new Date(c.updatedAt).toLocaleString("id-ID")}</span>
                  <button type="button" onClick={() => void removeChat(c.id)} title="Keluarkan dari proyek (chat tidak dihapus)">
                    Keluarkan
                  </button>
                </li>
              ))}
            </ul>
          </section>

          <section>
            <button type="button" className="danger" onClick={() => void removeProject()}>
              Hapus proyek
            </button>
          </section>
        </div>
      </main>
    </div>
  );
}
