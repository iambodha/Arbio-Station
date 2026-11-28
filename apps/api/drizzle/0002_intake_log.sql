CREATE TABLE "intake_log" (
	"seq" bigserial PRIMARY KEY NOT NULL,
	"key" text NOT NULL,
	"kind" text NOT NULL,
	"ticket_id" text,
	"payload" jsonb,
	"received_at" timestamp with time zone NOT NULL,
	CONSTRAINT "intake_log_key_unique" UNIQUE("key"),
	CONSTRAINT "intake_log_kind_check" CHECK ("intake_log"."kind" in ('guest_case', 'intent', 'external_event', 'occupancy_change', 'job_change', 'detector'))
);
--> statement-breakpoint
-- The app role may only read and append the intake log (idempotency + replay inputs).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'arbio_app') THEN
    REVOKE ALL ON TABLE intake_log FROM arbio_app;
    GRANT SELECT, INSERT ON TABLE intake_log TO arbio_app;
    GRANT USAGE, SELECT ON SEQUENCE intake_log_seq_seq TO arbio_app;
  END IF;
END
$$;
