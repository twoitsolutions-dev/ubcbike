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
  dealerAccountConfirmed?: boolean;
  orderWritesEnabled?: boolean;
  fetchFn?: typeof fetch;
}

const DEFAULT_JBI_BASE_URL = 'https://api.jbi.bike';
const JBI_WAREHOUSE_CODES = ['FL', 'NC', 'NY', 'AL', 'IN', 'PA', 'MN', 'TX', 'CO', 'WA', 'CA'] as const;

function parseJbiRowQty(row: Record<string, unknown>): { sku: string; qty: number } | null {
  const skuRaw = row.partNumber ?? row.PartNumber ?? row.part_number ?? row.item_id ?? row.sku;
  if (typeof skuRaw !== 'string' && typeof skuRaw !== 'number') return null;
  const sku = String(skuRaw).trim();
  if (!sku) return null;

  const directTotal = row.total ?? row.Total ?? row.avail_total ?? row.totalAvailable ?? row.qtyAvailable;
  if (typeof directTotal === 'number' && Number.isFinite(directTotal)) {
    return { sku, qty: Math.max(0, Math.trunc(directTotal)) };
  }

  let sum = 0;
  const warehouses = (row.warehouses && typeof row.warehouses === 'object')
    ? (row.warehouses as Record<string, unknown>)
    : row;
  for (const code of JBI_WAREHOUSE_CODES) {
    const val = warehouses[code] ?? warehouses[code.toLowerCase()];
    if (typeof val === 'number' && Number.isFinite(val)) sum += Math.max(0, Math.trunc(val));
  }
  return { sku, qty: sum };
}

/**
 * Live J&B Importers (JBI) HTTP API v3 connector.
 * Docs: https://api.jbi.bike/docs
 * Note: JBI HTTP v3 provides live warehouse inventory, ordering, and tracking;
 * full product catalog / cost / MAP / UPC comes from FTP flat files (inv_mast.txt) or CSV import.
 */
export class JbiSupplierConnector implements SupplierConnector {
  readonly code = 'JBI';
  readonly methods: readonly SupplierMethod[] = ['api', 'catalog_feed', 'sftp', 'dealer_portal'];
  readonly capabilities: { catalog: boolean; availability: boolean; purchaseOrders: boolean };

  private readonly apiKey: string;
  private readonly accountNumber: string;
  private readonly baseUrl: string;
  private readonly shipToId?: string;
  private readonly dealerAccountConfirmed: boolean;
  private readonly orderWritesEnabled: boolean;
  private readonly fetchFn: typeof fetch;

  constructor(cfg: JbiConnectorConfig) {
    this.apiKey = (cfg.apiKey ?? '').trim();
    this.accountNumber = (cfg.accountNumber ?? '').trim();
    this.baseUrl = (cfg.baseUrl?.trim() || DEFAULT_JBI_BASE_URL).replace(/\/+$/, '');
    this.shipToId = cfg.shipToId?.trim() || undefined;
    this.dealerAccountConfirmed = cfg.dealerAccountConfirmed ?? true;
    this.orderWritesEnabled = cfg.orderWritesEnabled ?? false;
    this.fetchFn = cfg.fetchFn ?? fetch;
    this.capabilities = {
      catalog: false,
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
      return {
        system: 'jbi',
        status: 'connected',
        detail: `JBI API v3 connected (${this.baseUrl}, account ${this.accountNumber})`,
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
    this.ensureConfigured();
    return { records: [], nextCursor: null };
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
        const parsed = parseJbiRowQty(r as Record<string, unknown>);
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
