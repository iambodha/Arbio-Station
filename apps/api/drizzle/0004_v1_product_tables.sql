CREATE TABLE "attachments" (
	"attachment_id" text PRIMARY KEY NOT NULL,
	"ticket_id" text,
	"reservation_id" text,
	"uploader_type" text NOT NULL,
	"uploader_id" text NOT NULL,
	"kind" text NOT NULL,
	"content_type" text NOT NULL,
	"size_bytes" integer NOT NULL,
	"file_name" text,
	"uploaded_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "conversation_tickets" (
	"conversation_id" text NOT NULL,
	"ticket_id" text NOT NULL,
	CONSTRAINT "conversation_tickets_pk" PRIMARY KEY("conversation_id","ticket_id")
);
--> statement-breakpoint
CREATE TABLE "conversation_turns" (
	"seq" bigserial PRIMARY KEY NOT NULL,
	"conversation_id" text NOT NULL,
	"turn_id" text NOT NULL,
	"at" timestamp with time zone NOT NULL,
	"speaker" text NOT NULL,
	"speaker_name" text,
	"text" text NOT NULL,
	"original_text" text,
	"language" text,
	CONSTRAINT "conversation_turns_turn_unique" UNIQUE("conversation_id","turn_id")
);
--> statement-breakpoint
CREATE TABLE "conversations" (
	"conversation_id" text PRIMARY KEY NOT NULL,
	"voice_session_id" text NOT NULL,
	"channel" text NOT NULL,
	"status" text NOT NULL,
	"reservation_id" text,
	"unit_id" text,
	"language" text,
	"started_at" timestamp with time zone NOT NULL,
	"ended_at" timestamp with time zone,
	"summary" text,
	"handled_by" jsonb NOT NULL,
	"recording_blob_id" text,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "guest_links" (
	"link_id" text PRIMARY KEY NOT NULL,
	"reservation_id" text NOT NULL,
	"issued_by" text NOT NULL,
	"issued_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"revoked_by" text
);
--> statement-breakpoint
CREATE TABLE "guest_notification_reads" (
	"reservation_id" text NOT NULL,
	"notification_id" text NOT NULL,
	"read_at" timestamp with time zone NOT NULL,
	CONSTRAINT "guest_notification_reads_pk" PRIMARY KEY("reservation_id","notification_id")
);
--> statement-breakpoint
CREATE TABLE "staff_enrollment" (
	"token_hash" char(64) PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ticket_meta" (
	"ticket_id" text PRIMARY KEY NOT NULL,
	"channel" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "conversation_turns" ADD CONSTRAINT "conversation_turns_conversation_id_conversations_conversation_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("conversation_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_enrollment" ADD CONSTRAINT "staff_enrollment_user_id_auth_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."auth_user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "attachments_ticket_idx" ON "attachments" USING btree ("ticket_id");--> statement-breakpoint
CREATE INDEX "attachments_reservation_idx" ON "attachments" USING btree ("reservation_id");--> statement-breakpoint
CREATE INDEX "conversation_tickets_ticket_idx" ON "conversation_tickets" USING btree ("ticket_id");--> statement-breakpoint
CREATE INDEX "conversations_status_idx" ON "conversations" USING btree ("status");--> statement-breakpoint
CREATE INDEX "conversations_reservation_idx" ON "conversations" USING btree ("reservation_id");--> statement-breakpoint
CREATE INDEX "guest_links_reservation_idx" ON "guest_links" USING btree ("reservation_id");--> statement-breakpoint
CREATE INDEX "staff_enrollment_user_idx" ON "staff_enrollment" USING btree ("user_id");--> statement-breakpoint
-- The app role reads and writes the product tables (operational data, not the audit log).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'arbio_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
      staff_enrollment, guest_links, attachments, conversations, conversation_turns,
      conversation_tickets, ticket_meta, guest_notification_reads
    TO arbio_app;
    GRANT USAGE, SELECT ON SEQUENCE conversation_turns_seq_seq TO arbio_app;
  END IF;
END
$$;
