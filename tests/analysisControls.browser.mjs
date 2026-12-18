import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const assets = process.env.PROFILE_ASSETS || join(tmpdir(), 'lia-coordinate-profile-assets');
assert.ok(existsSync(join(assets, 'mathjax-svg.js')), 'Run node tests/browser/prepare-schar-assets.mjs first');
const executablePath = [
  process.env.CHROME_PATH, process.env.EDGE_PATH,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/google-chrome', '/usr/bin/chromium'
].find(path => path && existsSync(path));

async function checkLabels(page, selector, count) {
  const labels = page.locator(selector + ' mjx-container[jax="SVG"] > svg');
  await labels.nth(count - 1).waitFor({ state: 'attached' });
  assert.equal(await labels.count(), count);
  for (const [width, height, viewBox] of await labels.evaluateAll(nodes => nodes.map(svg => [
    svg.getAttribute('width'), svg.getAttribute('height'), svg.getAttribute('viewBox')
  ]))) {
    assert.ok(parseFloat(width) > 0 && parseFloat(height) > 0, `Invalid label size ${width} × ${height}`);
    assert.ok(viewBox.split(/\s+/).every(v => Number.isFinite(Number(v))), viewBox);
  }
}

async function checkCentered(button) {
  const offset = await button.evaluate(el => {
    const range = document.createRange();
    range.selectNodeContents(el);
    const box = el.getBoundingClientRect();
    const content = range.getBoundingClientRect();
    return content.left + content.width / 2 - box.left - box.width / 2;
  });
  assert.ok(Math.abs(offset) < 1, `Button content shifted by ${offset}px`);
}

const browser = await chromium.launch({ executablePath, headless: true });
try {
  for (const source of ['drawing', 'points']) {
    const page = await browser.newPage({ viewport: { width: 1360, height: 940 }, colorScheme: 'dark' });
    page.setDefaultTimeout(8000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const spec = 'id=plot;xmin=-26;xmax=22;ymin=-14;ymax=18;width=1260';
    // LiaScript aligns buttons to the left outside the JSXGraph shadow root.
    await page.setContent(`<!doctype html><html lang="de">
      <style>body{background:#303030;color:white}button{justify-content:flex-start}.jxgbox{position:relative}</style>
      <section style="width:1280px">
        ${source === 'drawing' ? '<div id="direct" class="jxgbox"></div>'
          : `<lia-coordinate-board data-lia-coordinate-key="plot" data-spec="${spec}"></lia-coordinate-board>`}
        <div id="dgs-ui-plot" data-spec="plot" data-language="de"></div>
      </section></html>`);
    await page.addScriptTag({ path: join(assets, 'mathjax-svg.js') });
    await page.addScriptTag({ path: join(assets, 'jsxgraph-template-1.14.4.js') });
    await page.addScriptTag({ path: fileURLToPath(new URL('../dist/index.js', import.meta.url)) });
    if (source === 'drawing') {
      await page.evaluate(spec => {
        __coord.initializeCoordinateBoard(document.querySelector('#direct'), spec);
        __bootstrapDGS();
      }, spec);
    }
    await page.locator('.lia-dgs-menu-button').click();
    const mode = page.locator('.lia-coordinate-scene-mode-button');
    const reset = page.locator('.lia-coordinate-reset-view-button');
    await mode.click();
    await checkCentered(mode);
    await checkCentered(reset);
    await page.locator('.lia-coordinate-scene-mode-option[data-mode="2d"]').click();

    const points = await page.evaluate(source => {
      const board = __boards.plot;
      const host = board.containerObj;
      const rect = host.getBoundingClientRect();
      const n = source === 'drawing' ? 96 : 8;
      const points = Array.from({ length: n + 1 }, (_, i) => {
        const x = -8 + 16 * i / n;
        const y = -0.005 * x ** 4 + 0.3 * x ** 2 + 0.1 * x - 3;
        if (source === 'points') {
          const marker = document.createElement('span');
          marker.id = 'point-spec-sample' + i;
          marker.dataset.spec = `plot;R${i};${x};${y};fix`;
          document.querySelector('section').append(marker);
        }
        return [rect.left + host.clientLeft + board.origin.scrCoords[1] + x * board.unitX,
          rect.top + host.clientTop + board.origin.scrCoords[2] - y * board.unitY];
      });
      if (source === 'points') __bootstrapCreatePoints();
      return points;
    }, source);
    if (source === 'drawing') {
      await page.locator('.lia-plot-draw-btn').click();
      await page.mouse.move(...points[0]);
      await page.mouse.down();
      for (const point of points.slice(1)) await page.mouse.move(...point);
      await page.mouse.up();
    }
    await page.locator('.lia-plot-regression-toggle').click();
    if (source === 'drawing') {
      await page.locator('[data-action="recognize"]').click();
      await page.mouse.click(...points[48]);
    } else {
      await page.locator('[data-action="select-points"]').click();
      for (const point of points) await page.mouse.click(...point);
      await page.locator('[data-action="compute"]').click();
    }
    const model = page.locator('.lia-plot-analysis-select');
    await model.selectOption('quartic');
    await checkLabels(page, '.lia-plot-analysis-label', 5);
    const sliders = page.locator('.lia-plot-analysis-slider');
    const values = () => sliders.evaluateAll(nodes => nodes.map(node => node.value));
    const initial = await values();
    await sliders.last().click({ position: { x: 10, y: 1 } });
    const saved = await values();
    assert.notDeepEqual(saved, initial);
    await page.evaluate(() => __boards.plot.zoomIn());
    await reset.click();
    assert.deepEqual(await values(), saved);
    await checkLabels(page, '.lia-plot-analysis-label', 5);
    await model.selectOption('linear');
    await checkLabels(page, '.lia-plot-analysis-label', 2);
    await page.locator('.lia-plot-analysis-close').click();

    await page.evaluate(() => {
      const marker = document.createElement('span');
      marker.id = 'schar-spec-family';
      marker.dataset.spec = 'p;x;ax^3+bx^2+cx+d;plot;term=1;#ff0000';
      document.querySelector('section').append(marker);
      __bootstrapScharen();
    });
    await checkLabels(page, '.lia-schar-param-label', 4);
    await page.locator('.lia-schar-min-btn').click();
    await checkLabels(page, '.lia-schar-mini-name', 1);
    await page.locator('.lia-schar-mini-strip').click();
    await page.locator('.lia-schar-slider').first().waitFor({ state: 'visible' });
    await checkLabels(page, '.lia-schar-param-label', 4);
    assert.deepEqual(errors, []);
    console.log(`PASS ${source} regression, reset, centered controls and Schar labels with MathJax SVG`);
    await page.close();
  }
} finally {
  await browser.close();
}
