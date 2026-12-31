const { chromium } = require('playwright');
const { pathToFileURL } = require('node:url');
const { join } = require('node:path');

async function demo() {
  const { tracePaint, assertLocalGradient } = await import('./paint-trace.mjs');
  const browser = await chromium.launch({ channel: process.env.SVG_BROWSER || undefined });
  try {
    const page = await browser.newPage();
    await page.goto(pathToFileURL(join(__dirname, 'demo.html')).href);
    const icon = page.locator('#paint');
    const before = await tracePaint(icon, { id: 'sky' });
    console.log('With duplicate IDs', before);
    await page.locator('#toggle').click();
    const after = await assertLocalGradient(icon, { id: 'sky-secondary' });
    console.log('With unique IDs', after);
  } finally {
    await browser.close();
  }
}
demo().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
