CREATE TABLE "guest_notification_reads" (
	"tenant_id" text NOT NULL,
	"reservation_id" text NOT NULL,
	"notification_id" text NOT NULL,
	"read_at" timestamp with time zone NOT NULL,
	CONSTRAINT "guest_notification_reads_pk" PRIMARY KEY("tenant_id","reservation_id","notification_id")
);
--> statement-breakpoint
CREATE TABLE "guest_requests" (
	"tenant_id" text NOT NULL,
	"id" text NOT NULL,
	"reservation_id" text NOT NULL,
	"kind" text NOT NULL,
	"status" text NOT NULL,
	"details" jsonb NOT NULL,
	"quote" jsonb,
	"case_id" text,
	"conversation_id" text,
	"turn_id" text,
	"idempotency_key" text NOT NULL,
	"body_hash" text NOT NULL,
	"submitted_at" timestamp with time zone NOT NULL,
	"decided_at" timestamp with time zone,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "guest_requests_pk" PRIMARY KEY("tenant_id","id"),
	CONSTRAINT "guest_requests_idempotency_unique" UNIQUE("tenant_id","reservation_id","idempotency_key"),
	CONSTRAINT "guest_requests_id_format" CHECK ("guest_requests"."id" ~ '^req_[0-9a-z]{8,40}$'),
	CONSTRAINT "guest_requests_kind_check" CHECK ("kind" in ('late_checkout', 'early_checkin', 'extend_stay', 'extra_cleaning', 'item_request', 'parking', 'other')),
	CONSTRAINT "guest_requests_status_check" CHECK ("status" in ('submitted', 'reviewing', 'approved', 'declined', 'cancelled'))
);
--> statement-breakpoint
ALTER TABLE "guest_notification_reads" ADD CONSTRAINT "guest_notification_reads_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "guest_notification_reads" ADD CONSTRAINT "guest_notification_reads_reservation_fk" FOREIGN KEY ("tenant_id","reservation_id") REFERENCES "public"."reservations"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "guest_requests" ADD CONSTRAINT "guest_requests_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "guest_requests" ADD CONSTRAINT "guest_requests_reservation_fk" FOREIGN KEY ("tenant_id","reservation_id") REFERENCES "public"."reservations"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "guest_requests_reservation_idx" ON "guest_requests" USING btree ("tenant_id","reservation_id","submitted_at");--> statement-breakpoint
-- Custom (W6 guest portal): app-role privileges, same pattern as 0004/0006 (PGlite bypasses grants).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'arbio_app') THEN
    GRANT SELECT, INSERT, UPDATE ON TABLE guest_requests TO arbio_app;
    GRANT SELECT, INSERT, UPDATE ON TABLE guest_notification_reads TO arbio_app;
  END IF;
END
$$;
