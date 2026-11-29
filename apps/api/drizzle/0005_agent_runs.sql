CREATE TABLE "agent_copilot_turns" (
	"position" bigserial PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"conversation_id" text NOT NULL,
	"turn_id" text NOT NULL,
	"run_id" text,
	"turn" jsonb NOT NULL,
	CONSTRAINT "agent_copilot_turns_turn_unique" UNIQUE("tenant_id","conversation_id","turn_id")
);
--> statement-breakpoint
CREATE TABLE "agent_run_frames" (
	"position" bigserial PRIMARY KEY NOT NULL,
	"run_id" text NOT NULL,
	"frame_id" text NOT NULL,
	"frame" jsonb NOT NULL,
	CONSTRAINT "agent_run_frames_frame_id_unique" UNIQUE("frame_id")
);
--> statement-breakpoint
CREATE TABLE "agent_run_steps" (
	"run_id" text NOT NULL,
	"seq" integer NOT NULL,
	"step" jsonb NOT NULL,
	CONSTRAINT "agent_run_steps_run_id_seq_pk" PRIMARY KEY("run_id","seq")
);
--> statement-breakpoint
CREATE TABLE "agent_runs" (
	"run_id" text PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"case_id" text,
	"status" text NOT NULL,
	"trigger_kind" text NOT NULL,
	"requested_by" text NOT NULL,
	"created_at" text NOT NULL,
	"run" jsonb NOT NULL,
	"evidence" jsonb DEFAULT '[]'::jsonb NOT NULL
);
--> statement-breakpoint
ALTER TABLE "agent_run_frames" ADD CONSTRAINT "agent_run_frames_run_id_agent_runs_run_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."agent_runs"("run_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_run_steps" ADD CONSTRAINT "agent_run_steps_run_id_agent_runs_run_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."agent_runs"("run_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "agent_copilot_turns_conversation_idx" ON "agent_copilot_turns" USING btree ("tenant_id","conversation_id","position");--> statement-breakpoint
CREATE INDEX "agent_run_frames_run_idx" ON "agent_run_frames" USING btree ("run_id","position");--> statement-breakpoint
CREATE INDEX "agent_runs_tenant_case_idx" ON "agent_runs" USING btree ("tenant_id","case_id","created_at");--> statement-breakpoint
CREATE INDEX "agent_runs_status_idx" ON "agent_runs" USING btree ("status","created_at");