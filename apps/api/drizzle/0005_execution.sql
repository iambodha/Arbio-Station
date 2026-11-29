CREATE TABLE jobs (
 tenant_id text NOT NULL, id text NOT NULL, kind text NOT NULL, payload jsonb NOT NULL,
 status text NOT NULL CHECK (status IN ('pending','running','completed','failed','cancelled')),
 attempts integer NOT NULL DEFAULT 0, lease_until text, lease_token text,
 idempotency_key text NOT NULL, next_run_at text NOT NULL, last_error text,
 PRIMARY KEY (tenant_id,id), CONSTRAINT jobs_tenant_id_idempotency_key_unique UNIQUE (tenant_id,idempotency_key)
);
--> statement-breakpoint
CREATE INDEX jobs_due_idx ON jobs(status,next_run_at);
--> statement-breakpoint
CREATE UNIQUE INDEX jobs_intake_running_idx ON jobs(tenant_id) WHERE kind = 'intake_correlate' AND status = 'running';
--> statement-breakpoint
CREATE TABLE adapter_effects (
 tenant_id text NOT NULL, key text NOT NULL, tool_id text NOT NULL, receipt jsonb NOT NULL, input jsonb NOT NULL,
 PRIMARY KEY (tenant_id,key)
);
--> statement-breakpoint
CREATE TABLE execution_intake (
 tenant_id text NOT NULL, client_id text NOT NULL, event_id text NOT NULL, id text NOT NULL,
 kind text NOT NULL, received_at text NOT NULL, payload jsonb NOT NULL, digest text NOT NULL,
 PRIMARY KEY (tenant_id,client_id,event_id)
);
--> statement-breakpoint
CREATE TABLE intake_signatures (digest text PRIMARY KEY, expires_at text NOT NULL);
--> statement-breakpoint
CREATE TABLE intake_rate_limits (key_id text PRIMARY KEY, bucket integer NOT NULL, count integer NOT NULL);
--> statement-breakpoint

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'arbio_app') THEN
    GRANT SELECT, INSERT, UPDATE ON jobs, adapter_effects TO arbio_app;
    GRANT SELECT, INSERT ON execution_intake TO arbio_app;
    GRANT SELECT, INSERT, DELETE ON intake_signatures TO arbio_app;
    GRANT SELECT, INSERT, UPDATE ON intake_rate_limits TO arbio_app;
  END IF;
END
$$;
--> statement-breakpoint
CREATE FUNCTION reject_execution_intake_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'execution_intake is append-only';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER execution_intake_immutable BEFORE UPDATE OR DELETE ON execution_intake
FOR EACH ROW EXECUTE FUNCTION reject_execution_intake_mutation();
--> statement-breakpoint
CREATE TRIGGER execution_intake_no_truncate BEFORE TRUNCATE ON execution_intake
FOR EACH STATEMENT EXECUTE FUNCTION reject_execution_intake_mutation();
