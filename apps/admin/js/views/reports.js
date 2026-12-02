import { h, mount } from '../ui/dom.js';
import { card, dataTable, errorBox, loading, pageHead, pager, toast } from '../ui/components.js';
import { dateTime, money, pct } from '../ui/format.js';
import { renderUpcReview } from './upc-review.js?v=103';

const PAGE_SIZE = 25;

function downloadCsv(filename, header, rows) {
  const esc = (v) => '"' + String(v === undefined || v === null ? '' : v).replace(/"/g, '""') + '"';
  const csv = [header.map(esc).join(',')].concat(rows.map((r) => r.map(esc).join(','))).join('\n');
  const a = h('a', { href: URL.createObjectURL(new Blob([csv], { type: 'text/csv' })), download: filename });
  document.body.appendChild(a);
  a.click();
  a.remove();
}

function kpiBox(label, value, cls) {
  return h('div.kpi.dash-kpi', { class: cls || '' },
    h('div.label', label),
    h('div.value', typeof value === 'number' ? value.toLocaleString('en-US') : value));
}

export async function renderReports(ctx) {
  const cache = { overview: null, shopify: null, noUpc: null, unlinkedUpc: null, margin: null, held: null, sales: {}, aging: {} };
  const rawTab = ctx.query.report || ctx.query.tab || 'overview';
  const TAB_ALIAS = {
    catalog: 'collections',
    upc: 'unlinked_upc',
    no_upc: 'unlinked_upc',
  };
  let activeSub = TAB_ALIAS[rawTab] || rawTab;
  const VALID_TABS = ['overview', 'matched', 'held', 'unlinked_upc', 'photos', 'collections', 'margin', 'sales', 'aging'];
  if (VALID_TABS.indexOf(activeSub) === -1) activeSub = 'overview';
  let salesDays = ctx.query.days || '30';
  let agingDays = ctx.query.minDays !== undefined && ctx.query.minDays !== '' ? String(ctx.query.minDays) : '0';
  const tabsHost = h('div.rep-tabs');
  const subTabsHost = h('div');
  const bodyHost = h('div.stack.rep-body', loading('Loading report…'));

  const TABS = [
    ['overview', 'Inventory & Sync'],
    ['matched', 'UPC Matches'],
    ['held', 'Held & Review'],
    ['unlinked_upc', 'Missing UPC & Not in Shopify'],
    ['photos', 'Missing Photos'],
    ['collections', 'Collections'],
    ['margin', 'Margins & MAP'],
    ['sales', 'Sales & Margin'],
    ['aging', 'Days Without Sales'],
  ];

  const drawTabs = () => {
    mount(tabsHost, TABS.map(([id, label]) =>
      h('button.rep-tab', {
        type: 'button',
        class: activeSub === id ? 'on' : '',
        onclick: () => {
          activeSub = id;
          drawTabs();
          loadActive(false);
        },
      }, label)));
    mount(subTabsHost);
  };

  async function ensureShopify(refresh) {
    if (!refresh && cache.shopify) return cache.shopify;
    cache.shopify = await ctx.api.reportsCollectionGap(refresh);
    return cache.shopify;
  }

  async function ensureNoUpc(refresh) {
    if (!refresh && cache.noUpc) return cache.noUpc;
    cache.noUpc = await ctx.api.reportsNoUpc();
    return cache.noUpc;
  }

  async function ensureUnlinkedUpc(refresh) {
    if (!refresh && cache.unlinkedUpc) return cache.unlinkedUpc;
    cache.unlinkedUpc = await ctx.api.reportsUnlinkedUpc();
    return cache.unlinkedUpc;
  }

  async function ensureMargin(refresh) {
    if (!refresh && cache.margin) return cache.margin;
    cache.margin = await ctx.api.reportsMarginIssues();
    return cache.margin;
  }

  async function ensureHeld(refresh) {
    if (!refresh && cache.held) return cache.held;
    cache.held = await ctx.api.reportsHeldReview();
    return cache.held;
  }

  async function ensureSales(days, refresh) {
    if (!refresh && cache.sales[days]) return cache.sales[days];
    cache.sales[days] = await ctx.api.reportsSalesProfitability(days);
    return cache.sales[days];
  }

  async function ensureAging(minDays, refresh) {
    if (!refresh && cache.aging[minDays]) return cache.aging[minDays];
    cache.aging[minDays] = await ctx.api.reportsDaysWithoutSales(minDays);
    return cache.aging[minDays];
  }

  async function ensureOverview(refresh) {
    if (!refresh && cache.overview) return cache.overview;
    const [dash, sup, held] = await Promise.all([
      ctx.api.dashboard(),
      ctx.api.suppliers ? ctx.api.suppliers() : Promise.resolve({ suppliers: [] }),
      ensureHeld(refresh).catch(() => null),
    ]);
    cache.overview = { dash: dash || {}, sup: sup || { suppliers: [] }, held: held || {} };
    return cache.overview;
  }

  function renderOverviewReport(data) {
    const dash = data.dash || {};
    const sync = dash.shopifySync || {};
    const counts = dash.counts || {};
    const suppliers = Array.isArray(data.sup && data.sup.suppliers) ? data.sup.suppliers : (Array.isArray(data.sup) ? data.sup : []);
    const heldObj = (data.held && data.held.held) || {};
    const pmObj = (data.held && data.held.pendingMatches) || {};

    const lsTotal = Number(sync.ls_items || 0);
    const lsWithUpc = Number(sync.ls_with_upc || 0);
    const lsInStock = Number(sync.in_stock || 0);
    const lsInStockLinked = Number(sync.in_stock_linked || 0);
    const lsLinkedTotal = Number(sync.linked_items || 0);
    const lsLinkedVariants = Number(sync.linked_variants || 0);
    const lsOutOfStockLinked = Math.max(0, lsLinkedTotal - lsInStockLinked);
    const lsInStockMissing = Number(sync.in_stock_missing || 0);
    const lsInStockNoUpc = Number(sync.in_stock_no_upc || 0);
    const storeVariants = Number(sync.storeVariants || 0);

    const vendorOffersTotal = suppliers.reduce((s, r) => s + Number(r.offers || 0), 0);
    const vendorUnmatchedTotal = suppliers.reduce((s, r) => s + Number(r.unmatched || 0), 0);
    const vendorMatchedTotal = Math.max(0, vendorOffersTotal - vendorUnmatchedTotal);
    const unconnectedVendors = suppliers.filter((r) => r.status !== 'connected').map((r) => r.name || r.code);

    const coverageRows = [
      { metric: 'Lightspeed items WITH inventory (> 0) linked to Shopify', count: lsInStockLinked, notes: 'Out of ' + lsInStock.toLocaleString('en-US') + ' in-stock Lightspeed items' },
      { metric: 'Lightspeed items WITHOUT inventory (= 0) linked to Shopify', count: lsOutOfStockLinked, notes: 'Linked to Shopify with 0 physical stock' },
      { metric: 'Total Lightspeed items linked to Shopify (all stock levels)', count: lsLinkedTotal, notes: lsLinkedVariants.toLocaleString('en-US') + ' Shopify variants · ' + lsTotal.toLocaleString('en-US') + ' active Lightspeed items (' + lsWithUpc.toLocaleString('en-US') + ' with UPC)' },
      { metric: 'Lightspeed in-stock items NOT in Shopify yet', count: lsInStockMissing + lsInStockNoUpc, notes: lsInStockMissing.toLocaleString('en-US') + ' with UPC not in Shopify · ' + lsInStockNoUpc.toLocaleString('en-US') + ' missing/invalid UPC' },
      { metric: 'Total Vendor catalog items (individual part numbers)', count: vendorOffersTotal, notes: vendorMatchedTotal.toLocaleString('en-US') + ' matched · ' + vendorUnmatchedTotal.toLocaleString('en-US') + ' unmatched' },
      { metric: 'Total Shopify catalog variants (all sources)', count: storeVariants, notes: 'Includes Workstand + Lightspeed-linked variants' },
      { metric: 'Total UBC Hub consolidated items (all sources)', count: Number(counts.total || 0), notes: Number(counts.physical || 0).toLocaleString('en-US') + ' physical in stock · ' + Number(counts.virtualOnly || 0).toLocaleString('en-US') + ' vendor-only · ' + Number(counts.unavailable || 0).toLocaleString('en-US') + ' out of stock' },
    ];

    const coverageCard = card(
      'Lightspeed ↔ Shopify & Catalog Coverage',
      h('div.stack-sm',
        h('div.rep-toolbar',
          h('div.rep-toolbar-actions',
            h('button.btn.sm', {
              type: 'button',
              onclick: () => downloadCsv(
                'ubc-inventory-sync-overview.csv',
                ['Metric', 'Count', 'Details'],
                coverageRows.map((r) => [r.metric, r.count, r.notes]),
              ),
            }, 'CSV'),
            h('button.btn.sm', {
              type: 'button',
              onclick: () => loadActive(true),
              title: 'Refresh',
            }, '↻'))),
        dataTable(
          [
            { key: 'metric', label: 'Metric' },
            { key: 'count', label: 'Count', render: (v) => h('strong', Number(v || 0).toLocaleString('en-US')) },
            { key: 'notes', label: 'Details' },
          ],
          coverageRows,
          { empty: 'No sync data available.' },
        )),
      { actions: h('span.small.muted', 'Live counts across Lightspeed POS, Vendors, Hub, and Shopify') },
    );

    const vendorRows = suppliers.map((s) => {
      const offers = Number(s.offers || 0);
      const unmatched = Number(s.unmatched || 0);
      const matched = Math.max(0, offers - unmatched);
      return {
        vendor: (s.code || '') + (s.name ? ' — ' + s.name : ''),
        status: s.status || 'unknown',
        offers,
        matched,
        unmatched,
        lastReport: s.last_report ? dateTime(s.last_report) : '—',
      };
    });

    const vendorCard = card(
      'Vendor Catalog Breakdown',
      dataTable(
        [
          { key: 'vendor', label: 'Vendor' },
          { key: 'status', label: 'Status' },
          { key: 'offers', label: 'Total Part Numbers', render: (v) => Number(v || 0).toLocaleString('en-US') },
          { key: 'matched', label: 'Matched', render: (v) => Number(v || 0).toLocaleString('en-US') },
          { key: 'unmatched', label: 'Unmatched', render: (v) => Number(v || 0).toLocaleString('en-US') },
          { key: 'lastReport', label: 'Last Feed' },
        ],
        vendorRows,
        { empty: 'No suppliers configured.' },
      ),
      { actions: h('span.small.muted', 'Individual part numbers loaded from each distributor feed') },
    );

    const reasonItems = [
      h('li',
        h('strong', 'Update-only Shopify mode: '),
        'The Hub only updates products that already exist in Shopify (it does not auto-create brand-new Shopify listings for unmatched vendor SKUs). Currently ',
        h('strong', vendorUnmatchedTotal.toLocaleString('en-US')),
        ' vendor part numbers are unmatched, ',
        h('strong', Number(counts.pendingMatchReviews || 0).toLocaleString('en-US')),
        ' are waiting in Match Review, and ',
        h('strong', Number(pmObj.total || counts.upcReview || 0).toLocaleString('en-US')),
        ' in UPC Matches.'),
      h('li',
        h('strong', 'Safety Holds (' + Number(heldObj.total || 0).toLocaleString('en-US') + ' items): '),
        'Items are automatically held from publishing if their price would violate MAP or fall below minimum margin. ',
        h('button.btn.sm', {
          type: 'button',
          style: 'margin-left:6px;',
          onclick: () => {
            activeSub = 'held';
            drawTabs();
            loadActive(false);
          },
        }, 'View Held & Review')),
      h('li',
        h('strong', 'Unlinked Lightspeed Stock (' + (lsInStockMissing + lsInStockNoUpc).toLocaleString('en-US') + ' items): '),
        'Lightspeed items with physical stock that have no UPC or no matching product in Shopify yet. ',
        h('button.btn.sm', {
          type: 'button',
          style: 'margin-left:6px;',
          onclick: () => {
            activeSub = 'unlinked_upc';
            drawTabs();
            loadActive(false);
          },
        }, 'View Missing UPC & Not in Shopify')),
    ];
    if (unconnectedVendors.length) {
      reasonItems.push(h('li',
        h('strong', 'Pending Vendor Connections: '),
        unconnectedVendors.join(', ') + ' (not connected yet).'));
    }

    const whyCard = card(
      'Why All In-Stock Vendor Items Are Not on the Website',
      h('ul', { style: 'margin:0;padding-left:18px;display:grid;gap:8px;' }, reasonItems),
      { actions: h('span.small.muted', 'Live blockers & filters controlling what appears on Shopify') },
    );

    mount(bodyHost,
      h('div.kpis.dash-kpis',
        kpiBox('LS In-Stock Linked', lsInStockLinked, 'ok'),
        kpiBox('LS No-Stock Linked', lsOutOfStockLinked),
        kpiBox('Total LS Linked', lsLinkedTotal, 'ok'),
        kpiBox('Vendor Part Numbers', vendorOffersTotal),
        kpiBox('Shopify Variants', storeVariants),
        kpiBox('Hub Total Items', Number(counts.total || 0))),
      coverageCard,
      vendorCard,
      whyCard);
  }

  async function loadActive(refresh) {
    mount(bodyHost, loading('Loading report…'));
    try {
      if (activeSub === 'overview') {
        const r = await ensureOverview(refresh);
        if (!ctx.isCurrent()) return;
        renderOverviewReport(r);
      } else if (activeSub === 'collections') {
        const r = await ensureShopify(refresh);
        if (!ctx.isCurrent()) return;
        renderCollectionsReport(r);
      } else if (activeSub === 'photos') {
        const r = await ensureShopify(refresh);
        if (!ctx.isCurrent()) return;
        renderNoPhotosReport(r);
      } else if (activeSub === 'no_upc') {
        const r = await ensureNoUpc(refresh);
        if (!ctx.isCurrent()) return;
        renderNoUpcReport(r);
      } else if (activeSub === 'unlinked_upc') {
        const r = await ensureUnlinkedUpc(refresh);
        if (!ctx.isCurrent()) return;
        renderUnlinkedUpcReport(r);
      } else if (activeSub === 'matched') {
        const el = await renderUpcReview(ctx, { embedded: true });
        if (!ctx.isCurrent()) return;
        mount(bodyHost, el);
      } else if (activeSub === 'margin') {
        const r = await ensureMargin(refresh);
        if (!ctx.isCurrent()) return;
        renderMarginReport(r);
      } else if (activeSub === 'held') {
        const r = await ensureHeld(refresh);
        if (!ctx.isCurrent()) return;
        renderHeldReport(r);
      } else if (activeSub === 'sales') {
        const r = await ensureSales(salesDays, refresh);
        if (!ctx.isCurrent()) return;
        renderSalesReport(r);
      } else if (activeSub === 'aging') {
        const r = await ensureAging(agingDays, refresh);
        if (!ctx.isCurrent()) return;
        renderAgingReport(r);
      }
    } catch (e) {
      if (!ctx.isCurrent()) return;
      mount(bodyHost, errorBox(e));
    }
  }

  function renderPaginatedCard({ title, meta, toolbar, getRows, columns, empty, onCsv, defaultSort }) {
    let offset = 0;
    let sort = defaultSort ? { ...defaultSort } : null;
    const listHost = h('div');

    const getSortedRows = () => {
      const rows = getRows().slice();
      if (!sort) return rows;
      const col = columns.find((c) => c.key === sort.key);
      if (!col) return rows;
      const mult = sort.dir === 'asc' ? 1 : -1;
      rows.sort((a, b) => {
        const av = typeof col.sortValue === 'function' ? col.sortValue(a) : (a[col.key] ?? '');
        const bv = typeof col.sortValue === 'function' ? col.sortValue(b) : (b[col.key] ?? '');
        if (typeof av === 'number' && typeof bv === 'number') return (av - bv) * mult;
        return String(av).localeCompare(String(bv), undefined, { numeric: true, sensitivity: 'base' }) * mult;
      });
      return rows;
    };

    const draw = (resetPage) => {
      if (resetPage) offset = 0;
      const rows = getSortedRows();
      if (offset >= rows.length && offset > 0) offset = 0;
      const slice = rows.slice(offset, offset + PAGE_SIZE);
      mount(listHost,
        dataTable({
          columns,
          rows: slice,
          sort,
          onSort: (key) => {
            const col = columns.find((c) => c.key === key);
            if (sort && sort.key === key) {
              sort = { key, dir: sort.dir === 'desc' ? 'asc' : 'desc' };
            } else {
              sort = { key, dir: col && col.num ? 'desc' : 'asc' };
            }
            draw(true);
          },
          empty,
        }),
        rows.length > PAGE_SIZE ? pager({
          total: rows.length,
          limit: PAGE_SIZE,
          offset,
          onPage: (next) => {
            offset = next;
            draw(false);
            window.scrollTo({ top: 0, behavior: 'smooth' });
          },
        }) : null);
    };

    draw(true);
    return {
      redraw: () => draw(true),
      el: card(title, h('div.stack-sm',
        h('div.rep-toolbar',
          toolbar,
          h('div.rep-toolbar-actions',
            h('button.btn.sm', { type: 'button', onclick: () => onCsv(getSortedRows()) }, 'CSV'),
            h('button.btn.sm', { type: 'button', onclick: () => loadActive(true), title: 'Refresh' }, '↻'))),
        listHost), { actions: meta ? h('span.small.muted', meta) : null }),
    };
  }

  function renderCollectionsReport(r) {
    const s = r.summary || { totalActiveInStock: 0, inDeptCollections: 0, outsideDeptCollections: 0, outsideAllCollections: 0 };
    const allItems = r.items || [];
    const st = { scope: 'all_gap', q: '', typeFilter: '' };

    const scopeSelect = h('select.rep-select', {
      onchange: (e) => { st.scope = e.target.value; list.redraw(); },
    },
    h('option', { value: 'all_gap' }, 'Outside Dept (' + s.outsideDeptCollections + ')'),
    h('option', { value: 'none' }, 'Outside ALL (' + s.outsideAllCollections + ')'));

    const typeSelect = h('select.rep-select', {
      onchange: (e) => { st.typeFilter = e.target.value; list.redraw(); },
    }, [h('option', { value: '' }, 'All types (' + (r.typeBreakdown ? r.typeBreakdown.length : 0) + ')')].concat(
      (r.typeBreakdown || []).map((tb) => h('option', { value: tb.productType }, tb.productType + ' (' + tb.count + ')')),
    ));

    const searchInput = h('input.rep-search', {
      type: 'search',
      placeholder: 'Search title, brand, type…',
      oninput: (e) => { st.q = (e.target.value || '').trim().toLowerCase(); list.redraw(); },
    });

    const list = renderPaginatedCard({
      title: 'Products outside collections',
      meta: r.generatedAt ? dateTime(r.generatedAt) : '',
      toolbar: h('div.rep-filters', searchInput, scopeSelect, typeSelect),
      getRows: () => allItems.filter((it) => {
        if (st.scope === 'none' && it.gapType !== 'no_collections') return false;
        if (st.typeFilter && it.productType !== st.typeFilter) return false;
        if (st.q && !(it.title + ' ' + it.vendor + ' ' + it.productType + ' ' + it.reason).toLowerCase().includes(st.q)) return false;
        return true;
      }),
      columns: [
        {
          key: 'title',
          label: 'Product',
          cls: 'title-cell',
          render: (it) => h('div',
            it.adminUrl ? h('a', { href: it.adminUrl, target: '_blank', rel: 'noopener' }, h('strong', it.title)) : h('strong', it.title),
            h('div.sku', (it.vendor || '—') + ' · ' + it.productType)),
        },
        { key: 'inv', label: 'Qty', num: true, render: (it) => String(it.totalInventory || 0) },
        {
          key: 'tags',
          label: 'Current Tags',
          opt: true,
          render: (it) => (it.tags && it.tags.length
            ? h('div.chips', it.tags.slice(0, 8).map((t) => h('span.badge', t)))
            : h('span.badge.warn', 'None')),
        },
        {
          key: 'missing',
          label: 'Missing Tags',
          render: (it) => (it.missingTags && it.missingTags.length
            ? h('div.chips', it.missingTags.map((t) => h('span.badge.bad', t)))
            : h('span.badge.ok', 'All tags OK')),
        },
        {
          key: 'cols',
          label: 'Collections',
          opt: true,
          render: (it) => (it.collections && it.collections.length ? it.collections.map((c) => c.title).join(', ') : h('span.badge.bad', 'None')),
        },
      ],
      empty: 'Every active in-stock product is inside a department collection!',
      onCsv: (rows) => downloadCsv(
        'shopify-products-outside-collections.csv',
        ['Title', 'Brand', 'Product Type', 'Inventory', 'Current Tags', 'Missing Tags', 'Current Collections', 'Reason', 'Shopify Admin URL'],
        rows.map((it) => [
          it.title,
          it.vendor,
          it.productType,
          it.totalInventory,
          (it.tags || []).join('; ') || 'None',
          (it.missingTags || []).join('; ') || 'None',
          (it.collections || []).map((c) => c.title).join('; ') || 'None',
          it.reason,
          it.adminUrl || '',
        ]),
      ),
    });

    mount(bodyHost,
      h('div.kpis.dash-kpis',
        kpiBox('Active in-stock', s.totalActiveInStock),
        kpiBox('In dept collections', s.inDeptCollections),
        kpiBox('Outside dept', s.outsideDeptCollections, s.outsideDeptCollections ? 'attn' : ''),
        kpiBox('Outside ALL', s.outsideAllCollections, s.outsideAllCollections ? 'bad' : '')),
      list.el);
  }

  function renderNoPhotosReport(r) {
    const items = r.noPhotoItems || [];
    const total = (r.summary && r.summary.totalActiveInStock) || 0;
    let q = '';
    let catalogFilter = '';

    const catCounts = new Map();
    for (const it of items) {
      const srcs = Array.isArray(it.catalogSources) && it.catalogSources.length
        ? it.catalogSources
        : [it.catalogLabel || 'Workstand / Shopify'];
      for (const s of srcs) catCounts.set(s, (catCounts.get(s) || 0) + 1);
    }
    const sortedCats = Array.from(catCounts.entries()).sort((a, b) => b[1] - a[1]);

    const searchInput = h('input.rep-search', {
      type: 'search',
      placeholder: 'Search title, brand, type, catalog…',
      oninput: (e) => { q = (e.target.value || '').trim().toLowerCase(); list.redraw(); },
    });

    const catSel = h('select.input', {
      style: { width: 'auto', minWidth: '190px' },
      onchange: (e) => { catalogFilter = e.target.value; list.redraw(); },
    }, [
      h('option', { value: '' }, 'All catalogs (' + items.length + ')'),
      ...sortedCats.map(([c, n]) => h('option', { value: c }, c + ' (' + n + ')')),
    ]);

    const list = renderPaginatedCard({
      title: 'Shopify products missing photos',
      meta: items.length.toLocaleString('en-US') + ' total',
      toolbar: h('div.rep-filters', searchInput, catSel),
      getRows: () => items.filter((it) => {
        if (catalogFilter) {
          const srcs = Array.isArray(it.catalogSources) ? it.catalogSources : [it.catalogLabel || 'Workstand / Shopify'];
          if (srcs.indexOf(catalogFilter) === -1) return false;
        }
        if (!q) return true;
        return (it.title + ' ' + it.vendor + ' ' + it.productType + ' ' + (it.catalogLabel || '')).toLowerCase().includes(q);
      }),
      columns: [
        {
          key: 'title',
          label: 'Product (tap to add photo)',
          cls: 'title-cell',
          render: (it) => h('div',
            it.adminUrl ? h('a', { href: it.adminUrl, target: '_blank', rel: 'noopener' }, h('strong', it.title)) : h('strong', it.title),
            h('div.sku', (it.vendor || '—') + ' · ' + (it.productType || '—'))),
        },
        {
          key: 'catalog',
          label: 'Catalog / Source',
          sortValue: (it) => it.catalogLabel || '',
          render: (it) => {
            const srcs = Array.isArray(it.catalogSources) && it.catalogSources.length
              ? it.catalogSources
              : [it.catalogLabel || 'Workstand / Shopify'];
            return h('div.row', { style: { flexWrap: 'wrap', gap: '4px' } },
              ...srcs.map((s) => h('span.badge', { class: s === 'Workstand / Shopify' ? '' : 'ok' }, s)));
          },
        },
        {
          key: 'status',
          label: 'Status',
          sortValue: (it) => it.status || '',
          render: (it) => h('span.badge', { class: it.status === 'DRAFT' ? 'warn' : '' }, it.status || 'ACTIVE'),
        },
        { key: 'inv', label: 'Qty', num: true, render: (it) => String(it.totalInventory || 0) },
      ],
      empty: 'Every active in-stock Shopify product has a photo!',
      onCsv: (rows) => downloadCsv(
        'shopify-products-without-photos.csv',
        ['Title', 'Brand', 'Product Type', 'Catalog / Source', 'Status', 'Inventory', 'Shopify Admin URL'],
        rows.map((it) => [it.title, it.vendor, it.productType, it.catalogLabel || 'Workstand / Shopify', it.status || 'ACTIVE', it.totalInventory, it.adminUrl || '']),
      ),
    });

    const catKpis = sortedCats.slice(0, 4).map(([c, n]) => kpiBox(c, n, 'warn'));
    mount(bodyHost,
      h('div.kpis.dash-kpis',
        kpiBox('Active in-stock', total),
        kpiBox('Missing photo', items.length, items.length ? 'attn' : ''),
        ...catKpis),
      list.el);
  }

  function renderUnlinkedUpcReport(r) {
    const s = r.summary || {};
    const rowsAll = r.rows || [];
    let q = '';
    let reasonFilter = '';
    let catalogFilter = '';
    let brandFilter = '';
    let catFilter = '';

    const REASON_META = {
      not_in_shopify: ['No matching barcode in Shopify', '', 'Valid Lightspeed UPC, but no Shopify product has this barcode yet (add UPC in Shopify or create product).'],
      invalid_upc: ['Invalid UPC in Lightspeed', 'bad', 'Barcode in Lightspeed is not a valid 8/12/13/14-digit UPC/EAN.'],
      duplicate_upc: ['Duplicate UPC', 'warn', 'Same barcode appears on multiple items in Lightspeed or Shopify.'],
      no_upc: ['Missing UPC in Lightspeed', 'bad', 'Item has no barcode in Lightspeed — add UPC in Lightspeed so it can sync.'],
    };

    const sourceCounts = new Map();
    const brandCounts = new Map();
    const catCounts = new Map();
    for (const it of rowsAll) {
      const srcs = Array.isArray(it.catalogSources) && it.catalogSources.length ? it.catalogSources : ['Lightspeed POS'];
      for (const src of srcs) sourceCounts.set(src, (sourceCounts.get(src) || 0) + 1);
      if (it.brand) brandCounts.set(it.brand, (brandCounts.get(it.brand) || 0) + 1);
      if (it.category) catCounts.set(it.category, (catCounts.get(it.category) || 0) + 1);
    }
    const sortedSources = Array.from(sourceCounts.entries()).sort((a, b) => b[1] - a[1]);
    const sortedBrands = Array.from(brandCounts.entries()).sort((a, b) => a[0].localeCompare(b[0]));
    const sortedCats = Array.from(catCounts.entries()).sort((a, b) => a[0].localeCompare(b[0]));

    const searchInput = h('input.rep-search', {
      type: 'search',
      placeholder: 'Search title, Store ID, UPC, brand, catalog…',
      oninput: (e) => { q = (e.target.value || '').trim().toLowerCase(); list.redraw(); },
    });

    const reasonSel = h('select.input', {
      style: { width: 'auto', minWidth: '215px' },
      onchange: (e) => { reasonFilter = e.target.value; list.redraw(); },
    }, [
      h('option', { value: '' }, 'All reasons (' + rowsAll.length + ')'),
      h('option', { value: 'not_in_shopify' }, 'No matching barcode in Shopify (' + (s.notInShopifyCount || 0) + ')'),
      h('option', { value: 'no_upc' }, 'Missing UPC in Lightspeed (' + (s.noUpcCount || 0) + ')'),
      h('option', { value: 'invalid_upc' }, 'Invalid UPC in Lightspeed (' + (s.invalidUpcCount || 0) + ')'),
      h('option', { value: 'duplicate_upc' }, 'Duplicate UPC (' + (s.duplicateUpcCount || 0) + ')'),
    ]);

    const sourceSel = h('select.input', {
      style: { width: 'auto', minWidth: '175px' },
      onchange: (e) => { catalogFilter = e.target.value; list.redraw(); },
    }, [
      h('option', { value: '' }, 'All catalogs (' + rowsAll.length + ')'),
      ...sortedSources.map(([src, n]) => h('option', { value: src }, src + ' (' + n + ')')),
    ]);

    const brandSel = h('select.input', {
      style: { width: 'auto', minWidth: '150px' },
      onchange: (e) => { brandFilter = e.target.value; list.redraw(); },
    }, [
      h('option', { value: '' }, 'All brands (' + sortedBrands.length + ')'),
      ...sortedBrands.map(([b, n]) => h('option', { value: b }, b + ' (' + n + ')')),
    ]);

    const catSel = h('select.input', {
      style: { width: 'auto', minWidth: '165px' },
      onchange: (e) => { catFilter = e.target.value; list.redraw(); },
    }, [
      h('option', { value: '' }, 'All categories (' + sortedCats.length + ')'),
      ...sortedCats.map(([c, n]) => h('option', { value: c }, c + ' (' + n + ')')),
    ]);

    const scanBtn = ctx.api.reportsScanUnlinkedUpc && (!ctx.can || ctx.can('catalog.write'))
      ? h('button.btn.sm', {
        type: 'button',
        onclick: async (e) => {
          const btn = e.currentTarget;
          btn.disabled = true;
          btn.textContent = 'Scanning…';
          try {
            await ctx.api.reportsScanUnlinkedUpc();
            toast('Shopify UPC scan started — refresh in about a minute.', 'ok');
          } catch (err) {
            toast(err.message || 'Could not start scan', 'bad');
          } finally {
            btn.disabled = false;
            btn.textContent = '↻ Scan Shopify UPCs';
          }
        },
      }, '↻ Scan Shopify UPCs')
      : null;

    const publishQbpBtn = ctx.api.publishQbpMatches && (!ctx.can || ctx.can('catalog.write'))
      ? h('button.btn.sm.primary', {
        type: 'button',
        onclick: async (e) => {
          const btn = e.currentTarget;
          btn.disabled = true;
          btn.textContent = 'Publishing…';
          try {
            await ctx.api.publishQbpMatches(true);
            toast('Publishing all in-stock QBP matches to Shopify in the background!', 'ok');
          } catch (err) {
            toast(err.message || 'Could not start QBP publish', 'bad');
          } finally {
            btn.disabled = false;
            btn.textContent = 'Publish QBP Matches → Shopify';
          }
        },
      }, 'Publish QBP Matches → Shopify')
      : null;

    const list = renderPaginatedCard({
      title: 'Unlinked In-Stock Lightspeed Items · UPC Check',
      meta: (r.needsScan ? 'Not scanned against Shopify yet — click Scan Shopify UPCs · ' : '') + (r.generatedAt ? dateTime(r.generatedAt) : ''),
      defaultSort: { key: 'onHand', dir: 'desc' },
      toolbar: h('div.rep-filters', searchInput, reasonSel, sourceSel, brandSel, catSel, scanBtn, publishQbpBtn),
      getRows: () => rowsAll.filter((it) => {
        if (reasonFilter && it.reason !== reasonFilter) return false;
        if (catalogFilter) {
          const srcs = Array.isArray(it.catalogSources) && it.catalogSources.length ? it.catalogSources : ['Lightspeed POS'];
          if (srcs.indexOf(catalogFilter) === -1) return false;
        }
        if (brandFilter && it.brand !== brandFilter) return false;
        if (catFilter && it.category !== catFilter) return false;
        if (!q) return true;
        return (it.sku + ' ' + it.upc + ' ' + it.title + ' ' + it.brand + ' ' + it.category + ' ' + (it.catalogLabel || '')).toLowerCase().includes(q);
      }),
      columns: [
        {
          key: 'sku',
          label: 'Store ID / UPC',
          sortValue: (it) => it.sku || '',
          render: (it) => h('div',
            h('strong.mono', it.sku || '—'),
            h('div.small.muted.mono', it.upc ? ('UPC ' + it.upc) : 'No UPC')),
        },
        {
          key: 'title',
          label: 'Item',
          cls: 'title-cell',
          sortValue: (it) => it.title || '',
          render: (it) => h('div',
            h('strong', it.title),
            it.brand ? h('div.small.muted', it.brand + (it.category ? ' · ' + it.category : '')) : null),
        },
        {
          key: 'catalog',
          label: 'Catalog / Source',
          sortValue: (it) => it.catalogLabel || 'Lightspeed POS',
          render: (it) => {
            const srcs = Array.isArray(it.catalogSources) && it.catalogSources.length ? it.catalogSources : ['Lightspeed POS'];
            return h('div.row', { style: { flexWrap: 'wrap', gap: '4px' } },
              ...srcs.map((src) => h('span.badge', { class: src === 'Lightspeed POS' ? '' : 'ok' }, src)));
          },
        },
        { key: 'onHand', label: 'On Hand', num: true, sortValue: (it) => Number(it.onHand || 0), render: (it) => String(it.onHand || 0) },
        {
          key: 'reason',
          label: 'Why Not Linked',
          sortValue: (it) => it.reason || '',
          render: (it) => {
            const m = REASON_META[it.reason] || ['Unknown', '', ''];
            return h('div',
              h('span.badge', { class: m[1], title: m[2] || '' }, m[0]),
              m[2] ? h('div.small.muted', { style: { maxWidth: '280px', whiteSpace: 'normal', marginTop: '2px' } }, m[2]) : null);
          },
        },
      ],
      empty: 'No unlinked in-stock items match this filter.',
      onCsv: (rows) => downloadCsv(
        'ubc-unlinked-upc-report.csv',
        ['Store ID', 'UPC', 'Title', 'Brand', 'Category', 'Catalog / Source', 'On Hand', 'Reason'],
        rows.map((it) => [
          it.sku,
          it.upc,
          it.title,
          it.brand,
          it.category,
          it.catalogLabel || 'Lightspeed POS',
          it.onHand,
          (REASON_META[it.reason] && REASON_META[it.reason][0]) || it.reason,
        ]),
      ),
    });

    mount(bodyHost,
      h('div.kpis.dash-kpis',
        kpiBox('Unlinked in-stock', s.totalUnlinked || 0),
        kpiBox('Not in Shopify', s.notInShopifyCount || 0),
        kpiBox('No / Invalid UPC', (s.noUpcCount || 0) + (s.invalidUpcCount || 0), 'bad')),
      list.el);
  }

  function renderNoUpcReport(r) {
    const s = r.summary || { totalInStock: 0, missingUpc: 0, totalUnits: 0 };
    const items = r.items || [];
    let q = '';

    const searchInput = h('input.rep-search', {
      type: 'search',
      placeholder: 'Search title, brand, SKU…',
      oninput: (e) => { q = (e.target.value || '').trim().toLowerCase(); list.redraw(); },
    });

    const list = renderPaginatedCard({
      title: 'Shopify-matched items without UPC',
      meta: s.missingUpc.toLocaleString('en-US') + ' items',
      toolbar: h('div.rep-filters', searchInput),
      getRows: () => (!q ? items : items.filter((it) => (it.title + ' ' + it.brand + ' ' + it.category + ' ' + it.sku + ' ' + it.mpn).toLowerCase().includes(q))),
      columns: [
        {
          key: 'title',
          label: 'Matched item',
          cls: 'title-cell',
          render: (it) => h('div',
            h('a', { href: '#/products/' + it.id }, h('strong', it.title)),
            h('div.sku', 'SKU ' + it.sku + (it.brand ? ' · ' + it.brand : ''))),
        },
        { key: 'category', label: 'Category', opt: true },
        { key: 'price', label: 'Price', num: true, render: (it) => money(it.priceCents) },
        { key: 'qty', label: 'Qty', num: true, render: (it) => String(it.physicalQty || 0) },
      ],
      empty: 'All Shopify-matched in-stock items have a UPC!',
      onCsv: (rows) => downloadCsv(
        'shopify-matched-without-upc.csv',
        ['Title', 'Brand', 'Category', 'System SKU', 'MPN', 'Price', 'In-Store Qty', 'Shopify Admin URL'],
        rows.map((it) => [it.title, it.brand, it.category, it.sku, it.mpn, (it.priceCents / 100).toFixed(2), it.physicalQty, it.adminUrl || '']),
      ),
    });

    mount(bodyHost,
      h('div.kpis.dash-kpis',
        kpiBox('Shopify-matched in stock', s.totalInStock),
        kpiBox('Missing UPC', s.missingUpc, s.missingUpc ? 'attn' : ''),
        kpiBox('Units w/o UPC', s.totalUnits)),
      list.el);
  }

  function renderMarginReport(r) {
    const s = r.summary || { totalIssues: 0, noCostCount: 0, negativeMarginCount: 0, mapViolationCount: 0 };
    const items = r.items || [];
    let filterMode = 'all';
    let q = '';

    const modeSelect = h('select.rep-select', {
      onchange: (e) => { filterMode = e.target.value; list.redraw(); },
    },
    h('option', { value: 'all' }, 'All issues (' + s.totalIssues + ')'),
    h('option', { value: 'neg' }, 'Negative Margin (' + (s.negativeMarginCount || 0) + ')'),
    h('option', { value: 'map' }, 'MAP Violation (' + (s.mapViolationCount || 0) + ')'),
    h('option', { value: 'nocost' }, 'Missing Cost (' + (s.noCostCount || 0) + ')'));

    const searchInput = h('input.rep-search', {
      type: 'search',
      placeholder: 'Search title, brand, SKU…',
      oninput: (e) => { q = (e.target.value || '').trim().toLowerCase(); list.redraw(); },
    });

    const list = renderPaginatedCard({
      title: 'In-stock catalog health: Cost > Retail, MAP floor & missing cost',
      meta: s.totalIssues.toLocaleString('en-US') + ' items',
      toolbar: h('div.rep-filters', searchInput, modeSelect),
      getRows: () => items.filter((it) => {
        if (filterMode === 'neg' && it.issue !== 'negative_margin') return false;
        if (filterMode === 'map' && it.issue !== 'map_violation') return false;
        if (filterMode === 'nocost' && it.issue !== 'no_cost') return false;
        if (q && !(it.title + ' ' + it.brand + ' ' + it.sku).toLowerCase().includes(q)) return false;
        return true;
      }),
      columns: [
        {
          key: 'title',
          label: 'Item',
          cls: 'title-cell',
          render: (it) => h('div',
            h('a', { href: '#/products/' + it.id }, h('strong', it.title)),
            h('div.sku', (it.brand || '—') + ' · SKU ' + it.sku + ' · Qty ' + it.physicalQty)),
        },
        { key: 'price', label: 'Price', num: true, render: (it) => money(it.priceCents) },
        { key: 'cost', label: 'Cost', num: true, opt: true, render: (it) => (it.costCents && it.costCents > 0 ? money(it.costCents) : h('span.badge.warn', 'No cost')) },
        { key: 'map', label: 'MAP', num: true, opt: true, render: (it) => (it.mapCents && it.mapCents > 0 ? money(it.mapCents) : '—') },
        {
          key: 'margin',
          label: 'Alert / Margin',
          num: true,
          render: (it) => (it.issue === 'map_violation'
            ? h('span.badge.bad', 'Below MAP')
            : it.marginPct === null
              ? h('span.badge.warn', 'No cost')
              : h('span.badge.bad', pct(it.marginPct))),
        },
        {
          key: 'fix',
          label: 'Action',
          render: (it) => h('a.btn.sm', { href: '#/lightspeed-sheet?stock=physical&q=' + encodeURIComponent(it.sku) }, 'Bulk Sheet →'),
        },
      ],
      empty: 'No negative margin, MAP violation, or missing cost items in stock!',
      onCsv: (rows) => downloadCsv(
        'catalog-health-margin-and-map-issues.csv',
        ['Title', 'Brand', 'SKU', 'In-Store Qty', 'Price', 'Cost', 'MAP', 'Issue', 'Shopify Admin URL'],
        rows.map((it) => [it.title, it.brand, it.sku, it.physicalQty, (it.priceCents / 100).toFixed(2), it.costCents ? (it.costCents / 100).toFixed(2) : '', it.mapCents ? (it.mapCents / 100).toFixed(2) : '', it.issue, it.adminUrl || '']),
      ),
    });

    mount(bodyHost,
      h('div.kpis.dash-kpis',
        kpiBox('Negative margin', s.negativeMarginCount || 0, s.negativeMarginCount ? 'bad' : ''),
        kpiBox('MAP violations', s.mapViolationCount || 0, s.mapViolationCount ? 'bad' : ''),
        kpiBox('Missing cost', s.noCostCount || 0, s.noCostCount ? 'attn' : ''),
        kpiBox('Total issues', s.totalIssues || 0)),
      list.el);
  }

  function renderSalesReport(r) {
    const s = r.summary || { orderCount: 0, unitsSold: 0, revenueCents: 0, knownCostCents: 0, grossProfitCents: 0, marginPct: null };
    const topSkus = r.topSkus || [];
    const camps = r.campaigns || [];
    let q = '';

    const rangeSel = h('select.rep-select', {
      onchange: (e) => { salesDays = e.target.value; loadActive(true); },
    },
    h('option', { value: '7', selected: salesDays === '7' }, 'Last 7 days'),
    h('option', { value: '30', selected: salesDays === '30' }, 'Last 30 days'),
    h('option', { value: '90', selected: salesDays === '90' }, 'Last 90 days'),
    h('option', { value: 'all', selected: salesDays === 'all' }, 'All time'));

    const searchInput = h('input.rep-search', {
      type: 'search',
      placeholder: 'Filter SKU or product title…',
      oninput: (e) => { q = (e.target.value || '').trim().toLowerCase(); skuCard.redraw(); },
    });

    const campCard = card('Campaign Profitability (Online + POS Promos)', camps.length
      ? dataTable({
        columns: [
          { key: 'name', label: 'Promotion', render: (c) => h('a', { href: '#/promotions/' + c.id }, h('strong', c.name)) },
          { key: 'status', label: 'Status', render: (c) => h('span.badge', { class: c.status === 'active' ? 'ok' : '' }, c.status) },
          { key: 'orders', label: 'Orders', num: true, render: (c) => String(c.ordersCount || 0) },
          { key: 'units', label: 'Units', num: true, render: (c) => String(c.unitsSold || 0) },
          { key: 'rev', label: 'Revenue', num: true, render: (c) => money(c.revenueCents) },
          { key: 'profit', label: 'Est. Profit', num: true, opt: true, render: (c) => money(c.grossProfitCents) },
          { key: 'margin', label: 'Margin', num: true, render: (c) => (c.marginPct === null ? '—' : pct(c.marginPct)) },
        ],
        rows: camps,
      })
      : h('div.dash-empty', h('span.muted', 'No active or completed promotions in this window yet.')),
    { flush: !!camps.length });

    const skuCard = renderPaginatedCard({
      title: 'Top Selling Web SKUs & Margin',
      meta: topSkus.length + ' SKUs',
      toolbar: h('div.rep-filters', rangeSel, searchInput),
      getRows: () => (!q ? topSkus : topSkus.filter((it) => (it.sku + ' ' + it.title).toLowerCase().includes(q))),
      columns: [
        {
          key: 'title',
          label: 'Product / SKU',
          cls: 'title-cell',
          render: (it) => h('div',
            it.variantId ? h('a', { href: '#/products/' + it.variantId }, h('strong', it.title)) : h('strong', it.title),
            h('div.sku', 'SKU ' + it.sku + ' · ' + it.ordersCount + ' order(s)')),
        },
        { key: 'units', label: 'Units', num: true, render: (it) => String(it.unitsSold || 0) },
        { key: 'rev', label: 'Revenue', num: true, render: (it) => money(it.revenueCents) },
        { key: 'cost', label: 'Est. Cost', num: true, opt: true, render: (it) => (it.costCents ? money(it.costCents) : '—') },
        { key: 'margin', label: 'Margin', num: true, render: (it) => (it.marginPct === null ? '—' : h('span.badge', { class: it.marginPct < 0.15 ? 'warn' : 'ok' }, pct(it.marginPct))) },
      ],
      empty: 'No Shopify web orders recorded in this period yet.',
      onCsv: (rows) => downloadCsv(
        'ubc-web-sales-profitability.csv',
        ['SKU', 'Title', 'Orders', 'Units', 'Revenue ($)', 'Est Cost ($)', 'Est Profit ($)', 'Margin %'],
        rows.map((it) => [it.sku, it.title, it.ordersCount, it.unitsSold, (it.revenueCents / 100).toFixed(2), (it.costCents / 100).toFixed(2), (it.grossProfitCents / 100).toFixed(2), it.marginPct === null ? '' : (it.marginPct * 100).toFixed(1) + '%']),
      ),
    });

    mount(bodyHost,
      h('div.kpis.dash-kpis',
        kpiBox('Web orders', s.orderCount || 0),
        kpiBox('Gross revenue', money(s.revenueCents || 0)),
        kpiBox('Est. gross profit', money(s.grossProfitCents || 0), s.grossProfitCents > 0 ? 'ok' : ''),
        kpiBox('Avg. margin', s.marginPct === null ? '—' : pct(s.marginPct))),
      campCard,
      skuCard.el);
  }

  function renderAgingReport(r) {
    const s = r.summary || {};
    let searchQuery = '';
    const searchInput = h('input.rep-search', {
      type: 'search',
      placeholder: 'Search SKU, UPC, item, brand…',
      oninput: (e) => {
        searchQuery = (e.target.value || '').trim().toLowerCase();
        agingCard.redraw();
      },
    });
    const dayInput = h('input', {
      type: 'number',
      min: '0',
      max: '3650',
      value: String(agingDays),
      placeholder: '0',
      title: 'Minimum days without sale (0 = show all in-stock)',
      style: 'width:76px',
      onkeydown: (e) => {
        if (e.key === 'Enter') {
          const n = Math.max(0, Math.min(3650, Math.floor(Number(dayInput.value) || 0)));
          agingDays = String(n);
          loadActive(true);
        }
      },
    });
    const dayApplyBtn = h('button.btn.sm', {
      type: 'button',
      onclick: () => {
        const n = Math.max(0, Math.min(3650, Math.floor(Number(dayInput.value) || 0)));
        agingDays = String(n);
        loadActive(true);
      },
    }, 'Filter');
    const daySel = h('select.rep-select', {
      onchange: (e) => { agingDays = e.target.value; dayInput.value = agingDays; loadActive(true); },
    },
    [['0', 'All in-stock (0+)'], ['30', '30+ days'], ['60', '60+ days'], ['90', '90+ days'], ['180', '180+ days']]
      .map(([v, lbl]) => h('option', { value: v, selected: agingDays === v }, lbl)));
    const sheetBtn = h('a.btn.sm.primary', {
      href: '#/lightspeed-sheet?stock=physical&minDays=' + encodeURIComponent(agingDays),
    }, 'Bulk Sheet →');
    const syncSalesBtn = ctx.api.reportsSyncLightspeedSales
      ? h('button.btn.sm', {
        type: 'button',
        onclick: async (e) => {
          const btn = e.currentTarget;
          btn.disabled = true;
          btn.textContent = 'Syncing…';
          try {
            const res = await ctx.api.reportsSyncLightspeedSales();
            if (res.status === 'missing_sales_scope' || res.status === 'partial_shopify_only') {
              toast('Synced ' + (res.shopifyVariantsUpdated || 0) + ' online Shopify items. Reconnect Lightspeed in Integrations for in-store POS sales.', res.shopifyVariantsUpdated > 0 ? 'ok' : 'bad');
              if (res.shopifyVariantsUpdated > 0) loadActive(true);
            } else {
              toast('Synced ' + (res.salesLinesSeen || 0) + ' POS + ' + (res.shopifyLinesSeen || 0) + ' online lines.', 'ok');
              loadActive(true);
            }
          } catch (err) {
            toast(err.message || 'Could not sync Lightspeed sales', 'bad');
          } finally {
            btn.disabled = false;
            btn.textContent = '↻ Sync Sales';
          }
        },
      }, '↻ Sync Sales')
      : null;

    const agingCard = renderPaginatedCard({
      title: 'In-Stock Inventory · Days Without Sales',
      meta: 'Showing ' + (r.rows ? r.rows.length : 0) + ' · ' + dateTime(r.generatedAt),
      defaultSort: { key: 'days', dir: 'desc' },
      toolbar: h('div.rep-filters',
        searchInput,
        daySel,
        h('span.small.muted', 'Min days'),
        dayInput,
        dayApplyBtn,
        syncSalesBtn,
        sheetBtn),
      getRows: () => (r.rows || []).filter((it) => !searchQuery || (it.sku + ' ' + it.upc + ' ' + it.title + ' ' + it.brand + ' ' + it.category).toLowerCase().includes(searchQuery)),
      columns: [
        { key: 'sku', label: 'SKU / UPC', sortValue: (it) => it.sku || '', render: (it) => h('div', h('strong.mono', it.sku), it.upc ? h('div.small.muted.mono', it.upc) : null) },
        { key: 'title', label: 'Item', cls: 'title-cell', sortValue: (it) => it.title || '', render: (it) => h('div', h('strong', it.title), it.brand ? h('div.small.muted', it.brand + (it.category ? ' · ' + it.category : '')) : null) },
        { key: 'onHand', label: 'On Hand', num: true, sortValue: (it) => Number(it.onHand || 0), render: (it) => String(it.onHand) },
        { key: 'cost', label: 'Stock Cost', num: true, sortValue: (it) => Number(it.stockCostCents || 0), render: (it) => (it.stockCostCents ? money(it.stockCostCents) : '—') },
        {
          key: 'days',
          label: 'Days No Sale',
          num: true,
          sortValue: (it) => (it.daysWithoutSale === null || it.daysWithoutSale === undefined ? -1 : Number(it.daysWithoutSale)),
          render: (it) => {
            const d = it.daysWithoutSale;
            const txt = d === null || d === undefined ? '0 d' : (d + ' d' + (it.neverSold ? ' · no sale' : ''));
            const cls = d >= 90 ? 'warn' : (d < 30 && !it.neverSold ? 'ok' : '');
            return h('span.badge', {
              class: cls,
              title: it.neverSold ? 'No sale recorded yet — days since added to Hub' : 'Days since last sale',
            }, txt);
          },
        },
        { key: 'act', label: '', sortable: false, render: (it) => h('a.btn.sm', { href: '#/lightspeed-sheet?stock=physical&q=' + encodeURIComponent(it.sku) }, 'Bulk Sheet →') },
      ],
      empty: 'No in-stock items match this aging window.',
      onCsv: (rows) => downloadCsv(
        'ubc-days-without-sales.csv',
        ['SKU', 'UPC', 'Title', 'Brand', 'Category', 'On Hand', 'Unit Cost ($)', 'Stock Cost ($)', 'Retail ($)', 'Days Without Sale', 'Never Sold'],
        rows.map((it) => [it.sku, it.upc, it.title, it.brand, it.category, it.onHand, (it.costCents / 100).toFixed(2), (it.stockCostCents / 100).toFixed(2), (it.priceCents / 100).toFixed(2), it.daysWithoutSale ?? 0, it.neverSold ? 'Yes' : 'No']),
      ),
    });

    mount(bodyHost,
      h('div.kpis.dash-kpis',
        kpiBox('In-stock SKUs', s.totalSkus || 0),
        kpiBox('Units on hand', s.totalUnits || 0),
        kpiBox('Capital tied up (Cost)', money(s.totalCostCents || 0), 'warn'),
        kpiBox('No recorded Hub sale', s.neverSoldCount || 0)),
      agingCard.el);
  }

  function renderHeldReport(r) {
    const held = r.held || { total: 0, byReason: [], items: [] };
    const pm = r.pendingMatches || { total: 0, byReason: [], items: [] };
    const REASON_LABELS = {
      below_map: 'Below MAP floor',
      map_violation: 'Below MAP floor',
      low_margin: 'Margin below minimum',
      negative_margin: 'Negative margin (loss)',
      missing_cost: 'Missing cost in Lightspeed',
      no_cost: 'Missing cost in Lightspeed',
      price_jump: 'Large price change',
      missing_photo: 'Missing product photo',
      duplicate_upc: 'Duplicate UPC',
    };
    const labelFor = (code) => REASON_LABELS[code] || String(code || 'unknown').replace(/_/g, ' ');

    let subTab = (held.total || 0) > 0 || (pm.total || 0) === 0 ? 'holds' : 'matches';
    let heldSearch = '';
    let heldReason = '';
    let heldCatalog = '';
    const heldCatCounts = new Map();
    for (const it of held.items || []) {
      const srcs = Array.isArray(it.catalogSources) && it.catalogSources.length ? it.catalogSources : ['Lightspeed POS'];
      for (const s of srcs) heldCatCounts.set(s, (heldCatCounts.get(s) || 0) + 1);
    }
    const sortedHeldCats = Array.from(heldCatCounts.entries()).sort((a, b) => b[1] - a[1]);

    const subTabsEl = h('div.rep-subtabs');
    const viewHost = h('div.stack');

    const heldSearchInput = h('input.rep-search', {
      type: 'search',
      placeholder: 'Search title, SKU, brand, catalog, reason…',
      oninput: (e) => { heldSearch = (e.target.value || '').trim().toLowerCase(); drawSubView(); },
    });
    const heldCatSel = h('select.input', {
      style: { width: 'auto', minWidth: '175px' },
      onchange: (e) => { heldCatalog = e.target.value; drawSubView(); },
    }, [
      h('option', { value: '' }, 'All catalogs (' + (held.items || []).length + ')'),
      ...sortedHeldCats.map(([c, n]) => h('option', { value: c }, c + ' (' + n + ')')),
    ]);

    let pmSearch = '';
    const pmSearchInput = h('input.rep-search', {
      type: 'search',
      placeholder: 'Search Shopify title, barcode, Lightspeed SKU…',
      oninput: (e) => { pmSearch = (e.target.value || '').trim().toLowerCase(); drawSubView(); },
    });

    const drawSubTabs = () => {
      mount(subTabsEl,
        h('button.rep-subtab', {
          type: 'button',
          class: subTab === 'holds' ? 'on' : '',
          onclick: () => { subTab = 'holds'; drawSubTabs(); drawSubView(); },
        }, 'Safety Holds (' + (held.total || 0).toLocaleString('en-US') + ')'),
        h('button.rep-subtab', {
          type: 'button',
          class: subTab === 'matches' ? 'on' : '',
          onclick: () => { subTab = 'matches'; drawSubTabs(); drawSubView(); },
        }, 'Pending UPC Matches (' + (pm.total || 0).toLocaleString('en-US') + ')'));
    };

    const drawSubView = () => {
      if (subTab === 'matches') {
        const pmCard = renderPaginatedCard({
          title: 'Pending UPC Match Approvals',
          meta: (pm.total || 0).toLocaleString('en-US') + ' waiting confirmation — bridged by SKU/MPN because Lightspeed lacks barcode',
          toolbar: h('div.rep-filters', pmSearchInput, h('a.btn.sm.primary', { href: '#/upc-matches' }, 'Review & Approve →')),
          getRows: () => (pm.items || []).filter((it) => {
            if (!pmSearch) return true;
            return ((it.shopifyTitle || '') + ' ' + (it.barcode || '') + ' ' + (it.lsSku || '') + ' ' + (it.lsTitle || '') + ' ' + (it.reason || '')).toLowerCase().includes(pmSearch);
          }),
          columns: [
            { key: 'kind', label: 'Type', sortValue: (it) => it.kind || '', render: (it) => h('span.badge', it.kind || 'add') },
            { key: 'shopify', label: 'Shopify Product', cls: 'title-cell', sortValue: (it) => it.shopifyTitle || '', render: (it) => h('div', h('strong', it.shopifyTitle || '—'), it.barcode ? h('div.small.muted.mono', 'UPC: ' + it.barcode) : null) },
            { key: 'ls', label: 'Matched Lightspeed Item', cls: 'title-cell', sortValue: (it) => it.lsTitle || '', render: (it) => h('div', h('strong', it.lsTitle || '—'), it.lsSku ? h('div.small.muted.mono', 'SKU: ' + it.lsSku) : null) },
            { key: 'reason', label: 'Why Needs Approval', sortValue: (it) => it.reason || '', render: (it) => h('span.badge.warn', it.reason) },
          ],
          empty: 'No pending UPC match proposals.',
        });
        mount(viewHost, pmCard.el);
        return;
      }

      const reasonPills = h('div.row', { style: { flexWrap: 'wrap', gap: '6px' } },
        h('button.rep-subtab', {
          type: 'button',
          class: heldReason === '' ? 'on' : '',
          onclick: () => { heldReason = ''; drawSubView(); },
        }, 'All (' + (held.items || []).length + ')'),
        ...(held.byReason || []).map((b) => h('button.rep-subtab', {
          type: 'button',
          class: heldReason === b.reason ? 'on' : '',
          onclick: () => { heldReason = b.reason; drawSubView(); },
        }, labelFor(b.reason) + ' (' + b.n + ')')));

      const heldCard = renderPaginatedCard({
        title: 'Held for Review (Safety Rules)',
        meta: (held.total || 0).toLocaleString('en-US') + ' held · ' + dateTime(r.generatedAt),
        defaultSort: { key: 'qty', dir: 'desc' },
        toolbar: h('div.stack', { style: { width: '100%', gap: '8px' } },
          reasonPills,
          h('div.rep-filters', heldSearchInput, heldCatSel)),
        getRows: () => (held.items || []).filter((it) => {
          if (heldReason && (it.reasons || []).indexOf(heldReason) === -1) return false;
          if (heldCatalog) {
            const srcs = Array.isArray(it.catalogSources) && it.catalogSources.length ? it.catalogSources : ['Lightspeed POS'];
            if (srcs.indexOf(heldCatalog) === -1) return false;
          }
          if (!heldSearch) return true;
          return (it.sku + ' ' + it.title + ' ' + it.brand + ' ' + (it.catalogLabel || '') + ' ' + (it.reasons || []).join(' ')).toLowerCase().includes(heldSearch);
        }),
        columns: [
          { key: 'sku', label: 'SKU', sortValue: (it) => it.sku || '', render: (it) => h('code', it.sku || '—') },
          { key: 'title', label: 'Item', cls: 'title-cell', sortValue: (it) => it.title || '', render: (it) => h('div', h('strong', it.title), it.brand ? h('div.small.muted', it.brand + ' · ' + it.stream) : null) },
          {
            key: 'catalog',
            label: 'Catalog / Source',
            sortValue: (it) => it.catalogLabel || 'Lightspeed POS',
            render: (it) => {
              const srcs = Array.isArray(it.catalogSources) && it.catalogSources.length ? it.catalogSources : ['Lightspeed POS'];
              return h('div.row', { style: { flexWrap: 'wrap', gap: '4px' } },
                ...srcs.map((src) => h('span.badge', { class: src === 'Lightspeed POS' ? '' : 'ok' }, src)));
            },
          },
          { key: 'reason', label: 'Why Held', sortValue: (it) => (it.reasons || [])[0] || '', render: (it) => h('div.row', { style: { flexWrap: 'wrap', gap: '4px' } }, ...(it.reasons || []).map((rc) => h('span.badge.warn', labelFor(rc)))) },
          { key: 'price', label: 'Price', num: true, sortValue: (it) => it.priceCents || 0, render: (it) => money(it.priceCents || 0) },
          { key: 'cost', label: 'Cost', num: true, sortValue: (it) => it.costCents || 0, render: (it) => (it.costCents ? money(it.costCents) : h('span.muted', '—')) },
          {
            key: 'map',
            label: 'MAP by Source',
            num: true,
            sortValue: (it) => it.mapCents || 0,
            render: (it) => {
              const parts = [];
              if (it.lsMapCents) parts.push(h('div.small', h('strong', 'LS: '), money(it.lsMapCents)));
              if (Array.isArray(it.supplierMaps) && it.supplierMaps.length) {
                for (const sm of it.supplierMaps) {
                  parts.push(h('div.small', h('strong', sm.supplier + ': '), money(sm.mapCents)));
                }
              } else if (it.mapCents && !it.lsMapCents) {
                parts.push(h('div.small', money(it.mapCents)));
              }
              return parts.length ? h('div', { style: { textAlign: 'right', lineHeight: '1.35' } }, ...parts) : h('span.muted', '—');
            },
          },
          { key: 'qty', label: 'On Hand', num: true, sortValue: (it) => it.physicalQty || 0, render: (it) => String(it.physicalQty || 0) },
          {
            key: 'act',
            label: '',
            sortable: false,
            render: (it) => (it.sku
              ? h('a.btn.sm', { href: '#/lightspeed-sheet?q=' + encodeURIComponent(it.sku) }, 'Edit Price →')
              : null),
          },
        ],
        empty: 'No held items match this filter.',
        onCsv: (rows) => downloadCsv(
          'ubc-held-for-review.csv',
          ['SKU', 'Title', 'Brand', 'Catalog / Source', 'Stream', 'Reasons', 'Price ($)', 'Cost ($)', 'MAP ($)', 'On Hand'],
          rows.map((it) => [it.sku, it.title, it.brand, it.catalogLabel || 'Lightspeed POS', it.stream, (it.reasons || []).join('; '), ((it.priceCents || 0) / 100).toFixed(2), it.costCents ? (it.costCents / 100).toFixed(2) : '', it.mapCents ? (it.mapCents / 100).toFixed(2) : '', it.physicalQty || 0]),
        ),
      });
      mount(viewHost, heldCard.el);
    };

    drawSubTabs();
    drawSubView();

    const reasonKpis = (held.byReason || []).slice(0, 3).map((b) => kpiBox(labelFor(b.reason), b.n, 'warn'));
    mount(bodyHost,
      h('div.kpis.dash-kpis',
        kpiBox('Safety Holds', held.total || 0, held.total ? 'warn' : 'ok'),
        kpiBox('Pending UPC Matches', pm.total || 0, pm.total ? 'warn' : 'ok'),
        ...reasonKpis),
      subTabsEl,
      viewHost);
  }

  const refreshBtn = ctx.api.refreshSkuIndex && (!ctx.can || ctx.can('catalog.write'))
    ? h('button.btn.sm', {
      type: 'button',
      onclick: async (e) => {
        const btn = e.currentTarget;
        btn.disabled = true;
        btn.textContent = 'Refreshing…';
        try {
          await ctx.api.refreshSkuIndex();
          toast('Web SKU/MPN search index refresh queued — live in ~10s.', 'ok');
        } catch (err) {
          toast(err.message || 'Could not queue index refresh', 'bad');
        } finally {
          btn.disabled = false;
          btn.textContent = '↻ Search Index';
        }
      },
    }, '↻ Search Index')
    : null;

  drawTabs();
  loadActive(false);

  return h('div.stack.rep-root',
    pageHead('Reports', 'Catalog health, UPC sync, Margins & MAP, Sales & Aging', refreshBtn ? [refreshBtn] : []),
    tabsHost,
    subTabsHost,
    bodyHost);
}
