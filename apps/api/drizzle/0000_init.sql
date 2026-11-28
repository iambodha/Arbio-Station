CREATE TABLE "auth_account" (
	"id" text PRIMARY KEY NOT NULL,
	"account_id" text NOT NULL,
	"provider_id" text NOT NULL,
	"user_id" text NOT NULL,
	"access_token" text,
	"refresh_token" text,
	"id_token" text,
	"access_token_expires_at" timestamp with time zone,
	"refresh_token_expires_at" timestamp with time zone,
	"scope" text,
	"password" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "approvals_waiting" (
	"card_id" text PRIMARY KEY NOT NULL,
	"ticket_id" text NOT NULL,
	"stream_id" text NOT NULL,
	"building_id" text,
	"approver_kind" text NOT NULL,
	"approver_team" text,
	"priority" text NOT NULL,
	"deadline" timestamp with time zone,
	"card" jsonb NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "audit_trail" (
	"position" bigint PRIMARY KEY NOT NULL,
	"stream_id" text NOT NULL,
	"ticket_id" text,
	"building_id" text,
	"actor_type" text NOT NULL,
	"actor_id" text,
	"session_id" text,
	"mfa_verified" boolean NOT NULL,
	"approved_by" text,
	"event_type" text NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "building_view" (
	"building_id" text PRIMARY KEY NOT NULL,
	"snapshot" jsonb NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "events" (
	"position" bigserial PRIMARY KEY NOT NULL,
	"stream_id" text NOT NULL,
	"seq" integer NOT NULL,
	"type" text NOT NULL,
	"payload" jsonb NOT NULL,
	"actor_type" text NOT NULL,
	"actor_id" text,
	"session_id" text,
	"mfa_verified" boolean NOT NULL,
	"approved_by" text,
	"occurred_at" timestamp with time zone NOT NULL,
	"recorded_at" timestamp with time zone DEFAULT now() NOT NULL,
	"prev_hash" char(64) NOT NULL,
	"hash" char(64) NOT NULL,
	CONSTRAINT "events_stream_seq_unique" UNIQUE("stream_id","seq"),
	CONSTRAINT "events_hash_unique" UNIQUE("hash"),
	CONSTRAINT "events_prev_hash_unique" UNIQUE("prev_hash"),
	CONSTRAINT "events_seq_positive" CHECK ("events"."seq" > 0),
	CONSTRAINT "events_actor_type_check" CHECK ("events"."actor_type" in ('staff', 'guest', 'agent', 'system', 'external')),
	CONSTRAINT "events_hash_format" CHECK ("events"."hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "events_prev_hash_format" CHECK ("events"."prev_hash" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
CREATE TABLE "personal_data" (
	"id" text PRIMARY KEY NOT NULL,
	"reservation_id" text NOT NULL,
	"kind" text NOT NULL,
	"value" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "personal_data_reservation_kind_unique" UNIQUE("reservation_id","kind"),
	CONSTRAINT "personal_data_kind_check" CHECK ("personal_data"."kind" in ('guest_name', 'guest_email', 'guest_phone'))
);
--> statement-breakpoint
CREATE TABLE "projection_checkpoints" (
	"name" text PRIMARY KEY NOT NULL,
	"position" bigint NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "auth_session" (
	"id" text PRIMARY KEY NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"token" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ip_address" text,
	"user_agent" text,
	"user_id" text NOT NULL,
	"mfa_verified" boolean DEFAULT false NOT NULL,
	CONSTRAINT "auth_session_token_unique" UNIQUE("token")
);
--> statement-breakpoint
CREATE TABLE "team_queue" (
	"team" text NOT NULL,
	"ticket_id" text NOT NULL,
	"stream_id" text NOT NULL,
	"kind" text NOT NULL,
	"title" text NOT NULL,
	"status" text NOT NULL,
	"priority" text NOT NULL,
	"assignee" text,
	"due_at" timestamp with time zone,
	"next_actor" jsonb NOT NULL,
	"building_id" text,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "team_queue_pk" PRIMARY KEY("team","ticket_id")
);
--> statement-breakpoint
CREATE TABLE "ticket_tree" (
	"ticket_id" text PRIMARY KEY NOT NULL,
	"stream_id" text NOT NULL,
	"kind" text NOT NULL,
	"parent_id" text,
	"title" text NOT NULL,
	"status" text NOT NULL,
	"priority" text NOT NULL,
	"owning_team" text NOT NULL,
	"assignee" text,
	"due_at" timestamp with time zone,
	"next_actor" jsonb,
	"building_id" text,
	"snapshot" jsonb NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "ticket_tree_kind_check" CHECK ("ticket_tree"."kind" in ('incident', 'case', 'subticket')),
	CONSTRAINT "ticket_tree_priority_check" CHECK ("ticket_tree"."priority" in ('urgent', 'high', 'medium', 'low'))
);
--> statement-breakpoint
CREATE TABLE "auth_two_factor" (
	"id" text PRIMARY KEY NOT NULL,
	"secret" text NOT NULL,
	"backup_codes" text NOT NULL,
	"user_id" text NOT NULL,
	"verified" boolean DEFAULT true,
	"failed_verification_count" integer DEFAULT 0,
	"locked_until" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "auth_user" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"email" text NOT NULL,
	"email_verified" boolean DEFAULT false NOT NULL,
	"image" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"two_factor_enabled" boolean DEFAULT false,
	"team" text,
	"role" text DEFAULT 'member' NOT NULL,
	"senior" boolean DEFAULT false NOT NULL,
	"staff_id" text,
	CONSTRAINT "auth_user_email_unique" UNIQUE("email"),
	CONSTRAINT "auth_user_staff_id_unique" UNIQUE("staff_id"),
	CONSTRAINT "auth_user_role_check" CHECK ("auth_user"."role" in ('member', 'lead'))
);
--> statement-breakpoint
CREATE TABLE "auth_verification" (
	"id" text PRIMARY KEY NOT NULL,
	"identifier" text NOT NULL,
	"value" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "auth_account" ADD CONSTRAINT "auth_account_user_id_auth_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."auth_user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_trail" ADD CONSTRAINT "audit_trail_position_events_position_fk" FOREIGN KEY ("position") REFERENCES "public"."events"("position") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "auth_session" ADD CONSTRAINT "auth_session_user_id_auth_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."auth_user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "auth_two_factor" ADD CONSTRAINT "auth_two_factor_user_id_auth_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."auth_user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "auth_account_user_idx" ON "auth_account" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "approvals_waiting_team_idx" ON "approvals_waiting" USING btree ("approver_team");--> statement-breakpoint
CREATE INDEX "approvals_waiting_ticket_idx" ON "approvals_waiting" USING btree ("ticket_id");--> statement-breakpoint
CREATE INDEX "audit_trail_ticket_idx" ON "audit_trail" USING btree ("ticket_id");--> statement-breakpoint
CREATE INDEX "audit_trail_actor_idx" ON "audit_trail" USING btree ("actor_id");--> statement-breakpoint
CREATE INDEX "audit_trail_building_idx" ON "audit_trail" USING btree ("building_id");--> statement-breakpoint
CREATE INDEX "audit_trail_stream_idx" ON "audit_trail" USING btree ("stream_id");--> statement-breakpoint
CREATE INDEX "events_occurred_at_idx" ON "events" USING btree ("occurred_at");--> statement-breakpoint
CREATE INDEX "auth_session_user_idx" ON "auth_session" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "team_queue_ticket_idx" ON "team_queue" USING btree ("ticket_id");--> statement-breakpoint
CREATE INDEX "ticket_tree_stream_idx" ON "ticket_tree" USING btree ("stream_id");--> statement-breakpoint
CREATE INDEX "ticket_tree_parent_idx" ON "ticket_tree" USING btree ("parent_id");--> statement-breakpoint
CREATE INDEX "ticket_tree_building_idx" ON "ticket_tree" USING btree ("building_id");--> statement-breakpoint
CREATE INDEX "ticket_tree_team_idx" ON "ticket_tree" USING btree ("owning_team");--> statement-breakpoint
CREATE INDEX "auth_two_factor_user_idx" ON "auth_two_factor" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "auth_two_factor_secret_idx" ON "auth_two_factor" USING btree ("secret");--> statement-breakpoint
CREATE INDEX "auth_verification_identifier_idx" ON "auth_verification" USING btree ("identifier");