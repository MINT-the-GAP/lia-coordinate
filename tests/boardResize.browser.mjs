import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const assets = process.env.PROFILE_ASSETS || join(tmpdir(), 'lia-coordinate-profile-assets');
const wrapper = join(assets, 'jsxgraph-template-1.14.4.js');
assert.ok(existsSync(wrapper), 'Run node tests/browser/prepare-schar-assets.mjs first');
const executablePath = [
  process.env.CHROME_PATH, process.env.EDGE_PATH,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/google-chrome', '/usr/bin/chromium'
].find(path => path && existsSync(path));

const browser = await chromium.launch({ executablePath, headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1100, height: 900 } });
  await page.setContent(`<!doctype html>
    <section style="width: 950px">
      <lia-coordinate-board data-lia-coordinate-key="resize"
        data-spec="id=plot;xmin=-6;xmax=6;ymin=-6;ymax=6;width=600"></lia-coordinate-board>
      <span hidden id="plot-spec-cubic" data-spec="plot;f;x^3/6-x+1;#00ffff"></span>
    </section>`);
  await page.addScriptTag({ path: join(assets, 'mathjax.js') });
  await page.addScriptTag({ path: wrapper });
  await page.addScriptTag({ path: fileURLToPath(new URL('../dist/index.js', import.meta.url)) });
  await page.waitForFunction(() => window.__plotFunctionEntries?.['plot-cubic']?.graph);

  const dimensions = () => page.evaluate(() => {
    const svg = __boards.plot.renderer.svgRoot;
    const curve = __plotFunctionEntries['plot-cubic'].graph.rendNode;
    const clip = svg.querySelector('clipPath[id$="_ClipFull"] > rect');
    return {
      shadow: svg.getRootNode() instanceof ShadowRoot,
      clipped: curve.style.clipPath.includes(clip.parentElement.id),
      svg: [svg.width.baseVal.value, svg.height.baseVal.value],
      visible: [clip.width.baseVal.value, clip.height.baseVal.value]
    };
  });

  const initial = await dimensions();
  assert.ok(initial.shadow && initial.clipped);
  assert.deepEqual(initial.visible, initial.svg);
  const handle = await page.locator('.lia-jxg-resize-handle').boundingBox();
  const x = handle.x + handle.width - 3;
  const y = handle.y + handle.height - 3;
  await page.mouse.move(x, y);
  await page.mouse.down();
  for (const [dx, dy] of [[215, 75], [-90, -110], [140, 180]]) {
    await page.mouse.move(x + dx, y + dy, { steps: 4 });
    const current = await dimensions();
    assert.deepEqual(current.svg, [initial.svg[0] + dx, initial.svg[1] + dy]);
    assert.deepEqual(current.visible, current.svg, 'The curve and axes must fill the SVG during the drag');
  }
  await page.mouse.up();
  await page.locator('.lia-coordinate-reset-view-button').click();
  const reset = await dimensions();
  assert.deepEqual(reset.svg, [initial.svg[0] + 140, initial.svg[1] + 180]);
  assert.deepEqual(reset.visible, reset.svg);
  console.log('PASS JSXGraph 1.14.4 shadow DOM clipping during resize and view reset');
} finally {
  await browser.close();
}
