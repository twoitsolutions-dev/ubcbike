import { audit, logError } from './audit.js';
import { getSettings } from './catalog.js';
import type { AppContext } from './context.js';

/**
 * Keeps the storefront filter tags of the Workstand-owned store in sync with Lightspeed (update_only).
 * The theme's "Shop Location" filter, the In-Stock collections and the card availability label depend on:
 *   ubc-tampa-stock / ubc-alafia-stock  → product has Lightspeed stock in that store
 *   brand-<vendor handle>               → brand filter (in-stock products)
 *   price-under-50 | price-50-200 | price-200-1000 | price-1000-plus → price filter (in-stock products)
 * Only these tags are ever added/removed; every other tag (Workstand's, Carlos's) is left alone.
 * Safety: if more than half of the store tags would be removed at once, removals are skipped and alerted.
 */
export const STORE_TAGS: Record<string, string> = { '1': 'ubc-tampa-stock', '2': 'ubc-alafia-stock' };
const PRICE_TAGS = ['price-under-50', 'price-50-200', 'price-200-1000', 'price-1000-plus'];

/** Maps Shopify / Workstand productType to the exact UBC Smart Collection `dept-*` tags. */
const PRODUCT_TYPE_TO_DEPTS: Record<string, string[]> = {
  // Bikes
  electric_bikes: ['dept-bikes', 'dept-electric-bikes'],
  ebikes: ['dept-bikes', 'dept-electric-bikes'],
  electric_bike: ['dept-bikes', 'dept-electric-bikes'],
  road_bikes: ['dept-bikes', 'dept-road-bikes'],
  road_bike: ['dept-bikes', 'dept-road-bikes'],
  gravel_bikes: ['dept-bikes', 'dept-road-bikes'],
  gravel_bike: ['dept-bikes', 'dept-road-bikes'],
  mountain_bikes: ['dept-bikes', 'dept-mountain-bikes'],
  mountain_bike: ['dept-bikes', 'dept-mountain-bikes'],
  hybrid_bikes: ['dept-bikes', 'dept-hybrid-bikes'],
  hybrid_bike: ['dept-bikes', 'dept-hybrid-bikes'],
  urban_bike: ['dept-bikes', 'dept-hybrid-bikes'],
  urban_bikes: ['dept-bikes', 'dept-hybrid-bikes'],
  'commuter_&_urban_bikes': ['dept-bikes', 'dept-hybrid-bikes'],
  commuter_and_urban_bikes: ['dept-bikes', 'dept-hybrid-bikes'],
  comfort_bikes: ['dept-bikes', 'dept-hybrid-bikes'],
  cruiser_bikes: ['dept-bikes', 'dept-hybrid-bikes'],
  kids_bikes: ['dept-bikes', 'dept-kids-bikes'],
  childrens_bikes: ['dept-bikes', 'dept-kids-bikes'],
  childrens_bike: ['dept-bikes', 'dept-kids-bikes'],
  bmx_bikes: ['dept-bikes', 'dept-kids-bikes'],
  trikes: ['dept-bikes', 'dept-trikes'],
  trike: ['dept-bikes', 'dept-trikes'],
  tricycles: ['dept-bikes', 'dept-trikes'],
  other_bikes: ['dept-bikes', 'dept-trikes'],
  // Helmets, Apparel, Shoes, Eyewear
  helmets: ['dept-accessories', 'dept-helmets'],
  safety_accessories: ['dept-accessories', 'dept-helmets'],
  clothing: ['dept-clothing'],
  apparel: ['dept-clothing'],
  'apparel_&_footwear': ['dept-clothing'],
  apparel_and_footwear: ['dept-clothing'],
  apparel_accessories: ['dept-clothing'],
  outerwear: ['dept-clothing'],
  socks: ['dept-clothing'],
  gloves: ['dept-clothing'],
  short_sleeve_jerseys: ['dept-clothing'],
  'cycling_shorts_&_bottoms': ['dept-clothing'],
  cycling_shorts_and_bottoms: ['dept-clothing'],
  shoes: ['dept-clothing', 'dept-shoes'],
  cycling_shoes: ['dept-clothing', 'dept-shoes'],
  shoes_parts_and_accessories: ['dept-clothing', 'dept-shoes'],
  'shoes_parts_&_accessories': ['dept-clothing', 'dept-shoes'],
  eyewear: ['dept-accessories', 'dept-eyewear'],
  sunglasses: ['dept-accessories', 'dept-eyewear'],
  // Tires & Tubes
  tires: ['dept-parts', 'dept-tires-tubes'],
  road_tires: ['dept-parts', 'dept-tires-tubes'],
  tubes: ['dept-parts', 'dept-tires-tubes', 'dept-tubes'],
  'tires_&_tubes': ['dept-parts', 'dept-tires-tubes'],
  'tires_&_tubes_accessories': ['dept-parts', 'dept-tires-tubes'],
  tires_and_tubes_accessories: ['dept-parts', 'dept-tires-tubes'],
  // Pedals
  pedals: ['dept-parts', 'dept-pedals'],
  pedal_parts_and_accessories: ['dept-parts', 'dept-pedals'],
  'pedal_parts_&_accessories': ['dept-parts', 'dept-pedals'],
  // Parts, Drivetrain, Cockpit & Wheels
  parts_other: ['dept-parts'],
  'parts_&_components': ['dept-parts'],
  other_components: ['dept-parts'],
  saddles: ['dept-parts'],
  mountain_saddles: ['dept-parts'],
  'grips_&_tape': ['dept-parts'],
  grips_and_tape: ['dept-parts'],
  groupsets: ['dept-parts'],
  cranksets: ['dept-parts'],
  'brakes_&_levers': ['dept-parts'],
  'cassettes_&_freewheels': ['dept-parts'],
  chains: ['dept-parts'],
  chain_parts: ['dept-parts'],
  wheels: ['dept-parts'],
  'wheels_&_hubs': ['dept-parts'],
  chainrings: ['dept-parts'],
  derailleurs: ['dept-parts'],
  bottom_brackets: ['dept-parts'],
  stems: ['dept-parts'],
  frames: ['dept-parts'],
  forks: ['dept-parts'],
  disc_brakes_adaptors_mounting_brackets: ['dept-parts'],
  disc_brake_rotor: ['dept-parts'],
  brake_lever_parts_and_accessories: ['dept-parts'],
  hub_axles_and_nuts: ['dept-parts'],
  shock_service_kits: ['dept-parts'],
  cassettes_and_freewheels_parts: ['dept-parts'],
  brake_parts: ['dept-parts'],
  bottom_brackets_parts: ['dept-parts'],
  rear_derailleurs_parts: ['dept-parts'],
  front_derailleurs_parts: ['dept-parts'],
  cables: ['dept-parts'],
  crankset_parts: ['dept-parts'],
  crankset_parts_and_accessories: ['dept-parts'],
  stems_parts: ['dept-parts'],
  bike_wheel_parts: ['dept-parts'],
  bike_wheels: ['dept-parts'],
  wheel_hubs: ['dept-parts'],
  seatposts: ['dept-parts'],
  chainring_parts: ['dept-parts'],
  handlebar_tape: ['dept-parts'],
  handlebar_grips: ['dept-parts'],
  handlebars: ['dept-parts'],
  shifters: ['dept-parts'],
  bar_ends: ['dept-parts'],
  headsets: ['dept-parts'],
  group_sets: ['dept-parts'],
  electronic_parts_and_accessories: ['dept-parts'],
  // Hydration & Bottles
  bottles_and_cages: ['dept-accessories', 'dept-hydration', 'dept-bottles-cages'],
  'water_bottles_&_cages': ['dept-accessories', 'dept-hydration', 'dept-bottles-cages'],
  hydration: ['dept-accessories', 'dept-hydration', 'dept-bottles-cages'],
  'hydration_&_nutrition': ['dept-accessories', 'dept-hydration', 'dept-bottles-cages'],
  hydration_packs: ['dept-accessories', 'dept-hydration'],
  hydration_parts_and_accessories: ['dept-accessories', 'dept-hydration'],
  nutrition: ['dept-accessories', 'dept-hydration'],
  chews: ['dept-accessories', 'dept-hydration'],
  // Tools, Pumps & Bike Care
  lubes_and_cleaners: ['dept-accessories', 'dept-tools'],
  'lubes_&_cleaners': ['dept-accessories', 'dept-tools'],
  'cleaner_&_polish': ['dept-accessories', 'dept-tools'],
  'cleaners_/_bike_wash_/_polishes': ['dept-accessories', 'dept-tools'],
  'tools_&_workshop': ['dept-accessories', 'dept-tools'],
  'tools_&_maintenance': ['dept-accessories', 'dept-tools'],
  tools_and_workstands: ['dept-accessories', 'dept-tools'],
  'tools_&_workstands': ['dept-accessories', 'dept-tools'],
  pumps: ['dept-accessories', 'dept-tools'],
  'pumps_&_inflation': ['dept-accessories', 'dept-tools'],
  tire_levers: ['dept-accessories', 'dept-tools'],
  'cassette_&_freewheel_tools': ['dept-accessories', 'dept-tools'],
  chain_tools: ['dept-accessories', 'dept-tools'],
  hex_sets: ['dept-accessories', 'dept-tools'],
  hex_wrenches: ['dept-accessories', 'dept-tools'],
  // Accessories, Lights, Racks & Locks
  lighting: ['dept-accessories', 'dept-lights-locks'],
  lighting_accessories: ['dept-accessories', 'dept-lights-locks'],
  lighting_parts_accessories: ['dept-accessories', 'dept-lights-locks'],
  'locks_&_security': ['dept-accessories', 'dept-lights-locks'],
  mirrors: ['dept-accessories'],
  baskets: ['dept-accessories'],
  fenders: ['dept-accessories'],
  bike_locks: ['dept-accessories', 'dept-lights-locks'],
  cable_locks: ['dept-accessories', 'dept-lights-locks'],
  chain_locks: ['dept-accessories', 'dept-lights-locks'],
  u_locks_sets: ['dept-accessories', 'dept-lights-locks'],
  'packs_&_baskets': ['dept-accessories', 'dept-lights-locks'],
  'bags_&_packs': ['dept-accessories', 'dept-lights-locks'],
  accessories: ['dept-accessories'],
  'accessories_&_gear': ['dept-accessories'],
  other_accessories: ['dept-accessories'],
  racks: ['dept-accessories'],
  indoor_accessories: ['dept-accessories'],
  parts_and_accessories_for_packs_racks_and_baskets: ['dept-accessories'],
  car_rack_parts_and_accessories: ['dept-accessories'],
  car_racks: ['dept-accessories'],
  phone_accessories: ['dept-accessories'],
  electronic_accessories: ['dept-accessories'],
  electronics: ['dept-accessories'],
  watches: ['dept-accessories'],
  speed_sensor_and_foot_pods: ['dept-accessories'],
  computers_parts_and_accessories: ['dept-accessories'],
  childrens_bike_accessories: ['dept-accessories'],
  "children's_bike_accessories": ['dept-accessories'],
  child_seats: ['dept-accessories'],
  body_care: ['dept-accessories'],
  'electric/gas_motor_kits': ['dept-accessories'],
  'media/resources': ['dept-accessories'],
  recumbent: ['dept-accessories'],
  safety: ['dept-accessories'],
  storage: ['dept-accessories'],
  storage_accessories: ['dept-accessories'],
  'trailers/strollers': ['dept-accessories'],
  travel_cases: ['dept-accessories'],
  'protective/armor': ['dept-clothing'],
  running: ['dept-clothing'],
  'shirts/tops_(casual)': ['dept-clothing'],
  'shorts/bottoms_(casual)': ['dept-clothing'],
  undergarments: ['dept-clothing'],
  long_sleeve_jerseys: ['dept-clothing'],
  cyclocross_bikes: ['dept-bikes', 'dept-road-bikes'],
  bmx_components: ['dept-parts'],
  'shift/brake_combinations': ['dept-parts'],
  shocks: ['dept-parts'],
};

/** Maps any raw/generic/Workstand productType + title into an exact SHOP menu sub-collection productType for new products. */
export function normalizeMenuProductType(productType: string, title?: string): string {
  const raw = String(productType || '').trim();
  const low = raw.toLowerCase();
  const t = String(title || '').toLowerCase();
  const direct: Record<string, string> = {
    'cassettes & freewheels parts': 'Cassettes & Freewheels',
    parts_other: 'Other Components',
    'bags & packs': 'Packs & Baskets',
    'wheels & hubs': 'Wheels',
    'chain parts': 'Chains',
    'rear derailleurs parts': 'Derailleurs',
    bar_ends: 'Bar Ends',
    brake_parts: 'Brakes & Levers',
    car_racks: 'Car Racks',
    lighting_accessories: 'Lighting',
    mountain_bike: 'Mountain Bikes',
    road_bike: 'Road Bikes',
    electric_bikes: 'Electric Bikes',
    childrens_bike: 'Kids Bikes',
    handlebar_tape: 'Grips & Tape',
    handlebar_grips: 'Grips & Tape',
    saddles: 'Saddles',
    tubes: 'Tubes',
    tires: 'Tires',
  };
  if (direct[low]) return direct[low];
  if (!low || low === 'parts & components' || low === 'other components') {
    if (/\b(groupset)\b/i.test(t)) return 'Groupsets';
    if (/\b(derailleur|hanger)\b/i.test(t)) return 'Derailleurs';
    if (/\b(brake|rotor|pad|caliper|lever)\b/i.test(t)) return 'Brakes & Levers';
    if (/\b(pedal|cleat)\b/i.test(t)) return 'Pedals';
    if (/\b(cassette|freewheel|cog)\b/i.test(t)) return 'Cassettes & Freewheels';
    if (/\b(chainring)\b/i.test(t)) return 'Chainrings';
    if (/\b(chain)\b/i.test(t) && !/\bchainring|guard|guide|catcher\b/i.test(t)) return 'Chains';
    if (/\b(crank)\b/i.test(t)) return 'Cranksets';
    if (/\b(shifter)\b/i.test(t)) return 'Shifters';
    if (/\b(bottom\s+bracket)\b/i.test(t)) return 'Bottom Brackets';
    if (/\b(saddle)\b/i.test(t)) return 'Saddles';
    if (/\b(seatpost|dropper)\b/i.test(t)) return 'Seatposts';
    if (/\b(handlebar)\b/i.test(t) && !/\btape|grip\b/i.test(t)) return 'Handlebars';
    if (/\b(grip|tape)\b/i.test(t)) return 'Grips & Tape';
    if (/\b(stem)\b/i.test(t)) return 'Stems';
    if (/\b(headset)\b/i.test(t)) return 'Headsets';
    if (/\b(cable|housing)\b/i.test(t)) return 'Cables';
    if (/\b(wheel|rim|hub|spoke)\b/i.test(t)) return 'Wheels';
    if (/\b(tire)\b/i.test(t)) return 'Tires';
    if (/\b(tube)\b/i.test(t)) return 'Tubes';
    return 'Other Components';
  }
  if (low === 'accessories & gear' || low === 'accessories') {
    if (/\b(hitch|trunk|roof|tailgate\s+pad|bike\s+rack)\b/i.test(t) && !/\bpannier\b/i.test(t)) return 'Car Racks';
    if (/\b(lock|u-lock|cable\s+lock)\b/i.test(t)) return 'Locks & Security';
    if (/\b(headlight|taillight|bike\s+light)\b/i.test(t)) return 'Lighting';
    if (/\b(pump|inflator|co2)\b/i.test(t)) return 'Pumps & Inflation';
    if (/\b(fender|mudguard)\b/i.test(t)) return 'Fenders';
    if (/\b(bag|pannier|basket|pack)\b/i.test(t)) return 'Packs & Baskets';
    if (/\b(gps|computer|sensor|radar)\b/i.test(t)) return 'Electronics';
    if (/\b(helmet)\b/i.test(t)) return 'Helmets';
    if (/\b(bottle|cage|hydration)\b/i.test(t)) return 'Hydration';
    if (/\b(tool|wrench|lube|cleaner)\b/i.test(t)) return 'Tools & Maintenance';
    return 'Other Accessories';
  }
  if (low === 'apparel & footwear' || low === 'clothing') {
    if (/\b(guard|armor|protector)\b/i.test(t)) return 'Protective/Armor';
    if (/\b(glove|mitt)\b/i.test(t)) return 'Gloves';
    if (/\b(short|bib|liner|tight|pant)\b/i.test(t)) return 'Cycling Shorts & Bottoms';
    if (/\b(sock)\b/i.test(t)) return 'Socks';
    if (/\b(jacket|vest|outerwear)\b/i.test(t)) return 'Outerwear';
    if (/\b(jersey|shirt|tee)\b/i.test(t)) return 'Short Sleeve Jerseys';
    if (/\b(shoe|cleat)\b/i.test(t)) return 'Cycling Shoes';
    return 'Apparel Accessories';
  }
  return raw;
}

const TRIKE_NON_BIKE_RE = /\b(rack|adapter|kit|liner|basket|canopy|cover|tire|tube|saddle|seat|pedal|wheel|brake|hub|fender|chain|cable|support\s+bar)\b/i;
const NON_BIKE_PART_RE = /\b(groupset|derailleur|shifter|cassette|chain|crankset|crank\s*arm|chainring|pedal|saddle|seatpost|handlebar|stem|grip|tape|brake|rotor|pad|caliper|lever|fork|shock|wheel|rim|hub|spoke|tire|tube|cable|housing|axle|skewer|headset|bearing|spacer|clamp|support\s+bar)\b/i;
const NON_BIKE_ACC_RE = /\b(rack|ramp|basket|fender|bag|pannier|lock|light|bell|mirror|bottle|cage|pump|tool|stand|kickstand|cover|canopy|charger|mount|bracket|adapter|kit|liner)\b/i;

export function deptTagsForProductType(productType: string, title?: string): string[] {
  const titleStr = String(title || '').trim();
  if (titleStr && /\btrikes?\b|\btricycles?\b/i.test(titleStr) && !TRIKE_NON_BIKE_RE.test(titleStr) && !NON_BIKE_PART_RE.test(titleStr) && !NON_BIKE_ACC_RE.test(titleStr)) {
    return ['dept-bikes', 'dept-trikes'];
  }
  const key = String(productType || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (!key) return [];
  const isGenericAcc = key === 'accessories' || key === 'other_accessories' || key === 'accessories_&_gear' || key === 'accessories_and_gear';
  if (isGenericAcc && titleStr && NON_BIKE_PART_RE.test(titleStr) && !NON_BIKE_ACC_RE.test(titleStr)) {
    return ['dept-parts'];
  }
  const mapped = PRODUCT_TYPE_TO_DEPTS[key];
  if (mapped) {
    if (mapped.includes('dept-bikes') && titleStr) {
      if (NON_BIKE_PART_RE.test(titleStr)) return ['dept-parts'];
      if (NON_BIKE_ACC_RE.test(titleStr)) return ['dept-accessories'];
    }
    return mapped;
  }
  if (key.includes('helmet')) return ['dept-accessories', 'dept-helmets'];
  if (key.includes('tube')) return ['dept-parts', 'dept-tires-tubes', 'dept-tubes'];
  if (key.includes('tire')) return ['dept-parts', 'dept-tires-tubes'];
  if (key.includes('pedal')) return ['dept-parts', 'dept-pedals'];
  if (key.includes('shoe')) return ['dept-clothing', 'dept-shoes'];
  if (key.includes('eyewear') || key.includes('sunglass')) return ['dept-accessories', 'dept-eyewear'];
  if (key.includes('lube') || key.includes('clean') || key.includes('tool') || key.includes('pump')) return ['dept-accessories', 'dept-tools'];
  if (key.includes('bottle') || key.includes('hydrat') || key.includes('nutrit')) return ['dept-accessories', 'dept-hydration'];
  if (key.includes('part') || key.includes('component') || key.includes('chain') || key.includes('brake') || key.includes('derailleur') || key.includes('wheel') || key.includes('handlebar') || key.includes('saddle')) return ['dept-parts'];
  if (key.includes('accessor') || key.includes('light') || key.includes('lock') || key.includes('rack') || key.includes('bag')) return ['dept-accessories'];
  return [];
}

export function handleize(str: string): string {
  return String(str || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/['"’]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export function priceTag(cents: number): string | null {
  const p = cents / 100;
  if (!(p > 0)) return null;
  if (p < 50) return 'price-under-50';
  if (p < 200) return 'price-50-200';
  if (p < 1000) return 'price-200-1000';
  return 'price-1000-plus';
}

export async function syncStoreTagsJob(ctx: AppContext, companyId: string) {
  if (ctx.config.env.SHOPIFY_SYNC_MODE !== 'update_only') return { skipped: 'not update_only' };
  const shop = String(ctx.config.env.SHOPIFY_SHOP_DOMAIN ?? '').toLowerCase();

  // Lightspeed stock per Shopify product and store (a product is "in Tampa" if any linked variant has stock there).
  const rows = await ctx.pool.query<{ pid: string; shop_id: string | null; qty: number }>(
    `SELECT l.shopify_product_id AS pid, lo.lightspeed_shop_id AS shop_id, COALESCE(sum(il.on_hand), 0)::int AS qty
     FROM shopify_variant_links l
     LEFT JOIN inventory_levels il ON il.variant_id = l.variant_id
     LEFT JOIN locations lo ON lo.id = il.location_id
     WHERE l.company_id = $1 AND l.shop_domain = $2
     GROUP BY 1, 2`,
    [companyId, shop],
  );
  const stockBy = new Map<string, Record<string, number>>();
  for (const r of rows.rows) {
    const m = stockBy.get(r.pid) ?? {};
    if (r.shop_id) m[r.shop_id] = (m[r.shop_id] ?? 0) + r.qty;
    stockBy.set(r.pid, m);
  }

  const settings = await getSettings(ctx.pool, companyId);
  const specialOrderRes = await ctx.pool.query<{ pid: string; vid: string }>(
    `SELECT DISTINCT l.shopify_product_id AS pid, l.variant_id AS vid
     FROM shopify_variant_links l
     JOIN variants v ON v.id = l.variant_id
     JOIN products p ON p.id = v.product_id
     JOIN supplier_offers so ON so.variant_id = v.id AND so.company_id = l.company_id
     JOIN suppliers s ON s.id = so.supplier_id
     WHERE l.company_id = $1 AND l.shop_domain = $2
       AND p.status <> 'hidden'
       AND s.code IN ('QBP', 'JBI', 'HLC', 'SPECIALIZED')
       AND so.qty_available > $3
       AND so.reported_at >= now() - ($4::int * interval '1 hour')
       AND NOT EXISTS (
         SELECT 1 FROM supplier_blocked_brands b
         WHERE b.company_id = l.company_id
           AND (b.supplier_id IS NULL OR b.supplier_id = so.supplier_id)
           AND b.brand_key = lower(trim(COALESCE(NULLIF(so.brand, ''), p.brand)))
       )`,
    [companyId, shop, settings.availability.supplierSafetyQty, settings.availability.maxOfferAgeHours],
  );
  const specialOrderPids = new Set(specialOrderRes.rows.map((r) => r.pid));
  const zeroStockSpecialVids = specialOrderRes.rows
    .filter((r) => {
      const st = stockBy.get(r.pid) ?? {};
      return !Object.values(STORE_TAGS).some((_t, idx) => (st[Object.keys(STORE_TAGS)[idx]!] ?? 0) > 0);
    })
    .map((r) => r.vid);
  if (zeroStockSpecialVids.length > 0) {
    await ctx.pool.query(
      `INSERT INTO outbound_sync_staging (company_id, variant_id, stream, decision, hold_reasons, shopify_payload, status, updated_at)
       SELECT $1, vid, 'availability', 'ready_for_shopify', '[]'::jsonb, '{"trigger":"workstand_special_order"}'::jsonb, 'pending', now()
       FROM unnest($2::uuid[]) AS vid
       WHERE NOT EXISTS (
         SELECT 1 FROM outbound_sync_staging oss
         WHERE oss.company_id = $1 AND oss.variant_id = vid AND oss.stream = 'availability'
           AND oss.status = 'pushed' AND oss.pushed_at >= now() - interval '6 hours'
       )
       ON CONFLICT (company_id, variant_id, stream) DO UPDATE SET
         decision = 'ready_for_shopify', hold_reasons = '[]'::jsonb, status = 'pending', last_error = NULL, updated_at = now()`,
      [companyId, [...new Set(zeroStockSpecialVids)]],
    ).catch(() => {});
  }

  const allPids = [...new Set([...stockBy.keys(), ...specialOrderPids])];
  const info = await ctx.connectors.shopify.getProductsTagInfo(allPids);
  const changes: { id: string; add: string[]; remove: string[] }[] = [];
  const toPublishOnline: string[] = [];
  const toDraftNoPhoto: string[] = [];
  const wantStoreTag = new Map<string, Set<string>>(); // tag -> products that must have it
  for (const t of Object.values(STORE_TAGS)) wantStoreTag.set(t, new Set());

  for (const p of info) {
    // Never show or publish archived Shopify products.
    if (p.status === 'ARCHIVED') continue;
    const stock = stockBy.get(p.id) ?? {};
    const have = new Set(p.tags.map((t) => t.toLowerCase()));
    const add: string[] = [];
    const remove: string[] = [];
    let inStock = false;
    for (const [shopId, tag] of Object.entries(STORE_TAGS)) {
      const has = (stock[shopId] ?? 0) > 0;
      if (has) { inStock = true; wantStoreTag.get(tag)!.add(p.id); }
      if (has && !have.has(tag)) add.push(tag);
      if (!has && have.has(tag)) remove.push(tag);
    }
    const isSpecialOrder = !inStock && specialOrderPids.has(p.id);
    if (isSpecialOrder && !have.has('ubc-special-order')) add.push('ubc-special-order');
    if (!isSpecialOrder && have.has('ubc-special-order')) remove.push('ubc-special-order');

    const isAvailableWithPhoto = (inStock || isSpecialOrder) && p.hasPhoto;
    if (isAvailableWithPhoto && !have.has('ubc-available')) add.push('ubc-available');
    if (!isAvailableWithPhoto && have.has('ubc-available')) remove.push('ubc-available');

    if (!p.hasPhoto && p.status === 'ACTIVE') {
      toDraftNoPhoto.push(p.id);
    }

    if (inStock || isSpecialOrder) {
      if (p.hasPhoto && p.status === 'ACTIVE' && p.publishedAt === null) {
        toPublishOnline.push(p.id);
      }
      const brand = handleize(p.vendor);
      if (brand && !have.has(`brand-${brand}`)) add.push(`brand-${brand}`);
      const pt = priceTag(p.minPriceCents);
      if (pt && !have.has(pt)) add.push(pt);
      for (const other of PRICE_TAGS) if (other !== pt && have.has(other)) remove.push(other);
      for (const dt of deptTagsForProductType(p.productType, p.title)) {
        if (!have.has(dt)) add.push(dt);
      }
    }
    if (add.length || remove.length) changes.push({ id: p.id, add, remove });
  }

  // Store tags on products that are not linked to Lightspeed at all (stale from an old one-off script).
  let staleRemoved = 0;
  const stale: { id: string; tag: string }[] = [];
  let taggedNow = 0;
  for (const tag of Object.values(STORE_TAGS)) {
    const tagged = await ctx.connectors.shopify.listProductIdsByTag(tag);
    taggedNow += tagged.length;
    for (const id of tagged) if (!stockBy.has(id)) stale.push({ id, tag });
  }
  const storeTagSet = new Set(Object.values(STORE_TAGS));
  const storeRemovals = changes.reduce((n, c) => n + c.remove.filter((t) => storeTagSet.has(t)).length, 0) + stale.length;
  let removalsSkipped = false;
  if (taggedNow > 20 && storeRemovals > taggedNow * 0.5) {
    removalsSkipped = true;
    for (const c of changes) c.remove = c.remove.filter((t) => !storeTagSet.has(t));
    await logError(ctx.pool, { companyId, source: 'job:shopify.sync_tags', message: `Would remove ${storeRemovals} of ${taggedNow} store tags (>50%) — removals skipped, please review` }).catch(() => {});
  }

  let updated = 0;
  let failed = 0;
  for (const c of changes) {
    if (!c.add.length && !c.remove.length) continue;
    try { await ctx.connectors.shopify.updateProductTags(c.id, c.add, c.remove); updated++; } catch (err) {
      failed++;
      await logError(ctx.pool, { companyId, source: 'job:shopify.sync_tags', message: (err as Error).message, context: { productId: c.id } }).catch(() => {});
    }
  }
  if (!removalsSkipped) {
    for (const s of stale) {
      try { await ctx.connectors.shopify.updateProductTags(s.id, [], [s.tag]); staleRemoved++; } catch { failed++; }
    }
  }

  let autoDraftedNoPhoto = 0;
  if (toDraftNoPhoto.length > 0 && ctx.config.env.SHOPIFY_WRITES_ENABLED) {
    await ctx.connectors.shopify.setProductsStatus(toDraftNoPhoto, 'DRAFT').catch((err: Error) => {
      void logError(ctx.pool, { companyId, source: 'job:shopify.sync_tags', message: `draftNoPhoto: ${err.message}` }).catch(() => {});
    });
    autoDraftedNoPhoto = toDraftNoPhoto.length;
  }

  let autoPublishedToOnlineStore = 0;
  if (toPublishOnline.length > 0 && ctx.config.env.SHOPIFY_WRITES_ENABLED) {
    const batch = toPublishOnline.slice(0, 60);
    await ctx.connectors.shopify.publishProductsToOnlineStore(batch).catch((err: Error) => {
      void logError(ctx.pool, { companyId, source: 'job:shopify.sync_tags', message: `publishOnlineStore: ${err.message}` }).catch(() => {});
    });
    autoPublishedToOnlineStore = batch.length;
  }

  const summary = {
    shop, linkedProducts: info.length, productsUpdated: updated, staleStoreTagsRemoved: staleRemoved, failed, removalsSkipped,
    inTampa: wantStoreTag.get('ubc-tampa-stock')!.size, inAlafia: wantStoreTag.get('ubc-alafia-stock')!.size,
    autoPublishedToOnlineStore,
  };
  await audit(ctx.pool, { companyId, action: 'shopify.store_tags_synced', detail: summary });
  return summary;
}
