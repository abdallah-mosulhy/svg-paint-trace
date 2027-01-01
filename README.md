# SVG Paint Trace · Playwright SVG gradient diagnostics

**Which gradient actually paints this icon?** A Playwright assertion for duplicate IDs in inline SVG. Change each candidate temporarily, measure which one affects the target’s rendered pixels and check that the original appearance returns.

[**Try the browser example ↗**](https://abdallah-mosulhy.github.io/kitfold-html/examples.html#svg-paint-trace) · [Downloads](https://github.com/abdallah-mosulhy/svg-paint-trace/releases/latest) · No sign-in

[Open the offline example](https://github.com/abdallah-mosulhy/svg-paint-trace/releases/latest/download/demo.html) · [Get the test helper](https://github.com/abdallah-mosulhy/svg-paint-trace/releases/latest/download/paint-trace.mjs) · [العربية](README_AR.md)

[![Duplicate paint IDs → Follow gradient link → Wrong SVG source](walkthrough.gif)](https://abdallah-mosulhy.github.io/kitfold-html/examples.html#svg-paint-trace)

<details>
<summary>View the original still image</summary>

![Two inline landscape icons rendered with identical colors. The second defines an orange gradient but the page uses the first icon's indigo gradient instead.](preview.png)

</details>

In this fixture both icons declare `id="sky"`. Both rectangles have the expected `fill="url(#sky)"`. In Chrome the second rectangle responds to the **first icon’s gradient**. A normal screenshot could miss the dependency if both palettes happened to look identical.

## Reproduce the bug

Download [demo.html](demo.html), open it locally and click **Give the second gradient a unique ID** to see the repair. To run the actual trace, use Node.js 20+ in a source checkout.

```sh
npm install
npx playwright install chromium
npm run demo
npm test
```

The demo prints a `foreign` result followed by a `local` result after changing the second ID and its reference. To use an installed Chrome, set the environment variable `SVG_BROWSER` to `chrome`.

## Use in an existing Playwright project

Install `pngjs` with `npm install --save-dev pngjs`. Save [paint-trace.mjs](paint-trace.mjs) and [demo.html](demo.html) beside a JavaScript ES module test.

```js
import { test, expect } from '@playwright/test';
import { assertLocalGradient, tracePaint } from './paint-trace.mjs';

test('the second icon uses its own gradient', async ({ page }) => {
  await page.goto(new URL('./demo.html', import.meta.url).href);
  const shape = page.locator('#paint');
  const result = await tracePaint(shape, { id: 'sky' });
  expect(result.status).toBe('foreign');
  expect(result.responsive).toEqual([1]);

  await page.locator('#toggle').click();
  await assertLocalGradient(shape, { id: 'sky-secondary' });
});
```

On your own **disposable test page**, render the component twice. Wait for fonts, data and layout to settle. Select the smallest visible shape that should depend on a local gradient. Pass the exact gradient ID without a leading `#`. The helper accepts the Playwright locator directly.

| Result | Interpretation |
| --- | --- |
| `local` | Exactly one responsive gradient shares the target’s nearest SVG element. |
| `foreign` | The only responsive gradient belongs to another SVG element. This may be intentional for shared definitions. |
| `multiple` | More than one candidate affected the captured area. Narrow the target and check for overlap. |
| `inconclusive` | The signal was missing, weak, unstable or unsupported. Check `reason`. |

`assertLocalGradient` returns the report on a local result. Otherwise it throws an error with `error.report`. Browser and transport errors propagate separately. A local result does not prove IDs unique. Two candidates inside one SVG are both local. The `responsive` positions are one-based, ordered by gradient elements with that exact ID in the same document or shadow root.

## How it measures

1. Capture the target twice to establish a stable baseline. Pin the element and its candidate nodes for this measurement.
2. For each candidate in turn, set its direct stops to a pink signal color and then a cyan signal color. Check computed colors. Take two captures per color, comparing decoded PNG data in memory.
3. Restore each original inline style attribute in a `finally` block, including its original absence. Check the DOM references and compare a fresh capture with the baseline on the normal path.

A complete check takes two baseline screenshots plus five per candidate. For stability, a channel variation up to 3 on the 0–255 scale is ignored. A signal needs at least four pixels where red decreases by 20 or more, green increases by 15 or more and blue increases by 8 or more. At least half of the changed pixels must follow that direction. This favors a clear color response over uncertain changes from antialiasing, filters or unrelated animation.

Pass `maximum` to adjust the default limit of 8 candidate gradients (maximum 32). Each may contain up to 256 direct stops. `timeout` is a per-capture and element lookup limit in milliseconds, default 3000. The helper writes no screenshots to disk. Playwright tracing, video and test runner settings can still capture page contents.

## Scope and side effects

- Use an isolated fixture. This actively edits stop styles during the test. It can trigger mutation observers, scroll the target into view and affect other elements using that gradient. Run one trace at a time per page. Discard the page afterwards. Navigation, crashes or application code that replaces nodes can interrupt restoration.
- Select a small, static, unobstructed target. A screenshot measures the entire bounding box, including overlapping siblings. Changes inside it provide visual evidence. They cannot identify the browser’s internal reference graph.
- Supports inline linear and radial gradients with direct stops. External resources, inherited stops, animated content, masks and clip paths are outside scope. Strong color filters, low opacity, restrictive styles or moving content can make results inconclusive.
- Tested in headless Chrome on Windows with the included fixture, CSS variables, strokes, iframes, an open shadow root, unstable captures and cleanup after failure. Check other browser engines and rendering environments separately.

For prevention, see [SVGO prefixIds](https://svgo.dev/docs/plugins/prefixIds/). Repeated instances of the same component may need per-instance IDs as well. The [Playwright screenshot documentation](https://playwright.dev/docs/api/class-locator#locator-screenshot) explains bounding-box capture behavior.

[MIT license](LICENSE)

## Related tools

- [One Ink](https://github.com/abdallah-mosulhy/one-ink) — Find one text color that works on every background in a palette.
- [Impeccable Wireframes](https://github.com/abdallah-mosulhy/impeccable-wireframes) — Review contrast, label sizes and alignment in SVG wireframes.
