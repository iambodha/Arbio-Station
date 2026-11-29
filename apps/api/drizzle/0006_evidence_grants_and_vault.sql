-- Custom migration (W1 evidence layer): privileges for the app role, the access-secret vault
-- reader and the append-only vault read audit. See 0001 for the role model (arbio_app is the
-- group role of the API's LOGIN role; migrations and the pack importer run as the owner).
--
-- Vault (SEC-005): the app role may read every access_secrets column EXCEPT value_ciphertext.
-- The only way to get a ciphertext is reveal_access_secret(), a SECURITY DEFINER function that
-- records who asked and why in access_secret_reads (append-only) in the same statement.
-- Decryption happens in the API (key from env), so the database alone never yields a code.
-- PGlite runs as a superuser (grants are bypassed there); the API code path always goes
-- through the function, and the column grants are tested under SET ROLE arbio_app.

CREATE OR REPLACE FUNCTION audit_reject_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is append-only: % is not allowed', TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'insufficient_privilege';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER access_secret_reads_no_update_delete
  BEFORE UPDATE OR DELETE ON access_secret_reads
  FOR EACH ROW EXECUTE FUNCTION audit_reject_mutation();
--> statement-breakpoint
CREATE TRIGGER access_secret_reads_no_truncate
  BEFORE TRUNCATE ON access_secret_reads
  FOR EACH STATEMENT EXECUTE FUNCTION audit_reject_mutation();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION reveal_access_secret(
  p_tenant text,
  p_secret text,
  p_actor jsonb,
  p_purpose text,
  p_correlation text
) RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_ciphertext text;
BEGIN
  IF p_purpose IS NULL OR length(trim(p_purpose)) = 0 THEN
    RAISE EXCEPTION 'reveal_access_secret: a purpose is required';
  END IF;
  IF p_actor IS NULL OR NOT (p_actor ? 'kind') THEN
    RAISE EXCEPTION 'reveal_access_secret: an actor is required';
  END IF;
  INSERT INTO public.access_secret_reads (tenant_id, secret_id, actor, purpose, correlation_id)
    VALUES (p_tenant, p_secret, p_actor, p_purpose, p_correlation);
  SELECT value_ciphertext INTO v_ciphertext
    FROM public.access_secrets
    WHERE tenant_id = p_tenant AND id = p_secret;
  RETURN v_ciphertext;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION reveal_access_secret(text, text, jsonb, text, text) FROM PUBLIC;
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'arbio_app') THEN
    BEGIN
      CREATE ROLE arbio_app NOLOGIN;
    EXCEPTION WHEN insufficient_privilege OR feature_not_supported THEN
      RAISE NOTICE 'arbio_app role could not be created; skipping GRANTs (see 0001 header)';
    END;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'arbio_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
      tenants, import_runs, properties, units, unit_equipment, guests, reservations,
      conversations, conversation_turns, contacts, property_contacts, work_orders,
      work_order_assignees, devices, knowledge_articles, knowledge_revisions, knowledge_links,
      emails, eval_situations, sources, evidence, evidence_links, historical_resolutions,
      feedback
    TO arbio_app;

    REVOKE ALL ON TABLE access_secrets FROM PUBLIC;
    REVOKE ALL ON TABLE access_secrets FROM arbio_app;
    GRANT SELECT (
      tenant_id, created_at, source_lineage, id, kind, origin, external_ref, device_id,
      reservation_id, unit_id, node_id, valid_from, valid_until, status, value_fingerprint,
      key_version, occurrences, ordinal, pack_record
    ) ON TABLE access_secrets TO arbio_app;

    REVOKE ALL ON TABLE access_secret_reads FROM PUBLIC;
    REVOKE ALL ON TABLE access_secret_reads FROM arbio_app;
    GRANT SELECT ON TABLE access_secret_reads TO arbio_app;

    GRANT EXECUTE ON FUNCTION reveal_access_secret(text, text, jsonb, text, text) TO arbio_app;
  END IF;
END
$$;
