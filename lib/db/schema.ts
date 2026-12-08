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

export const chats = pgTable(
  "chats",
  {
    // Dibuat di client (UUID) supaya URL /chat/<id> ada sebelum pesan pertama.
    id: text("id").primaryKey(),
    userId: text("user_id").notNull(),
    title: text("title"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("chats_user_updated_idx").on(t.userId, t.updatedAt)],
);

export const messages = pgTable(
  "messages",
  {
    // ID UIMessage dari AI SDK. Insert pesan user bersifat idempoten lewat PK ini.
    id: text("id").primaryKey(),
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
  (t) => [index("messages_chat_seq_idx").on(t.chatId, t.seq)],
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
    status: text("status", { enum: ["running", "done", "failed", "aborted"] })
      .notNull()
      .default("running"),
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
