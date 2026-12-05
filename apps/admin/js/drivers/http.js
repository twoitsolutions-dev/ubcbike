// HTTP driver: talks to the UBC Integration Engine API on the same origin.
// Authentication is an httpOnly session cookie; writes carry the CSRF token.

export class ApiError extends Error {
  constructor(status, body) {
    super((body && body.message) || 'Request failed (' + status + ')');
    this.status = status;
    this.code = body && body.error;
    this.details = body && body.details;
  }
}

function qs(params) {
  const out = [];
  Object.keys(params || {}).forEach((k) => {
    const v = params[k];
    if (v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length)) return;
    out.push(encodeURIComponent(k) + '=' + encodeURIComponent(Array.isArray(v) ? v.join(',') : String(v)));
  });
  return out.length ? '?' + out.join('&') : '';
}

export function createHttpDriver() {
  let csrf = null;

  async function refreshCsrf() {
    const r = await fetch('/api/auth/me', { method: 'GET', headers: { Accept: 'application/json' }, credentials: 'same-origin' });
    if (r.ok) {
      const me = await r.json();
      if (me && me.csrfToken) csrf = me.csrfToken;
    }
  }

  async function req(method, url, body) {
    if (method !== 'GET' && !csrf) await refreshCsrf().catch(() => {});
    const maxAttempts = 2;
    let lastErr = null;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const headers = { Accept: 'application/json' };
      if (body !== undefined) headers['Content-Type'] = 'application/json';
      if (method !== 'GET' && csrf) headers['X-CSRF-Token'] = csrf;
      try {
        const res = await fetch(url, { method, headers, credentials: 'same-origin', body: body === undefined ? undefined : JSON.stringify(body) });
        const type = res.headers.get('content-type') || '';
        const data = type.includes('application/json') ? await res.json() : await res.text();
        if (!res.ok) {
          const msgText = typeof data === 'object' ? String(data.message || data.code || '') : String(data || '');
          if (method !== 'GET' && res.status === 403 && /csrf/i.test(msgText) && attempt < maxAttempts) {
            await refreshCsrf();
            continue;
          }
          const isTransient = method === 'GET' && (res.status === 502 || res.status === 503 || res.status === 504);
          if (isTransient && attempt < maxAttempts) {
            await new Promise((r) => setTimeout(r, 450));
            continue;
          }
          const bodyObj = typeof data === 'object'
            ? data
            : { message: res.status >= 500 ? 'Server temporarily busy (' + res.status + '). Please retry in a moment.' : data };
          throw new ApiError(res.status, bodyObj);
        }
        return data;
      } catch (err) {
        lastErr = err;
        if (method === 'GET' && !(err instanceof ApiError) && attempt < maxAttempts) {
          await new Promise((r) => setTimeout(r, 450));
          continue;
        }
        throw err;
      }
    }
    throw lastErr;
  }

  return {
    kind: 'http',
    async login(email, password) { const r = await req('POST', '/api/auth/login', { email, password }); csrf = r.csrfToken; return r; },
    async me() { const r = await req('GET', '/api/auth/me'); csrf = r.csrfToken; return r; },
    logout: () => req('POST', '/api/auth/logout', {}),
    system: () => req('GET', '/api/system'),
    dashboard: () => req('GET', '/api/dashboard'),
    reportsCollectionGap: (refresh) => req('GET', '/api/reports/collections-gap' + (refresh ? '?refresh=1' : '')),
    reportsNoUpc: () => req('GET', '/api/reports/no-upc'),
    reportsUnlinkedUpc: () => req('GET', '/api/reports/unlinked-upc'),
    reportsScanUnlinkedUpc: () => req('POST', '/api/reports/unlinked-upc/scan', {}),
    reportsMarginIssues: () => req('GET', '/api/reports/margin-issues'),
    reportsHeldReview: () => req('GET', '/api/reports/held-review'),
    reportsSalesProfitability: (days) => req('GET', '/api/reports/sales-profitability' + qs({ days })),
    reportsDaysWithoutSales: (minDays) => req('GET', '/api/reports/days-without-sales' + qs({ minDays })),
    reportsSyncLightspeedSales: () => req('POST', '/api/reports/days-without-sales/sync', {}),
    refreshSkuIndex: () => req('POST', '/api/shopify/refresh-sku-index', {}),
    items: (q) => req('GET', '/api/items' + qs(q)),
    lightspeedSheet: (q) => req('GET', '/api/lightspeed/sheet' + qs(q)),
    lightspeedSetMode: (paused) => req('POST', '/api/lightspeed/mode', { paused }),
    lightspeedBulkUpdate: (changes) => req('POST', '/api/lightspeed/bulk-update', { changes }),
    facets: () => req('GET', '/api/items/facets'),
    item: (id) => req('GET', '/api/items/' + id),
    setPrice: (id, priceCents, version) => req('PATCH', '/api/items/' + id + '/price', { priceCents, version }),
    bulkStatus: (filter, status) => req('POST', '/api/items/bulk-status', { filter, status }),
    locations: () => req('GET', '/api/inventory/locations'),
    job: (id) => req('GET', '/api/jobs/' + id),
    jobs: (status) => req('GET', '/api/jobs' + qs({ status })),
    retryJob: (id) => req('POST', '/api/jobs/' + id + '/retry', {}),
    upcReview: (status, kind, opts) => req('GET', '/api/upc-review' + qs({
      status,
      kind,
      limit: opts && opts.limit,
      offset: opts && opts.offset,
      q: opts && opts.q,
    })),
    decideUpc: (ids, decision) => req('POST', '/api/upc-review/decide', { ids, decision }),
    decideAllUpc: (decision, kind) => req('POST', '/api/upc-review/decide', { all: true, decision, kind: kind || undefined }),
    runUpcMatch: () => req('POST', '/api/upc-review/run', {}),
    publishQbpMatches: (publishNow) => req('POST', '/api/shopify/publish-qbp-matches', { publishNow: publishNow !== false }),
    publishQbpSpecialOrders: (publishNow) => req('POST', '/api/shopify/publish-qbp-special-orders', { publishNow: publishNow !== false }),
    createShopifyProduct: (input) => req('POST', '/api/shopify/products/from-items', input),
    errors: () => req('GET', '/api/errors'),
    resolveError: (id) => req('POST', '/api/errors/' + id + '/resolve', {}),
    audit: () => req('GET', '/api/audit'),
    settings: () => req('GET', '/api/settings'),
    saveSettings: (s) => req('PUT', '/api/settings', s),
    shippingRules: () => req('GET', '/api/shipping/rules'),
    saveShippingRules: (body) => req('PUT', '/api/shipping/rules', body),
    testShippingRates: (body) => req('POST', '/api/shipping/test-rates', body),
    registerCarrierService: (body) => req('POST', '/api/shipping/register-carrier', body || {}),
    ledTemplates: () => req('GET', '/api/led-templates'),
    createLedTemplate: (t) => req('POST', '/api/led-templates', t),
    seedLedTemplates: (templates, restore, version) => req('POST', '/api/led-templates/seed', { templates, restore: !!restore, version: version || 1 }),
    updateLedTemplate: (id, t) => req('PUT', '/api/led-templates/' + id, t),
    deleteLedTemplate: (id) => req('DELETE', '/api/led-templates/' + id),
    applyLedSettings: (input) => req('POST', '/api/led-templates/apply-settings', input),
    campaigns: () => req('GET', '/api/campaigns'),
    createCampaign: (input) => req('POST', '/api/campaigns', input),
    updateCampaign: (id, input) => req('PATCH', '/api/campaigns/' + id, input),
    campaign: (id) => req('GET', '/api/campaigns/' + id),
    campaignLines: (id, status, offset, limit) => req('GET', '/api/campaigns/' + id + '/lines' + qs({ status, offset, limit })),
    previewCampaign: (id) => req('POST', '/api/campaigns/' + id + '/preview', {}),
    approveCampaign: (id, previewToken) => req('POST', '/api/campaigns/' + id + '/approve', { previewToken }),
    restoreCampaign: (id) => req('POST', '/api/campaigns/' + id + '/restore', {}),
    cancelCampaign: (id) => req('POST', '/api/campaigns/' + id + '/cancel', {}),
    exportCampaign: (id) => req('GET', '/api/campaigns/' + id + '/export.csv'),
    mapException: (body) => req('POST', '/api/map-exceptions', body),
    orders: (q) => req('GET', '/api/orders' + qs(q)),
    order: (id) => req('GET', '/api/orders/' + id),
    transition: (id, body) => req('POST', '/api/orders/' + id + '/transition', body),
    purchaseOrders: () => req('GET', '/api/purchase-orders'),
    checkout: (body) => req('POST', '/api/demo/checkout', body),
    suppliers: () => req('GET', '/api/suppliers'),
    supplierBrands: (q) => req('GET', '/api/suppliers/brands' + qs(q)),
    toggleSupplierBrand: (body) => req('POST', '/api/suppliers/brands/toggle', body),
    supplierOffers: (code, q) => req('GET', '/api/suppliers/' + encodeURIComponent(code) + '/offers' + qs(q)),
    importFeed: (code, body) => req('POST', '/api/suppliers/' + encodeURIComponent(code) + '/import', body),
    importFeedChunk: (code, body) => req('POST', '/api/suppliers/' + encodeURIComponent(code) + '/import-chunk', body),
    promoteSupplierOffers: (code, body) => req('POST', '/api/suppliers/' + encodeURIComponent(code) + '/promote', body || {}),
    syncSupplierApi: (code, body) => req('POST', '/api/suppliers/' + encodeURIComponent(code) + '/sync', body || {}),
    matchReviews: (q) => req('GET', '/api/match-reviews' + qs(q)),
    resolveReview: (id, decision) => req('POST', '/api/match-reviews/' + id + '/resolve', { decision }),
    pipelineStatus: () => req('GET', '/api/pipeline/status'),
    pipelineStaging: (q) => req('GET', '/api/pipeline/staging' + qs(q)),
    pipelineHistory: (q) => req('GET', '/api/pipeline/offer-history' + qs(q)),
    resolveStaging: (id, action, note) => req('POST', '/api/pipeline/staging/' + id + '/resolve', { action, note }),
    flushPipeline: () => req('POST', '/api/pipeline/flush', {}),
    runWatchdog: () => req('POST', '/api/pipeline/watchdog', {}),
    syncShopify: () => req('POST', '/api/shopify/sync', {}),
    setupShopifyMetafields: () => req('POST', '/api/shopify/setup-metafields', {}),
    setupShopifyCollections: () => req('POST', '/api/shopify/setup-collections', {}),
    syncLightspeed: (body) => req('POST', '/api/lightspeed/sync', body || {}),
    lightspeedOAuthUrl: (write) => req('GET', '/api/lightspeed/oauth/url' + (write ? '?write=1' : '')),
    integrations: () => req('GET', '/api/integrations'),
    reviews: () => req('GET', '/api/reviews'),
    saveReviewSources: (sources) => req('PUT', '/api/reviews/sources', { sources }),
    syncGoogleReviews: () => req('POST', '/api/reviews/sync', {}),
    addManualReview: (body) => req('POST', '/api/reviews/manual', body),
    updateReview: (id, body) => req('PATCH', '/api/reviews/' + id, body),
    deleteReview: (id) => req('DELETE', '/api/reviews/' + id),
    publishReviewsToShopify: () => req('POST', '/api/reviews/publish', {}),
    async generateVoice(body) {
      const headers = { 'Content-Type': 'application/json' };
      if (csrf) headers['X-CSRF-Token'] = csrf;
      const res = await fetch('/api/voice/generate', {
        method: 'POST',
        headers,
        credentials: 'same-origin',
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        let msg = 'Voice generation failed (' + res.status + ')';
        try { const j = await res.json(); if (j && j.message) msg = j.message; } catch (e) { /* ignore */ }
        throw new ApiError(res.status, { message: msg });
      }
      const clipId = res.headers.get('X-UBC-Clip-Id') || '';
      const blob = await res.blob();
      return { blob, clipId };
    },
    resetDemo: null,
  };
}
