const { chromium } = require('playwright');
const { test, before, after } = require('node:test');
const { join } = require('node:path');
const { pathToFileURL } = require('node:url');
const assert = require('node:assert/strict');

let browser, page, tracePaint, assertLocalGradient;
before(async () => {
  ({ tracePaint, assertLocalGradient } = await import('./paint-trace.mjs'));
  browser = await chromium.launch({ channel: process.env.SVG_BROWSER || undefined });
  page = await browser.newPage({ viewport: { width: 960, height: 610 } });
});
after(async () => {
  await browser?.close();
});
const opts = { id: 'sky' };
function svg({
  id = 'sky',
  fill = 'url(#sky)',
  target = 'tile',
  type = 'linearGradient',
  stops = '<stop stop-color="red"/><stop offset="1" stop-color="blue"/>',
  attr = '',
} = {}) {
  return (
    '<svg width="160" height="100"><defs><' +
    type +
    ' id="' +
    id +
    '">' +
    stops +
    '</' +
    type +
    '></defs><rect id="' +
    target +
    '" width="150" height="95" fill="' +
    fill +
    '" ' +
    attr +
    '/></svg>'
  );
}
async function render(html) {
  await page.setContent('<!doctype html><meta charset="utf-8">' + html);
  return page.locator('#tile');
}
test('demo exposes the wrong gradient and demonstrates a passing repair', async () => {
  await page.goto(pathToFileURL(join(__dirname, 'demo.html')).href);
  const target = page.locator('#paint');
  const report = await tracePaint(target, opts);
  assert.equal(report.status, 'foreign');
  assert.deepEqual(report.responsive, [1]);
  assert.equal(report.captures, 12);
  await page.locator('#toggle').click();
  assert.equal((await assertLocalGradient(target, { id: 'sky-secondary' })).status, 'local');
});
test('identical gradient colors still reveal the external dependency', async () => {
  const target = await render(svg({ target: 'first' }) + svg());
  await assert.rejects(
    assertLocalGradient(target, opts),
    (e) => e.report.status === 'foreign' && e.report.candidates[1].local,
  );
});
test('the first instance can be correct despite duplicate IDs', async () => {
  const target = await render(svg() + svg({ target: 'other' }));
  const report = await assertLocalGradient(target, opts);
  assert.equal(report.candidates.length, 2);
  assert.deepEqual(report.responsive, [1]);
});
test('radial gradient with CSS variable fill', async () => {
  const target = await render(
    '<style>rect{--paint:url(#sky);fill:var(--paint)}</style>' +
      svg({ type: 'radialGradient', fill: 'red' }),
  );
  const report = await assertLocalGradient(target, opts);
  assert.equal(report.candidates[0].type, 'radialGradient');
});
test('stroke can respond independently of fill', async () => {
  const target = await render(svg({ fill: 'none', attr: 'stroke="url(#sky)" stroke-width="25"' }));
  await assertLocalGradient(target, opts);
});
test('retains the exact original style text and absent attributes', async () => {
  const target = await render(
    svg({
      stops: '<stop style="stop-color: navy !important;  opacity: 1"/><stop offset="1" stop-color="red"/>',
    }),
  );
  const before = await page.content();
  await assertLocalGradient(target, opts);
  assert.equal(await page.content(), before);
});
test('CSS-special identifiers are matched literally', async () => {
  const target = await render(svg({ id: ':r1:', fill: 'url(#:r1:)' }));
  await assertLocalGradient(target, { id: ':r1:' });
});
test('duplicate IDs inside an open shadow root use that tree only', async () => {
  await render(svg({ target: 'outside' }) + '<div id="host"></div>');
  await page.locator('#host').evaluate((node, content) => {
    node.attachShadow({ mode: 'open' }).innerHTML = content;
  }, svg());
  const report = await assertLocalGradient(page.locator('#tile'), opts);
  assert.equal(report.candidates.length, 1);
});
test('a target inside an iframe is measured in its own document', async () => {
  await render(svg({ target: 'outside' }) + '<iframe></iframe>');
  const frame = page.frames().find((f) => f !== page.mainFrame());
  await frame.setContent(svg());
  const report = await assertLocalGradient(frame.locator('#tile'), opts);
  assert.equal(report.candidates.length, 1);
});
test('solid paint cannot establish a dependency', async () => {
  const target = await render(svg({ fill: 'black' }));
  const r = await tracePaint(target, opts);
  assert.equal(r.reason, 'no-visible-response');
  assert.equal(r.status, 'inconclusive');
});
test('no gradient found', async () => {
  const t = await render(svg());
  assert.equal((await tracePaint(t, { id: 'absent' })).reason, 'no-gradient');
});
test('direct stops required', async () => {
  const t = await render(svg({ stops: '' }));
  await assert.rejects(assertLocalGradient(t, opts), (e) => e.report.reason === 'missing-direct-stops');
});
test('candidate and stop budgets reject excess work', async () => {
  let t = await render(svg() + svg({ target: 'other' }));
  assert.equal((await tracePaint(t, { ...opts, maximum: 1 })).reason, 'candidate-limit');
  t = await render(svg({ stops: '<stop/>'.repeat(257) }));
  assert.equal((await tracePaint(t, opts)).reason, 'stop-limit');
});
test('the target must resolve to one visible element', async () => {
  let t = await render(svg() + svg());
  assert.equal((await tracePaint(t, opts)).reason, 'expected-one-target');
  t = await render(svg({ attr: 'display="none"' }));
  assert.equal((await tracePaint(t, opts)).reason, 'invisible-target');
});
test('ordinary HTML elements are out of scope', async () => {
  const t = await render('<div id="tile">Tile</div>');
  assert.equal((await tracePaint(t, opts)).reason, 'outside-svg');
});
test('concurrent calls on one page fail early', async () => {
  const t = await render(svg());
  const active = tracePaint(t, opts);
  await assert.rejects(tracePaint(t, opts), /one paint trace/);
  await active;
});
test('validation rejects unbounded capture options', async () => {
  const t = await render(svg());
  for (const config of [{}, { ...opts, maximum: 99 }, { ...opts, timeout: 0 }])
    await assert.rejects(tracePaint(t, config));
});

// Inject failure at the Playwright transport boundary. The DOM and handles are real.
function withCapture(target, override) {
  return new Proxy(target, {
    get(obj, key) {
      if (key !== 'elementHandle') return Reflect.get(obj, key, obj);
      return async (options) => {
        const handle = await target.elementHandle(options);
        const actual = handle.screenshot.bind(handle);
        let calls = 0;
        handle.screenshot = (opts) => override(++calls, () => actual(opts));
        return handle;
      };
    },
  });
}
test('restores stops after a transport failure during measurement', async () => {
  const t = await render(svg());
  const html = await page.content();
  const faulty = withCapture(t, (i, capture) => {
    if (i === 3) throw Error('transport failed');
    return capture();
  });
  await assert.rejects(tracePaint(faulty, opts), /transport failed/);
  assert.equal(await page.content(), html);
  await assertLocalGradient(t, opts);
});
test('instability at each stage is inconclusive and leaves the same markup', async () => {
  for (const [failure, reason] of [
    [2, 'unstable-baseline'],
    [4, 'unstable-paint'],
    [7, 'baseline-not-restored'],
  ]) {
    const t = await render(svg());
    const before = await page.content();
    const flaky = withCapture(t, (i, capture) =>
      i === failure
        ? require('pngjs').PNG.sync.write({ width: 1, height: 1, data: Buffer.alloc(4) })
        : capture(),
    );
    assert.equal((await tracePaint(flaky, opts)).reason, reason);
    assert.equal(await page.content(), before);
  }
});
test('a replaced gradient candidate invalidates a trace', async () => {
  const t = await render(svg());
  const changing = withCapture(t, async (i, capture) => {
    const frame = await capture();
    if (i === 2)
      await page.locator('linearGradient').evaluate((node) => node.replaceWith(node.cloneNode(true)));
    return frame;
  });
  assert.equal((await tracePaint(changing, opts)).reason, 'dom-changed');
});
test('a one-pixel response is treated as weak evidence', async () => {
  const t = await render(svg({ attr: 'style="width:1px;height:1px"' }));
  const r = await tracePaint(t, opts);
  assert.equal(r.reason, 'weak-or-unexpected-response');
});
test('gradient signal is stable across three viewport sizes', async () => {
  await page.goto(pathToFileURL(join(__dirname, 'demo.html')).href);
  for (const [width, height] of [
    [1280, 720],
    [960, 516],
    [390, 850],
  ]) {
    await page.setViewportSize({ width, height });
    const r = await tracePaint(page.locator('#paint'), opts);
    assert.equal(r.status, 'foreign', JSON.stringify(r));
    assert.ok(r.candidates[0].signalPixels > 1000);
    assert.equal(r.candidates[1].signalPixels, 0);
  }
});
