import { h, mount } from '../ui/dom.js';
import { pageHead } from '../ui/components.js';
import { settingsWorkspaceTabs } from './settings.js?v=91';

const GUIDES = [
  {
    id: 'hub',
    badge: 'Guide 1 · Hub',
    title: 'UBC Hub Guide',
    desc: 'How Hub matching works (UPC Matches & Vendor Catalogs), supplier connections (JBI, HLC, QBP, Specialized), Create in Shopify, Promotions and what\'s new.',
    thumb: 'img/guides/hub-create-shopify.png',
    html: 'docs/UBC_Commerce_Hub_Interactive_Walkthrough.html',
    pdf: 'docs/UBC_Commerce_Hub_Manual_Carlos.pdf',
    pdfName: 'UBC_Commerce_Hub_Manual_Carlos.pdf',
  },
  {
    id: 'store',
    badge: 'Guide 2 · Storefront',
    title: 'UBC Store Guide',
    desc: 'Storefront map, Shopify Admin areas, smart collections (incl. Trikes), "Low stock" / "In stock" labels, and fixing photos or pages.',
    thumb: 'img/guides/product-pdp.png',
    html: 'docs/UBC_Shopify_Store_Interactive_Walkthrough.html',
    pdf: 'docs/UBC_Shopify_Manual_Carlos.pdf',
    pdfName: 'UBC_Shopify_Manual_Carlos.pdf',
  },
  {
    id: 'metaobjects',
    badge: 'Guide 3 · Content',
    title: 'Pages & Metaobjects',
    desc: 'Edit tune-up prices, store hours, financing, Low Price Guarantee, Florida Law, and colors without code.',
    thumb: 'img/guides/shopify-metaobjects.png',
    html: 'docs/UBC_Shopify_Interactive_Walkthrough.html',
    pdf: 'docs/UBC_Shopify_Content_and_Metaobjects_Manual_Carlos.pdf',
    pdfName: 'UBC_Shopify_Content_and_Metaobjects_Manual_Carlos.pdf',
  },
];

export async function renderHelp(ctx) {
  let activeId = (ctx.query && ctx.query.guide) || null;
  const host = h('div.stack.rep-root');

  const draw = () => {
    const selected = activeId ? GUIDES.find((g) => g.id === activeId) : null;

    if (!selected) {
      const grid = h('div.help-card-grid', GUIDES.map((g) =>
        h('article.card.help-guide-card',
          h('div.help-card-thumb', { onclick: () => { activeId = g.id; draw(); } },
            h('img', { src: g.thumb, alt: g.title, loading: 'lazy' }),
            h('span.help-play-pill', '▶ Interactive Guide')),
          h('div.card-body.stack-sm',
            h('span.small.muted', { style: { fontWeight: '700', textTransform: 'uppercase', letterSpacing: '0.06em' } }, g.badge),
            h('h3', { style: { margin: '0', fontSize: '16px', cursor: 'pointer' }, onclick: () => { activeId = g.id; draw(); } }, g.title),
            h('p.small.muted', { style: { margin: '0', flex: '1' } }, g.desc),
            h('div.row', { style: { marginTop: '8px' } },
              h('button.btn.primary.sm', { type: 'button', onclick: () => { activeId = g.id; draw(); } }, 'Open guide →'),
              h('a.btn.sm', { href: g.pdf, target: '_blank', rel: 'noopener' }, 'PDF ↗'))))));

      const matchingCard = h('section.card.stack-sm',
        h('h3', { style: { margin: '0', fontSize: '16px' } }, 'How Hub Matching Works (UPC Matches & Vendor Catalogs)'),
        h('p.small.muted', { style: { margin: '0' } }, 'Lightspeed is strictly read-only and is never modified. Workstand continues to own the Shopify catalog; archived Lightspeed items and deleted Workstand variants are excluded from review lists.'),
        h('div.stack-sm',
          h('div',
            h('strong', '1. UPC Matches (Lightspeed ↔ Shopify) — '),
            h('a', { href: '#/upc-matches' }, 'Open UPC Matches →'),
            h('ul.small', { style: { margin: '4px 0 0 18px' } },
              h('li', h('strong', 'Automatic: '), 'Direct matches link automatically when Lightspeed and Shopify share the exact same UPC, MPN, or SKU.'),
              h('li', h('strong', 'Supplier-bridged (Pending review): '), 'When Lightspeed and Shopify do not match directly, the Hub checks connected vendor catalogs (such as JBI) as a bridge—tying an MPN or SKU on one side to the UPC on the other. Because short numeric MPNs can collide across brands, bridged matches always stay in Pending (showing the bridging code in Note) until a human clicks Approve or Reject.'))),
          h('div',
            h('strong', '2. Vendor Catalogs (Lightspeed ↔ Suppliers, e.g. JBI) — '),
            h('a', { href: '#/suppliers' }, 'Open Vendor Catalogs →'),
            h('ul.small', { style: { margin: '4px 0 0 18px' } },
              h('li', h('strong', 'Automatic: '), 'Exact UPC or MPN matches between Lightspeed and the vendor catalog link automatically to track vendor cost and warehouse stock.'),
              h('li', h('strong', 'Item Matching Review Queue: '), 'Partial matches based on brand, MPN, or title similarity wait for human Approve / Reject and do not touch Shopify.'),
              h('li', h('strong', 'Safety guard: '), 'Promote Unmatched is disabled while Workstand owns the Shopify catalog, and vendor stock is never summed with physical store stock (Tampa / Alafia).')))));

      mount(host,
        pageHead('Help & Guides', 'Choose a guide to launch the interactive walkthrough or open the printable PDF'),
        settingsWorkspaceTabs('help'),
        grid,
        matchingCard,
        h('div.small.muted', { style: { textAlign: 'center', paddingTop: '8px' } },
          'Manuals & platform built by ',
          h('a', { href: 'https://www.twoitsolutions.com', target: '_blank', rel: 'noopener' }, h('strong', 'TwoIT Solutions LLC'))));
      return;
    }

    const iframe = h('iframe.help-player.help-player--full', {
      src: selected.html,
      title: selected.title,
      loading: 'eager',
      allowfullscreen: true,
    });

    mount(host,
      pageHead(selected.title, selected.desc, [
        h('button.btn.sm', { type: 'button', onclick: () => { activeId = null; draw(); } }, '← All Guides'),
        h('a.btn.primary.sm', { href: selected.html, target: '_blank', rel: 'noopener' }, 'Fullscreen ↗'),
        h('a.btn.sm', { href: selected.pdf, download: selected.pdfName }, 'Download PDF'),
      ]),
      iframe);
  };

  draw();
  return host;
}
