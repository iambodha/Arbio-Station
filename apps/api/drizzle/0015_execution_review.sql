CREATE TABLE case_actions (tenant_id text NOT NULL, action_id text NOT NULL, case_id text NOT NULL, provider_key text NOT NULL, PRIMARY KEY (tenant_id, action_id));
--> statement-breakpoint
INSERT INTO case_actions SELECT tenant_id, a->>'id', case_id, a->>'idempotencyKey' FROM case_snapshots CROSS JOIN LATERAL jsonb_array_elements(snapshot->'actions') a;
--> statement-breakpoint
CREATE INDEX case_actions_provider_idx ON case_actions (tenant_id, provider_key);
--> statement-breakpoint
CREATE INDEX adapter_provider_idx ON adapter_effects (tenant_id, (receipt->>'adapterId'), (receipt->>'providerRef'));
--> statement-breakpoint
CREATE INDEX adapter_tool_idx ON adapter_effects (tenant_id, tool_id);
--> statement-breakpoint
CREATE INDEX adapter_reservation_idx ON adapter_effects (tenant_id, (input->>'reservationId'));
--> statement-breakpoint
CREATE INDEX adapter_lock_idx ON adapter_effects (tenant_id, (input->>'lockId'));
--> statement-breakpoint
CREATE INDEX jobs_case_idx ON jobs (tenant_id, kind, (payload->>'caseId'));
--> statement-breakpoint
CREATE INDEX jobs_finished_idx ON jobs (status, (payload->>'finishedAt'));
--> statement-breakpoint
CREATE INDEX intake_signatures_expiry_idx ON intake_signatures (expires_at);
--> statement-breakpoint
CREATE INDEX execution_intake_id_idx ON execution_intake (tenant_id, id);
--> statement-breakpoint
CREATE INDEX execution_intake_received_idx ON execution_intake (received_at);
--> statement-breakpoint
CREATE INDEX adapter_result_unit_idx ON adapter_effects (tenant_id, (receipt->'result'->>'unitId'));
--> statement-breakpoint
CREATE TABLE detector_conditions (tenant_id text NOT NULL, event_id text NOT NULL, received_at text NOT NULL, seen_at text NOT NULL, PRIMARY KEY (tenant_id, event_id));
--> statement-breakpoint
CREATE INDEX detector_conditions_seen_idx ON detector_conditions (seen_at);
--> statement-breakpoint
CREATE INDEX jobs_intake_idx ON jobs (tenant_id, kind, (payload->>'intakeId'));
--> statement-breakpoint
CREATE OR REPLACE FUNCTION reject_execution_intake_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND OLD.received_at < current_setting('arbio.execution_retention_before', true)
    AND EXISTS (SELECT 1 FROM jobs j WHERE j.tenant_id = OLD.tenant_id
      AND j.kind = 'intake_correlate' AND j.payload->>'intakeId' = OLD.id
      AND j.status IN ('completed','cancelled')
      AND j.payload->>'finishedAt' < current_setting('arbio.execution_retention_before', true)) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'execution_intake is append-only outside completed-work retention';
END;
$$;
--> statement-breakpoint
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'arbio_app') THEN
    GRANT SELECT, INSERT ON case_actions TO arbio_app;
    GRANT SELECT, INSERT, UPDATE, DELETE ON detector_conditions TO arbio_app;
    GRANT DELETE ON jobs, execution_intake TO arbio_app;
  END IF;
END $$;
--> statement-breakpoint
