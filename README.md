# llm-agent

Chat agent dengan tool calling (Next.js 16 + AI SDK 7). Default-nya memakai model gratis OpenRouter dengan fallback yang benar-benar jalan. Tool diambil dari MCP server. Percakapan dan run disimpan di Postgres.

## Fitur dan cara kerjanya

| Fitur | Implementasi |
|---|---|
| Loop agent | `streamText` + tools + `stopWhen: isStepCount(MAX_STEPS)` (default 6) |
| Fallback model | Array `models` di OpenRouter (`lib/model.ts`). Fallback terjadi di OpenRouter dalam satu request. `maxRetries` hanya mengulang model yang sama. Model yang benar-benar menjawab dicatat di `runs.model_served` dan ditampilkan di bawah jawaban |
| Percakapan | Tabel `chats` + `messages`. `chatId` dikirim dari client, riwayat dimuat dari DB (client hanya mengirim pesan terakhir) |
| Request ganda | Unique index "satu run aktif per chat". Pesan user disimpan di transaksi yang sama dengan run, jadi request yang ditolak tidak meninggalkan pesan yatim. Pesan yang sudah dijawab tidak diproses ulang (409) |
| Tool call | Setiap tool call (termasuk yang paralel dalam satu step) dicatat di `tool_calls` **sebelum** dieksekusi. Eksekusi ulang dengan `toolCallId` yang sama dalam satu run mengembalikan hasil tersimpan |
| Koneksi putus | Tanpa `abortSignal`. Stream UI dicabang dua: satu cabang ke browser, satu dibaca habis di server dan dijaga oleh `after()`. Jawaban dan usage tetap tersimpan meski tab ditutup |
| Run nyangkut | Run `running` yang lebih tua dari `MAX_RUN_SECONDS` otomatis ditandai `failed`, jadi chat tidak terkunci |
| Biaya | `totalUsage` dicatat per run. Ada budget token harian per user dan global, serta rate limit per menit (`lib/limits.ts`) |
| Tool via MCP | `@ai-sdk/mcp` (`lib/tools/mcp.ts`). Output tool dipotong (`TOOL_OUTPUT_MAX_CHARS`), gambar/biner dari MCP tidak masuk konteks |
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

## Struktur

```
app/api/chat/route.ts      loop agent, run, persistence
app/api/chats/...          daftar & riwayat chat (cek pemilik)
app/api/files/[...path]    sajikan file Blob privat
lib/model.ts               OpenRouter + fallback
lib/limits.ts              rate limit, budget, run nyangkut
lib/tools/                 MCP client, tool gambar, ledger tool call
lib/db/schema.ts           chats, messages, runs, tool_calls
proxy.ts                   cookie uid bertanda tangan
scripts/free-tool-models.mjs
```

## Batasan yang perlu diketahui

- **Identitas user anonim.** Cookie `uid` bertanda tangan memisahkan percakapan antar-browser, tapi itu bukan login. User yang menghapus cookie mendapat identitas baru (dan kuota baru), karena itu ada `DAILY_TOKEN_BUDGET_GLOBAL`. Tambahkan auth sungguhan sebelum app dipakai publik.
- **Belum durable.** Jika fungsi serverless mati di tengah run, run itu tidak dilanjutkan. Run hanya ditandai gagal dan user bisa mencoba lagi. Untuk melanjutkan dari step terakhir, langkah berikutnya adalah `WorkflowAgent` dari `@ai-sdk/workflow` (Workflow DevKit). Ledger `tool_calls` sudah menyimpan data yang dibutuhkan untuk itu.
- **Budget bisa sedikit terlampaui.** Usage baru tercatat saat run selesai, jadi run yang sedang berjalan belum terhitung.
- **Tool gambar Venice belum diuji ke API asli.** Endpoint `POST /api/v1/image/generate` dan bentuk respons `images[]` (base64) perlu dicek ke dokumentasi Venice. ID model dan parameter ukuran sengaja tidak di-hardcode.
- **Batas panjang `models` di OpenRouter.** Cek dokumentasi OpenRouter untuk jumlah maksimum. Daftar 2–3 model sudah cukup.
- Menghapus chat tidak menghapus gambar di Blob, dan catatan `runs` tetap disimpan (untuk perhitungan kuota).

## Deploy ke Vercel

1. Import repo, isi environment variables dari `.env.example`.
2. Hubungkan Postgres (Neon/Supabase) dan, jika memakai gambar, store Blob.
3. Jalankan `npm run db:migrate` sekali dengan `DATABASE_URL` produksi.
