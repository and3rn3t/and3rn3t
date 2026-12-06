/**
 * Screenshot comparison for preview versions (#421): tests/visual/preview.spec.js takes each page
 * on andernet.dev and on the pull request's preview and compares them here;
 * scripts/preview-comment.mjs turns the results into the pull request's comment.
 *
 * Both sides read the same production data (a version shares the bindings), so a difference is
 * almost always the pull request's code. The live parts that still differ (the hero canvas, "updated
 * N minutes ago") are masked by the spec, and a tiny difference under THRESHOLD is not reported.
 */

import pixelmatch from 'pixelmatch';
import { PNG } from 'pngjs';

/** Changed pixels, as a share of the page, below which a shot counts as unchanged. */
export const THRESHOLD = 0.001;

/**
 * @param {Buffer} before the production screenshot (PNG)
 * @param {Buffer} after the preview screenshot (PNG)
 * @returns {{ changed: boolean, ratio: number, sizeChanged: boolean, diff: Buffer | null }}
 */
export function comparePngs(before, after) {
  const a = PNG.sync.read(before);
  const b = PNG.sync.read(after);
  if (a.width !== b.width || a.height !== b.height) {
    return { changed: true, ratio: 1, sizeChanged: true, diff: null };
  }
  const out = new PNG({ width: a.width, height: a.height });
  const pixels = pixelmatch(a.data, b.data, out.data, a.width, a.height, { threshold: 0.1 });
  const ratio = pixels / (a.width * a.height);
  const changed = ratio >= THRESHOLD;
  return { changed, ratio, sizeChanged: false, diff: changed ? PNG.sync.write(out) : null };
}
