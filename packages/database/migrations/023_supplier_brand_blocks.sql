-- Allows merchants (e.g. Carlos) to disable specific vendor brands they do not carry
-- (globally across all vendors when supplier_id IS NULL, or per-supplier).
CREATE TABLE IF NOT EXISTS supplier_blocked_brands (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id  uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  supplier_id uuid REFERENCES suppliers(id) ON DELETE CASCADE,
  brand_key   text NOT NULL,
  brand_name  text NOT NULL,
  created_by  uuid,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS supplier_blocked_brands_uniq
  ON supplier_blocked_brands (
    company_id,
    COALESCE(supplier_id, '00000000-0000-0000-0000-000000000000'::uuid),
    brand_key
  );

CREATE INDEX IF NOT EXISTS supplier_blocked_brands_lookup_idx
  ON supplier_blocked_brands (company_id, brand_key);
