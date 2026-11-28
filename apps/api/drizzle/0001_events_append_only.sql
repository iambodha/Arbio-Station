-- Custom migration: the events table is append-only (defence in depth, two layers).
--
-- 1. Privileges. The API connects as a LOGIN role that is a member of "arbio_app"
--    (create it once, e.g. CREATE ROLE arbio_api LOGIN PASSWORD '...' IN ROLE arbio_app).
--    Migrations run as the schema owner, a different role. arbio_app may only SELECT and
--    INSERT on events: no UPDATE, DELETE or TRUNCATE. audit_trail is insert-only too.
--    Read tables, personal data and auth tables are read/write for the app.
--    If the migrating role cannot create roles (some managed databases), the grants are
--    skipped with a NOTICE: create arbio_app yourself and re-run this file's DO block.
--    PGlite (dev/tests) runs as a superuser; roles work there, but superusers bypass grants,
--    so the trigger below is what protects a PGlite database.
--
-- 2. Trigger. Any UPDATE, DELETE or TRUNCATE on events raises an error, whoever runs it,
--    unless the trigger itself is dropped (only the owner can). Dropping it does not hide
--    tampering: the hash chain (verifyChain) detects edited, deleted or reordered rows.

CREATE OR REPLACE FUNCTION events_reject_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'events is append-only: % is not allowed', TG_OP
    USING ERRCODE = 'insufficient_privilege';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER events_no_update_delete
  BEFORE UPDATE OR DELETE ON events
  FOR EACH ROW EXECUTE FUNCTION events_reject_mutation();
--> statement-breakpoint
CREATE TRIGGER events_no_truncate
  BEFORE TRUNCATE ON events
  FOR EACH STATEMENT EXECUTE FUNCTION events_reject_mutation();
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'arbio_app') THEN
    BEGIN
      CREATE ROLE arbio_app NOLOGIN;
    EXCEPTION WHEN insufficient_privilege OR feature_not_supported THEN
      RAISE NOTICE 'arbio_app role could not be created; skipping GRANTs (see migration header)';
    END;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'arbio_app') THEN
    REVOKE ALL ON TABLE events FROM PUBLIC;
    REVOKE ALL ON TABLE events FROM arbio_app;
    GRANT SELECT, INSERT ON TABLE events TO arbio_app;
    GRANT USAGE, SELECT ON SEQUENCE events_position_seq TO arbio_app;

    REVOKE ALL ON TABLE audit_trail FROM arbio_app;
    GRANT SELECT, INSERT ON TABLE audit_trail TO arbio_app;

    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
      personal_data, ticket_tree, team_queue, approvals_waiting, building_view,
      projection_checkpoints,
      auth_user, auth_session, auth_account, auth_verification, auth_two_factor
    TO arbio_app;
  END IF;
END
$$;
