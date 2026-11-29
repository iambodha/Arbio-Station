-- Case tables belong to a W1 tenant (tenants.id, `ten_` + the pack organisationId). Generated
-- by drizzle-kit, then NOT VALID added by hand: every new or updated row is checked, but a
-- database that already holds case rows from before its tenant was imported still migrates
-- (run ALTER TABLE ... VALIDATE CONSTRAINT once those tenants exist).
ALTER TABLE "case_snapshots" ADD CONSTRAINT "case_snapshots_tenant_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action NOT VALID;--> statement-breakpoint
ALTER TABLE "case_work_outbox" ADD CONSTRAINT "case_work_outbox_tenant_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action NOT VALID;
