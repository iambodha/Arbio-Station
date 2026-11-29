CREATE TABLE "case_history" (
	"tenant_id" text NOT NULL,
	"case_id" text NOT NULL,
	"seq" integer NOT NULL,
	"record" jsonb NOT NULL,
	"previous_hash" text NOT NULL,
	"hash" text NOT NULL,
	CONSTRAINT "case_history_tenant_id_case_id_seq_pk" PRIMARY KEY("tenant_id","case_id","seq"),
	CONSTRAINT "case_history_seq_check" CHECK ("case_history"."seq" > 0)
);
--> statement-breakpoint
CREATE TABLE "case_problems" (
	"tenant_id" text NOT NULL,
	"problem_id" text NOT NULL,
	"case_id" text NOT NULL,
	"reservation_id" text,
	"problem" jsonb NOT NULL,
	CONSTRAINT "case_problems_tenant_id_problem_id_pk" PRIMARY KEY("tenant_id","problem_id")
);
--> statement-breakpoint
CREATE TABLE "case_snapshots" (
	"tenant_id" text NOT NULL,
	"case_id" text NOT NULL,
	"version" integer NOT NULL,
	"snapshot" jsonb NOT NULL,
	"state" text NOT NULL,
	"team" text NOT NULL,
	"assignee" text,
	"property_id" text,
	"building_id" text,
	"category" text NOT NULL,
	"agent_mode" text NOT NULL,
	"priority" integer NOT NULL,
	"sla_risk" text NOT NULL,
	"sla_due_at" text,
	"created_at" text NOT NULL,
	"updated_at" text NOT NULL,
	CONSTRAINT "case_snapshots_tenant_id_case_id_pk" PRIMARY KEY("tenant_id","case_id"),
	CONSTRAINT "case_snapshots_version_check" CHECK ("case_snapshots"."version" > 0)
);
--> statement-breakpoint
CREATE TABLE "case_work_outbox" (
	"tenant_id" text NOT NULL,
	"key" text NOT NULL,
	"case_id" text NOT NULL,
	"version" integer NOT NULL,
	"kind" text NOT NULL,
	"due_at" text NOT NULL,
	"payload" jsonb NOT NULL,
	"status" text NOT NULL,
	CONSTRAINT "case_work_outbox_tenant_id_key_pk" PRIMARY KEY("tenant_id","key"),
	CONSTRAINT "case_work_outbox_kind_check" CHECK ("case_work_outbox"."kind" IN ('next_event', 'execute_action', 'reconcile_action')),
	CONSTRAINT "case_work_outbox_status_check" CHECK ("case_work_outbox"."status" IN ('pending', 'dispatched', 'cancelled'))
);
--> statement-breakpoint
ALTER TABLE "case_history" ADD CONSTRAINT "case_history_tenant_id_case_id_fkey" FOREIGN KEY ("tenant_id","case_id") REFERENCES "public"."case_snapshots"("tenant_id","case_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_problems" ADD CONSTRAINT "case_problems_tenant_id_case_id_fkey" FOREIGN KEY ("tenant_id","case_id") REFERENCES "public"."case_snapshots"("tenant_id","case_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "case_problems_reservation_idx" ON "case_problems" USING btree ("tenant_id","reservation_id","case_id");--> statement-breakpoint
CREATE INDEX "case_snapshots_property_idx" ON "case_snapshots" USING btree ("tenant_id","property_id","updated_at","case_id");--> statement-breakpoint
CREATE INDEX "case_snapshots_building_idx" ON "case_snapshots" USING btree ("tenant_id","building_id","updated_at","case_id");--> statement-breakpoint
CREATE INDEX "case_snapshots_queue_idx" ON "case_snapshots" USING btree ("tenant_id","team","state","updated_at","case_id");--> statement-breakpoint
CREATE INDEX "case_work_outbox_due_idx" ON "case_work_outbox" USING btree ("tenant_id","status","due_at");--> statement-breakpoint
-- Custom (W3a): case_history is the operations aggregate's append-only, hash-chained log.
-- Any UPDATE, DELETE or TRUNCATE raises, whoever runs it (same defence as events in 0001).
CREATE OR REPLACE FUNCTION reject_case_history_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'case_history is append-only';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER case_history_immutable
  BEFORE UPDATE OR DELETE ON case_history
  FOR EACH ROW EXECUTE FUNCTION reject_case_history_mutation();
--> statement-breakpoint
CREATE TRIGGER case_history_no_truncate
  BEFORE TRUNCATE ON case_history
  FOR EACH STATEMENT EXECUTE FUNCTION reject_case_history_mutation();
--> statement-breakpoint
-- The app role may only read and append case history; snapshots, problems and the work
-- outbox are read/write projections owned by the case service.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'arbio_app') THEN
    REVOKE ALL ON TABLE case_history FROM arbio_app;
    GRANT SELECT, INSERT ON TABLE case_history TO arbio_app;
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
      case_snapshots, case_problems, case_work_outbox
    TO arbio_app;
  END IF;
END
$$;
