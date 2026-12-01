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

export interface QbpConnectorConfig {
  apiKey?: string;
  baseUrl?: string;
  accountNumber?: string;
  /** Restrict inventory checks to nearest warehouse codes (defaults to East/Central: Lancaster PA 1100, Minneapolis MN 1000). */
  warehouses?: string[];
  dealerAccountConfirmed?: boolean;
  fetchFn?: typeof fetch;
}

const DEFAULT_QBP_CLS_BASE_URL = 'https://cls.qbp.com/api3';
export const DEFAULT_QBP_WAREHOUSES = ['1100', '1000'] as const;

function toCents(val: unknown): number | null {
  if (typeof val === 'number' && Number.isFinite(val) && val > 0) return Math.round(val * 100);
  if (typeof val === 'string' && val.trim()) {
    const n = Number(val.replace(/[^0-9.-]/g, ''));
    if (Number.isFinite(n) && n > 0) return Math.round(n * 100);
  }
  return null;
}

function extractCodesList(data: unknown): string[] {
  const arr = Array.isArray(data)
    ? data
    : (data && typeof data === 'object')
      ? ((data as Record<string, unknown>).productCodes ??
        (data as Record<string, unknown>).codes ??
        (data as Record<string, unknown>).data ??
        [])
      : [];
  if (!Array.isArray(arr)) return [];
  return arr
    .map((item) => {
      if (typeof item === 'string') return item.trim();
      if (item && typeof item === 'object') {
        const o = item as Record<string, unknown>;
        return String(o.code ?? o.productCode ?? o.sku ?? '').trim();
      }
      return '';
    })
    .filter(Boolean);
}

function extractProductObjects(data: unknown): Record<string, unknown>[] {
  if (Array.isArray(data)) return data.filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'));
  if (data && typeof data === 'object') {
    const o = data as Record<string, unknown>;
    const list = o.products ?? o.productDetails ?? o.data;
    if (Array.isArray(list)) return list.filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'));
    if (o.product && typeof o.product === 'object') return [o.product as Record<string, unknown>];
  }
  return [];
}

function mapQbpProduct(
  raw: Record<string, unknown>,
  imagePrefix: string,
  imageSize: string,
): SupplierCatalogRecord | null {
  const p = (raw.product && typeof raw.product === 'object') ? (raw.product as Record<string, unknown>) : raw;
  const code = String(p.code ?? p.productCode ?? p.sku ?? '').trim();
  if (!code) return null;

  const brandObj = (p.brand && typeof p.brand === 'object') ? (p.brand as Record<string, unknown>) : null;
  const modelObj = (p.model && typeof p.model === 'object') ? (p.model as Record<string, unknown>) : null;
  const brand = String(brandObj?.name ?? p.brandName ?? (typeof p.brand === 'string' ? p.brand : '') ?? '').trim();
  const title = String(p.name ?? modelObj?.name ?? code).trim();
  const mpnRaw = p.manufacturerPartNumber ?? p.manufactuerPartNumber ?? p.mpn;
  const mpn = mpnRaw ? String(mpnRaw).trim() : null;

  let upc: string | null = null;
  if (Array.isArray(p.barcodes) && p.barcodes.length) {
    const first = p.barcodes[0];
    upc = typeof first === 'string' ? first.trim() : String((first as Record<string, unknown>)?.barcode ?? '').trim();
  } else if (p.barcode ?? p.upc) {
    upc = String(p.barcode ?? p.upc).trim();
  }
  if (!upc) upc = null;

  const msrpCents = toCents(p.msrp ?? p.basePrice);
  const mapCents = toCents(p.mapPrice ?? p.map);

  const rawImages = Array.isArray(p.images) ? p.images : [];
  const images = rawImages
    .map((img) => {
      const file = typeof img === 'string' ? img.trim() : String((img as Record<string, unknown>)?.filename ?? '').trim();
      if (!file) return '';
      if (/^https?:\/\//i.test(file)) return file;
      return imagePrefix ? `${imagePrefix.replace(/\/+$/, '')}/${imageSize}/${file}` : '';
    })
    .filter(Boolean);

  const cats = Array.isArray(p.categories) ? p.categories : [];
  const firstCat = cats[0];
  const category = typeof firstCat === 'string'
    ? firstCat.trim()
    : (firstCat && typeof firstCat === 'object' ? String((firstCat as Record<string, unknown>).name ?? '').trim() : '');

  return {
    supplierSku: code,
    brand,
    title,
    mpn,
    upc,
    category: category || null,
    costCents: null, // QBP CLS API3 returns MSRP/MAP only; dealer cost comes from API1/EFTP.
    msrpCents,
    mapCents,
    qtyAvailable: 0,
    dropShip: false,
    leadDays: 2,
    contentLicensed: true,
    description: modelObj?.description ? String(modelObj.description) : null,
    images,
    matrixRef: modelObj?.code ? String(modelObj.code) : null,
  };
}

/**
 * Live QBP Content Licensing Service (CLS / API3) connector.
 * Docs: QBP CLS Developer Guide (https://cls.qbp.com/api3)
 * Auth: Header `X-QBPAPI-KEY: <key>`.
 */
export class QbpSupplierConnector implements SupplierConnector {
  readonly code = 'QBP';
  readonly methods: readonly SupplierMethod[] = ['api', 'content_service', 'catalog_feed', 'sftp'];
  readonly capabilities = { catalog: true, availability: true, purchaseOrders: false };

  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly warehouses?: readonly string[];
  private readonly dealerAccountConfirmed: boolean;
  private readonly fetchFn: typeof fetch;
  private cachedCodes: string[] | null = null;
  private cachedImagePrefix = '';
  private cachedImageSize = 'prodl';
  private cachedWarehouses: string[] | null = null;

  constructor(cfg: QbpConnectorConfig) {
    this.apiKey = (cfg.apiKey ?? '').trim();
    this.baseUrl = (cfg.baseUrl?.trim() || DEFAULT_QBP_CLS_BASE_URL).replace(/\/+$/, '');
    this.warehouses = cfg.warehouses?.length ? cfg.warehouses : undefined;
    this.dealerAccountConfirmed = cfg.dealerAccountConfirmed ?? true;
    this.fetchFn = cfg.fetchFn ?? fetch;
  }

  private ensureConfigured() {
    if (!this.apiKey) throw new NotConfiguredError('QBP', ['QBP_API_KEY']);
  }

  private async request<T>(path: string, init: RequestInit = {}): Promise<T> {
    this.ensureConfigured();
    const headers: Record<string, string> = {
      'X-QBPAPI-KEY': this.apiKey,
      Accept: 'application/json',
      ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      ...(init.headers as Record<string, string> | undefined),
    };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20_000);
    try {
      const res = await this.fetchFn(`${this.baseUrl}${path}`, {
        ...init,
        headers,
        signal: init.signal ?? controller.signal,
      });
      if (res.status === 204) return null as T;
      if (res.status === 429 || res.status >= 500) {
        const retryAfter = Number(res.headers.get('retry-after')) || undefined;
        throw new RetryableError(`QBP CLS API ${res.status} on ${path}`, retryAfter ? retryAfter * 1000 : undefined);
      }
      if (!res.ok) {
        throw new Error(`QBP CLS API HTTP ${res.status} on ${path}`);
      }
      const text = await res.text();
      return text ? (JSON.parse(text) as T) : (null as T);
    } finally {
      clearTimeout(timer);
    }
  }

  async health(): Promise<ConnectorHealth> {
    const checkedAt = new Date().toISOString();
    if (!this.apiKey) {
      return {
        system: 'qbp',
        status: 'not_connected',
        detail: `${this.dealerAccountConfirmed ? 'UBC dealer access confirmed — ' : ''}add QBP_API_KEY to .env to connect`,
        missing: ['QBP_API_KEY'],
        checkedAt,
        writesEnabled: false,
      };
    }
    try {
      await this.request<unknown>('/1/warehouse');
      return {
        system: 'qbp',
        status: 'connected',
        detail: `QBP CLS API3 connected (${this.baseUrl})`,
        missing: [],
        checkedAt,
        writesEnabled: false,
      };
    } catch (err) {
      return {
        system: 'qbp',
        status: 'error',
        detail: err instanceof Error ? err.message : 'QBP health check failed',
        missing: [],
        checkedAt,
        writesEnabled: false,
      };
    }
  }

  private async ensureImageService() {
    if (this.cachedImagePrefix) return;
    try {
      const info = await this.request<{ imageUrl?: string; imageSizes?: string }>('/1/imageserviceinfo');
      if (info?.imageUrl) this.cachedImagePrefix = info.imageUrl.trim();
      if (info?.imageSizes) {
        const sizes = info.imageSizes.split(',').map((s) => s.trim()).filter(Boolean);
        if (sizes.includes('prodl')) this.cachedImageSize = 'prodl';
        else if (sizes.includes('p350x350m')) this.cachedImageSize = 'p350x350m';
        else if (sizes[0]) this.cachedImageSize = sizes[0];
      }
    } catch {
      // Optional image prefix; catalog sync continues even if imageserviceinfo fails.
    }
  }

  private async ensureWarehouses(): Promise<string[]> {
    if (this.warehouses?.length) return [...this.warehouses];
    if (this.cachedWarehouses) return this.cachedWarehouses;
    const data = await this.request<unknown>('/1/warehouse');
    const arr = Array.isArray(data)
      ? data
      : (data && typeof data === 'object' && Array.isArray((data as { warehouses?: unknown[] }).warehouses))
        ? (data as { warehouses: unknown[] }).warehouses
        : [];
    const codes = arr
      .map((w) => (typeof w === 'string' ? w.trim() : String((w as Record<string, unknown>)?.code ?? '').trim()))
      .filter(Boolean);
    const preferred = codes.filter((c) => (DEFAULT_QBP_WAREHOUSES as readonly string[]).includes(c));
    this.cachedWarehouses = preferred.length
      ? preferred
      : (codes.length ? codes : [...DEFAULT_QBP_WAREHOUSES]);
    return this.cachedWarehouses;
  }

  async fetchCatalog(cursor?: string): Promise<{ records: SupplierCatalogRecord[]; nextCursor: string | null }> {
    this.ensureConfigured();
    await this.ensureImageService();

    const offset = Math.max(0, Number(cursor ?? '0') || 0);
    if (offset === 0 || !this.cachedCodes) {
      const listData = await this.request<unknown>('/1/productcode/list?includeDiscontinued=false');
      this.cachedCodes = extractCodesList(listData);
    }

    const BATCH = 100; // QBP CLS POST /1/product limit: 100 product codes per request
    const slice = this.cachedCodes.slice(offset, offset + BATCH);
    if (!slice.length) {
      this.cachedCodes = null;
      return { records: [], nextCursor: null };
    }

    const detailData = await this.request<unknown>('/1/product', {
      method: 'POST',
      body: JSON.stringify({ codes: slice }),
    });
    const rawProducts = extractProductObjects(detailData);
    const records = rawProducts
      .map((p) => mapQbpProduct(p, this.cachedImagePrefix, this.cachedImageSize))
      .filter((r): r is SupplierCatalogRecord => Boolean(r));

    const nextOffset = offset + BATCH;
    const nextCursor = nextOffset < this.cachedCodes.length ? String(nextOffset) : null;
    if (!nextCursor) this.cachedCodes = null;
    return { records, nextCursor };
  }

  async checkAvailability(skus: string[]): Promise<AvailabilityQuote[]> {
    this.ensureConfigured();
    const cleaned = [...new Set(skus.map((s) => s.trim()).filter(Boolean))];
    if (!cleaned.length) return [];

    const warehouses = await this.ensureWarehouses();
    const bySku = new Map<string, number>();
    const BATCH = 100;
    for (let i = 0; i < cleaned.length; i += BATCH) {
      const batch = cleaned.slice(i, i + BATCH);
      const data = await this.request<unknown>('/1/inventory', {
        method: 'POST',
        body: JSON.stringify({ productCodes: batch, warehouseCodes: warehouses }),
      });
      const rows = Array.isArray(data)
        ? data
        : (data && typeof data === 'object')
          ? ((data as Record<string, unknown>).inventories ??
            (data as Record<string, unknown>).inventory ??
            (data as Record<string, unknown>).items ??
            (data as Record<string, unknown>).results ??
            (data as Record<string, unknown>).data ??
            [])
          : [];
      if (Array.isArray(rows)) {
        const whSet = new Set(warehouses.map((w) => w.toUpperCase()));
        for (const r of rows) {
          if (!r || typeof r !== 'object') continue;
          const o = r as Record<string, unknown>;
          const sku = String(o.productCode ?? o.code ?? o.sku ?? '').trim();
          if (!sku) continue;
          const nested = o.warehouseInventory ?? o.warehouses ?? o.locations;
          if (Array.isArray(nested)) {
            let sum = 0;
            for (const nw of nested) {
              if (!nw || typeof nw !== 'object') continue;
              const no = nw as Record<string, unknown>;
              const wCode = String(no.warehouseCode ?? no.code ?? no.warehouse ?? '').trim().toUpperCase();
              if (wCode && whSet.size && !whSet.has(wCode)) continue;
              const q = Number(no.quantity ?? no.qtyAvailable ?? no.available ?? no.onHand ?? 0);
              if (Number.isFinite(q) && q > 0) sum += Math.trunc(q);
            }
            if (sum > 0) bySku.set(sku, (bySku.get(sku) ?? 0) + sum);
            continue;
          }
          const wCode = String(o.warehouseCode ?? o.warehouse ?? '').trim().toUpperCase();
          if (wCode && whSet.size && !whSet.has(wCode)) continue;
          const qty = Number(o.quantity ?? o.qtyAvailable ?? o.available ?? o.onHand ?? 0);
          if (Number.isFinite(qty) && qty > 0) {
            bySku.set(sku, (bySku.get(sku) ?? 0) + Math.trunc(qty));
          }
        }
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

  async submitPurchaseOrder(_req: PurchaseOrderRequest): Promise<PurchaseOrderResult> {
    this.ensureConfigured();
    throw new WritesDisabledError('QBP');
  }
}
