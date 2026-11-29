CREATE TABLE "conversation_cases" (
	"tenant_id" text NOT NULL,
	"conversation_id" text NOT NULL,
	"case_id" text NOT NULL,
	"problem_id" text,
	"linked_at" text NOT NULL,
	CONSTRAINT "conversation_cases_tenant_id_conversation_id_case_id_pk" PRIMARY KEY("tenant_id","conversation_id","case_id")
);
--> statement-breakpoint
CREATE TABLE "conversation_deliveries" (
	"tenant_id" text NOT NULL,
	"conversation_id" text NOT NULL,
	"utterance_id" text NOT NULL,
	"state" text NOT NULL,
	"delivery" jsonb NOT NULL,
	"recorded_at" text NOT NULL,
	CONSTRAINT "conversation_deliveries_tenant_id_conversation_id_utterance_id_state_pk" PRIMARY KEY("tenant_id","conversation_id","utterance_id","state")
);
--> statement-breakpoint
CREATE TABLE "conversation_events" (
	"tenant_id" text NOT NULL,
	"conversation_id" text NOT NULL,
	"seq" integer NOT NULL,
	"type" text NOT NULL,
	"frame" jsonb NOT NULL,
	"occurred_at" text NOT NULL,
	CONSTRAINT "conversation_events_tenant_id_conversation_id_seq_pk" PRIMARY KEY("tenant_id","conversation_id","seq"),
	CONSTRAINT "conversation_events_seq_check" CHECK ("conversation_events"."seq" > 0)
);
--> statement-breakpoint
CREATE TABLE "conversation_sessions" (
	"tenant_id" text NOT NULL,
	"conversation_id" text NOT NULL,
	"status" text NOT NULL,
	"reservation_id" text,
	"conversation" jsonb NOT NULL,
	"capabilities" jsonb NOT NULL,
	"started_by_key" text NOT NULL,
	"confirm_before_case" integer DEFAULT 0 NOT NULL,
	"pending" jsonb,
	"handoff" jsonb,
	"created_at" text NOT NULL,
	"updated_at" text NOT NULL,
	CONSTRAINT "conversation_sessions_tenant_id_conversation_id_pk" PRIMARY KEY("tenant_id","conversation_id")
);
--> statement-breakpoint
CREATE TABLE "conversation_turn_receipts" (
	"tenant_id" text NOT NULL,
	"conversation_id" text NOT NULL,
	"turn_id" text NOT NULL,
	"revision" integer NOT NULL,
	"body_hash" text NOT NULL,
	"turn" jsonb NOT NULL,
	"ack" jsonb,
	"processing" text NOT NULL,
	"accepted_at" text NOT NULL,
	CONSTRAINT "conversation_turn_receipts_tenant_id_conversation_id_turn_id_revision_pk" PRIMARY KEY("tenant_id","conversation_id","turn_id","revision"),
	CONSTRAINT "conversation_turn_receipts_revision_check" CHECK ("conversation_turn_receipts"."revision" > 0)
);
--> statement-breakpoint
ALTER TABLE "conversation_cases" ADD CONSTRAINT "conversation_cases_session_fk" FOREIGN KEY ("tenant_id","conversation_id") REFERENCES "public"."conversation_sessions"("tenant_id","conversation_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversation_deliveries" ADD CONSTRAINT "conversation_deliveries_session_fk" FOREIGN KEY ("tenant_id","conversation_id") REFERENCES "public"."conversation_sessions"("tenant_id","conversation_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversation_events" ADD CONSTRAINT "conversation_events_session_fk" FOREIGN KEY ("tenant_id","conversation_id") REFERENCES "public"."conversation_sessions"("tenant_id","conversation_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversation_sessions" ADD CONSTRAINT "conversation_sessions_conversation_fk" FOREIGN KEY ("tenant_id","conversation_id") REFERENCES "public"."conversations"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversation_turn_receipts" ADD CONSTRAINT "conversation_turn_receipts_session_fk" FOREIGN KEY ("tenant_id","conversation_id") REFERENCES "public"."conversation_sessions"("tenant_id","conversation_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "conversation_cases_case_idx" ON "conversation_cases" USING btree ("tenant_id","case_id");--> statement-breakpoint
CREATE INDEX "conversation_sessions_reservation_idx" ON "conversation_sessions" USING btree ("tenant_id","reservation_id","created_at");--> statement-breakpoint
CREATE INDEX "conversation_turn_receipts_order_idx" ON "conversation_turn_receipts" USING btree ("tenant_id","conversation_id","accepted_at");--> statement-breakpoint
-- The conversation stream is append-only (replays must return exactly what was sent).
CREATE OR REPLACE FUNCTION reject_conversation_event_mutation() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'conversation_events is append-only';
END
$$;
--> statement-breakpoint
CREATE TRIGGER conversation_events_immutable
  BEFORE UPDATE OR DELETE ON conversation_events
  FOR EACH ROW EXECUTE FUNCTION reject_conversation_event_mutation();
--> statement-breakpoint
CREATE TRIGGER conversation_events_no_truncate
  BEFORE TRUNCATE ON conversation_events
  FOR EACH STATEMENT EXECUTE FUNCTION reject_conversation_event_mutation();
--> statement-breakpoint
-- The app role reads and appends the stream; sessions, receipts, links and deliveries are
-- read/write projections owned by the conversations service.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'arbio_app') THEN
    REVOKE ALL ON TABLE conversation_events FROM arbio_app;
    GRANT SELECT, INSERT ON TABLE conversation_events TO arbio_app;
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
      conversation_sessions, conversation_turn_receipts, conversation_cases, conversation_deliveries
    TO arbio_app;
  END IF;
END
$$;
