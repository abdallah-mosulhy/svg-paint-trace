/**
 * Trace inline gradient dependencies on a disposable Playwright test page.
 * MIT License
 *
 * Copyright (c) 2026 Abdallah Mosulhy
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */
import { createRequire } from 'node:module';
const { PNG } = createRequire(import.meta.url)('pngjs');

// Ignore tiny changes in antialiasing. A visible response should also
// follow the direction of the two signal colors, not just any page update.
function stablePixels(a, b) {
  if (a.width !== b.width || a.height !== b.height) return false;
  for (let i = 0; i < a.data.length; i++) {
    if (Math.abs(a.data[i] - b.data[i]) > 3) return false;
  }
  return true;
}
function response(a, b) {
  if (a.width !== b.width || a.height !== b.height) return null;
  let changed = 0,
    expected = 0;
  for (let i = 0; i < a.data.length; i += 4) {
    const dr = a.data[i] - b.data[i],
      dg = b.data[i + 1] - a.data[i + 1],
      db = b.data[i + 2] - a.data[i + 2];
    if (Math.max(Math.abs(dr), Math.abs(dg), Math.abs(db)) > 3) changed++;
    if (dr >= 20 && dg >= 15 && db >= 8) expected++;
  }
  if (!changed) return 0;
  return expected >= 4 && expected >= changed / 2 ? expected : null;
}
const activePages = new WeakSet();

export async function tracePaint(target, { id, maximum = 8, timeout = 3000 } = {}) {
  if (typeof id !== 'string' || !id) throw Error('Supply a nonempty gradient id without the leading #.');
  if (!Number.isInteger(maximum) || maximum < 1 || maximum > 32)
    throw Error('maximum must be from 1 to 32.');
  if (!Number.isFinite(timeout) || timeout <= 0) throw Error('Set a positive screenshot timeout.');
  const page = target.page();
  if (activePages.has(page)) throw Error('Run one paint trace at a time on a page.');
  activePages.add(page);
  let scope, element;
  const report = { status: 'inconclusive', reason: null, candidates: [], responsive: [], captures: 0 };
  function stop(reason) {
    report.reason = reason;
    return report;
  }
  try {
    if ((await target.count()) !== 1) return stop('expected-one-target');
    element = await target.elementHandle({ timeout });
    if (!element || !(await element.isVisible())) return stop('invisible-target');
    scope = await element.evaluateHandle(
      (el, { id, maximum }) => {
        const root = el.getRootNode();
        const owner = el.closest('svg');
        if (!owner) return { reason: 'outside-svg' };
        const defs = [...root.querySelectorAll('linearGradient,radialGradient')].filter((x) => x.id === id);
        if (!defs.length) return { reason: 'no-gradient' };
        if (defs.length > maximum) return { reason: 'candidate-limit' };
        const items = defs.map((def) => ({
          def,
          local: def.closest('svg') === owner,
          stops: [...def.children].filter((child) => child.localName === 'stop'),
        }));
        if (items.some((item) => item.stops.length === 0)) return { reason: 'missing-direct-stops' };
        if (items.some((item) => item.stops.length > 256)) return { reason: 'stop-limit' };
        return { el, root, owner, items, id, dirty: null };
      },
      { id, maximum },
    );
    const meta = await scope.evaluate((s) =>
      s.reason
        ? { reason: s.reason }
        : {
            candidates: s.items.map((item, index) => ({
              position: index + 1,
              local: item.local,
              stops: item.stops.length,
              type: item.def.localName,
            })),
          },
    );
    if (meta.reason) return stop(meta.reason);
    report.candidates = meta.candidates;
    const capture = async () => {
      const buf = await element.screenshot({ type: 'png', timeout, animations: 'allow', caret: 'initial' });
      report.captures++;
      return PNG.sync.read(buf);
    };
    const stable = () =>
      scope.evaluate((s) => {
        if (!s.el.isConnected || s.el.getRootNode() !== s.root || s.el.closest('svg') !== s.owner)
          return false;
        const current = [...s.root.querySelectorAll('linearGradient,radialGradient')].filter(
          (x) => x.id === s.id,
        );
        if (current.length !== s.items.length) return false;
        return s.items.every(({ def, stops, local }, i) => {
          const now = [...def.children].filter((n) => n.localName === 'stop');
          return (
            current[i] === def &&
            (def.closest('svg') === s.owner) === local &&
            now.length === stops.length &&
            now.every((stop, j) => stop === stops[j])
          );
        });
      });
    const baseline = await capture();
    if (!stablePixels(baseline, await capture())) return stop('unstable-baseline');
    for (const [index, candidate] of report.candidates.entries()) {
      if (!(await stable())) return stop('dom-changed');
      let first, second;
      try {
        for (const color of ['rgb(243, 19, 122)', 'rgb(12, 198, 232)']) {
          const applied = await scope.evaluate(
            (s, { index, color }) => {
              const stops = s.items[index].stops;
              if (!s.dirty) s.dirty = stops.map((node) => ({ node, before: node.getAttribute('style') }));
              for (const { node, before } of s.dirty)
                node.setAttribute('style', (before ?? '') + ';stop-color:' + color + '!important;');
              return stops.every(
                (node) => node.ownerDocument.defaultView.getComputedStyle(node).stopColor === color,
              );
            },
            { index, color },
          );
          if (!applied) return stop('color-not-applied');
          const painted = await capture();
          if (!stablePixels(painted, await capture())) return stop('unstable-paint');
          if (!first) first = painted;
          else second = painted;
        }
      } finally {
        await scope.evaluate((s) => {
          for (const { node, before } of s.dirty ?? []) {
            if (before === null) node.removeAttribute('style');
            else node.setAttribute('style', before);
          }
          s.dirty = null;
        });
      }
      if (!(await stable())) return stop('dom-changed');
      if (!stablePixels(baseline, await capture())) return stop('baseline-not-restored');
      candidate.signalPixels = response(first, second);
      if (candidate.signalPixels === null) return stop('weak-or-unexpected-response');
      if (candidate.signalPixels > 0) report.responsive.push(candidate.position);
      else if (!stablePixels(first, baseline) || !stablePixels(second, baseline))
        return stop('style-side-effect');
    }
    if (!report.responsive.length) return stop('no-visible-response');
    if (report.responsive.length > 1) report.status = 'multiple';
    else report.status = report.candidates[report.responsive[0] - 1].local ? 'local' : 'foreign';
    return report;
  } finally {
    try {
      await scope?.dispose();
    } finally {
      try {
        await element?.dispose();
      } finally {
        activePages.delete(page);
      }
    }
  }
}

export async function assertLocalGradient(target, options) {
  const report = await tracePaint(target, options);
  if (report.status !== 'local') {
    const err = new Error(
      'Expected exactly one responsive local gradient. Got ' +
        report.status +
        (report.reason ? ' (' + report.reason + ')' : '') +
        '. Responsive positions: ' +
        JSON.stringify(report.responsive),
    );
    err.report = report;
    throw err;
  }
  return report;
}
