import { Writable } from 'node:stream';
import { Client as FtpClient } from 'basic-ftp';
import { parseCsv } from './csv.js';
import { priceToCents } from '../shopify/webhook.js';
import {
  NotConfiguredError,
  RetryableError,
  WritesDisabledError,
  type AvailabilityQuote,
  type ConnectorHealth,
  type PurchaseOrderRequest,
  type PurchaseOrderResult,
  type SupplierCatalogRecord,
  type SupplierConnector,
  type SupplierMethod,
} from '../types.js';

export interface JbiConnectorConfig {
  apiKey?: string;
  accountNumber?: string;
  baseUrl?: string;
  shipToId?: string;
  ftpHost?: string;
  ftpUser?: string;
  ftpPassword?: string;
  warehouses?: string[];
  dealerAccountConfirmed?: boolean;
  orderWritesEnabled?: boolean;
  fetchFn?: typeof fetch;
}

const DEFAULT_JBI_BASE_URL = 'https://api.jbi.bike';
const DEFAULT_JBI_FTP_HOST = 'ftp.jbi.bike';
/** UBC-approved JBI warehouses: Miami (FL), Alabama (AL), Texas (TX), North Carolina (NC), Pennsylvania (PA). */
export const DEFAULT_JBI_WAREHOUSES = ['FL', 'AL', 'TX', 'NC', 'PA'] as const;
const JBI_INV_LOC_COL_BY_CODE: Record<string, number> = {
  FL: 1, NY: 2, AL: 3, IN: 4, PA: 5, MN: 6, TX: 7, CO: 8, WA: 9, FCL: 10, CA: 11, NC: 12,
};

function parseJbiRowQty(row: Record<string, unknown>, allowedWarehouses: readonly string[]): { sku: string; qty: number } | null {
  const skuRaw = row.partNumber ?? row.PartNumber ?? row.part_number ?? row.item_id ?? row.sku;
  if (typeof skuRaw !== 'string' && typeof skuRaw !== 'number') return null;
  const sku = String(skuRaw).trim();
  if (!sku) return null;

  const warehouses = (row.warehouses && typeof row.warehouses === 'object')
    ? (row.warehouses as Record<string, unknown>)
    : row;
  let foundWarehouseField = false;
  let sum = 0;
  for (const code of allowedWarehouses) {
    const val = warehouses[code] ?? warehouses[code.toLowerCase()];
    if (typeof val === 'number' && Number.isFinite(val)) {
      foundWarehouseField = true;
      sum += Math.max(0, Math.trunc(val));
    }
  }
  if (foundWarehouseField) return { sku, qty: sum };

  const directTotal = row.total ?? row.Total ?? row.avail_total ?? row.totalAvailable ?? row.qtyAvailable;
  if (typeof directTotal === 'number' && Number.isFinite(directTotal)) {
    return { sku, qty: Math.max(0, Math.trunc(directTotal)) };
  }
  return { sku, qty: 0 };
}

/**
 * Parse JBI `inv_loc.txt` (tab-delimited, NO header row), summing only the allowed warehouses
 * (default: FL, AL, TX, NC, PA).
 * Col A (0)=item_id, B..M (1..12)=FL,NY,AL,IN,PA,MN,TX,CO,WA,FCL,CA,NC, N (13)=upc_ean, O (14)=avail_total.
 */
export function parseJbiInvLoc(
  text: string,
  allowedWarehouses: readonly string[] = DEFAULT_JBI_WAREHOUSES,
): Map<string, number> {
  const map = new Map<string, number>();
  const colsToSum = allowedWarehouses
    .map((c) => JBI_INV_LOC_COL_BY_CODE[c.toUpperCase()])
    .filter((i): i is number => i !== undefined);

  for (const rawLine of text.split(/\r?\n/)) {
    if (!rawLine.trim()) continue;
    const cols = rawLine.split('\t');
    const sku = (cols[0] ?? '').trim();
    if (!sku || sku.toLowerCase() === 'item_id') continue;
    let qty = 0;
    for (const idx of colsToSum) {
      const n = Number.parseInt((cols[idx] ?? '').trim(), 10);
      if (Number.isFinite(n) && n > 0) qty += n;
    }
    map.set(sku, Math.max(0, qty));
  }
  return map;
}

/**
 * Parse JBI `inv_mast.txt` (tab-delimited with header row per official JBI Data Files PDF)
 * and optionally merge live stock quantities from `inv_loc.txt`.
 */
export function parseJbiInvMast(text: string, stockBySku?: Map<string, number>): SupplierCatalogRecord[] {
  const rows = parseCsv(text, '\t');
  if (rows.length < 2) return [];
  const header = rows[0]!.map((h) => h.trim().toLowerCase());
  const idx = new Map<string, number>();
  header.forEach((h, i) => {
    if (h) idx.set(h, i);
  });
  const col = (row: string[], name: string) => {
    const i = idx.get(name.toLowerCase());
    return i === undefined ? '' : (row[i] ?? '').trim();
  };

  const out: SupplierCatalogRecord[] = [];
  for (let rIdx = 1; rIdx < rows.length; rIdx++) {
    const row = rows[rIdx]!;
    const sku = col(row, 'item_id');
    if (!sku) continue;
    const status = col(row, 'status').toLowerCase();
    if (status === 'delete') continue;

    const category = [col(row, 'cat_4'), col(row, 'cat_3'), col(row, 'cat_2'), col(row, 'cat_1')]
      .find(Boolean) ?? null;
    const imageUrl = col(row, 'image_url');
    const costRaw = col(row, 'price_ea');
    const mapRaw = col(row, 'map_price');
    const msrpRaw = col(row, 'msrp');
    const costCents = costRaw ? priceToCents(costRaw) : null;
    const mapCents = mapRaw && priceToCents(mapRaw) > 0 ? priceToCents(mapRaw) : null;
    const msrpCents = msrpRaw && priceToCents(msrpRaw) > 0 ? priceToCents(msrpRaw) : null;

    out.push({
      supplierSku: sku,
      brand: col(row, 'brand_name'),
      title: col(row, 'description') || sku,
      mpn: col(row, 'supplier_part_no') || null,
      upc: col(row, 'upc_ean') || null,
      category,
      costCents,
      msrpCents,
      mapCents,
      qtyAvailable: stockBySku?.get(sku) ?? 0,
      dropShip: col(row, 'dropship_direct').toUpperCase() === 'Y',
      leadDays: 2,
      contentLicensed: true,
      images: imageUrl ? [imageUrl] : [],
      matrixRef: col(row, 'model') || null,
    });
  }
  return out;
}

async function downloadFtpText(client: FtpClient, remoteName: string): Promise<string> {
  const chunks: Buffer[] = [];
  const sink = new Writable({
    write(chunk, _enc, cb) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      cb();
    },
  });
  await client.downloadTo(sink, remoteName);
  return Buffer.concat(chunks).toString('utf8');
}

/**
 * Live J&B Importers (JBI) HTTP API v3 + FTP Flat Files v2 connector.
 * Docs: https://api.jbi.bike/docs
 * - HTTP v3 provides live warehouse inventory, ordering, and tracking.
 * - FTP (ftp.jbi.bike) provides inv_mast.txt (daily catalog/cost/MAP/UPC) and inv_loc.txt (15-min stock).
 */
export class JbiSupplierConnector implements SupplierConnector {
  readonly code = 'JBI';
  readonly methods: readonly SupplierMethod[] = ['api', 'catalog_feed', 'sftp', 'dealer_portal'];
  readonly capabilities: { catalog: boolean; availability: boolean; purchaseOrders: boolean };

  private readonly apiKey: string;
  private readonly accountNumber: string;
  private readonly baseUrl: string;
  private readonly shipToId?: string;
  private readonly ftpHost: string;
  private readonly ftpUser: string;
  private readonly ftpPassword: string;
  private readonly warehouses: readonly string[];
  private readonly dealerAccountConfirmed: boolean;
  private readonly orderWritesEnabled: boolean;
  private readonly fetchFn: typeof fetch;

  constructor(cfg: JbiConnectorConfig) {
    this.apiKey = (cfg.apiKey ?? '').trim();
    this.accountNumber = (cfg.accountNumber ?? '').trim();
    this.baseUrl = (cfg.baseUrl?.trim() || DEFAULT_JBI_BASE_URL).replace(/\/+$/, '');
    this.shipToId = cfg.shipToId?.trim() || undefined;
    this.ftpHost = (cfg.ftpHost?.trim() || DEFAULT_JBI_FTP_HOST);
    this.ftpUser = (cfg.ftpUser?.trim() || this.accountNumber);
    this.ftpPassword = (cfg.ftpPassword ?? '').trim();
    this.warehouses = cfg.warehouses?.length ? cfg.warehouses : DEFAULT_JBI_WAREHOUSES;
    this.dealerAccountConfirmed = cfg.dealerAccountConfirmed ?? true;
    this.orderWritesEnabled = cfg.orderWritesEnabled ?? false;
    this.fetchFn = cfg.fetchFn ?? fetch;
    this.capabilities = {
      catalog: Boolean(this.ftpPassword && this.ftpUser),
      availability: true,
      purchaseOrders: this.orderWritesEnabled && Boolean(this.apiKey) && Boolean(this.accountNumber) && Boolean(this.shipToId),
    };
  }

  private missing() {
    const out: string[] = [];
    if (!this.apiKey) out.push('JBI_API_KEY');
    if (!this.accountNumber) out.push('JBI_ACCOUNT_NUMBER');
    return out;
  }

  private ensureConfigured() {
    const m = this.missing();
    if (m.length) throw new NotConfiguredError('JBI', m);
  }

  private async post<T>(path: string, body: unknown): Promise<T> {
    this.ensureConfigured();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15_000);
    try {
      const res = await this.fetchFn(`${this.baseUrl}${path}`, {
        method: 'POST',
        headers: {
          'Token-key': this.apiKey,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      if (res.status === 429 || res.status >= 500) {
        const retryAfter = Number(res.headers.get('retry-after')) || undefined;
        throw new RetryableError(`JBI API ${res.status} on ${path}`, retryAfter ? retryAfter * 1000 : undefined);
      }
      if (!res.ok) {
        throw new Error(`JBI API HTTP ${res.status} on ${path}`);
      }
      const text = await res.text();
      return text ? (JSON.parse(text) as T) : (null as T);
    } finally {
      clearTimeout(timer);
    }
  }

  async health(): Promise<ConnectorHealth> {
    const checkedAt = new Date().toISOString();
    const missing = this.missing();
    if (missing.length) {
      return {
        system: 'jbi',
        status: 'not_connected',
        detail: `${this.dealerAccountConfirmed ? 'UBC dealer access confirmed — ' : ''}add ${missing.join(', ')} to .env to connect`,
        missing,
        checkedAt,
        writesEnabled: false,
      };
    }
    try {
      await this.post<unknown>(`/customer/v3/inventory/${encodeURIComponent(this.accountNumber)}`, ['000000']);
      const ftpNote = this.capabilities.catalog ? ' + FTP catalog' : '';
      return {
        system: 'jbi',
        status: 'connected',
        detail: `JBI API v3${ftpNote} connected (${this.baseUrl}, account ${this.accountNumber}, warehouses: ${this.warehouses.join(',')})`,
        missing: [],
        checkedAt,
        writesEnabled: this.orderWritesEnabled,
      };
    } catch (err) {
      return {
        system: 'jbi',
        status: 'error',
        detail: err instanceof Error ? err.message : 'JBI health check failed',
        missing: [],
        checkedAt,
        writesEnabled: false,
      };
    }
  }

  async fetchCatalog(): Promise<{ records: SupplierCatalogRecord[]; nextCursor: string | null }> {
    if (!this.ftpPassword || !this.ftpUser) {
      throw new NotConfiguredError('JBI', ['JBI_FTP_PASSWORD']);
    }
    const client = new FtpClient(30_000);
    try {
      await client.access({
        host: this.ftpHost,
        user: this.ftpUser,
        password: this.ftpPassword,
        secure: false,
      });
      const mastText = await downloadFtpText(client, 'inv_mast.txt');
      let stockBySku: Map<string, number> | undefined;
      try {
        const locText = await downloadFtpText(client, 'inv_loc.txt');
        stockBySku = parseJbiInvLoc(locText, this.warehouses);
      } catch {
        // Proceed with inv_mast.txt even if inv_loc.txt is momentarily rotating.
      }
      return { records: parseJbiInvMast(mastText, stockBySku), nextCursor: null };
    } finally {
      client.close();
    }
  }

  async checkAvailability(skus: string[]): Promise<AvailabilityQuote[]> {
    this.ensureConfigured();
    const cleaned = [...new Set(skus.map((s) => s.trim()).filter(Boolean))];
    if (!cleaned.length) return [];

    const bySku = new Map<string, number>();
    const BATCH = 200; // JBI v3 inventory endpoint limit: 200 partNumbers per request
    for (let i = 0; i < cleaned.length; i += BATCH) {
      const batch = cleaned.slice(i, i + BATCH);
      const data = await this.post<unknown>(
        `/customer/v3/inventory/${encodeURIComponent(this.accountNumber)}`,
        batch,
      );
      const rows = Array.isArray(data)
        ? data
        : (data && typeof data === 'object' && Array.isArray((data as { items?: unknown[] }).items))
          ? (data as { items: unknown[] }).items
          : [];
      for (const r of rows) {
        if (!r || typeof r !== 'object') continue;
        const parsed = parseJbiRowQty(r as Record<string, unknown>, this.warehouses);
        if (parsed) bySku.set(parsed.sku, parsed.qty);
      }
    }

    const reportedAt = new Date().toISOString();
    return cleaned.map((supplierSku) => ({
      supplierSku,
      qtyAvailable: bySku.get(supplierSku) ?? 0,
      costCents: null,
      reportedAt,
    }));
  }

  async submitPurchaseOrder(req: PurchaseOrderRequest): Promise<PurchaseOrderResult> {
    this.ensureConfigured();
    if (!this.orderWritesEnabled) {
      throw new WritesDisabledError('JBI');
    }
    if (!this.shipToId) {
      throw new NotConfiguredError('JBI', ['JBI_SHIP_TO_ID']);
    }
    const payload = {
      CustomerOrderNo: req.poNumber,
      AccountNumber: this.accountNumber,
      ShipToID: this.shipToId,
      AutoSplit: true,
      ShipDropship: req.shipTo === 'customer',
      LineItems: req.lines.map((l) => ({
        PartNumber: l.supplierSku,
        Qty: l.qty,
        LocID: '101', // FL warehouse default
      })),
    };
    const data = await this.post<{ OrderNumber?: string; orderNumber?: string; Status?: string }>(
      `/customer/v3/ordering/${encodeURIComponent(this.accountNumber)}`,
      payload,
    );
    const externalRef = data?.OrderNumber ?? data?.orderNumber ?? null;
    return {
      accepted: true,
      externalRef,
      message: `JBI order submitted (${data?.Status ?? 'Accepted'})`,
    };
  }
}
