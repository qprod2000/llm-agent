-- PK lama (id saja) dari 0000_init; nama bawaan Postgres untuk PK inline.
ALTER TABLE "messages" DROP CONSTRAINT "messages_pkey";--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "messages_chat_id_id_pk" PRIMARY KEY("chat_id","id");--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "workflow_run_id" text;--> statement-breakpoint
CREATE INDEX "runs_chat_started_idx" ON "runs" USING btree ("chat_id","started_at");