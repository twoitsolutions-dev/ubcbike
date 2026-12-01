import type { IntegrationSystem } from '@ubc/shared';
import {
  NotConfiguredError, PendingVerificationError,
  type AvailabilityQuote, type ConnectorHealth, type PurchaseOrderRequest, type PurchaseOrderResult,
  type SupplierCatalogRecord, type SupplierConnector, type SupplierMethod,
} from '../types.js';

/**
 * DEMO supplier adapter. Deterministic, in-memory, clearly labelled.
 * Used in DEMO mode and in tests. It simulates latency, partial stock,
 * cost drift and connection failures so the workflows can be exercised.
 */
export class MockSupplierConnector implements SupplierConnector {
  readonly capabilities = { catalog: true, availability: true, purchaseOrders: true };
  private readonly submitted = new Map<string, PurchaseOrderResult>();
  failNext = 0;

  constructor(
    readonly code: string,
    readonly methods: readonly SupplierMethod[],
    private readonly catalog: SupplierCatalogRecord[] = [],
  ) {}

  async health(): Promise<ConnectorHealth> {
    return {
      system: this.code.toLowerCase() as IntegrationSystem,
      status: 'demo_adapter',
      detail: 'Simulated DEMO adapter — dealer account confirmed; ready to switch to LIVE credentials',
      missing: ['LIVE credentials in .env when ready to connect'],
      checkedAt: new Date().toISOString(),
      writesEnabled: false,
    };
  }

  async fetchCatalog(cursor?: string) {
    const start = Number(cursor ?? 0);
    const page = this.catalog.slice(start, start + 500);
    return { records: page, nextCursor: start + 500 < this.catalog.length ? String(start + 500) : null };
  }

  async checkAvailability(skus: string[]): Promise<AvailabilityQuote[]> {
    if (this.failNext > 0) {
      this.failNext--;
      throw new Error(`${this.code} demo adapter: simulated connection error`);
    }
    const now = new Date().toISOString();
    return skus.map((s) => {
      const rec = this.catalog.find((r) => r.supplierSku === s);
      return { supplierSku: s, qtyAvailable: rec?.qtyAvailable ?? 0, costCents: rec?.costCents ?? null, reportedAt: now };
    });
  }

  async submitPurchaseOrder(req: PurchaseOrderRequest): Promise<PurchaseOrderResult> {
    // Idempotent: the same key always returns the same result and never creates a second PO.
    const prev = this.submitted.get(req.idempotencyKey);
    if (prev) return prev;
    if (this.failNext > 0) {
      this.failNext--;
      throw new Error(`${this.code} demo adapter: simulated connection error`);
    }
    const result = { accepted: true, externalRef: `${this.code}-DEMO-${req.poNumber}`, message: 'Simulated acceptance (DEMO — nothing was ordered)' };
    this.submitted.set(req.idempotencyKey, result);
    return result;
  }

  submittedCount() {
    return this.submitted.size;
  }
}

interface LiveSupplierConfig {
  code: 'QBP' | 'JBI' | 'SPECIALIZED';
  system: IntegrationSystem;
  methods: SupplierMethod[];
  dealerAccountConfirmed: boolean;
  required: Record<string, string | undefined>;
  /** What is still unknown about the official interface. */
  pendingVerification: string[];
}

/**
 * LIVE supplier connector skeleton (ready to connect).
 * UBC holds active dealer access with QBP, JBI and Specialized; this adapter
 * stays safely parked until credentials are supplied in `.env` AND the official
 * endpoint/feed contract is verified (never calling unverified URLs).
 */
export class LiveSupplierConnector implements SupplierConnector {
  readonly capabilities = { catalog: true, availability: true, purchaseOrders: false };
  constructor(private readonly cfg: LiveSupplierConfig) {}

  get code() { return this.cfg.code; }
  get methods() { return this.cfg.methods; }

  private missing() {
    return Object.entries(this.cfg.required).filter(([, v]) => !v).map(([k]) => k);
  }

  async health(): Promise<ConnectorHealth> {
    const missing = this.missing();
    const dealerNote = this.cfg.dealerAccountConfirmed ? 'UBC dealer access confirmed — ' : '';
    return {
      system: this.cfg.system,
      status: missing.length ? 'not_connected' : 'configured',
      detail: missing.length
        ? `${dealerNote}ready to connect once credentials are added to .env`
        : `${dealerNote}credentials present; endpoint contract pending final verification before live sync`,
      missing: [...missing, ...this.cfg.pendingVerification],
      checkedAt: new Date().toISOString(),
      writesEnabled: false,
    };
  }

  private guard(what: string): never {
    const missing = this.missing();
    if (missing.length) throw new NotConfiguredError(this.cfg.code, missing);
    throw new PendingVerificationError(this.cfg.code, what);
  }

  async fetchCatalog(): Promise<{ records: SupplierCatalogRecord[]; nextCursor: string | null }> { return this.guard('catalog endpoint'); }
  async checkAvailability(): Promise<AvailabilityQuote[]> { return this.guard('availability endpoint'); }
  async submitPurchaseOrder(): Promise<PurchaseOrderResult> { return this.guard('purchase order endpoint'); }
}

export function liveQbp(env: Record<string, string | undefined>) {
  return new QbpSupplierConnector({
    apiKey: env.QBP_API_KEY,
    baseUrl: env.QBP_API_BASE_URL,
    accountNumber: env.QBP_ACCOUNT_NUMBER,
    warehouses: env.QBP_WAREHOUSES ? env.QBP_WAREHOUSES.split(',').map((s) => s.trim()).filter(Boolean) : undefined,
    dealerAccountConfirmed: env.QBP_DEALER_AUTHORIZED !== 'false',
  });
}

export function liveJbi(env: Record<string, string | undefined>) {
  return new JbiSupplierConnector({
    apiKey: env.JBI_API_KEY,
    accountNumber: env.JBI_ACCOUNT_NUMBER,
    baseUrl: env.JBI_API_BASE_URL,
    shipToId: env.JBI_SHIP_TO_ID,
    ftpHost: env.JBI_FTP_HOST,
    ftpUser: env.JBI_FTP_USER,
    ftpPassword: env.JBI_FTP_PASSWORD,
    warehouses: env.JBI_WAREHOUSES ? env.JBI_WAREHOUSES.split(',').map((s) => s.trim().toUpperCase()).filter(Boolean) : undefined,
    dealerAccountConfirmed: env.JBI_DEALER_AUTHORIZED !== 'false',
    orderWritesEnabled: env.JBI_ORDER_WRITES_ENABLED === 'true',
  });
}

import { HlcSupplierConnector } from './hlc.js';
import { JbiSupplierConnector } from './jbi.js';
import { QbpSupplierConnector } from './qbp.js';

export function liveHlc(env: Record<string, string | undefined>) {
  return new HlcSupplierConnector({
    apiKey: env.HLC_API_KEY,
    baseUrl: env.HLC_API_BASE_URL,
    callerName: env.HLC_CALLER_NAME,
    dealerAccountConfirmed: env.HLC_DEALER_AUTHORIZED !== 'false',
    orderWritesEnabled: env.HLC_ORDER_WRITES_ENABLED === 'true',
  });
}

export function liveSpecialized(env: Record<string, string | undefined>) {
  return new LiveSupplierConnector({
    code: 'SPECIALIZED', system: 'specialized', methods: ['catalog_feed', 'dealer_portal'],
    dealerAccountConfirmed: env.SPECIALIZED_DEALER_AUTHORIZED !== 'false',
    required: { SPECIALIZED_DEALER_ID: env.SPECIALIZED_DEALER_ID, SPECIALIZED_API_CREDENTIAL: env.SPECIALIZED_API_CREDENTIAL },
    pendingVerification: ['Bind Specialized B2B feed credentials from UBC dealer account', 'Verify Click & Collect / In-Store Pickup & MAP rules per bike category'],
  });
}
