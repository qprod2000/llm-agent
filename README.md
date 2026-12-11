# llm-agent

Chat agent dengan tool calling (Next.js 16 + AI SDK 7). Default-nya memakai model gratis OpenRouter dengan fallback yang benar-benar jalan. Tool diambil dari MCP server. Percakapan dan run disimpan di Postgres. Setiap giliran chat berjalan sebagai **workflow durable** (`WorkflowAgent` + Workflow SDK): jika server mati di tengah jawaban, run dilanjutkan dari step terakhir.

## Fitur dan cara kerjanya

| Fitur | Implementasi |
|---|---|
| Loop agent | `WorkflowAgent` (`@ai-sdk/workflow`) + tools + `stopWhen: isStepCount(MAX_STEPS)` (default 6), di dalam workflow `workflows/chat-turn.ts` |
| Durable | Satu giliran chat = satu workflow run. Panggilan model dan setiap tool call adalah step yang tercatat di event log dan diulang otomatis jika gagal. Proses mati di tengah jalan: run dilanjutkan dari step terakhir yang selesai, tanpa mengulang model call atau tool yang sudah selesai |
| Fallback model | Array `models` di OpenRouter (`lib/workflow-model.ts`, model yang bisa diserialisasi untuk workflow; API key tidak masuk event log). Fallback terjadi di OpenRouter dalam satu request. `maxRetries` hanya mengulang model yang sama. Model yang benar-benar menjawab dicatat di `runs.model_served` dan ditampilkan di bawah jawaban |
| Percakapan | Tabel `chats` + `messages`. `chatId` dikirim dari client, riwayat dimuat dari DB (client hanya mengirim pesan terakhir) |
| Request ganda | Unique index "satu run aktif per chat". Pesan user disimpan di transaksi yang sama dengan run, jadi request yang ditolak tidak meninggalkan pesan yatim. Pesan yang sudah dijawab tidak diproses ulang (409) |
| Tool call | Setiap tool call (termasuk yang paralel dalam satu step) dicatat di `tool_calls` **sebelum** dieksekusi. Jika step diulang setelah tool selesai, hasil tersimpan dikembalikan tanpa menjalankan tool lagi |
| Koneksi putus / reload | Workflow tetap jalan tanpa browser. `WorkflowChatTransport` menyambung ulang ke `/api/chat/[chatId]/stream` dan melanjutkan dari chunk terakhir. Reload di tengah jawaban: halaman mendeteksi run aktif dan menyambung ke stream-nya |
| Run nyangkut | Sebelum run baru, status workflow run lama dicek: jika failed/cancelled/hilang, run ditandai `failed`; jika masih jalan tapi melewati `MAX_RUN_SECONDS` (default 900), workflow dibatalkan |
| Biaya | `totalUsage` dicatat per run. Ada budget token harian per user dan global, serta rate limit per menit (`lib/limits.ts`) |
| Tool via MCP | `@ai-sdk/mcp` (`lib/tools/mcp.ts`). Output tool dipotong (`TOOL_OUTPUT_MAX_CHARS`), gambar/biner dari MCP tidak masuk konteks |
| Proyek | Seperti Projects di Claude: chat dikelompokkan per proyek. Setiap chat di proyek membawa **instruksi proyek**, **file pengetahuan** (teks), dan **memori proyek** di system prompt (`lib/projects.ts`). Memori diperbarui otomatis setelah setiap jawaban (`updateProjectMemoryStep`), sehingga chat berikutnya tahu isi chat sebelumnya; tokennya ikut kuota |
| Mode Uncensored (opsional) | Isi `LLM_MODELS_UNCENSORED` dengan model tanpa tool calling (mis. Venice Uncensored). Pemilih mode muncul di halaman chat; mode dipilih per chat dan dicatat di `runs.mode`. Di mode ini tidak ada tool yang dikirim (termasuk pencarian web), dan jejak tool di riwayat dibuang sebelum dikirim ke model (`lib/modes.ts`) |
| Mode Jawaban terbaik (opsional) | Isi `LLM_MODELS_BEST` dengan minimal 2 model (satu model per entri). Setiap model menjawab paralel (tanpa tool, tanpa mode berpikir, batas waktu `BEST_CANDIDATE_TIMEOUT_SECONDS`), lalu juri (`LLM_JUDGE_MODELS`, default `LLM_MODELS`) menulis satu jawaban akhir. Token semua calon ikut kuota (`lib/best.ts`, `bestCandidatesStep`) |
| Server MCP (opsional) | `POST /api/mcp` (Streamable HTTP, balasan JSON) dengan `Authorization: Bearer $MCP_AUTH_TOKEN`. Custom connector claude.ai: Sign-in method "API key", Send as "Authorization: Bearer". Tool: `get_current_time`, `calculate`, dan bila `MCP_USER_ID` diisi: `list_projects`, `get_project`, `read_project_file`, `search_project_files`, `add_project_file`. Jalur ini dikecualikan dari cek Access di `proxy.ts`; di Cloudflare perlu policy Bypass/Service Auth untuk `/api/mcp` |
| Gambar (opsional) | Venice, disimpan ke Vercel Blob **privat**. Disajikan lewat `/api/files/...` yang memeriksa pemilik |

## Setup

```bash
npm install
cp .env.example .env.local   # isi OPENROUTER_API_KEY, LLM_MODELS, DATABASE_URL, SESSION_SECRET
npm run db:migrate           # buat tabel (butuh DATABASE_URL)
npm run dev
```

### Memilih model gratis

Tidak semua model gratis mendukung tool calling, dan yang mendukung pun kualitasnya bervariasi.

```bash
npm run models          # daftar model gratis yang mendukung tools
npm run models -- --env # cetak baris LLM_MODELS (3 teratas)
```

Uji dulu dengan pertanyaan yang butuh tool. Model gratis punya rate limit ketat, dan satu pesan bisa memakai sampai `MAX_STEPS` request, jadi jangan menaikkan `MAX_STEPS` terlalu tinggi.

### Menyambungkan MCP server

```bash
MCP_SERVERS='[{"name":"web","url":"https://mcp.example.com/mcp","headers":{"Authorization":"Bearer xxx"},"allow":["search","fetch"]}]'
```

Nama tool di model menjadi `<name>_<tool>` (misal `web_search`). Pakai `allow` untuk membatasi tool yang dipakai. Jika satu server gagal, chat tetap jalan tanpa tool dari server itu.

### Mode Uncensored

```bash
LLM_MODELS_UNCENSORED=cognitivecomputations/dolphin-mistral-24b-venice-edition
# opsional: SYSTEM_PROMPT_UNCENSORED=...
```

Venice Uncensored tidak mendukung tool calling dan berbayar di OpenRouter, jadi akun OpenRouter perlu saldo. Model tanpa tool tidak bisa ditaruh di `LLM_MODELS`: request mode agent selalu membawa tool, sehingga model itu kemungkinan besar dilewati.

Model yang hanya ada di Venice (mis. DeepSeek V4.1 Flash Uncensored) bisa dipanggil langsung ke API Venice dengan awalan `venice:`:

```bash
VENICE_API_KEY=...   # venice.ai > Settings > API (berbayar, terpisah dari langganan web)
LLM_MODELS_UNCENSORED=venice:deepseek-v4-1-flash-uncensored,cognitivecomputations/dolphin-mistral-24b-venice-edition
```

Model dicoba berurutan (`lib/workflow-model.ts`): jika request ke Venice gagal sebelum jawaban mulai mengalir (HTTP error, key kosong, ID salah), model berikutnya lewat OpenRouter dipakai dan baris `[model] kelompok 1/2 gagal` muncul di log. System prompt bawaan Venice dimatikan (`include_venice_system_prompt: false`), jadi yang dipakai `SYSTEM_PROMPT_UNCENSORED`.

## Struktur

```
workflows/chat-turn.ts     workflow satu giliran chat (WorkflowAgent, tanpa I/O langsung)
workflows/steps.ts         step: DB, MCP, Venice/Blob (diulang otomatis jika gagal)
app/api/chat/route.ts      validasi, run + pesan user (1 transaksi), start() workflow
app/api/chat/[id]/stream   sambung ulang ke stream run terakhir chat (cek pemilik)
app/api/chats/...          daftar & riwayat chat (cek pemilik)
app/api/files/[...path]    sajikan file Blob privat
lib/workflow-model.ts      model OpenRouter yang bisa diserialisasi + fallback
lib/workflow-stream.ts     stream workflow -> UI chunks (+ metadata model)
lib/assistant-message.ts   susun UIMessage dari hasil step untuk disimpan
lib/limits.ts              rate limit, budget, pelepasan run nyangkut
lib/tools/                 MCP client, tool gambar, ledger tool call
lib/db/schema.ts           chats, messages, runs, tool_calls
instrumentation.ts         world.start() saat boot (pemulihan run di self-host)
proxy.ts                   cookie uid bertanda tangan
```

## Workflow: deploy dan observability

- **Vercel:** tidak perlu konfigurasi. Workflow SDK memakai Vercel World (penyimpanan, antrean, dan pemulihan dikelola Vercel).
- **Lokal (`npm run dev` / `npm start`):** memakai Local World (SQLite di `.next/workflow-data`). Run yang terputus saat proses mati dilanjutkan ketika server menyala lagi (`instrumentation.ts`).
- **Self-host produksi:** pakai [Postgres World](https://workflow-sdk.dev/worlds/postgres), atau minimal set `WORKFLOW_LOCAL_DATA_DIR` ke folder di luar `.next`, karena `next build` mengosongkan `.next` (run yang sedang berjalan ikut hilang). Local World hanya untuk satu proses.
- **Melihat run:** `npx workflow web` (dashboard lokal: step, retry, input/output tiap step). Data workflow lokal ada di `.next/workflow-data`, jadi jalankan dengan `WORKFLOW_LOCAL_DATA_DIR=.next/workflow-data`.

## Proyek

Buat proyek dari sidebar (**Proyek → + Baru**). Di halaman proyek:

- **Instruksi proyek**: selalu ikut di system prompt semua chat proyek itu.
- **Memori proyek**: setelah setiap jawaban di chat proyek, model (dari mode chat yang sama) menggabungkan memori lama dengan percakapan terbaru. Chat baru di proyek itu langsung membawa memori ini. Bisa diedit atau dikosongkan; panjangnya dibatasi `PROJECT_MEMORY_MAX_CHARS` (default 4000). Update memori adalah satu panggilan model tambahan per jawaban, dicatat di log `[project_memory]` dan dihitung ke kuota harian.
- **Pengetahuan proyek**: file teks dan kode, Word (.docx), Excel (.xlsx), PowerPoint (.pptx), PDF, gambar, dan video. Teks dokumen Office dan PDF diambil di browser (`lib/file-extract.ts`, pdf.js); halaman PDF hasil scan (tanpa teks, maks. 24 halaman) dibaca model vision. Gambar dan video dibaca sekali saat diunggah oleh model vision (`LLM_MODELS_VISION`, default `venice:deepseek-v4-1-flash`); audio video ditranskripsi lewat Venice (`VENICE_ASR_MODEL`, default `openai/whisper-large-v3`, maks. 15 menit). Yang disimpan hanya teks deskripsi/transkrip (`lib/media.ts`), dan token-nya ikut kuota. Total file per proyek dibatasi `PROJECT_KNOWLEDGE_MAX_CHARS` (default 1.000.000 karakter). Isi file ikut di **setiap** pesan sampai `PROJECT_CONTEXT_MAX_CHARS` (default 60000 karakter, sekitar 15 ribu token); bila total lebih besar, file dipotong per bagian dan hanya bagian yang kata-katanya paling cocok dengan pesan terakhir user yang dikirim (`pickKnowledge` di `lib/projects.ts`, tanpa embedding). Format lama (.doc, .xls, .ppt) belum didukung.
- Chat lama bisa dipindahkan ke/dari proyek lewat pemilih di atas halaman chat. Menghapus proyek tidak menghapus chat-nya.

## Login dengan Cloudflare Access

Login diurus Cloudflare Access (Zero Trust); app hanya memverifikasi JWT yang dikirim Cloudflare (`lib/access.ts`, dipanggil di `proxy.ts`).

1. Domain di Cloudflare: tambahkan record `CNAME` (mis. `chat` → `cname.vercel-dns.com`, Proxied), lalu tambahkan domain yang sama di Vercel (Project → Settings → Domains). SSL/TLS mode Cloudflare: **Full (strict)**.
2. Zero Trust → Access → Applications → Add → **Self-hosted**, domain `chat.domainanda.com`. Policy: **Allow**, selector **Emails** = email yang boleh masuk. Login method: One-time PIN (kode ke email) atau Google/GitHub.
3. Salin **Application Audience (AUD) Tag** aplikasi tersebut dan nama tim (`<tim>.cloudflareaccess.com`, ada di Settings → Custom Pages / Team domain).
4. Di Vercel isi `CF_ACCESS_TEAM_DOMAIN`, `CF_ACCESS_AUD`, opsional `ALLOWED_EMAILS`, lalu redeploy.

Setelah aktif, semua request tanpa JWT valid (termasuk lewat URL `*.vercel.app`) mendapat 403. uid user = `cf:<sub>` dari Access, jadi sama di semua perangkat dan kuota tidak bisa direset dengan menghapus cookie. Chat lama milik uid anonim tidak ikut pindah.

## Batasan yang perlu diketahui

- **Tanpa Cloudflare Access, identitas user anonim.** Cookie `uid` bertanda tangan memisahkan percakapan antar-browser, tapi itu bukan login: user yang menghapus cookie mendapat kuota baru (karena itu ada `DAILY_TOKEN_BUDGET_GLOBAL`). Aktifkan login di bawah sebelum app dipakai publik.
- **Durabilitas per step.** Step yang sedang berjalan saat proses mati dijalankan ulang dari awal. Untuk panggilan model, artinya satu request ulang ke OpenRouter (teks parsial dibuang otomatis lewat `reset-step`). Untuk tool, ledger mencegah pengulangan jika tool sudah selesai, tapi tool yang mati DI TENGAH eksekusi akan dijalankan lagi: buat tool dengan efek samping idempoten.
- **Konfigurasi dibekukan per run.** Model, `MAX_STEPS`, dan prompt dikirim sebagai argumen saat run dimulai. Mengubah env tidak memengaruhi run yang sedang berjalan.
- **Budget bisa sedikit terlampaui.** Usage baru tercatat saat run selesai, jadi run yang sedang berjalan belum terhitung.
- **Tool gambar Venice belum diuji ke API asli.** Endpoint `POST /api/v1/image/generate` dan bentuk respons `images[]` (base64) perlu dicek ke dokumentasi Venice. ID model dan parameter ukuran sengaja tidak di-hardcode.
- **Batas panjang `models` di OpenRouter.** Cek dokumentasi OpenRouter untuk jumlah maksimum. Daftar 2–3 model sudah cukup.
- Pada jawaban yang dilanjutkan setelah reload, label model di bawah jawaban baru muncul setelah halaman dimuat ulang lagi.
- Menghapus chat tidak menghapus gambar di Blob, dan catatan `runs` tetap disimpan (untuk perhitungan kuota).

## Deploy ke Vercel

1. Import repo, isi environment variables dari `.env.example`.
2. Hubungkan Postgres (Neon/Supabase) dan, jika memakai gambar, store Blob.
3. Migrasi jalan otomatis saat build lewat script `vercel-build` (`drizzle-kit migrate && next build`), jadi build gagal kalau `DATABASE_URL` belum ada. Kalau preview memakai database yang sama dengan produksi, migrasi dari branch lain ikut terpasang di sana; pakai branch database per preview (Neon) untuk menghindarinya.
