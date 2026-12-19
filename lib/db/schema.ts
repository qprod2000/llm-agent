import { sql } from "drizzle-orm";
import {
  bigint,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

export const projects = pgTable(
  "projects",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id").notNull(),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    // Selalu ikut di system prompt semua chat di proyek ini.
    instructions: text("instructions").notNull().default(""),
    // Diperbarui otomatis setelah setiap jawaban di chat proyek (bisa diedit user).
    memory: text("memory").notNull().default(""),
    memoryUpdatedAt: timestamp("memory_updated_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("projects_user_updated_idx").on(t.userId, t.updatedAt)],
);

// File pengetahuan proyek (teks). Isinya ikut di system prompt.
export const projectFiles = pgTable(
  "project_files",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    content: text("content").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("project_files_project_idx").on(t.projectId)],
);

export const chats = pgTable(
  "chats",
  {
    // Dibuat di client (UUID) supaya URL /chat/<id> ada sebelum pesan pertama.
    id: text("id").primaryKey(),
    userId: text("user_id").notNull(),
    title: text("title"),
    // Mode terakhir yang dipakai di chat ini (lib/modes.ts).
    mode: text("mode").notNull().default("agent"),
    // Menghapus proyek tidak menghapus chat-nya; chat kembali tanpa proyek.
    projectId: uuid("project_id").references(() => projects.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("chats_user_updated_idx").on(t.userId, t.updatedAt), index("chats_project_idx").on(t.projectId)],
);

export const messages = pgTable(
  "messages",
  {
    // ID UIMessage dari AI SDK (dibuat client). Kunci (chat_id, id), bukan id
    // saja: ID dari client tidak boleh bisa bentrok dengan pesan di chat lain.
    // Insert pesan user idempoten lewat kunci ini.
    id: text("id").notNull(),
    chatId: text("chat_id")
      .notNull()
      .references(() => chats.id, { onDelete: "cascade" }),
    // Urutan pasti (created_at bisa kembar).
    seq: bigint("seq", { mode: "number" }).generatedAlwaysAsIdentity(),
    role: text("role", { enum: ["system", "user", "assistant"] }).notNull(),
    // Disimpan sebagai parts UIMessage. Gambar TIDAK disimpan sebagai base64,
    // hanya path ke Blob privat.
    parts: jsonb("parts").notNull(),
    metadata: jsonb("metadata"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.chatId, t.id] }), index("messages_chat_seq_idx").on(t.chatId, t.seq)],
);

export const runs = pgTable(
  "runs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    // set null (bukan cascade): menghapus chat tidak boleh menghapus catatan
    // pemakaian token, kalau tidak user bisa mereset kuota dengan hapus chat.
    chatId: text("chat_id").references(() => chats.id, { onDelete: "set null" }),
    userId: text("user_id").notNull(),
    triggerMessageId: text("trigger_message_id").notNull(),
    // ID workflow run (Workflow SDK). Dipakai untuk reconnect stream dan
    // mengecek apakah run yang lama benar-benar mati.
    workflowRunId: text("workflow_run_id"),
    status: text("status", { enum: ["running", "done", "failed", "aborted"] })
      .notNull()
      .default("running"),
    mode: text("mode").notNull().default("agent"),
    modelRequested: text("model_requested").notNull(),
    // Model yang benar-benar menjawab (bisa model fallback).
    modelServed: text("model_served"),
    steps: integer("steps").notNull().default(0),
    inputTokens: integer("input_tokens").notNull().default(0),
    outputTokens: integer("output_tokens").notNull().default(0),
    totalTokens: integer("total_tokens").notNull().default(0),
    error: text("error"),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (t) => [
    // Hanya boleh ada satu run aktif per chat: request ganda (double submit,
    // retry jaringan) ditolak oleh database, bukan oleh kode aplikasi.
    uniqueIndex("runs_one_active_per_chat")
      .on(t.chatId)
      .where(sql`${t.status} = 'running'`),
    index("runs_user_started_idx").on(t.userId, t.startedAt),
    index("runs_started_idx").on(t.startedAt),
    index("runs_chat_started_idx").on(t.chatId, t.startedAt),
  ],
);

export const toolCalls = pgTable(
  "tool_calls",
  {
    runId: uuid("run_id")
      .notNull()
      .references(() => runs.id, { onDelete: "cascade" }),
    // toolCallId dari provider. Tidak dijamin unik global (beberapa model
    // gratis memakai "call_0"), jadi kuncinya (run_id, tool_call_id).
    toolCallId: text("tool_call_id").notNull(),
    toolName: text("tool_name").notNull(),
    input: jsonb("input"),
    output: jsonb("output"),
    status: text("status", { enum: ["running", "done", "error"] }).notNull(),
    error: text("error"),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (t) => [primaryKey({ columns: [t.runId, t.toolCallId] })],
);

// Cerita Storyboard (/story). ID dibuat di client; seluruh isi cerita
// (setup, giliran, storyboard) disimpan sebagai satu dokumen JSON supaya
// bisa dibuka dari perangkat lain milik user yang sama.
export const stories = pgTable(
  "stories",
  {
    userId: text("user_id").notNull(),
    id: text("id").notNull(),
    title: text("title").notNull().default(""),
    data: jsonb("data").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.id] }), index("stories_user_updated_idx").on(t.userId, t.updatedAt)],
);

// Pengaturan pribadi per user (cookie uid): instruksi yang ikut di semua chat
// dan gaya jawaban bawaan.
export const userSettings = pgTable("user_settings", {
  userId: text("user_id").primaryKey(),
  instructions: text("instructions").notNull().default(""),
  style: text("style").notNull().default("balanced"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

// Chat yang dibagikan lewat tautan /share/<token>. Isinya salinan (snapshot)
// pesan saat dibagikan; pesan baru tidak ikut sampai dibagikan ulang.
// Satu tautan per chat; menghapus chat ikut menghapus tautannya.
export const sharedChats = pgTable(
  "shared_chats",
  {
    token: text("token").primaryKey(),
    chatId: text("chat_id")
      .notNull()
      .references(() => chats.id, { onDelete: "cascade" }),
    userId: text("user_id").notNull(),
    title: text("title").notNull().default(""),
    messages: jsonb("messages").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("shared_chats_chat_idx").on(t.chatId)],
);
