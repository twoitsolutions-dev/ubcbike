-- Register HLC (Hawley-Lambert Cycling) supplier for every company and backfill default sync schedules.
INSERT INTO suppliers (company_id, code, name, connector, methods, notes)
SELECT
  c.id,
  'HLC',
  'HLC (Hawley-Lambert Cycling)',
  'hlc',
  ARRAY['api']::text[],
  'UBC active dealer account — HLC REST API v4.1 (catalog, wholesale/MAP/MSRP pricing, warehouse inventory, orders & tracking).'
FROM companies c
ON CONFLICT (company_id, code) DO NOTHING;

INSERT INTO supplier_sync_schedules (company_id, supplier_id, stream, interval_minutes, max_silence_hours)
SELECT s.company_id, s.id, c.stream, c.interval_minutes, c.max_silence_hours
FROM suppliers s
CROSS JOIN (
  VALUES
    ('availability', 20,   2),
    ('costs',        540,  24),
    ('content',      1440, 48),
    ('full_catalog', NULL, 48)
) AS c(stream, interval_minutes, max_silence_hours)
WHERE s.code = 'HLC'
ON CONFLICT (company_id, supplier_id, stream) DO NOTHING;
