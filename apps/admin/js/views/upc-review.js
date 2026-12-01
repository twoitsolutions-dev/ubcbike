import { h, mount } from '../ui/dom.js';
import { card, dataTable, errorBox, loading, pageHead, toast } from '../ui/components.js';
import { money } from '../ui/format.js';

function priceCell(cents, compareCents) {
  if (cents === null || cents === undefined) return '—';
  return h('span', money(cents), compareCents && compareCents > cents ? h('span.muted', { style: { textDecoration: 'line-through', marginLeft: '6px' } }, money(compareCents)) : null);
}

/**
 * UPC Matches: strict UPC-only matching.
 * When matched by UPC, displays Store ID (Lightspeed System ID) and Vendor ID (Brand SKU / MPN).
 */
export async function renderUpcReview(ctx, opts) {
  const embedded = !!(opts && opts.embedded);
  const canWrite = ctx.can('catalog.write');
  let search = '';
  const host = h('div', loading('Loading UPC matches…'));
  const countBadge = h('span.small.muted', { style: { whiteSpace: 'nowrap' } }, '');

  const searchInput = h('input.input', {
    type: 'search',
    placeholder: 'Search by UPC, Store ID, Vendor ID, or title…',
    style: { flex: '1 1 260px', minWidth: '200px' },
    oninput: (e) => {
      search = String(e.target.value || '').trim().toLowerCase();
      renderTable();
    },
  });

  let currentRows = [];

  const renderTable = () => {
    const filtered = search
      ? currentRows.filter((p) => {
        const hay = [
          p.ls_upc,
          p.shopify_barcode,
          p.ls_sku,
          p.ls_item_id,
          p.vendor_id,
          p.ls_mpn,
          p.ls_title,
          p.shopify_title,
        ].filter(Boolean).join(' ').toLowerCase();
        return hay.includes(search);
      })
      : currentRows;

    countBadge.textContent = filtered.length.toLocaleString('en-US')
      + (filtered.length !== currentRows.length ? ' of ' + currentRows.length.toLocaleString('en-US') : '')
      + ' UPC matches';

    const table = dataTable({
      columns: [
        { key: 'upc', label: 'UPC', render: (p) => h('code', p.ls_upc || p.shopify_barcode || '—') },
        { key: 'store_id', label: 'Store ID', render: (p) => h('code', p.ls_sku || p.ls_item_id || '—') },
        { key: 'vendor_id', label: 'Vendor ID', render: (p) => (p.vendor_id || p.ls_mpn ? h('code', p.vendor_id || p.ls_mpn) : h('span.muted', '—')) },
        { key: 'title', label: 'Product', cls: 'title-cell', render: (p) => h('div',
          h('strong', p.ls_title || p.shopify_title || '—'),
          h('div.sku', 'Stock ' + (p.ls_qty || 0))) },
        { key: 'ls$', label: 'Lightspeed Price', num: true, render: (p) => priceCell(p.ls_price_cents, p.ls_compare_at_cents) },
        { key: 'now', label: 'Shopify Now', num: true, opt: true, render: (p) => priceCell(p.shopify_price_cents, p.shopify_compare_at_cents) },
      ],
      rows: filtered,
      empty: search ? 'No UPC matches found for "' + search + '".' : 'No UPC matches yet.',
    });

    mount(host,
      card(null, table, { flush: true }),
      currentRows.length >= 1000 ? h('p.small.muted', 'Showing the first 1,000 UPC matches. Use the search box to narrow down.') : null);
  };

  const draw = async () => {
    let data;
    try {
      data = await ctx.api.upcReview('approved');
    } catch (e) { mount(host, errorBox(e)); return; }
    if (!ctx.isCurrent()) return;
    currentRows = (data.proposals || []).filter((p) => p.kind !== 'remove');
    renderTable();
  };

  const runBtn = canWrite ? h('button.btn.sm', { onclick: async () => {
    try { await ctx.api.runUpcMatch(); toast('UPC matching started — refresh in about a minute'); } catch (e) { toast(e.message, 'bad'); }
  } }, 'Find UPC matches') : null;

  draw();
  return h('div.stack',
    embedded ? null : pageHead('UPC Matches',
      'Matched strictly by UPC. Shows Store ID (Lightspeed System ID) and Vendor ID (Brand SKU / MPN).',
      runBtn ? [runBtn] : []),
    card(null, h('div.row', { style: { gap: '10px', alignItems: 'center', flexWrap: 'wrap' } },
      searchInput,
      countBadge,
      embedded ? runBtn : null)),
    host);
}
