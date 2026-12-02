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

export interface HlcConnectorConfig {
  apiKey?: string;
  baseUrl?: string;
  callerName?: string;
  dealerAccountConfirmed?: boolean;
  orderWritesEnabled?: boolean;
  fetchFn?: typeof fetch;
}

interface HlcPrice {
  Amount?: number;
  Price?: number;
  TypeId?: number;
  PriceTypeId?: number;
  Type?: string;
  QtyBreak?: number;
}

interface HlcImage {
  Format?: string;
  Url?: string;
}

interface HlcCategory {
  CategoryName?: string;
  SubCategories?: HlcCategory[];
}

interface HlcVariant {
  VariantId?: number;
  VariantNo?: string;
  Description?: string;
  StatusId?: number;
  UPC?: string | null;
  EAN?: string | null;
  MFGPartNumber?: string | null;
  CanBeFulFilled?: boolean;
  Prices?: HlcPrice[];
  Images?: HlcImage[];
  SizeId?: string | null;
  ColorId?: string | null;
}

interface HlcProduct {
  ProductNo?: string;
  Name?: string;
  Description?: string | null;
  Brand?: string;
  Categories?: HlcCategory[];
  Variants?: HlcVariant[];
}

interface HlcInventoryItem {
  VariantNo?: string;
  TotalQtyAvailable?: number;
}

const DEFAULT_BASE_URL = 'https://api.hlc.bike/v4.1';
const US_BASE_URL = 'https://api.hlc.bike/us/v4.1';
const WHOLESALE_TYPE_IDS = new Set([0, 1, 2, 5]); // 0=Base, 1=Sale, 2=Closeout, 5=Program
const MAP_TYPE_ID = 3;
const MSRP_TYPE_ID = 4;

function toCents(amount: number | undefined | null): number | null {
  if (typeof amount !== 'number' || !Number.isFinite(amount) || amount < 0) return null;
  return Math.round(amount * 100);
}

function deepestCategory(cats?: HlcCategory[]): string | null {
  if (!cats?.length) return null;
  let cur: HlcCategory | undefined = cats[0];
  let name: string | null = cur?.CategoryName ?? null;
  while (cur?.SubCategories?.length) {
    cur = cur.SubCategories[0];
    if (cur?.CategoryName) name = cur.CategoryName;
  }
  return name;
}

function extractPrices(prices?: HlcPrice[]) {
  let costCents: number | null = null;
  let mapCents: number | null = null;
  let msrpCents: number | null = null;

  for (const p of prices ?? []) {
    const typeId = p.TypeId ?? p.PriceTypeId;
    const raw = p.Amount ?? p.Price;
    const cents = toCents(raw);
    if (cents === null || typeId === undefined) continue;

    if (WHOLESALE_TYPE_IDS.has(typeId) && (p.QtyBreak === undefined || p.QtyBreak <= 1)) {
      if (costCents === null || cents < costCents) costCents = cents;
    } else if (typeId === MAP_TYPE_ID) {
      mapCents = cents;
    } else if (typeId === MSRP_TYPE_ID) {
      msrpCents = cents;
    }
  }
  return { costCents, mapCents, msrpCents };
}

function mapProductToRecords(product: HlcProduct): SupplierCatalogRecord[] {
  const brand = (product.Brand ?? '').trim();
  const category = deepestCategory(product.Categories);
  const out: SupplierCatalogRecord[] = [];

  for (const v of product.Variants ?? []) {
    const sku = (v.VariantNo ?? (v.VariantId !== undefined ? String(v.VariantId) : '')).trim();
    if (!sku) continue;
    const baseName = (product.Name ?? '').trim();
    const varDesc = (v.Description ?? '').trim();
    const title = baseName && varDesc && varDesc !== baseName ? `${baseName} — ${varDesc}` : (varDesc || baseName || sku);
    const { costCents, mapCents, msrpCents } = extractPrices(v.Prices);
    const upc = (v.UPC || v.EAN || '').trim() || null;
    const mpn = (v.MFGPartNumber || '').trim() || null;
    const images = (v.Images ?? []).map((img) => img.Url).filter((u): u is string => Boolean(u));
    const optionValues: Record<string, string> = {};
    if (v.SizeId) optionValues.Size = v.SizeId;
    if (v.ColorId) optionValues.Color = v.ColorId;

    out.push({
      supplierSku: sku,
      brand,
      title,
      mpn,
      upc,
      category,
      costCents,
      msrpCents,
      mapCents,
      qtyAvailable: 0,
      dropShip: Boolean(v.CanBeFulFilled),
      leadDays: 2,
      contentLicensed: true,
      description: product.Description ?? null,
      images,
      optionValues: Object.keys(optionValues).length ? optionValues : undefined,
      matrixRef: product.ProductNo ?? null,
    });
  }
  return out;
}

/**
 * Live HLC (Hawley-Lambert Cycling) REST API v4.1 connector.
 * Docs: https://developer.hlc.bike/
 */
export class HlcSupplierConnector implements SupplierConnector {
  readonly code = 'HLC';
  readonly methods: readonly SupplierMethod[] = ['api'];
  readonly capabilities: { catalog: boolean; availability: boolean; purchaseOrders: boolean };

  private readonly apiKey: string;
  private baseUrl: string;
  private readonly explicitBaseUrl: boolean;
  private authHeaderMode: 'bearer_apikey' | 'apikey_header' = 'bearer_apikey';
  private readonly callerName?: string;
  private readonly dealerAccountConfirmed: boolean;
  private readonly orderWritesEnabled: boolean;
  private readonly fetchFn: typeof fetch;

  constructor(cfg: HlcConnectorConfig) {
    this.apiKey = (cfg.apiKey ?? '').trim();
    this.explicitBaseUrl = Boolean(cfg.baseUrl?.trim());
    this.baseUrl = (cfg.baseUrl?.trim() || DEFAULT_BASE_URL).replace(/\/+$/, '');
    this.callerName = cfg.callerName?.trim() || undefined;
    this.dealerAccountConfirmed = cfg.dealerAccountConfirmed ?? true;
    this.orderWritesEnabled = cfg.orderWritesEnabled ?? false;
    this.fetchFn = cfg.fetchFn ?? fetch;
    this.capabilities = {
      catalog: true,
      availability: true,
      purchaseOrders: this.orderWritesEnabled && Boolean(this.apiKey),
    };
  }

  private ensureConfigured() {
    if (!this.apiKey) throw new NotConfiguredError('HLC', ['HLC_API_KEY']);
  }

  private async sendOnce(url: string, init: RequestInit, mode: 'bearer_apikey' | 'apikey_header'): Promise<Response> {
    const authHeaders: Record<string, string> = mode === 'apikey_header'
      ? { ApiKey: this.apiKey }
      : { Authorization: `ApiKey ${this.apiKey}` };
    const headers: Record<string, string> = {
      ...authHeaders,
      Accept: 'application/json',
      language: 'en',
      ...(this.callerName ? { callerName: this.callerName } : {}),
      ...(init.headers as Record<string, string> | undefined),
    };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15_000);
    try {
      return await this.fetchFn(url, {
        ...init,
        headers,
        signal: init.signal ?? controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }
  }

  private async request<T>(path: string, init: RequestInit = {}): Promise<{ data: T; headers: Headers }> {
    this.ensureConfigured();
    let res = await this.sendOnce(`${this.baseUrl}${path}`, init, this.authHeaderMode);
    if (res.status === 401 && !this.explicitBaseUrl) {
      const candidates: { base: string; mode: 'bearer_apikey' | 'apikey_header' }[] = [
        { base: US_BASE_URL, mode: 'bearer_apikey' },
        { base: DEFAULT_BASE_URL, mode: 'apikey_header' },
        { base: US_BASE_URL, mode: 'apikey_header' },
      ];
      for (const c of candidates) {
        const alt = await this.sendOnce(`${c.base}${path}`, init, c.mode);
        if (alt.ok) {
          this.baseUrl = c.base;
          this.authHeaderMode = c.mode;
          res = alt;
          break;
        }
      }
    }
    if (res.status === 429 || res.status >= 500) {
      const retryAfter = Number(res.headers.get('retry-after')) || undefined;
      throw new RetryableError(`HLC API ${res.status} on ${path}`, retryAfter ? retryAfter * 1000 : undefined);
    }
    if (!res.ok) {
      throw new Error(`HLC API HTTP ${res.status} on ${path}`);
    }
    const text = await res.text();
    const data = text ? (JSON.parse(text) as T) : (null as T);
    return { data, headers: res.headers };
  }

  async health(): Promise<ConnectorHealth> {
    const checkedAt = new Date().toISOString();
    if (!this.apiKey) {
      return {
        system: 'hlc',
        status: 'not_connected',
        detail: `${this.dealerAccountConfirmed ? 'UBC dealer access confirmed — ' : ''}add HLC_API_KEY to .env to connect`,
        missing: ['HLC_API_KEY'],
        checkedAt,
        writesEnabled: false,
      };
    }
    try {
      await this.request<unknown>('/Catalog/Brands?pageStartIndex=1&pageSize=1');
      return {
        system: 'hlc',
        status: 'connected',
        detail: `HLC API v4.1 connected (${this.baseUrl})`,
        missing: [],
        checkedAt,
        writesEnabled: this.orderWritesEnabled,
      };
    } catch (err) {
      return {
        system: 'hlc',
        status: 'error',
        detail: err instanceof Error ? err.message : 'HLC health check failed',
        missing: [],
        checkedAt,
        writesEnabled: false,
      };
    }
  }

  async fetchCatalog(cursor?: string): Promise<{ records: SupplierCatalogRecord[]; nextCursor: string | null }> {
    const startIndex = Math.max(1, Number(cursor ?? '1') || 1);
    const pageSize = 200;
    const { data, headers } = await this.request<HlcProduct[]>(
      `/Catalog/Products?pageStartIndex=${startIndex}&pageSize=${pageSize}&status=7`,
    );
    const products = Array.isArray(data) ? data : [];
    const records = products.flatMap(mapProductToRecords);

    const xPag = headers.get('x-pagination');
    let hasNext = products.length >= pageSize;
    let nextCursorFromLink: string | null = null;
    if (xPag) {
      try {
        const meta = JSON.parse(xPag) as Record<string, unknown>;
        const metaHasNext = meta.HasNext ?? meta.hasNext;
        const metaNextLink = meta.NextPageLink ?? meta.nextPageLink;
        const metaCurPage = meta.CurrentPage ?? meta.currentPage;
        const metaTotalPages = meta.TotalPages ?? meta.totalPages;
        const metaTotalCount = meta.TotalCount ?? meta.totalCount;
        if (typeof metaNextLink === 'string' && metaNextLink.trim()) {
          hasNext = true;
          const m = metaNextLink.match(/pageStartIndex=(\d+)/i);
          if (m) nextCursorFromLink = m[1]!;
        } else if (typeof metaHasNext === 'boolean') {
          hasNext = metaHasNext;
        } else if (typeof metaCurPage === 'number' && typeof metaTotalPages === 'number') {
          hasNext = metaCurPage < metaTotalPages;
        } else if (typeof metaTotalCount === 'number') {
          hasNext = startIndex + products.length - 1 < metaTotalCount;
        }
      } catch {
        // Ignore malformed pagination header and fall back to page size check.
      }
    }

    const nextCursor = hasNext && products.length > 0
      ? (nextCursorFromLink ?? String(startIndex + products.length))
      : null;
    return { records, nextCursor };
  }

  async checkAvailability(skus: string[]): Promise<AvailabilityQuote[]> {
    this.ensureConfigured();
    const cleaned = [...new Set(skus.map((s) => s.trim()).filter(Boolean))];
    if (!cleaned.length) return [];

    const bySku = new Map<string, number>();
    const BATCH = 100;
    for (let i = 0; i < cleaned.length; i += BATCH) {
      const batch = cleaned.slice(i, i + BATCH);
      const qs = encodeURIComponent(batch.join(','));
      const { data } = await this.request<HlcInventoryItem[]>(`/Catalog/Products/Inventory?skus=${qs}`);
      for (const item of Array.isArray(data) ? data : []) {
        if (item.VariantNo) {
          bySku.set(item.VariantNo, Number(item.TotalQtyAvailable ?? 0));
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

  async submitPurchaseOrder(req: PurchaseOrderRequest): Promise<PurchaseOrderResult> {
    this.ensureConfigured();
    if (!this.orderWritesEnabled) {
      throw new WritesDisabledError('HLC');
    }
    const endpoint = req.shipTo === 'customer' ? '/Orders/FulFillment' : '/Orders/Season';
    const payload = {
      PurchaseOrderNumber: req.poNumber,
      OrderLines: req.lines.map((l) => ({ Sku: l.supplierSku, Quantity: l.qty })),
    };
    const { data } = await this.request<{ id?: string; Id?: string; Status?: string }>(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const externalRef = data?.id ?? data?.Id ?? null;
    return {
      accepted: true,
      externalRef,
      message: `HLC order submitted (${data?.Status ?? 'Accepted'})`,
    };
  }
}
