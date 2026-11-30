// Renders the printable operator manuals (docs/manuals/*.html) to the PDFs served by Help & Guides.
//   node scripts/build-manuals.mjs
// Uses Playwright's Chromium (same as tests/e2e). Set CHROME_PATH to use a system Chrome instead.
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const root = join(dirname(fileURLToPath(import.meta.url)), '..');

const MANUALS = [
  { src: 'docs/manuals/hub-manual.html', out: 'apps/admin/docs/UBC_Commerce_Hub_Manual_Carlos.pdf', footer: 'UBC Commerce Hub Operator Guide' },
  { src: 'docs/manuals/store-manual.html', out: 'apps/admin/docs/UBC_Shopify_Manual_Carlos.pdf', footer: 'UBC Shopify Store Operator Guide' },
];

const footerTemplate = (label) => `
  <div style="width:100%;margin:0 0.42in;padding-top:6px;border-top:1px solid #e1e6ec;display:flex;justify-content:space-between;
              font-family:'Segoe UI',Inter,sans-serif;font-size:8px;color:#52606d;-webkit-print-color-adjust:exact">
    <span>University Bicycle Center · ${label}</span>
    <span>Built by <b>TwoIT Solutions LLC</b> · <b style="color:#14202D">www.twoitsolutions.com</b> · Page <span class="pageNumber"></span> of <span class="totalPages"></span></span>
  </div>`;

const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {});
try {
  for (const m of MANUALS) {
    const page = await browser.newPage();
    await page.goto(pathToFileURL(join(root, m.src)).href, { waitUntil: 'load' });
    await page.evaluate(() => document.fonts.ready);
    await page.pdf({
      path: join(root, m.out),
      format: 'Letter',
      printBackground: true,
      preferCSSPageSize: true,
      displayHeaderFooter: true,
      headerTemplate: '<span></span>',
      footerTemplate: footerTemplate(m.footer),
      tagged: true,
    });
    await page.close();
    console.log('wrote', m.out);
  }
} finally {
  await browser.close();
}
