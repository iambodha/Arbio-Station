-- Custom migration (W1 fix, SEC-005): runtime writers (history / feedback, later live
-- conversations) vault the access secrets they find exactly like the importer, but the app role
-- has no INSERT/UPDATE on access_secrets (0005). record_access_secret() is the only write path:
-- SECURITY DEFINER, write-only (returns nothing, never reads a ciphertext back). The API seals
-- the value (AES-256-GCM, key from env) before calling it, so the database never sees plaintext.
-- On an existing id it only merges the occurrence locations, and only when the keyed
-- fingerprint matches (same value); a stored ciphertext is never replaced. Scope columns are
-- held to the tenant by the 0006/0007 references.

CREATE OR REPLACE FUNCTION record_access_secret(
  p_tenant text,
  p_secret text,
  p_kind text,
  p_origin text,
  p_reservation text,
  p_unit text,
  p_node text,
  p_valid_from timestamptz,
  p_valid_until timestamptz,
  p_status text,
  p_ciphertext text,
  p_fingerprint text,
  p_key_version integer,
  p_occurrences jsonb,
  p_lineage jsonb
) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF p_ciphertext IS NULL OR p_ciphertext NOT LIKE 'v1.%' THEN
    RAISE EXCEPTION 'record_access_secret: a sealed value is required';
  END IF;
  IF jsonb_typeof(p_occurrences) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'record_access_secret: occurrences must be an array';
  END IF;
  INSERT INTO public.access_secrets AS a (
    tenant_id, source_lineage, id, kind, origin, reservation_id, unit_id, node_id, valid_from,
    valid_until, status, value_ciphertext, value_fingerprint, key_version, occurrences
  ) VALUES (
    p_tenant, p_lineage, p_secret, p_kind, p_origin, p_reservation, p_unit, p_node, p_valid_from,
    p_valid_until, p_status, p_ciphertext, p_fingerprint, p_key_version, p_occurrences
  )
  ON CONFLICT (tenant_id, id) DO UPDATE
    SET occurrences = (
      SELECT coalesce(jsonb_agg(DISTINCT o), '[]'::jsonb)
      FROM jsonb_array_elements(a.occurrences || excluded.occurrences) AS o
    )
    WHERE a.value_fingerprint = excluded.value_fingerprint;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION record_access_secret(
  text, text, text, text, text, text, text, timestamptz, timestamptz, text, text, text, integer, jsonb, jsonb
) FROM PUBLIC;
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'arbio_app') THEN
    GRANT EXECUTE ON FUNCTION record_access_secret(
      text, text, text, text, text, text, text, timestamptz, timestamptz, text, text, text, integer, jsonb, jsonb
    ) TO arbio_app;
  END IF;
END
$$;
