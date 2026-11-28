CREATE TABLE "access_secret_reads" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"secret_id" text NOT NULL,
	"actor" jsonb NOT NULL,
	"purpose" text NOT NULL,
	"correlation_id" text,
	"read_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "access_secrets" (
	"tenant_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"source_lineage" jsonb NOT NULL,
	"id" text NOT NULL,
	"kind" text NOT NULL,
	"origin" text NOT NULL,
	"external_ref" text,
	"device_id" text,
	"reservation_id" text,
	"unit_id" text,
	"node_id" text,
	"valid_from" timestamp with time zone,
	"valid_until" timestamp with time zone,
	"status" text NOT NULL,
	"value_ciphertext" text NOT NULL,
	"value_fingerprint" text NOT NULL,
	"key_version" integer DEFAULT 1 NOT NULL,
	"occurrences" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"ordinal" integer DEFAULT 0 NOT NULL,
	"pack_record" jsonb,
	CONSTRAINT "access_secrets_pk" PRIMARY KEY("tenant_id","id"),
	CONSTRAINT "access_secrets_kind_check" CHECK ("kind" in ('access_code', 'door_code', 'keybox_code', 'locker_code', 'wifi_password')),
	CONSTRAINT "access_secrets_origin_check" CHECK ("access_secrets"."origin" in ('structured', 'detected')),
	CONSTRAINT "access_secrets_id_format" CHECK ("access_secrets"."id" ~ '^sec_[0-9a-f]{32}$')
);
--> statement-breakpoint
CREATE TABLE "contacts" (
	"tenant_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"source_lineage" jsonb NOT NULL,
	"id" text NOT NULL,
	"kind" text NOT NULL,
	"name" text NOT NULL,
	"company" text,
	"description" text,
	"parent_id" text,
	"city" text,
	"languages" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"capabilities" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"capabilities_text" text,
	"availability_text" text,
	"schedule_windows" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"reliability" jsonb,
	"channels" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"origin" text NOT NULL,
	"ordinal" integer DEFAULT 0 NOT NULL,
	"pack_record" jsonb,
	"search_vector" "tsvector" GENERATED ALWAYS AS (setweight(to_tsvector('simple'::regconfig, coalesce("name", '')), 'A') || setweight(to_tsvector('english'::regconfig, coalesce("name", '')), 'A') || setweight(to_tsvector('german'::regconfig, coalesce("name", '')), 'A') || setweight(to_tsvector('simple'::regconfig, coalesce("company", '')), 'A') || setweight(to_tsvector('english'::regconfig, coalesce("company", '')), 'A') || setweight(to_tsvector('german'::regconfig, coalesce("company", '')), 'A') || setweight(to_tsvector('simple'::regconfig, coalesce("capabilities_text", '')), 'A') || setweight(to_tsvector('english'::regconfig, coalesce("capabilities_text", '')), 'A') || setweight(to_tsvector('german'::regconfig, coalesce("capabilities_text", '')), 'A') || setweight(to_tsvector('simple'::regconfig, coalesce("description", '')), 'B') || setweight(to_tsvector('english'::regconfig, coalesce("description", '')), 'B') || setweight(to_tsvector('german'::regconfig, coalesce("description", '')), 'B') || setweight(to_tsvector('simple'::regconfig, coalesce("availability_text", '')), 'C') || setweight(to_tsvector('english'::regconfig, coalesce("availability_text", '')), 'C') || setweight(to_tsvector('german'::regconfig, coalesce("availability_text", '')), 'C') || setweight(to_tsvector('simple'::regconfig, coalesce("city", '')), 'C') || setweight(to_tsvector('english'::regconfig, coalesce("city", '')), 'C') || setweight(to_tsvector('german'::regconfig, coalesce("city", '')), 'C')) STORED,
	CONSTRAINT "contacts_pk" PRIMARY KEY("tenant_id","id"),
	CONSTRAINT "contacts_kind_check" CHECK ("kind" in ('team', 'employee', 'technician', 'cleaner', 'owner', 'tool', 'system', 'building_management', 'property_manager', 'vendor')),
	CONSTRAINT "contacts_origin_check" CHECK ("contacts"."origin" in ('people', 'point_of_contact', 'job_assignee'))
);
--> statement-breakpoint
CREATE TABLE "conversation_turns" (
	"tenant_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"source_lineage" jsonb NOT NULL,
	"id" text NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"conversation_id" text NOT NULL,
	"external_id" text,
	"ordinal" integer DEFAULT 0 NOT NULL,
	"speaker" text NOT NULL,
	"speaker_name" text,
	"is_automation" boolean DEFAULT false NOT NULL,
	"text_original" text NOT NULL,
	"language" text,
	"translation" jsonb,
	"final" boolean DEFAULT true NOT NULL,
	"attachments_text" text,
	"attachments" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"observed_at" timestamp with time zone NOT NULL,
	"accepted_at" timestamp with time zone NOT NULL,
	"pack_record" jsonb,
	"search_vector" "tsvector" GENERATED ALWAYS AS (setweight(to_tsvector('simple'::regconfig, coalesce("text_original", '')), 'B') || setweight(to_tsvector('english'::regconfig, coalesce("text_original", '')), 'B') || setweight(to_tsvector('german'::regconfig, coalesce("text_original", '')), 'B') || setweight(to_tsvector('simple'::regconfig, coalesce("attachments_text", '')), 'C') || setweight(to_tsvector('english'::regconfig, coalesce("attachments_text", '')), 'C') || setweight(to_tsvector('german'::regconfig, coalesce("attachments_text", '')), 'C') || setweight(to_tsvector('simple'::regconfig, coalesce("speaker_name", '')), 'D') || setweight(to_tsvector('english'::regconfig, coalesce("speaker_name", '')), 'D') || setweight(to_tsvector('german'::regconfig, coalesce("speaker_name", '')), 'D')) STORED,
	CONSTRAINT "conversation_turns_pk" PRIMARY KEY("tenant_id","id","revision"),
	CONSTRAINT "conversation_turns_speaker_check" CHECK ("speaker" in ('guest', 'assistant', 'staff', 'system'))
);
--> statement-breakpoint
CREATE TABLE "conversations" (
	"tenant_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"source_lineage" jsonb NOT NULL,
	"id" text NOT NULL,
	"external_id" text,
	"channel" text NOT NULL,
	"channel_detail" text,
	"status" text DEFAULT 'ended' NOT NULL,
	"reservation_id" text,
	"unit_id" text,
	"guest_id" text,
	"language" text,
	"has_unread_messages" boolean DEFAULT false NOT NULL,
	"started_at" timestamp with time zone,
	"last_turn_at" timestamp with time zone,
	"ordinal" integer DEFAULT 0 NOT NULL,
	"pack_record" jsonb,
	CONSTRAINT "conversations_pk" PRIMARY KEY("tenant_id","id"),
	CONSTRAINT "conversations_external_unique" UNIQUE("tenant_id","external_id"),
	CONSTRAINT "conversations_channel_check" CHECK ("conversations"."channel" in ('voice', 'web_chat', 'staff_copilot', 'sms', 'whatsapp', 'email', 'ota_message', 'phone'))
);
--> statement-breakpoint
CREATE TABLE "devices" (
	"tenant_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"source_lineage" jsonb NOT NULL,
	"id" text NOT NULL,
	"provider" text NOT NULL,
	"external_id" text,
	"name" text NOT NULL,
	"device_type" text NOT NULL,
	"device_kind" text,
	"has_keypad" boolean,
	"status" text NOT NULL,
	"battery_level" integer,
	"lock_state" text,
	"last_seen_at" timestamp with time zone,
	"node_ids" text[] DEFAULT '{}'::text[] NOT NULL,
	"served_unit_ids" text[] DEFAULT '{}'::text[] NOT NULL,
	"ordinal" integer DEFAULT 0 NOT NULL,
	"pack_record" jsonb,
	CONSTRAINT "devices_pk" PRIMARY KEY("tenant_id","id")
);
--> statement-breakpoint
CREATE TABLE "emails" (
	"tenant_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"source_lineage" jsonb NOT NULL,
	"id" text NOT NULL,
	"received_at" timestamp with time zone NOT NULL,
	"from_name" text,
	"from_email" text,
	"subject" text NOT NULL,
	"body" text NOT NULL,
	"read" boolean DEFAULT false NOT NULL,
	"mailbox" text,
	"resolved_property_id" text,
	"resolved_building_id" text,
	"resolved_unit_id" text,
	"ordinal" integer DEFAULT 0 NOT NULL,
	"pack_record" jsonb,
	"search_vector" "tsvector" GENERATED ALWAYS AS (setweight(to_tsvector('simple'::regconfig, coalesce("subject", '')), 'A') || setweight(to_tsvector('english'::regconfig, coalesce("subject", '')), 'A') || setweight(to_tsvector('german'::regconfig, coalesce("subject", '')), 'A') || setweight(to_tsvector('simple'::regconfig, coalesce("body", '')), 'B') || setweight(to_tsvector('english'::regconfig, coalesce("body", '')), 'B') || setweight(to_tsvector('german'::regconfig, coalesce("body", '')), 'B') || setweight(to_tsvector('simple'::regconfig, coalesce("from_name", '')), 'C') || setweight(to_tsvector('english'::regconfig, coalesce("from_name", '')), 'C') || setweight(to_tsvector('german'::regconfig, coalesce("from_name", '')), 'C')) STORED,
	CONSTRAINT "emails_pk" PRIMARY KEY("tenant_id","id")
);
--> statement-breakpoint
CREATE TABLE "eval_situations" (
	"tenant_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"source_lineage" jsonb NOT NULL,
	"id" text NOT NULL,
	"title" text NOT NULL,
	"ordinal" integer DEFAULT 0 NOT NULL,
	"pack_record" jsonb,
	CONSTRAINT "eval_situations_pk" PRIMARY KEY("tenant_id","id")
);
--> statement-breakpoint
CREATE TABLE "evidence" (
	"tenant_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"source_lineage" jsonb NOT NULL,
	"id" text NOT NULL,
	"source_id" text NOT NULL,
	"source_type" text NOT NULL,
	"visibility" text NOT NULL,
	"ai_eligible" boolean DEFAULT true NOT NULL,
	"freshness_state" text DEFAULT 'current' NOT NULL,
	"title" text NOT NULL,
	"excerpt" text NOT NULL,
	"start_offset" integer,
	"end_offset" integer,
	"path" text,
	"source_timestamp" timestamp with time zone,
	"captured_at" timestamp with time zone NOT NULL,
	"content_hash" text NOT NULL,
	"verified_outcome" boolean,
	"authority" double precision DEFAULT 1 NOT NULL,
	"reservation_id" text,
	"unit_ids" text[] DEFAULT '{}'::text[] NOT NULL,
	"anchor_ids" text[] DEFAULT '{}'::text[] NOT NULL,
	"search_vector" "tsvector" GENERATED ALWAYS AS (setweight(to_tsvector('simple'::regconfig, coalesce("title", '')), 'A') || setweight(to_tsvector('english'::regconfig, coalesce("title", '')), 'A') || setweight(to_tsvector('german'::regconfig, coalesce("title", '')), 'A') || setweight(to_tsvector('simple'::regconfig, coalesce("excerpt", '')), 'B') || setweight(to_tsvector('english'::regconfig, coalesce("excerpt", '')), 'B') || setweight(to_tsvector('german'::regconfig, coalesce("excerpt", '')), 'B')) STORED,
	CONSTRAINT "evidence_pk" PRIMARY KEY("tenant_id","id"),
	CONSTRAINT "evidence_visibility_check" CHECK ("visibility" in ('guest', 'staff', 'restricted')),
	CONSTRAINT "evidence_freshness_check" CHECK ("freshness_state" in ('current', 'stale_suspected', 'superseded'))
);
--> statement-breakpoint
CREATE TABLE "evidence_links" (
	"tenant_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"source_lineage" jsonb NOT NULL,
	"id" text NOT NULL,
	"evidence_id" text NOT NULL,
	"target_kind" text NOT NULL,
	"target_id" text NOT NULL,
	"relation" text NOT NULL,
	"score" double precision,
	"rank" integer,
	"relevance_reason" text NOT NULL,
	"retrieval_method" text NOT NULL,
	"run_id" text,
	"query" text,
	"created_by" jsonb NOT NULL,
	CONSTRAINT "evidence_links_pk" PRIMARY KEY("tenant_id","id"),
	CONSTRAINT "evidence_links_target_unique" UNIQUE("tenant_id","evidence_id","target_kind","target_id","relation"),
	CONSTRAINT "evidence_links_relation_check" CHECK ("evidence_links"."relation" in ('supports', 'contradicts', 'context', 'cited')),
	CONSTRAINT "evidence_links_target_check" CHECK ("evidence_links"."target_kind" in ('case', 'problem', 'action', 'approval', 'run', 'resolution', 'claim'))
);
--> statement-breakpoint
CREATE TABLE "feedback" (
	"tenant_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"source_lineage" jsonb NOT NULL,
	"id" text NOT NULL,
	"case_id" text,
	"run_id" text,
	"target_kind" text NOT NULL,
	"target_id" text NOT NULL,
	"category" text NOT NULL,
	"original_recommendation" text,
	"correction" text NOT NULL,
	"rationale" text NOT NULL,
	"created_by" jsonb NOT NULL,
	"later_outcome" jsonb,
	"source_id" text NOT NULL,
	"search_vector" "tsvector" GENERATED ALWAYS AS (setweight(to_tsvector('simple'::regconfig, coalesce("rationale", '')), 'A') || setweight(to_tsvector('english'::regconfig, coalesce("rationale", '')), 'A') || setweight(to_tsvector('german'::regconfig, coalesce("rationale", '')), 'A') || setweight(to_tsvector('simple'::regconfig, coalesce("correction", '')), 'A') || setweight(to_tsvector('english'::regconfig, coalesce("correction", '')), 'A') || setweight(to_tsvector('german'::regconfig, coalesce("correction", '')), 'A') || setweight(to_tsvector('simple'::regconfig, coalesce("original_recommendation", '')), 'C') || setweight(to_tsvector('english'::regconfig, coalesce("original_recommendation", '')), 'C') || setweight(to_tsvector('german'::regconfig, coalesce("original_recommendation", '')), 'C')) STORED,
	CONSTRAINT "feedback_pk" PRIMARY KEY("tenant_id","id")
);
--> statement-breakpoint
CREATE TABLE "guests" (
	"tenant_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"source_lineage" jsonb NOT NULL,
	"id" text NOT NULL,
	"full_name" text,
	"first_name" text,
	"last_name" text,
	"email" text,
	"phone" text,
	"preferred_language" text,
	"country" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "guests_pk" PRIMARY KEY("tenant_id","id")
);
--> statement-breakpoint
CREATE TABLE "historical_resolutions" (
	"tenant_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"source_lineage" jsonb NOT NULL,
	"id" text NOT NULL,
	"resolution_id" text,
	"case_id" text,
	"problem_id" text,
	"category" text NOT NULL,
	"object_label" text,
	"symptom" text NOT NULL,
	"problem_signature" text NOT NULL,
	"summary" text NOT NULL,
	"outcome" text NOT NULL,
	"verified" boolean NOT NULL,
	"verification_method" text,
	"attempted_actions" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"attempted_actions_text" text,
	"occurred_at" timestamp with time zone NOT NULL,
	"time_to_resolve_minutes" integer,
	"cost_minor" integer,
	"cost_currency" text,
	"reservation_id" text,
	"unit_id" text,
	"building_id" text,
	"property_id" text,
	"device_id" text,
	"contact_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"work_order_id" text,
	"source_id" text NOT NULL,
	"search_vector" "tsvector" GENERATED ALWAYS AS (setweight(to_tsvector('simple'::regconfig, coalesce("problem_signature", '')), 'A') || setweight(to_tsvector('english'::regconfig, coalesce("problem_signature", '')), 'A') || setweight(to_tsvector('german'::regconfig, coalesce("problem_signature", '')), 'A') || setweight(to_tsvector('simple'::regconfig, coalesce("category", '')), 'A') || setweight(to_tsvector('english'::regconfig, coalesce("category", '')), 'A') || setweight(to_tsvector('german'::regconfig, coalesce("category", '')), 'A') || setweight(to_tsvector('simple'::regconfig, coalesce("symptom", '')), 'A') || setweight(to_tsvector('english'::regconfig, coalesce("symptom", '')), 'A') || setweight(to_tsvector('german'::regconfig, coalesce("symptom", '')), 'A') || setweight(to_tsvector('simple'::regconfig, coalesce("summary", '')), 'B') || setweight(to_tsvector('english'::regconfig, coalesce("summary", '')), 'B') || setweight(to_tsvector('german'::regconfig, coalesce("summary", '')), 'B') || setweight(to_tsvector('simple'::regconfig, coalesce("attempted_actions_text", '')), 'C') || setweight(to_tsvector('english'::regconfig, coalesce("attempted_actions_text", '')), 'C') || setweight(to_tsvector('german'::regconfig, coalesce("attempted_actions_text", '')), 'C') || setweight(to_tsvector('simple'::regconfig, coalesce("verification_method", '')), 'D') || setweight(to_tsvector('english'::regconfig, coalesce("verification_method", '')), 'D') || setweight(to_tsvector('german'::regconfig, coalesce("verification_method", '')), 'D')) STORED,
	CONSTRAINT "historical_resolutions_pk" PRIMARY KEY("tenant_id","id"),
	CONSTRAINT "historical_resolutions_resolution_unique" UNIQUE("tenant_id","resolution_id"),
	CONSTRAINT "historical_resolutions_outcome_check" CHECK ("historical_resolutions"."outcome" in ('resolved', 'not_resolved', 'unknown'))
);
--> statement-breakpoint
CREATE TABLE "import_runs" (
	"tenant_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"source_lineage" jsonb NOT NULL,
	"id" text NOT NULL,
	"snapshot_at" timestamp with time zone NOT NULL,
	"pack_checksum" text NOT NULL,
	"meta" jsonb NOT NULL,
	"file_checksums" jsonb NOT NULL,
	CONSTRAINT "import_runs_pk" PRIMARY KEY("tenant_id","id")
);
--> statement-breakpoint
CREATE TABLE "knowledge_articles" (
	"tenant_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"source_lineage" jsonb NOT NULL,
	"id" text NOT NULL,
	"status" text NOT NULL,
	"ai_eligible" boolean NOT NULL,
	"visibility" text NOT NULL,
	"freshness_state" text DEFAULT 'current' NOT NULL,
	"freshness_reason" text,
	"current_revision" integer NOT NULL,
	"title" text NOT NULL,
	"ordinal" integer DEFAULT 0 NOT NULL,
	"pack_record" jsonb,
	CONSTRAINT "knowledge_articles_pk" PRIMARY KEY("tenant_id","id"),
	CONSTRAINT "knowledge_articles_visibility_check" CHECK ("visibility" in ('guest', 'staff', 'restricted')),
	CONSTRAINT "knowledge_articles_freshness_check" CHECK ("freshness_state" in ('current', 'stale_suspected', 'superseded'))
);
--> statement-breakpoint
CREATE TABLE "knowledge_links" (
	"tenant_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"source_lineage" jsonb NOT NULL,
	"article_id" text NOT NULL,
	"resource_id" text NOT NULL,
	"resource_type" text NOT NULL,
	"link_mode" text NOT NULL,
	CONSTRAINT "knowledge_links_pk" PRIMARY KEY("tenant_id","article_id","resource_id")
);
--> statement-breakpoint
CREATE TABLE "knowledge_revisions" (
	"tenant_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"source_lineage" jsonb NOT NULL,
	"article_id" text NOT NULL,
	"revision" integer NOT NULL,
	"title" text NOT NULL,
	"summary" text,
	"tags_text" text DEFAULT '' NOT NULL,
	"body" text NOT NULL,
	"authored_at" timestamp with time zone NOT NULL,
	"authored_by" text,
	"effective_from" timestamp with time zone,
	"effective_until" timestamp with time zone,
	"superseded_by_revision" integer,
	"search_vector" "tsvector" GENERATED ALWAYS AS (setweight(to_tsvector('simple'::regconfig, coalesce("title", '')), 'A') || setweight(to_tsvector('english'::regconfig, coalesce("title", '')), 'A') || setweight(to_tsvector('german'::regconfig, coalesce("title", '')), 'A') || setweight(to_tsvector('simple'::regconfig, coalesce("tags_text", '')), 'A') || setweight(to_tsvector('english'::regconfig, coalesce("tags_text", '')), 'A') || setweight(to_tsvector('german'::regconfig, coalesce("tags_text", '')), 'A') || setweight(to_tsvector('simple'::regconfig, coalesce("summary", '')), 'B') || setweight(to_tsvector('english'::regconfig, coalesce("summary", '')), 'B') || setweight(to_tsvector('german'::regconfig, coalesce("summary", '')), 'B') || setweight(to_tsvector('simple'::regconfig, coalesce("body", '')), 'B') || setweight(to_tsvector('english'::regconfig, coalesce("body", '')), 'B') || setweight(to_tsvector('german'::regconfig, coalesce("body", '')), 'B')) STORED,
	CONSTRAINT "knowledge_revisions_pk" PRIMARY KEY("tenant_id","article_id","revision")
);
--> statement-breakpoint
CREATE TABLE "properties" (
	"tenant_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"source_lineage" jsonb NOT NULL,
	"id" text NOT NULL,
	"layer" text NOT NULL,
	"parent_id" text,
	"pms_id" text NOT NULL,
	"id_reference" text NOT NULL,
	"name" text NOT NULL,
	"sku" text,
	"city_name" text,
	"country_code" text,
	"time_zone" text NOT NULL,
	"full_address" text,
	"public_address" text,
	"zip_code" text,
	"street_key" text,
	"operational_notes" text,
	"check_in_hints" text,
	"house_rules" jsonb,
	"access_steps" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"faqs" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"ordinal" integer DEFAULT 0 NOT NULL,
	"pack_record" jsonb,
	"search_vector" "tsvector" GENERATED ALWAYS AS (setweight(to_tsvector('simple'::regconfig, coalesce("name", '')), 'A') || setweight(to_tsvector('english'::regconfig, coalesce("name", '')), 'A') || setweight(to_tsvector('german'::regconfig, coalesce("name", '')), 'A') || setweight(to_tsvector('simple'::regconfig, coalesce("id_reference", '')), 'A') || setweight(to_tsvector('english'::regconfig, coalesce("id_reference", '')), 'A') || setweight(to_tsvector('german'::regconfig, coalesce("id_reference", '')), 'A') || setweight(to_tsvector('simple'::regconfig, coalesce("sku", '')), 'A') || setweight(to_tsvector('english'::regconfig, coalesce("sku", '')), 'A') || setweight(to_tsvector('german'::regconfig, coalesce("sku", '')), 'A') || setweight(to_tsvector('simple'::regconfig, coalesce("full_address", '')), 'A') || setweight(to_tsvector('english'::regconfig, coalesce("full_address", '')), 'A') || setweight(to_tsvector('german'::regconfig, coalesce("full_address", '')), 'A') || setweight(to_tsvector('simple'::regconfig, coalesce("zip_code", '')), 'A') || setweight(to_tsvector('english'::regconfig, coalesce("zip_code", '')), 'A') || setweight(to_tsvector('german'::regconfig, coalesce("zip_code", '')), 'A') || setweight(to_tsvector('simple'::regconfig, coalesce("operational_notes", '')), 'B') || setweight(to_tsvector('english'::regconfig, coalesce("operational_notes", '')), 'B') || setweight(to_tsvector('german'::regconfig, coalesce("operational_notes", '')), 'B') || setweight(to_tsvector('simple'::regconfig, coalesce("check_in_hints", '')), 'B') || setweight(to_tsvector('english'::regconfig, coalesce("check_in_hints", '')), 'B') || setweight(to_tsvector('german'::regconfig, coalesce("check_in_hints", '')), 'B')) STORED,
	CONSTRAINT "properties_pk" PRIMARY KEY("tenant_id","id"),
	CONSTRAINT "properties_tenant_pms_unique" UNIQUE("tenant_id","pms_id"),
	CONSTRAINT "properties_layer_check" CHECK ("properties"."layer" in ('city', 'property', 'building'))
);
--> statement-breakpoint
CREATE TABLE "property_contacts" (
	"tenant_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"source_lineage" jsonb NOT NULL,
	"node_id" text NOT NULL,
	"contact_id" text NOT NULL,
	"role" text NOT NULL,
	CONSTRAINT "property_contacts_pk" PRIMARY KEY("tenant_id","node_id","contact_id","role")
);
--> statement-breakpoint
CREATE TABLE "reservations" (
	"tenant_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"source_lineage" jsonb NOT NULL,
	"id" text NOT NULL,
	"unit_id" text NOT NULL,
	"guest_id" text,
	"external_id" text,
	"channel_name" text NOT NULL,
	"channel_reservation_id" text,
	"lifecycle_state" text NOT NULL,
	"payment_state" text NOT NULL,
	"arrival_date" date NOT NULL,
	"departure_date" date NOT NULL,
	"check_in_time" text NOT NULL,
	"check_out_time" text NOT NULL,
	"check_in_at" timestamp with time zone NOT NULL,
	"check_out_at" timestamp with time zone NOT NULL,
	"time_zone" text NOT NULL,
	"adults" integer NOT NULL,
	"children" integer NOT NULL,
	"infants" integer NOT NULL,
	"pets" integer NOT NULL,
	"total_price_minor" integer,
	"total_paid_minor" integer,
	"currency" text,
	"cancellation_policy" text,
	"language" text,
	"reservation_created_at" timestamp with time zone,
	"cancelled_at" timestamp with time zone,
	"guest_notes" text,
	"ordinal" integer DEFAULT 0 NOT NULL,
	"pack_record" jsonb,
	"guest_pii" jsonb,
	CONSTRAINT "reservations_pk" PRIMARY KEY("tenant_id","id")
);
--> statement-breakpoint
CREATE TABLE "sources" (
	"tenant_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"source_lineage" jsonb NOT NULL,
	"id" text NOT NULL,
	"source_type" text NOT NULL,
	"system" text NOT NULL,
	"external_ref" text,
	"title" text NOT NULL,
	"visibility" text NOT NULL,
	"ai_eligible" boolean DEFAULT true NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"effective_from" timestamp with time zone,
	"effective_until" timestamp with time zone,
	"superseded_by" text,
	"freshness_state" text DEFAULT 'current' NOT NULL,
	"source_timestamp" timestamp with time zone,
	"captured_at" timestamp with time zone NOT NULL,
	"content_hash" text NOT NULL,
	"record_table" text NOT NULL,
	"record_id" text NOT NULL,
	"reservation_id" text,
	"unit_ids" text[] DEFAULT '{}'::text[] NOT NULL,
	"anchor_ids" text[] DEFAULT '{}'::text[] NOT NULL,
	"content" jsonb NOT NULL,
	"redactions" jsonb DEFAULT '[]'::jsonb NOT NULL,
	CONSTRAINT "sources_pk" PRIMARY KEY("tenant_id","id"),
	CONSTRAINT "sources_record_unique" UNIQUE("tenant_id","record_table","record_id"),
	CONSTRAINT "sources_visibility_check" CHECK ("visibility" in ('guest', 'staff', 'restricted')),
	CONSTRAINT "sources_freshness_check" CHECK ("freshness_state" in ('current', 'stale_suspected', 'superseded')),
	CONSTRAINT "sources_content_hash_format" CHECK ("sources"."content_hash" ~ '^sha256:[0-9a-f]{64}$')
);
--> statement-breakpoint
CREATE TABLE "tenants" (
	"id" text PRIMARY KEY NOT NULL,
	"slug" text NOT NULL,
	"name" text NOT NULL,
	"external_org_id" text,
	"default_timezone" text NOT NULL,
	"default_language" text NOT NULL,
	"runtime_mode" text DEFAULT 'simulation' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"source_lineage" jsonb NOT NULL,
	CONSTRAINT "tenants_slug_unique" UNIQUE("slug"),
	CONSTRAINT "tenants_external_org_unique" UNIQUE("external_org_id"),
	CONSTRAINT "tenants_id_format" CHECK ("tenants"."id" ~ '^ten_[0-9a-z]{8,40}$'),
	CONSTRAINT "tenants_runtime_mode_check" CHECK ("tenants"."runtime_mode" in ('simulation', 'sandbox', 'live'))
);
--> statement-breakpoint
CREATE TABLE "unit_equipment" (
	"tenant_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"source_lineage" jsonb NOT NULL,
	"id" text NOT NULL,
	"unit_id" text NOT NULL,
	"item_type" text NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"location" text,
	"brand" text,
	"model" text,
	"status" text NOT NULL,
	"status_note" text,
	"availability_type" text,
	"is_on_demand" boolean DEFAULT false NOT NULL,
	"suppressed" boolean DEFAULT false NOT NULL,
	"notes" text,
	"instructions" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"ordinal" integer DEFAULT 0 NOT NULL,
	"search_vector" "tsvector" GENERATED ALWAYS AS (setweight(to_tsvector('simple'::regconfig, coalesce("name", '')), 'A') || setweight(to_tsvector('english'::regconfig, coalesce("name", '')), 'A') || setweight(to_tsvector('german'::regconfig, coalesce("name", '')), 'A') || setweight(to_tsvector('simple'::regconfig, coalesce("status_note", '')), 'B') || setweight(to_tsvector('english'::regconfig, coalesce("status_note", '')), 'B') || setweight(to_tsvector('german'::regconfig, coalesce("status_note", '')), 'B') || setweight(to_tsvector('simple'::regconfig, coalesce("notes", '')), 'B') || setweight(to_tsvector('english'::regconfig, coalesce("notes", '')), 'B') || setweight(to_tsvector('german'::regconfig, coalesce("notes", '')), 'B') || setweight(to_tsvector('simple'::regconfig, coalesce("description", '')), 'C') || setweight(to_tsvector('english'::regconfig, coalesce("description", '')), 'C') || setweight(to_tsvector('german'::regconfig, coalesce("description", '')), 'C') || setweight(to_tsvector('simple'::regconfig, coalesce("location", '')), 'C') || setweight(to_tsvector('english'::regconfig, coalesce("location", '')), 'C') || setweight(to_tsvector('german'::regconfig, coalesce("location", '')), 'C')) STORED,
	CONSTRAINT "unit_equipment_pk" PRIMARY KEY("tenant_id","id"),
	CONSTRAINT "unit_equipment_status_check" CHECK ("unit_equipment"."status" in ('operational', 'out_of_order', 'maintenance', 'not_available', 'to_be_replaced'))
);
--> statement-breakpoint
CREATE TABLE "units" (
	"tenant_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"source_lineage" jsonb NOT NULL,
	"id" text NOT NULL,
	"building_id" text NOT NULL,
	"property_id" text NOT NULL,
	"city_id" text NOT NULL,
	"pms_id" text NOT NULL,
	"id_reference" text NOT NULL,
	"listing_numeric_id" integer,
	"sku" text,
	"name" text NOT NULL,
	"headline" text,
	"description" text,
	"unit_number" text,
	"unit_type" text NOT NULL,
	"floor" integer,
	"location_in_building" text,
	"max_occupancy" integer NOT NULL,
	"bedrooms" integer NOT NULL,
	"max_pets_allowed" integer NOT NULL,
	"time_zone" text NOT NULL,
	"wifi_ssid" text,
	"wifi_secret_id" text,
	"operational_notes" text,
	"technical" jsonb,
	"facilities" jsonb,
	"faqs" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"access_steps" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"source_updated_at" timestamp with time zone,
	"ordinal" integer DEFAULT 0 NOT NULL,
	"pack_record" jsonb,
	"search_vector" "tsvector" GENERATED ALWAYS AS (setweight(to_tsvector('simple'::regconfig, coalesce("name", '')), 'A') || setweight(to_tsvector('english'::regconfig, coalesce("name", '')), 'A') || setweight(to_tsvector('german'::regconfig, coalesce("name", '')), 'A') || setweight(to_tsvector('simple'::regconfig, coalesce("id_reference", '')), 'A') || setweight(to_tsvector('english'::regconfig, coalesce("id_reference", '')), 'A') || setweight(to_tsvector('german'::regconfig, coalesce("id_reference", '')), 'A') || setweight(to_tsvector('simple'::regconfig, coalesce("unit_number", '')), 'A') || setweight(to_tsvector('english'::regconfig, coalesce("unit_number", '')), 'A') || setweight(to_tsvector('german'::regconfig, coalesce("unit_number", '')), 'A') || setweight(to_tsvector('simple'::regconfig, coalesce("sku", '')), 'A') || setweight(to_tsvector('english'::regconfig, coalesce("sku", '')), 'A') || setweight(to_tsvector('german'::regconfig, coalesce("sku", '')), 'A') || setweight(to_tsvector('simple'::regconfig, coalesce("operational_notes", '')), 'B') || setweight(to_tsvector('english'::regconfig, coalesce("operational_notes", '')), 'B') || setweight(to_tsvector('german'::regconfig, coalesce("operational_notes", '')), 'B') || setweight(to_tsvector('simple'::regconfig, coalesce("headline", '')), 'C') || setweight(to_tsvector('english'::regconfig, coalesce("headline", '')), 'C') || setweight(to_tsvector('german'::regconfig, coalesce("headline", '')), 'C') || setweight(to_tsvector('simple'::regconfig, coalesce("description", '')), 'C') || setweight(to_tsvector('english'::regconfig, coalesce("description", '')), 'C') || setweight(to_tsvector('german'::regconfig, coalesce("description", '')), 'C') || setweight(to_tsvector('simple'::regconfig, coalesce("location_in_building", '')), 'D') || setweight(to_tsvector('english'::regconfig, coalesce("location_in_building", '')), 'D') || setweight(to_tsvector('german'::regconfig, coalesce("location_in_building", '')), 'D')) STORED,
	CONSTRAINT "units_pk" PRIMARY KEY("tenant_id","id"),
	CONSTRAINT "units_tenant_pms_unique" UNIQUE("tenant_id","pms_id")
);
--> statement-breakpoint
CREATE TABLE "work_order_assignees" (
	"tenant_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"source_lineage" jsonb NOT NULL,
	"work_order_id" text NOT NULL,
	"contact_id" text NOT NULL,
	CONSTRAINT "work_order_assignees_pk" PRIMARY KEY("tenant_id","work_order_id","contact_id")
);
--> statement-breakpoint
CREATE TABLE "work_orders" (
	"tenant_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"source_lineage" jsonb NOT NULL,
	"id" text NOT NULL,
	"kind" text NOT NULL,
	"department" text NOT NULL,
	"name" text NOT NULL,
	"status" text NOT NULL,
	"status_name" text,
	"work_state" text NOT NULL,
	"scheduled_date" date,
	"scheduled_time" text,
	"scheduled_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"unit_id" text NOT NULL,
	"reservation_id" text,
	"building_id" text,
	"property_id" text,
	"assignee_names" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"notes" text,
	"ordinal" integer DEFAULT 0 NOT NULL,
	"pack_record" jsonb,
	"search_vector" "tsvector" GENERATED ALWAYS AS (setweight(to_tsvector('simple'::regconfig, coalesce("name", '')), 'A') || setweight(to_tsvector('english'::regconfig, coalesce("name", '')), 'A') || setweight(to_tsvector('german'::regconfig, coalesce("name", '')), 'A') || setweight(to_tsvector('simple'::regconfig, coalesce("notes", '')), 'B') || setweight(to_tsvector('english'::regconfig, coalesce("notes", '')), 'B') || setweight(to_tsvector('german'::regconfig, coalesce("notes", '')), 'B') || setweight(to_tsvector('simple'::regconfig, coalesce("department", '')), 'C') || setweight(to_tsvector('english'::regconfig, coalesce("department", '')), 'C') || setweight(to_tsvector('german'::regconfig, coalesce("department", '')), 'C')) STORED,
	CONSTRAINT "work_orders_pk" PRIMARY KEY("tenant_id","id"),
	CONSTRAINT "work_orders_kind_check" CHECK ("work_orders"."kind" in ('cleaning', 'repair')),
	CONSTRAINT "work_orders_state_check" CHECK ("work_orders"."work_state" in ('done', 'scheduled', 'unscheduled'))
);
--> statement-breakpoint
ALTER TABLE "access_secrets" ADD CONSTRAINT "access_secrets_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contacts" ADD CONSTRAINT "contacts_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversation_turns" ADD CONSTRAINT "conversation_turns_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversation_turns" ADD CONSTRAINT "conversation_turns_conversation_fk" FOREIGN KEY ("tenant_id","conversation_id") REFERENCES "public"."conversations"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_reservation_fk" FOREIGN KEY ("tenant_id","reservation_id") REFERENCES "public"."reservations"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "devices" ADD CONSTRAINT "devices_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "emails" ADD CONSTRAINT "emails_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "eval_situations" ADD CONSTRAINT "eval_situations_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "evidence" ADD CONSTRAINT "evidence_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "evidence" ADD CONSTRAINT "evidence_source_fk" FOREIGN KEY ("tenant_id","source_id") REFERENCES "public"."sources"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "evidence_links" ADD CONSTRAINT "evidence_links_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "evidence_links" ADD CONSTRAINT "evidence_links_evidence_fk" FOREIGN KEY ("tenant_id","evidence_id") REFERENCES "public"."evidence"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feedback" ADD CONSTRAINT "feedback_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "guests" ADD CONSTRAINT "guests_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "historical_resolutions" ADD CONSTRAINT "historical_resolutions_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_runs" ADD CONSTRAINT "import_runs_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge_articles" ADD CONSTRAINT "knowledge_articles_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge_links" ADD CONSTRAINT "knowledge_links_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge_links" ADD CONSTRAINT "knowledge_links_article_fk" FOREIGN KEY ("tenant_id","article_id") REFERENCES "public"."knowledge_articles"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge_revisions" ADD CONSTRAINT "knowledge_revisions_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge_revisions" ADD CONSTRAINT "knowledge_revisions_article_fk" FOREIGN KEY ("tenant_id","article_id") REFERENCES "public"."knowledge_articles"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "properties" ADD CONSTRAINT "properties_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "properties" ADD CONSTRAINT "properties_parent_fk" FOREIGN KEY ("tenant_id","parent_id") REFERENCES "public"."properties"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "property_contacts" ADD CONSTRAINT "property_contacts_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "property_contacts" ADD CONSTRAINT "property_contacts_contact_fk" FOREIGN KEY ("tenant_id","contact_id") REFERENCES "public"."contacts"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reservations" ADD CONSTRAINT "reservations_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reservations" ADD CONSTRAINT "reservations_unit_fk" FOREIGN KEY ("tenant_id","unit_id") REFERENCES "public"."units"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reservations" ADD CONSTRAINT "reservations_guest_fk" FOREIGN KEY ("tenant_id","guest_id") REFERENCES "public"."guests"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sources" ADD CONSTRAINT "sources_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "unit_equipment" ADD CONSTRAINT "unit_equipment_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "unit_equipment" ADD CONSTRAINT "unit_equipment_unit_fk" FOREIGN KEY ("tenant_id","unit_id") REFERENCES "public"."units"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "units" ADD CONSTRAINT "units_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "units" ADD CONSTRAINT "units_building_fk" FOREIGN KEY ("tenant_id","building_id") REFERENCES "public"."properties"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_order_assignees" ADD CONSTRAINT "work_order_assignees_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_order_assignees" ADD CONSTRAINT "work_order_assignees_order_fk" FOREIGN KEY ("tenant_id","work_order_id") REFERENCES "public"."work_orders"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_order_assignees" ADD CONSTRAINT "work_order_assignees_contact_fk" FOREIGN KEY ("tenant_id","contact_id") REFERENCES "public"."contacts"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_orders" ADD CONSTRAINT "work_orders_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_orders" ADD CONSTRAINT "work_orders_unit_fk" FOREIGN KEY ("tenant_id","unit_id") REFERENCES "public"."units"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_orders" ADD CONSTRAINT "work_orders_reservation_fk" FOREIGN KEY ("tenant_id","reservation_id") REFERENCES "public"."reservations"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "access_secret_reads_secret_idx" ON "access_secret_reads" USING btree ("tenant_id","secret_id");--> statement-breakpoint
CREATE INDEX "access_secrets_reservation_idx" ON "access_secrets" USING btree ("tenant_id","reservation_id");--> statement-breakpoint
CREATE INDEX "access_secrets_fingerprint_idx" ON "access_secrets" USING btree ("tenant_id","value_fingerprint");--> statement-breakpoint
CREATE INDEX "contacts_kind_idx" ON "contacts" USING btree ("tenant_id","kind");--> statement-breakpoint
CREATE INDEX "contacts_search_gin_idx" ON "contacts" USING gin ("search_vector");--> statement-breakpoint
CREATE INDEX "conversation_turns_conversation_idx" ON "conversation_turns" USING btree ("tenant_id","conversation_id","ordinal");--> statement-breakpoint
CREATE INDEX "conversation_turns_search_gin_idx" ON "conversation_turns" USING gin ("search_vector");--> statement-breakpoint
CREATE INDEX "conversations_reservation_idx" ON "conversations" USING btree ("tenant_id","reservation_id");--> statement-breakpoint
CREATE INDEX "conversations_unit_idx" ON "conversations" USING btree ("tenant_id","unit_id");--> statement-breakpoint
CREATE INDEX "emails_property_idx" ON "emails" USING btree ("tenant_id","resolved_property_id");--> statement-breakpoint
CREATE INDEX "emails_search_gin_idx" ON "emails" USING gin ("search_vector");--> statement-breakpoint
CREATE INDEX "evidence_source_idx" ON "evidence" USING btree ("tenant_id","source_id");--> statement-breakpoint
CREATE INDEX "evidence_anchor_gin_idx" ON "evidence" USING gin ("anchor_ids");--> statement-breakpoint
CREATE INDEX "evidence_search_gin_idx" ON "evidence" USING gin ("search_vector");--> statement-breakpoint
CREATE INDEX "evidence_links_target_idx" ON "evidence_links" USING btree ("tenant_id","target_kind","target_id");--> statement-breakpoint
CREATE INDEX "feedback_case_idx" ON "feedback" USING btree ("tenant_id","case_id");--> statement-breakpoint
CREATE INDEX "feedback_run_idx" ON "feedback" USING btree ("tenant_id","run_id");--> statement-breakpoint
CREATE INDEX "feedback_search_gin_idx" ON "feedback" USING gin ("search_vector");--> statement-breakpoint
CREATE INDEX "guests_email_idx" ON "guests" USING btree ("tenant_id",lower("email"));--> statement-breakpoint
CREATE INDEX "historical_resolutions_unit_idx" ON "historical_resolutions" USING btree ("tenant_id","unit_id");--> statement-breakpoint
CREATE INDEX "historical_resolutions_search_gin_idx" ON "historical_resolutions" USING gin ("search_vector");--> statement-breakpoint
CREATE INDEX "knowledge_links_resource_idx" ON "knowledge_links" USING btree ("tenant_id","resource_id");--> statement-breakpoint
CREATE INDEX "knowledge_revisions_search_gin_idx" ON "knowledge_revisions" USING gin ("search_vector");--> statement-breakpoint
CREATE INDEX "properties_parent_idx" ON "properties" USING btree ("tenant_id","parent_id");--> statement-breakpoint
CREATE INDEX "properties_search_gin_idx" ON "properties" USING gin ("search_vector");--> statement-breakpoint
CREATE INDEX "reservations_unit_stay_idx" ON "reservations" USING btree ("tenant_id","unit_id","check_in_at");--> statement-breakpoint
CREATE INDEX "reservations_guest_idx" ON "reservations" USING btree ("tenant_id","guest_id");--> statement-breakpoint
CREATE INDEX "unit_equipment_unit_idx" ON "unit_equipment" USING btree ("tenant_id","unit_id");--> statement-breakpoint
CREATE INDEX "units_building_idx" ON "units" USING btree ("tenant_id","building_id");--> statement-breakpoint
CREATE INDEX "units_search_gin_idx" ON "units" USING gin ("search_vector");--> statement-breakpoint
CREATE INDEX "work_orders_unit_idx" ON "work_orders" USING btree ("tenant_id","unit_id");--> statement-breakpoint
CREATE INDEX "work_orders_reservation_idx" ON "work_orders" USING btree ("tenant_id","reservation_id");--> statement-breakpoint
CREATE INDEX "work_orders_search_gin_idx" ON "work_orders" USING gin ("search_vector");