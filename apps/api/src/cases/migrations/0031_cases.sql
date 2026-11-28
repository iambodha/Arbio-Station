-- W3a-owned migration; integrate via W1's migration journal, after shared evidence tables.
CREATE TABLE IF NOT EXISTS case_snapshots (
  tenant_id text NOT NULL, case_id text NOT NULL, version integer NOT NULL CHECK (version > 0),
  snapshot jsonb NOT NULL, state text NOT NULL, team text NOT NULL, assignee text,
  property_id text, building_id text, category text NOT NULL, agent_mode text NOT NULL,
  priority integer NOT NULL, sla_risk text NOT NULL, sla_due_at text,
  created_at text NOT NULL, updated_at text NOT NULL,
  PRIMARY KEY (tenant_id, case_id)
);
CREATE INDEX IF NOT EXISTS case_snapshots_queue_idx ON case_snapshots (tenant_id, team, state, updated_at, case_id);
CREATE INDEX IF NOT EXISTS case_snapshots_property_idx ON case_snapshots (tenant_id, property_id, updated_at, case_id);
CREATE INDEX IF NOT EXISTS case_snapshots_building_idx ON case_snapshots (tenant_id, building_id, updated_at, case_id);
CREATE TABLE IF NOT EXISTS case_history (
  tenant_id text NOT NULL, case_id text NOT NULL, seq integer NOT NULL CHECK (seq > 0),
  record jsonb NOT NULL, previous_hash text NOT NULL, hash text NOT NULL,
  PRIMARY KEY (tenant_id, case_id, seq),
  FOREIGN KEY (tenant_id, case_id) REFERENCES case_snapshots(tenant_id, case_id)
);
CREATE OR REPLACE FUNCTION reject_case_history_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'case_history is append-only'; END;
$$;
DROP TRIGGER IF EXISTS case_history_immutable ON case_history;
CREATE TRIGGER case_history_immutable BEFORE UPDATE OR DELETE ON case_history
FOR EACH ROW EXECUTE FUNCTION reject_case_history_mutation();
DROP TRIGGER IF EXISTS case_history_no_truncate ON case_history;
CREATE TRIGGER case_history_no_truncate BEFORE TRUNCATE ON case_history
FOR EACH STATEMENT EXECUTE FUNCTION reject_case_history_mutation();
CREATE TABLE IF NOT EXISTS case_work_outbox (
  tenant_id text NOT NULL, key text NOT NULL, case_id text NOT NULL, version integer NOT NULL,
  kind text NOT NULL CHECK (kind IN ('next_event', 'execute_action', 'reconcile_action')),
  due_at text NOT NULL, payload jsonb NOT NULL,
  status text NOT NULL CHECK (status IN ('pending', 'dispatched', 'cancelled')),
  PRIMARY KEY (tenant_id, key)
);
CREATE INDEX IF NOT EXISTS case_work_outbox_due_idx ON case_work_outbox (tenant_id, status, due_at);
CREATE TABLE IF NOT EXISTS case_problems (
  tenant_id text NOT NULL, problem_id text NOT NULL, case_id text NOT NULL,
  reservation_id text, problem jsonb NOT NULL,
  PRIMARY KEY (tenant_id, problem_id),
  FOREIGN KEY (tenant_id, case_id) REFERENCES case_snapshots(tenant_id, case_id)
);
CREATE INDEX IF NOT EXISTS case_problems_reservation_idx ON case_problems (tenant_id, reservation_id, case_id);
