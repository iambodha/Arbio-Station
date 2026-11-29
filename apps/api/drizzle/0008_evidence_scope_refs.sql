-- Custom migration (W1 fix): tenant-scoped references that a plain composite foreign key cannot
-- express (0007 adds the plain ones).
--
-- 1. Polymorphic node references (a property-hierarchy node OR a unit): access_secrets.node_id
--    and property_contacts.node_id must name a row of the SAME tenant in properties or units.
-- 2. The units.wifi_secret_id -> access_secrets cycle (the vault row also references its unit):
--    a composite foreign key, DEFERRABLE INITIALLY DEFERRED, checked at commit. The importer
--    writes both inside one transaction.

CREATE OR REPLACE FUNCTION evidence_assert_node_ref() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_id text := to_jsonb(NEW) ->> TG_ARGV[0];
BEGIN
  IF v_id IS NULL THEN
    RETURN NEW;
  END IF;
  IF EXISTS (SELECT 1 FROM public.properties p WHERE p.tenant_id = NEW.tenant_id AND p.id = v_id)
     OR EXISTS (SELECT 1 FROM public.units u WHERE u.tenant_id = NEW.tenant_id AND u.id = v_id) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION '%.% must reference a property node or unit of the same tenant', TG_TABLE_NAME, TG_ARGV[0]
    USING ERRCODE = 'foreign_key_violation';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER access_secrets_node_ref
  BEFORE INSERT OR UPDATE OF tenant_id, node_id ON access_secrets
  FOR EACH ROW EXECUTE FUNCTION evidence_assert_node_ref('node_id');
--> statement-breakpoint
CREATE TRIGGER property_contacts_node_ref
  BEFORE INSERT OR UPDATE OF tenant_id, node_id ON property_contacts
  FOR EACH ROW EXECUTE FUNCTION evidence_assert_node_ref('node_id');
--> statement-breakpoint
ALTER TABLE "units" ADD CONSTRAINT "units_wifi_secret_fk"
  FOREIGN KEY ("tenant_id","wifi_secret_id") REFERENCES "public"."access_secrets"("tenant_id","id")
  DEFERRABLE INITIALLY DEFERRED;
