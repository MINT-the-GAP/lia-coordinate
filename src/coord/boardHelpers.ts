// Board lifecycle and helpers for the @CoordinateSystem macro.
// The functions are exposed on window.__coord so the inline macro only has to
// enqueue one stable call, even when the bundle has not loaded yet.

import { getNeutralColor, getAccentColor } from '../shared/theme';
import { onCourseLanguageChange, resolveUiLanguage } from '../shared/language';
import { applyMacroCodeOrderLayers } from '../shared/macroLayer';
import { parseCoordSpec } from '../shared/coordSpec';
import type { BoardConfig } from '../shared/coordSpec';
import { eventTargetsBoardUi } from '../shared/boardUiEvents';
import {
  disposeCoordinateView3D, ensureCoordinateView3D, mountCoordinateView3DControls,
  resetCoordinateView3D, setCoordinateViewMode
} from './view3d';
import {
  disposeInteractiveCoordinateBoardsInContainer,
  disposeStaticCoordinateBoard,
  disposeStaticCoordinateBoardsInContainer,
  initializeStaticCoordinateBoard
} from '../static/staticSvg';

export { parseCoordSpec } from '../shared/coordSpec';
export type { BoardConfig } from '../shared/coordSpec';

const MAJOR_GRID_COLOR = '#808080';
const MAJOR_GRID_OPACITY = 0.7;

// ---------------------------------------------------------------------------
// Board state persistence
// ---------------------------------------------------------------------------

export function getBoardStateStore(): Record<string, any> {
  window.__coordBoardStates = window.__coordBoardStates || {};
  return window.__coordBoardStates;
}

export function isValidBBox(bb: any): boolean {
  return Array.isArray(bb) &&
    bb.length === 4 &&
    bb.every((v: any) => Number.isFinite(v)) &&
    bb[2] > bb[0] &&
    bb[1] > bb[3];
}

export type BoardSizeMode = 'auto' | 'capped' | 'manual';

export interface StoredBoardState {
  width: number;
  height: number;
  bbox: number[];
  sizeMode: BoardSizeMode;
  maxStartWidth?: number | null;
  exportBBox?: number[] | null;
  minimized?: boolean;
}

export function loadStoredBoardState(id: string): StoredBoardState | null {
  const store = getBoardStateStore();
  const st = store[id];
  if (!st) return null;

  const width = Math.round(st.width);
  const height = Math.round(st.height);
  const bbox = Array.isArray(st.bbox) ? st.bbox.slice() : null;

  if (!(width > 0) || !(height > 0) || !isValidBBox(bbox)) return null;

  const rawMode = String(st.sizeMode || '').toLowerCase();
  const sizeMode: BoardSizeMode = rawMode === 'manual' || st.manualSize === true
    ? 'manual'
    : rawMode === 'capped'
      ? 'capped'
      : 'auto';

  const parsedMaxStartWidth = Number(st.maxStartWidth);
  const maxStartWidth = Number.isFinite(parsedMaxStartWidth) && parsedMaxStartWidth > 0
    ? parsedMaxStartWidth
    : null;
  const exportBBox = isValidBBox(st.exportBBox) ? st.exportBBox.slice() : null;

  return {
    width,
    height,
    bbox,
    sizeMode,
    maxStartWidth,
    exportBBox,
    minimized: st.minimized === true
  };
}

function readRenderedOuterSize(container: HTMLElement, dimension: 'width' | 'height'): number {
  const offset = dimension === 'width' ? container.offsetWidth : container.offsetHeight;
  if (Number.isFinite(offset) && offset > 0) return offset;

  const inlineSize = parseFloat(dimension === 'width' ? container.style.width : container.style.height);
  if (Number.isFinite(inlineSize) && inlineSize > 0) return inlineSize;

  try {
    const rect = container.getBoundingClientRect();
    const rectSize = dimension === 'width' ? rect.width : rect.height;
    if (Number.isFinite(rectSize) && rectSize > 0) return rectSize;
  } catch (e) {}

  const client = dimension === 'width' ? container.clientWidth : container.clientHeight;
  return Number.isFinite(client) && client > 0 ? client : 0;
}

export function saveBoardState(board: any, id: string, initialBBox: number[]): void {
  if (!board || !board.containerObj) return;
  if (board.__liaDgsFullscreenActive) return;
  if (board.__restoreLockUntil && Date.now() < board.__restoreLockUntil) return;
  if (window.__boards && window.__boards[id] && window.__boards[id] !== board) return;

  const bbox = getSafeBBox(board, initialBBox);
  const manualWidth = Number(board.__manualWidth);
  const manualHeight = Number(board.__manualHeight);
  const isManual = board.__coordSizeMode === 'manual' &&
    Number.isFinite(manualWidth) && manualWidth > 0 &&
    Number.isFinite(manualHeight) && manualHeight > 0;
  const width = Math.round(isManual
    ? manualWidth
    : readRenderedOuterSize(board.containerObj, 'width'));
  const height = Math.round(isManual
    ? manualHeight
    : readRenderedOuterSize(board.containerObj, 'height'));
  const sizeMode: BoardSizeMode = isManual
    ? 'manual'
    : board.__coordSizeMode === 'capped'
      ? 'capped'
      : 'auto';
  const configuredMaxStartWidth = Number(board.__coordMaxStartWidth);
  const maxStartWidth = sizeMode === 'capped' &&
    Number.isFinite(configuredMaxStartWidth) && configuredMaxStartWidth > 0
    ? configuredMaxStartWidth
    : null;

  if (!(width > 0) || !(height > 0) || !isValidBBox(bbox)) return;

  const store = getBoardStateStore();
  const previous = store[id] || {};
  const exportBBox = isValidBBox(board.__coordExportBBox)
    ? board.__coordExportBBox.slice()
    : bbox.slice();
  store[id] = {
    ...previous,
    width,
    height,
    bbox: bbox.slice(),
    exportBBox,
    sizeMode,
    maxStartWidth,
    manualSize: sizeMode === 'manual',
    minimized: board.__coordMinimized === true,
    zoomMode: board.__liaDgsZoomMode || previous.zoomMode || previous.panMode || 'both'
  };
}

// ---------------------------------------------------------------------------
// Board geometry helpers
// ---------------------------------------------------------------------------

export function getSafeBBox(board: any, fallback: number[]): number[] {
  try {
    const bb = board.getBoundingBox();
    if (isValidBBox(bb)) return bb.slice();
  } catch (e) {}
  return fallback.slice();
}

export function getResponsiveResizeAnchor(board: any, initialBBox: number[]): number[] {
  const logicalBBox = board && board.__coordExportBBox;
  return isValidBBox(logicalBBox)
    ? logicalBBox.slice()
    : getSafeBBox(board, initialBBox);
}

function asHTMLElement(value: any): HTMLElement | null {
  return value && value.nodeType === 1 ? value as HTMLElement : null;
}

function getComposedParent(node: HTMLElement | null): HTMLElement | null {
  if (!node) return null;
  if (node.parentElement) return node.parentElement;
  try {
    const root = node.getRootNode && node.getRootNode() as any;
    return asHTMLElement(root && root.host);
  } catch (e) {
    return null;
  }
}

function getBoardShadowHost(el: HTMLElement | null): HTMLElement | null {
  if (!el) return null;
  try {
    const root = el.getRootNode && el.getRootNode() as any;
    return asHTMLElement(root && root.host);
  } catch (e) {
    return null;
  }
}

function getBoardContentStart(el: HTMLElement | null): HTMLElement | null {
  const shadowHost = getBoardShadowHost(el);
  return getComposedParent(shadowHost || el);
}

function isStableWidthContainer(display: string): boolean {
  return display === 'block' ||
    display === 'flex' ||
    display === 'grid' ||
    display === 'flow-root' ||
    display === 'list-item' ||
    display === 'table' ||
    display === 'table-cell';
}

function readContentBoxWidth(node: HTMLElement, cs: CSSStyleDeclaration): number {
  const paddingLeft = parseFloat(cs.paddingLeft) || 0;
  const paddingRight = parseFloat(cs.paddingRight) || 0;
  const clientWidth = Number(node.clientWidth) || 0;
  if (clientWidth > 1) return Math.max(0, clientWidth - paddingLeft - paddingRight);

  try {
    const rectWidth = Number(node.getBoundingClientRect().width) || 0;
    const borderLeft = parseFloat(cs.borderLeftWidth) || 0;
    const borderRight = parseFloat(cs.borderRightWidth) || 0;
    return Math.max(0, rectWidth - borderLeft - borderRight - paddingLeft - paddingRight);
  } catch (e) {
    return 0;
  }
}

function getBoardContentContainers(el: HTMLElement | null): HTMLElement[] {
  let cur = getBoardContentStart(el);
  const containers: HTMLElement[] = [];
  while (cur) {
    try {
      const display = window.getComputedStyle(cur).display;
      if (display === 'none') {
        containers.push(cur);
        break;
      }
      if (isStableWidthContainer(display)) containers.push(cur);
    } catch (e) {}
    if (cur === document.body || cur === document.documentElement) break;
    cur = getComposedParent(cur);
  }
  return containers;
}

function stabilizeBoardHost(el: HTMLElement | null): void {
  if (!el) return;
  const host = getBoardShadowHost(el);
  if (!host || String(host.tagName || '').toLowerCase() !== 'jsx-graph') return;
  host.style.display = 'block';
  host.style.width = '100%';
  host.style.maxWidth = '100%';
  host.style.minWidth = '0';
  host.style.boxSizing = 'border-box';
}

export function getConstrainedAncestorWidth(el: HTMLElement | null): number {
  let cur = getBoardContentStart(el);
  let minimum = Number.POSITIVE_INFINITY;
  let hiddenLayout = false;

  while (cur) {
    try {
      const cs = window.getComputedStyle(cur);
      if (cs.display === 'none') {
        hiddenLayout = true;
        break;
      }
      if (isStableWidthContainer(cs.display)) {
        const width = readContentBoxWidth(cur, cs);
        if (width > 1) minimum = Math.min(minimum, width);
      }
    } catch (e) {}

    if (cur === document.body || cur === document.documentElement) break;
    cur = getComposedParent(cur);
  }

  if (!hiddenLayout && Number.isFinite(minimum)) {
    return Math.max(1, Math.floor(minimum));
  }

  const viewportWidth = Math.floor(
    (document.documentElement && document.documentElement.clientWidth) ||
    window.innerWidth ||
    900
  );
  return Math.max(1, viewportWidth);
}

export function maxBoardHeight(): number {
  return Math.max(1, Math.min(Math.round(window.innerHeight * 0.82), 900));
}

export function clampWidth(board: any, w: number): number {
  const maxWidth = Math.max(1, getConstrainedAncestorWidth(board.containerObj));
  const desiredWidth = Number.isFinite(w) ? w : maxWidth;
  return Math.max(1, Math.min(maxWidth, desiredWidth));
}

export function clampHeight(h: number): number {
  const maxHeight = maxBoardHeight();
  const desiredHeight = Number.isFinite(h) ? h : maxHeight;
  return Math.max(1, Math.min(maxHeight, desiredHeight));
}

function roundPx(v: number): number {
  return Math.max(1, Math.round(v));
}

export function solveAspectFittedSize(
  board: any,
  preferredWidth: number,
  ratio: number
): { width: number; height: number } {
  const maxW = Math.max(1, getConstrainedAncestorWidth(board.containerObj));
  const safeRatio = Math.max(1e-9, ratio);
  const requestedMax = Number.isFinite(preferredWidth) && preferredWidth > 0
    ? preferredWidth
    : maxW;
  const width = Math.max(1, Math.min(requestedMax, maxW));

  return {
    width: roundPx(width),
    height: roundPx(width * safeRatio)
  };
}

function fitDimensionsWithinBounds(
  board: any,
  preferredWidth: number,
  preferredHeight: number
): { width: number; height: number } {
  const width = Math.max(1, Number(preferredWidth) || 1);
  const height = Math.max(1, Number(preferredHeight) || 1);
  const maxWidth = Math.max(1, getConstrainedAncestorWidth(board.containerObj));
  // A manually chosen height may extend beyond the viewport; the surrounding
  // document can scroll vertically. Only the available content width requires
  // proportional downscaling so the board does not overflow its column.
  const scale = Math.min(1, maxWidth / width);

  return {
    width: roundPx(width * scale),
    height: roundPx(height * scale)
  };
}

export function prepareBoardContainer(
  container: HTMLElement,
  initialWidth: number | null,
  initialRatio: number,
  storedState: StoredBoardState | null
): void {
  if (!container) return;

  stabilizeBoardHost(container);
  container.style.boxSizing = 'border-box';
  container.style.maxWidth = '100%';
  container.style.minWidth = '0';
  container.style.maxHeight = 'none';
  container.style.aspectRatio = 'auto';

  const size = storedState && storedState.sizeMode === 'manual'
    ? fitDimensionsWithinBounds(
      { containerObj: container },
      storedState.width,
      storedState.height
    )
    : solveAspectFittedSize(
      { containerObj: container },
      initialWidth != null ? initialWidth : getConstrainedAncestorWidth(container),
      initialRatio
    );

  container.style.width = size.width + 'px';
  container.style.height = size.height + 'px';
  container.style.visibility = 'hidden';
}

export function computeResizeBBox(width: number, height: number, anchorBBox: number[], initialBBox: number[]): number[] {
  const bb = isValidBBox(anchorBBox) ? anchorBBox : initialBBox;
  const centerX = (bb[0] + bb[2]) / 2;
  const centerY = (bb[1] + bb[3]) / 2;
  let xspan = bb[2] - bb[0];
  let yspan = bb[1] - bb[3];
  const targetRatio = Math.max(1, Number(height) || 1) / Math.max(1, Number(width) || 1);

  // Keep the complete logical viewport visible. A different container aspect
  // ratio may reveal more coordinates, but it must never crop or shift the
  // viewport that existed before a responsive layout change.
  if (yspan / xspan < targetRatio) yspan = xspan * targetRatio;
  else xspan = yspan / targetRatio;

  return [
    centerX - xspan / 2,
    centerY + yspan / 2,
    centerX + xspan / 2,
    centerY - yspan / 2
  ];
}

export function syncBoardRendererSize(
  board: any,
  fallbackWidth: number,
  fallbackHeight: number,
  useInitialBBox: boolean,
  anchorBBox: number[],
  initialBBox: number[]
): { width: number; height: number; bbox: number[] } | null {
  if (!board || !board.containerObj) return null;

  const measuredWidth = readRenderedOuterSize(board.containerObj, 'width');
  const measuredHeight = readRenderedOuterSize(board.containerObj, 'height');
  const width = roundPx(measuredWidth > 0 ? measuredWidth : fallbackWidth);
  const height = roundPx(measuredHeight > 0 ? measuredHeight : fallbackHeight);
  const bbox = useInitialBBox
    ? initialBBox.slice()
    : computeResizeBBox(width, height, anchorBBox, initialBBox);

  // CSS flex/max-size constraints can make the rendered dimensions smaller
  // than the requested inline size. Resize the renderer to the real box, but
  // do not let JSXGraph overwrite the requested CSS size: it is still needed
  // so the board can grow again when its flex parent becomes larger.
  try { board.resizeContainer(width, height, true, true); } catch (e) {}
  try { board.setBoundingBox(bbox, true, 'keep'); } catch (e) {}

  return { width, height, bbox };
}

export function applyBoardSize(
  board: any,
  desiredWidth: number,
  desiredHeight: number,
  useInitialBBox: boolean,
  anchorBBox: number[],
  initialBBox: number[],
  boardId: string,
  limitHeight: boolean = true
): { width: number; height: number } | null {
  if (!board || !board.containerObj) return null;

  const width  = clampWidth(board, desiredWidth);
  const height = limitHeight ? clampHeight(desiredHeight) : roundPx(desiredHeight);

  board.containerObj.style.width  = width + 'px';
  board.containerObj.style.height = height + 'px';

  const renderedSize = syncBoardRendererSize(
    board,
    width,
    height,
    useInitialBBox,
    anchorBBox,
    initialBBox
  );
  if (!renderedSize) return null;
  try { board.update(); } catch (e) {}

  saveBoardState(board, boardId, initialBBox);
  return { width: renderedSize.width, height: renderedSize.height };
}

// ---------------------------------------------------------------------------
// Board appearance
// ---------------------------------------------------------------------------

export function applyBoardFrame(board: any): void {
  if (!board || !board.containerObj) return;

  const col = getNeutralColor();
  board.containerObj.style.border = '2px solid ' + col;
  board.containerObj.style.borderRadius = '8px';
  board.containerObj.style.boxSizing = 'border-box';
  board.containerObj.style.maxWidth = '100%';
  board.containerObj.style.minWidth = '0';
  board.containerObj.style.maxHeight = 'none';
  board.containerObj.style.aspectRatio = 'auto';
  board.containerObj.style.background = 'transparent';
  board.containerObj.style.position = 'relative';
  board.containerObj.style.display = 'block';
  board.containerObj.style.marginLeft = '0';
  board.containerObj.style.marginRight = 'auto';
  board.containerObj.style.touchAction = 'none';

  const nav = board.containerObj.querySelector('.JXG_navigation') as HTMLElement | null;
  if (nav) nav.style.display = 'none';
}

export function applyNavColors(board: any): void {
  if (!board || !board.containerObj) return;

  const nav = board.containerObj.querySelector('.JXG_navigation');
  if (!nav) return;

  const col  = getNeutralColor();
  const dark = col === '#fff';

  nav.style.color = col;
  nav.style.background = 'transparent';

  nav.querySelectorAll('a, button, span').forEach((el: HTMLElement) => {
    el.style.color = col;
    el.style.borderColor = col;
    el.style.background = 'transparent';
    el.style.boxShadow = 'none';
  });

  nav.querySelectorAll('svg, svg *').forEach((el: HTMLElement) => {
    (el as any).style.fill = col;
    (el as any).style.stroke = col;
  });

  nav.querySelectorAll('img').forEach((img: HTMLImageElement) => {
    img.style.filter = dark ? 'invert(1)' : 'none';
  });
}

export function applyGridColor(board: any, color: string): void {
  if (!board || !color) return;
  const gridSignature = {
    color,
    majorGrid: board.__liaMajorGrid,
    minorGrid: board.__liaMinorGrid,
    grids: board.grids,
    gridCount: Array.isArray(board.grids) ? board.grids.length : 0,
    objects: board.objectsList,
    objectCount: Array.isArray(board.objectsList) ? board.objectsList.length : 0
  };
  const cachedGrid = gridColorCache.get(board);
  if (
    cachedGrid &&
    cachedGrid.color === gridSignature.color &&
    cachedGrid.majorGrid === gridSignature.majorGrid &&
    cachedGrid.minorGrid === gridSignature.minorGrid &&
    cachedGrid.grids === gridSignature.grids &&
    cachedGrid.gridCount === gridSignature.gridCount &&
    cachedGrid.objects === gridSignature.objects &&
    cachedGrid.objectCount === gridSignature.objectCount
  ) return;

  function colorGridElement(grid: any, isMinor: boolean): void {
    if (!grid || typeof grid.setAttribute !== 'function') return;
    const strokeColor = isMinor ? color : MAJOR_GRID_COLOR;
    const attributes: Record<string, any> = { strokeColor, highlightStrokeColor: strokeColor };
    if (!isMinor) {
      attributes.strokeOpacity = MAJOR_GRID_OPACITY;
      attributes.highlightStrokeOpacity = MAJOR_GRID_OPACITY;
    }
    grid.setAttribute(attributes);
  }

  try {
    if (board.options && board.options.grid) {
      if (board.options.grid.major) board.options.grid.major.strokeColor = MAJOR_GRID_COLOR;
      if (board.options.grid.minor) board.options.grid.minor.strokeColor = color;
    }
  } catch (e) {}

  try {
    colorGridElement(board.__liaMajorGrid, false);
    colorGridElement(board.__liaMinorGrid, true);

    if (board.grids && board.grids.length) {
      board.grids.forEach((g: any) => {
        colorGridElement(g, Boolean(g && g.majorGrid));
        if (g && g.minorGrid) colorGridElement(g.minorGrid, true);
      });
    }
  } catch (e) {}

  try {
    if (board.objectsList && board.objectsList.length) {
      board.objectsList.forEach((o: any) => {
        if (!o || typeof o.setAttribute !== 'function') return;
        if (o.elType === 'grid' || (typeof JXG !== 'undefined' && o.type === JXG.OBJECT_TYPE_GRID)) {
          // JSXGraph represents the minor grid as a child curve with a
          // `majorGrid` reference; the returned major curve owns `minorGrid`.
          colorGridElement(o, Boolean(o.majorGrid));
        }
      });
    }
  } catch (e) {}
  gridColorCache.set(board, gridSignature);
}

const gridColorCache = new WeakMap<object, {
  color: string;
  majorGrid: any;
  minorGrid: any;
  grids: any;
  gridCount: number;
  objects: any;
  objectCount: number;
}>();
const axisColorCache = new WeakMap<object, {
  color: string;
  xAxis: any;
  yAxis: any;
}>();

export function applyAxisColors(board: any): void {
  if (!board || !board.defaultAxes) return;

  const col = getNeutralColor();
  const cached = axisColorCache.get(board);
  if (
    cached &&
    cached.color === col &&
    cached.xAxis === board.defaultAxes.x &&
    cached.yAxis === board.defaultAxes.y
  ) return;
  ['x', 'y'].forEach((axisKey: string) => {
    const ax = board.defaultAxes[axisKey];
    if (!ax) return;

    try {
      ax.setAttribute({ strokeColor: col, highlightStrokeColor: col });
    } catch (e) {}

    try {
      if (ax.defaultTicks) {
        ax.defaultTicks.setAttribute({
          strokeColor: col,
          highlightStrokeColor: col,
          label: { strokeColor: col, fillColor: col }
        });
      }
    } catch (e) {}
  });

  try {
    if (typeof board.fullUpdate === 'function') board.fullUpdate();
    else board.update();
  } catch (e) {}
  axisColorCache.set(board, {
    color: col,
    xAxis: board.defaultAxes.x,
    yAxis: board.defaultAxes.y
  });
}

// ---------------------------------------------------------------------------
// Adaptive ticks
// ---------------------------------------------------------------------------

function chooseDecadeStep(raw: number): number {
  if (!isFinite(raw) || raw <= 0) return 1;
  const exp  = Math.floor(Math.log10(raw));
  const base = Math.pow(10, exp);
  const next = base * 10;
  return (raw / base < next / raw) ? base : next;
}

function chooseMinorTicks(pxPerMajor: number): number {
  if (pxPerMajor >= 220) return 9;
  if (pxPerMajor >= 120) return 3;
  if (pxPerMajor >= 60)  return 1;
  return 0;
}

export interface AdaptiveTickMetric {
  pixelsPerUnit: number;
  majorStep: number;
  minorTicks: number;
  pixelsPerMajor: number;
}

export function getAdaptiveTickMetric(
  pixelsPerUnit: number,
  targetPixels = 90
): AdaptiveTickMetric {
  const normalizedPixelsPerUnit = Math.max(
    1e-9,
    Math.abs(Number(pixelsPerUnit)) || 0
  );
  const normalizedTarget = Number.isFinite(targetPixels) && targetPixels > 0
    ? targetPixels
    : 90;
  const majorStep = chooseDecadeStep(normalizedTarget / normalizedPixelsPerUnit);
  const pixelsPerMajor = majorStep * normalizedPixelsPerUnit;
  return {
    pixelsPerUnit: normalizedPixelsPerUnit,
    majorStep,
    minorTicks: chooseMinorTicks(pixelsPerMajor),
    pixelsPerMajor
  };
}

// Cache each axis and its current tick object independently. Replacing ticks
// must invalidate the cache even if the viewport and axis object are unchanged.
const adaptiveSigCache = new WeakMap<object, { signature: string; ticks: any }>();
const stickyTickPositionCache = new WeakMap<object, { signature: string; ticks: any }>();

type AxisAttributeChange = () => void;

function prepareAdaptiveTickChanges(board: any): AxisAttributeChange[] {
  if (!board || !board.defaultAxes) return [];
  let bb: number[];
  try { bb = board.getBoundingBox(); } catch (e) { return []; }
  if (!isValidBBox(bb)) return [];

  const width = board.containerObj ? board.containerObj.clientWidth : 800;
  const height = board.containerObj ? board.containerObj.clientHeight : 600;
  const xMetric = getAdaptiveTickMetric(width / Math.max(1e-9, bb[2] - bb[0]));
  const yMetric = getAdaptiveTickMetric(height / Math.max(1e-9, bb[1] - bb[3]));
  const pixelsPerMajor = Math.min(xMetric.pixelsPerMajor, yMetric.pixelsPerMajor);
  const font = pixelsPerMajor < 55 ? 14 : pixelsPerMajor < 90 ? 16 : 18;
  const changes: AxisAttributeChange[] = [];

  (['x', 'y'] as const).forEach((key) => {
    const axis = board.defaultAxes[key];
    if (!axis || typeof axis.setAttribute !== 'function') return;
    const metric = key === 'x' ? xMetric : yMetric;
    const signature = [metric.majorStep, metric.minorTicks, font].join('|');
    const cached = adaptiveSigCache.get(axis);
    if (cached && cached.signature === signature && cached.ticks === axis.defaultTicks) return;
    changes.push(() => {
      const ticks = {
        ticksDistance: metric.majorStep,
        minorTicks: metric.minorTicks,
        label: { fontSize: font }
      };
      axis.setAttribute({ ticks: { insertTicks: false, ...ticks } });
      if (axis.defaultTicks) axis.defaultTicks.setAttribute(ticks);
      adaptiveSigCache.set(axis, { signature, ticks: axis.defaultTicks });
    });
  });
  return changes;
}

function prepareStickyTickLabelChanges(board: any): AxisAttributeChange[] {
  if (!board || !board.defaultAxes) return [];
  let bb: number[];
  try { bb = board.getBoundingBox(); } catch (e) { return []; }
  if (!isValidBBox(bb)) return [];

  const changes: AxisAttributeChange[] = [];
  (['x', 'y'] as const).forEach((key) => {
    const axis = board.defaultAxes[key];
    if (!axis || typeof axis.setAttribute !== 'function') return;
    const positive = key === 'x' ? bb[3] > 0 : bb[0] > 0;
    const signature = positive ? 'positive' : 'negative';
    const cached = stickyTickPositionCache.get(axis);
    if (cached && cached.signature === signature && cached.ticks === axis.defaultTicks) return;
    const label = key === 'x'
      ? { anchorX: 'middle', anchorY: positive ? 'bottom' : 'top', offset: [0, positive ? 5 : -5] }
      : { anchorX: positive ? 'left' : 'right', anchorY: 'middle', offset: [positive ? 10 : -10, 0] };
    changes.push(() => {
      axis.setAttribute({ ticks: { label } });
      if (axis.defaultTicks) axis.defaultTicks.setAttribute({ label });
      stickyTickPositionCache.set(axis, { signature, ticks: axis.defaultTicks });
    });
  });
  return changes;
}

function applyAxisAttributeChanges(board: any, changes: AxisAttributeChange[]): void {
  // JSXGraph's unsuspendUpdate always performs a fullUpdate. In particular,
  // never open an update batch for a viewport change that hit both caches.
  if (!changes.length) return;
  const wasSuspended = !!board.isSuspendedUpdate;
  let suspendedHere = false;
  if (!wasSuspended && typeof board.suspendUpdate === 'function' &&
      typeof board.unsuspendUpdate === 'function') {
    try { board.suspendUpdate(); } catch (e) {}
    suspendedHere = board.isSuspendedUpdate === true;
  }
  try {
    changes.forEach((change) => {
      // Leave failed changes uncached so a later refresh can retry them.
      try { change(); } catch (e) {}
    });
  } finally {
    if (suspendedHere) {
      try { board.unsuspendUpdate(); } catch (e) {}
    } else if (!wasSuspended) {
      try {
        if (typeof board.fullUpdate === 'function') board.fullUpdate();
        else board.update();
      } catch (e) {}
    }
  }
}

export function applyAdaptiveTicks(board: any): void {
  applyAxisAttributeChanges(board, prepareAdaptiveTickChanges(board));
}

export function updateStickyTickLabelPositions(board: any): void {
  applyAxisAttributeChanges(board, prepareStickyTickLabelChanges(board));
}

export function updateViewportAxes(board: any): void {
  // Complete layout reads and cache checks before the first attribute write.
  const changes = prepareAdaptiveTickChanges(board);
  changes.push(...prepareStickyTickLabelChanges(board));
  applyAxisAttributeChanges(board, changes);
}

// ---------------------------------------------------------------------------
// Resize handle
// ---------------------------------------------------------------------------

export const COORDINATE_BOARD_MIN_WIDTH = 380;
export const COORDINATE_BOARD_MIN_HEIGHT = 300;
export const COORDINATE_BOARD_BUTTON_SIZE = 60;

function getCoordinateBoardHost(container: HTMLElement): HTMLElement | null {
  const host = getBoardShadowHost(container);
  return host && String(host.tagName || '').toLowerCase() === 'jsx-graph' ? host : null;
}

function setCoordinateBoardHostMinimized(container: HTMLElement, minimized: boolean): void {
  const host = getCoordinateBoardHost(container);
  if (!host) return;
  host.style.display = 'block';
  host.style.boxSizing = 'border-box';
  host.style.width = minimized ? COORDINATE_BOARD_BUTTON_SIZE + 'px' : '100%';
  host.style.maxWidth = minimized ? COORDINATE_BOARD_BUTTON_SIZE + 'px' : '100%';
  host.style.minWidth = '0';
}

function ensureCoordinateControlStyles(container: HTMLElement): void {
  try {
    const root = container.getRootNode() as Document | ShadowRoot;
    if (!root || typeof root.querySelector !== 'function') return;
    if (root.querySelector('style[data-lia-coordinate-control-style]')) return;
    const style = document.createElement('style');
    style.dataset.liaCoordinateControlStyle = '1';
    style.textContent = `
      .lia-coordinate-minimized > :not(.lia-coordinate-restore-button) {
        display: none !important;
      }
      .lia-coordinate-reset-view-button {
        position: absolute;
        left: 10px;
        bottom: calc(10px + var(--lia-coordinate-tools-height, 0px) + var(--lia-coordinate-note-height, 0px));
        z-index: 48;
        display: grid;
        place-items: center;
        place-content: center;
        box-sizing: border-box;
        width: 30px;
        height: 30px;
        margin: 0;
        padding: 0;
        border: 2px solid currentColor;
        border-radius: 7px;
        color: var(--lia-dgs-neutral-color, #222);
        background: var(--lia-dgs-menu-bg, #fff);
        opacity: .8;
        cursor: pointer;
        touch-action: manipulation;
        transition: bottom 260ms cubic-bezier(.2,.8,.2,1);
      }
      .lia-coordinate-reset-view-button:hover,
      .lia-coordinate-reset-view-button:focus-visible { opacity: 1; }
      .lia-coordinate-reset-view-button:focus-visible { outline: 2px solid currentColor; outline-offset: 2px; }
    `;
    if (root instanceof Document) (root.head || root.documentElement).appendChild(style);
    else root.appendChild(style);
  } catch (e) {}
}

function labelViewResetButton(button: HTMLButtonElement): void {
  const label = resolveUiLanguage(button) === 'de' ? 'Ansicht zurücksetzen' : 'Reset view';
  button.title = label;
  button.setAttribute('aria-label', label);
}

function refreshViewResetLabels(): void {
  for (const board of Object.values(window.__boards || {})) {
    const button = board.containerObj?.querySelector(':scope > .lia-coordinate-reset-view-button');
    if (button) labelViewResetButton(button);
  }
}

function createViewResetButton(container: HTMLElement, reset: () => void): HTMLButtonElement {
  ensureCoordinateControlStyles(container);
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'lia-coordinate-reset-view-button';
  button.innerHTML = '<svg width="19" height="19" viewBox="0 0 24 24" aria-hidden="true" ' +
    'fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
    '<path d="M3 11 12 3l9 8M5 10v10h5v-6h4v6h5V10"/></svg>';
  for (const name of [
    'pointerdown', 'pointerup', 'mousedown', 'mouseup', 'touchstart', 'touchend',
    'dblclick', 'keydown', 'keyup'
  ]) {
    button.addEventListener(name, event => event.stopPropagation());
  }
  button.addEventListener('click', event => {
    event.stopPropagation();
    reset();
  });
  container.appendChild(button);
  labelViewResetButton(button);
  onCourseLanguageChange(refreshViewResetLabels);
  return button;
}

function styleCoordinateRestoreButton(board: any, button: HTMLButtonElement): void {
  const neutral = getNeutralColor();
  const accent = getAccentColor();
  const language = resolveUiLanguage(board.containerObj);
  const label = language === 'de' ? 'Koordinatensystem öffnen' : 'Open coordinate system';
  const mode = board.__liaSceneMode === '3d' ? '3D' : '2D';

  button.type = 'button';
  button.setAttribute('aria-label', label);
  button.title = label;
  button.style.position = 'absolute';
  button.style.inset = '0';
  button.style.width = COORDINATE_BOARD_BUTTON_SIZE + 'px';
  button.style.height = COORDINATE_BOARD_BUTTON_SIZE + 'px';
  button.style.boxSizing = 'border-box';
  button.style.display = 'flex';
  button.style.alignItems = 'center';
  button.style.justifyContent = 'center';
  button.style.gap = '3px';
  button.style.padding = '5px';
  button.style.border = '2px solid ' + neutral;
  button.style.borderRadius = '10px';
  button.style.background = '#111719';
  button.style.color = neutral;
  button.style.cursor = 'pointer';
  button.style.zIndex = '100';
  button.style.touchAction = 'manipulation';
  button.style.font = '700 14px/1 system-ui, sans-serif';
  button.style.letterSpacing = '-0.02em';
  button.replaceChildren();

  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.style.width = '27px';
  svg.style.height = '27px';
  svg.style.flex = '0 0 auto';
  svg.innerHTML =
    '<path d="M5 19V7m0 12h12M5 19l9-9" fill="none" stroke="' + accent +
    '" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>' +
    '<path d="M5 7l-2.2 3.2M5 7l2.2 3.2M17 19l-3.2-2.2M17 19l-3.2 2.2M14 10l-4.2.7M14 10l-.7 4.2" ' +
    'fill="none" stroke="' + accent +
    '" stroke-width="2.2" stroke-linecap="round"/>';
  const badge = document.createElement('span');
  badge.textContent = mode;
  badge.style.flex = '0 0 auto';
  button.append(svg, badge);
}

function applyCoordinateBoardMinimizedAppearance(board: any): void {
  if (!board || !board.containerObj || board.__coordMinimized !== true) return;
  const container = board.containerObj as HTMLElement;
  container.classList.add('lia-coordinate-minimized');
  container.style.width = COORDINATE_BOARD_BUTTON_SIZE + 'px';
  container.style.height = COORDINATE_BOARD_BUTTON_SIZE + 'px';
  container.style.maxWidth = COORDINATE_BOARD_BUTTON_SIZE + 'px';
  container.style.minWidth = COORDINATE_BOARD_BUTTON_SIZE + 'px';
  container.style.maxHeight = COORDINATE_BOARD_BUTTON_SIZE + 'px';
  container.style.border = '0';
  container.style.borderRadius = '10px';
  container.style.background = 'transparent';
  container.style.overflow = 'visible';
  container.style.touchAction = 'manipulation';
  setCoordinateBoardHostMinimized(container, true);
  const button = container.querySelector(':scope > .lia-coordinate-restore-button') as HTMLButtonElement | null;
  if (button) styleCoordinateRestoreButton(board, button);
}

function clearCoordinateBoardMinimizedAppearance(board: any): void {
  if (!board || !board.containerObj) return;
  const container = board.containerObj as HTMLElement;
  container.classList.remove('lia-coordinate-minimized');
  container.style.maxWidth = '100%';
  container.style.minWidth = '0';
  container.style.maxHeight = 'none';
  container.style.overflow = 'hidden';
  setCoordinateBoardHostMinimized(container, false);
  const button = container.querySelector(':scope > .lia-coordinate-restore-button') as HTMLElement | null;
  if (button) button.style.display = 'none';
}

function restoreCoordinateBoardFromButton(
  board: any,
  initialBBox: number[],
  boardId: string,
  onResize: () => void
): void {
  if (!board || !board.containerObj || board.__coordMinimized !== true) return;
  const anchorBBox = isValidBBox(board.__coordMinimizedBBox)
    ? board.__coordMinimizedBBox.slice()
    : getSafeBBox(board, initialBBox);
  board.__coordMinimized = false;
  clearCoordinateBoardMinimizedAppearance(board);
  if (board.__coordBorderEnabled) applyBoardFrame(board);
  board.__manualWidth = COORDINATE_BOARD_MIN_WIDTH;
  board.__manualHeight = COORDINATE_BOARD_MIN_HEIGHT;
  board.__coordSizeMode = 'manual';
  const size = fitDimensionsWithinBounds(
    board,
    COORDINATE_BOARD_MIN_WIDTH,
    COORDINATE_BOARD_MIN_HEIGHT
  );
  applyBoardSize(board, size.width, size.height, false, anchorBBox, initialBBox, boardId);
  onResize();
}

function ensureCoordinateRestoreButton(
  board: any,
  initialBBox: number[],
  boardId: string,
  onResize: () => void
): HTMLButtonElement | null {
  if (!board || !board.containerObj) return null;
  const container = board.containerObj as HTMLElement;
  let button = container.querySelector(':scope > .lia-coordinate-restore-button') as HTMLButtonElement | null;
  if (!button) {
    button = document.createElement('button');
    button.className = 'lia-coordinate-restore-button';
    button.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      restoreCoordinateBoardFromButton(board, initialBBox, boardId, onResize);
    });
    container.appendChild(button);
  }
  styleCoordinateRestoreButton(board, button);
  if (board.__coordMinimized !== true) button.style.display = 'none';
  return button;
}

function minimizeCoordinateBoard(
  board: any,
  initialBBox: number[],
  boardId: string,
  onResize: () => void,
  anchorBBox: number[]
): void {
  if (!board || !board.containerObj || board.__coordMinimized === true) return;
  board.__coordMinimizedBBox = isValidBBox(anchorBBox)
    ? anchorBBox.slice()
    : getSafeBBox(board, initialBBox);
  board.__coordMinimized = true;
  board.__manualWidth = COORDINATE_BOARD_MIN_WIDTH;
  board.__manualHeight = COORDINATE_BOARD_MIN_HEIGHT;
  board.__coordSizeMode = 'manual';
  ensureCoordinateRestoreButton(board, initialBBox, boardId, onResize);
  applyCoordinateBoardMinimizedAppearance(board);
  saveBoardState(board, boardId, initialBBox);
}

function styleResizeHandle(handle: HTMLElement, accentCol: string): void {
  handle.style.position = 'absolute';
  handle.style.right = '0';
  handle.style.bottom = '0';
  handle.style.left = 'auto';
  handle.style.width = '24px';
  handle.style.height = '24px';
  handle.style.cursor = 'nwse-resize';
  handle.style.zIndex = '50';
  handle.style.touchAction = 'none';
  handle.style.userSelect = 'none';
  handle.style.background = 'transparent';
  handle.style.borderLeft = '0';
  handle.style.borderBottom = '5px solid ' + accentCol;
  handle.style.borderRight = '5px solid ' + accentCol;
  handle.style.borderTop = '0';
  handle.style.borderBottomLeftRadius = '0';
  handle.style.borderBottomRightRadius = '8px';
  handle.style.boxSizing = 'border-box';
}

// Per-board resize state stored in a WeakMap instead of element properties.
const resizeDragState = new WeakMap<HTMLElement, {
  pointerId: number;
  startX: number;
  startY: number;
  startW: number;
  startH: number;
  anchorBBox: number[];
} | null>();

export function ensureResizeHandle(
  board: any,
  initialBBox: number[],
  boardId: string,
  onResize: () => void
): void {
  if (!board || !board.containerObj) return;

  let handle = board.containerObj.querySelector('.lia-jxg-resize-handle') as HTMLElement | null;
  if (!handle) {
    handle = document.createElement('div');
    handle.className = 'lia-jxg-resize-handle';
    board.containerObj.appendChild(handle);
  }

  const col = getAccentColor();
  styleResizeHandle(handle, col);
  ensureCoordinateRestoreButton(board, initialBBox, boardId, onResize);

  if (resizeDragState.has(handle)) return; // already bound
  resizeDragState.set(handle, null);

  handle.addEventListener('pointerdown', (e: PointerEvent) => {
    e.preventDefault();
    e.stopPropagation();

    resizeDragState.set(handle!, {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      startW: board.containerObj.offsetWidth || board.containerObj.clientWidth,
      startH: board.containerObj.offsetHeight || board.containerObj.clientHeight,
      anchorBBox: getSafeBBox(board, initialBBox)
    });

    try { handle!.setPointerCapture(e.pointerId); } catch (err) {}
    try { document.body.style.userSelect = 'none'; } catch (err) {}
  });

  window.addEventListener('pointermove', (e: PointerEvent) => {
    const drag = resizeDragState.get(handle!);
    if (!drag || e.pointerId !== drag.pointerId) return;

    const dx = e.clientX - drag.startX;
    const dy = e.clientY - drag.startY;

    const availableWidth = getConstrainedAncestorWidth(board.containerObj);
    const availableHeight = maxBoardHeight();
    const requestedWidth = clampWidth(board, drag.startW + dx);
    const requestedHeight = roundPx(drag.startH + dy);
    const canShowMinimum = availableWidth >= COORDINATE_BOARD_MIN_WIDTH &&
      availableHeight >= COORDINATE_BOARD_MIN_HEIGHT;
    if (canShowMinimum && (
      requestedWidth < COORDINATE_BOARD_MIN_WIDTH ||
      requestedHeight < COORDINATE_BOARD_MIN_HEIGHT
    )) {
      resizeDragState.set(handle!, null);
      try { handle!.releasePointerCapture(e.pointerId); } catch (err) {}
      try { document.body.style.userSelect = ''; } catch (err) {}
      minimizeCoordinateBoard(board, initialBBox, boardId, onResize, drag.anchorBBox);
      return;
    }

    const minWidth = Math.min(COORDINATE_BOARD_MIN_WIDTH, drag.startW, availableWidth);
    const minHeight = Math.min(COORDINATE_BOARD_MIN_HEIGHT, drag.startH, availableHeight);
    const mw = Math.max(minWidth, requestedWidth);
    const mh = Math.max(minHeight, requestedHeight);

    // Store manual dimensions on the board so fitBoardSize can read them.
    board.__manualWidth  = mw;
    board.__manualHeight = mh;
    board.__coordSizeMode = 'manual';

    applyBoardSize(board, mw, mh, false, drag.anchorBBox, initialBBox, boardId, false);
    onResize();
    styleResizeHandle(handle!, getAccentColor());
  });

  window.addEventListener('pointerup', (e: PointerEvent) => {
    const drag = resizeDragState.get(handle!);
    if (!drag || e.pointerId !== drag.pointerId) return;
    resizeDragState.set(handle!, null);
    try { document.body.style.userSelect = ''; } catch (e2) {}
  });

  window.addEventListener('pointercancel', () => {
    resizeDragState.set(handle!, null);
    try { document.body.style.userSelect = ''; } catch (e2) {}
  });
}

// ---------------------------------------------------------------------------
// Size fitting
// ---------------------------------------------------------------------------

export function fitBoardSize(
  board: any,
  initialBBox: number[],
  initialWidth: number | null,
  initialRatio: number,
  boardId: string
): void {
  if (!board || !board.containerObj) return;
  if (board.__coordMinimized === true) {
    applyCoordinateBoardMinimizedAppearance(board);
    return;
  }

  const manualWidth  = board.__manualWidth  ?? null;
  const manualHeight = board.__manualHeight ?? null;

  if (manualWidth == null || manualHeight == null) {
    const autoWidth = getConstrainedAncestorWidth(board.containerObj);
    const preferredWidth = initialWidth != null ? initialWidth : autoWidth;
    const size = solveAspectFittedSize(board, preferredWidth, initialRatio);
    applyBoardSize(
      board,
      size.width,
      size.height,
      false,
      getResponsiveResizeAnchor(board, initialBBox),
      initialBBox,
      boardId,
      false
    );
  } else {
    const size = fitDimensionsWithinBounds(board, manualWidth, manualHeight);
    applyBoardSize(
      board,
      size.width,
      size.height,
      false,
      getResponsiveResizeAnchor(board, initialBBox),
      initialBBox,
      boardId,
      false
    );
  }
}

export function restoreSavedBoardState(
  board: any,
  initialBBox: number[],
  boardId: string
): boolean {
  if (!board || !board.containerObj) return false;

  const st = loadStoredBoardState(boardId);
  if (!st) return false;
  board.__coordMinimized = st.minimized === true;
  board.__coordMinimizedBBox = st.bbox.slice();

  if (st.sizeMode !== 'manual') {
    board.__manualWidth = null;
    board.__manualHeight = null;
    try { board.setBoundingBox(st.bbox.slice(), true); } catch (e) {}
    return false;
  }

  board.__manualWidth  = st.width;
  board.__manualHeight = st.height;
  board.__coordSizeMode = 'manual';

  const size = fitDimensionsWithinBounds(board, st.width, st.height);
  const width = size.width;
  const height = size.height;

  board.__restoreLockUntil = Date.now() + 500;
  board.containerObj.style.width  = width + 'px';
  board.containerObj.style.height = height + 'px';

  try { board.resizeContainer(width, height, false, true); } catch (e) {}
  try { board.setBoundingBox(st.bbox.slice(), true); } catch (e) {}
  try { board.update(); } catch (e) {}

  return true;
}

// ---------------------------------------------------------------------------
// Bootstrap coordination
// ---------------------------------------------------------------------------

export function runExternalBootstraps(options: { skipDgs?: boolean } = {}): void {
  function call(fn: (() => void) | undefined): void {
    if (typeof fn !== 'function') return;
    try { fn(); } catch (e) {}
  }

  // Preserve the old board while all macro registries still point at it. Their
  // bootstraps dispose stale entries as soon as they see the replacement board.
  call(window.__prepareDgsBoardReplacement);

  // A LiaScript slide revisit creates a fresh JSXGraph board while the macro
  // spec nodes may already be present in the DOM. Mutation observers therefore
  // cannot be the only bootstrap trigger: they observe spec changes, not a
  // replacement of window.__boards[id]. Keep this list dependency ordered so
  // every macro-managed object is attached to the new board before DGS restores
  // its interactive construction snapshot.
  call(window.__bootstrapAxisTitles);
  call(window.__bootstrapSliders);
  call(window.__bootstrapCreatePoints);
  call(window.__bootstrapStaticPoints);
  call(window.__bootstrapPlotFunctions);
  call(window.__bootstrapPlotInputs);
  call(window.__bootstrapScharen);
  call(window.__bootstrapTables);
  call(window.__bootstrapPointOnGraphs);
  call(window.__bootstrapPointsOnGraph);
  call(window.__bootstrapDistances);
  call(window.__bootstrapLinearObjects);
  call(window.__bootstrapArcs);
  call(window.__bootstrapAreas);
  call(window.__bootstrapAngles);
  call(window.__bootstrapCoordTexts);
  call(window.__bootstrapCircles);
  call(window.__bootstrapRelationObjects);
  call(window.__bootstrapTangentSectorObjects);
  call(window.__bootstrapFunctionAnalysisPoints);
  call(window.__bootstrapObjectAnalysisPoints);
  call(window.__bootstrapPoint3D);
  call(window.__bootstrapLinear3D);
  call(window.__bootstrapPlane3D);
  call(window.__bootstrapCircle3D);
  call(window.__bootstrapSphere3D);
  call(window.__bootstrapSolid3D);
  call(window.__bootstrapTransformation3D);
  call(window.__bootstrapCurveSurface3D);
  call(window.__bootstrapIntersection3D);
  call(window.__bootstrapAnalytic3D);
  call(window.__bootstrapLocus3D);  call(window.__bootstrapPolygonMetricQuizzes);
  call(window.__bootstrapConstructionQuizzes);
  call(window.__bootstrapCombinedQuizzes);
  call(window.__bootstrapConstructionQuiz3D);
  call(window.__syncCoordinateQuizBindings);
  call(window.__bootstrapRekonstruktion);
  call(window.__bootstrapRegression);
  // Bootstrap order is dependency based, while the author-facing stacking
  // contract follows the order of macro markers in the course source.
  try { applyMacroCodeOrderLayers(); } catch (e) {}
  if (!options.skipDgs) call(window.__bootstrapDGS);
  // Some exported points bind to geometry that is created later in the first
  // dependency pass. DGS restoration can also replace a macro-owned object.
  // Rebind points and then reapply formats to the final live instances.
  call(window.__bootstrapStaticPoints);
  call(window.__bootstrapCreatePoints);
  call(window.__bootstrapObjectFormats);
}

let externalBootstrapRAF = 0;

function scheduleExternalBootstraps(): void {
  if (externalBootstrapRAF) return;
  externalBootstrapRAF = requestAnimationFrame(() => {
    externalBootstrapRAF = 0;
    runExternalBootstraps();
  });
}

// ---------------------------------------------------------------------------
// JSXGraph object creation — called with a live board reference
// ---------------------------------------------------------------------------

export function buildStickyAxes(board: any, axisCol: string, visible = true): void {
  const tickBase = {
    insertTicks: false,
    ticksDistance: 1,
    strokeWidth: 1.75,
    majorHeight: 10,
    minorHeight: 4,
    minorTicks: 1,
    drawLabels: visible,
    visible: visible
  };

  const xAxis = board.create('axis', [[0, 0], [1, 0]], {
    visible: visible,
    strokeColor: axisCol, highlightStrokeColor: axisCol, strokeWidth: 2.5,
    name: '', withLabel: false, fixed: true,
    position: 'sticky', anchor: 'left right', anchorDist: '24px', ticksAutoPos: false,
    ticks: { ...tickBase, label: { fontSize: 18, strokeColor: axisCol, fillColor: axisCol, anchorX: 'middle', anchorY: 'top',    offset: [0, 10]  } }
  });

  const yAxis = board.create('axis', [[0, 0], [0, 1]], {
    visible: visible,
    strokeColor: axisCol, highlightStrokeColor: axisCol, strokeWidth: 2.5,
    name: '', withLabel: false, fixed: true,
    position: 'sticky', anchor: 'left right', anchorDist: '24px', ticksAutoPos: false,
    ticks: { ...tickBase, label: { fontSize: 18, strokeColor: axisCol, fillColor: axisCol, anchorX: 'right',  anchorY: 'middle', offset: [-10, 0] } }
  });

  board.defaultAxes = { x: xAxis, y: yAxis };
}

export function createGrid(board: any, gridCol: string): void {
  const parents = board && board.defaultAxes && board.defaultAxes.x && board.defaultAxes.y
    ? [board.defaultAxes.x, board.defaultAxes.y]
    : [];

  const grid = board.create('grid', parents, {
    majorStep: 'auto', minorElements: 'auto', includeBoundaries: true, forceSquare: false,
    major: {
      face: 'line', strokeColor: MAJOR_GRID_COLOR, strokeOpacity: MAJOR_GRID_OPACITY,
      highlightStrokeOpacity: MAJOR_GRID_OPACITY, strokeWidth: 1, dash: 0, drawZero: true
    },
    minor: { face: 'line', strokeColor: gridCol, strokeWidth: 1.5, dash: 1, drawZero: false }
  });

  // Keep direct references so theme changes can recolor only the subordinate
  // grid without accidentally turning the numbered major grid into an accent.
  board.__liaMajorGrid = grid;
  board.__liaMinorGrid = grid && grid.minorGrid ? grid.minorGrid : null;
}

export function createBoardDecorations(
  board: any,
  cfg: BoardConfig,
  axisCol: string,
  gridCol: string
): void {
  // An auto-spaced grid needs axis ticks as its metric. In grid-only mode the
  // same axes are created as invisible parents, preserving the normal spacing.
  if (cfg.axes || cfg.grid) buildStickyAxes(board, axisCol, cfg.axes);
  if (cfg.grid) createGrid(board, gridCol);
}

/**
 * Wire all event listeners and hooks for a board after it has been created
 * and its axes/grid have been added. Returns nothing — all state lives on
 * the board object and in window.__liaCoordHooks.
 */
export function wireBoard(board: any, cfg: BoardConfig, initialBBox: number[], initialRatio: number): void {
  window.__boards = window.__boards || {};
  const previousBoard = window.__boards[cfg.id];
  try {
    if (previousBoard && typeof previousBoard.__coordCleanup === 'function') {
      previousBoard.__coordCleanup();
    } else if (previousBoard && typeof previousBoard.__coordViewportCleanup === 'function') {
      previousBoard.__coordViewportCleanup();
    }
  } catch (e) {}
  window.__boards[cfg.id] = board;
  board.__coordBorderEnabled = cfg.border;
  const storedBoardState = loadStoredBoardState(cfg.id);
  board.__coordMinimized = storedBoardState?.minimized === true;
  board.__coordMinimizedBBox = storedBoardState && isValidBBox(storedBoardState.bbox)
    ? storedBoardState.bbox.slice()
    : initialBBox.slice();
  board.__manualWidth = null;
  board.__manualHeight = null;
  board.__coordSizeMode = cfg.width == null ? 'auto' : 'capped';
  board.__coordMaxStartWidth = cfg.width == null ? null : cfg.width;
  board.__coordExportBBox = (
    storedBoardState && (
      isValidBBox(storedBoardState.exportBBox) ? storedBoardState.exportBBox :
      (isValidBBox(storedBoardState.bbox) ? storedBoardState.bbox : null)
    ) ||
    initialBBox
  ).slice();

  // JSXGraph slightly expands the requested bounding box to account for
  // aspect ratio and rendered borders. Keep the logical source viewport for
  // export until the learner actually pans or zooms the board.
  let userViewportPointerActive = false;
  let userViewportIntentUntil = 0;
  const isBoardUiControl = function(event: Event): boolean {
    return eventTargetsBoardUi(event);
  };
  const markUserViewportIntent = function(duration = 800): void {
    userViewportIntentUntil = Math.max(userViewportIntentUntil, Date.now() + duration);
  };
  const handleViewportWheel = function(event: WheelEvent): void {
    if (isBoardUiControl(event)) return;
    if (!board.__liaDgsFullscreenActive) markUserViewportIntent();
    if (board.__liaSceneMode === '3d') return;
    // JSXGraph 1.11 listens to the legacy mousewheel event. Chrome sends a
    // standard wheel event here, so forward it through JSXGraph's own handler
    // to retain its cursor anchor, zoom limits and DGS axis-direction hooks.
    if (!cfg.border || event.defaultPrevented || !Number.isFinite(event.deltaY) ||
        event.deltaY === 0 || typeof board.mouseWheelListener !== 'function') return;
    try {
      Object.defineProperty(event, 'wheelDelta', {
        configurable: true,
        value: event.deltaY < 0 ? 120 : -120
      });
      board.mouseWheelListener(event);
      event.stopPropagation();
    } catch (e) {}
  };
  const handleViewportPointerDown = function(event: PointerEvent): void {
    if (isBoardUiControl(event)) return;
    userViewportPointerActive = true;
    if (!board.__liaDgsFullscreenActive) markUserViewportIntent(1200);
  };
  const handleViewportPointerUp = function(): void {
    if (!isCurrentBoard()) {
      cleanupViewportIntentListeners();
      return;
    }
    if (!userViewportPointerActive) return;
    userViewportPointerActive = false;
    markUserViewportIntent(300);
  };
  const handleViewportPointerCancel = function(): void {
    userViewportPointerActive = false;
    if (!isCurrentBoard()) cleanupViewportIntentListeners();
  };
  const handleViewportKeyDown = function(event: KeyboardEvent): void {
    if (!board.__liaDgsFullscreenActive && !isBoardUiControl(event)) markUserViewportIntent();
  };
  const cleanupViewportIntentListeners = function(): void {
    try { board.containerObj.removeEventListener('wheel', handleViewportWheel, true); } catch (e) {}
    try { board.containerObj.removeEventListener('pointerdown', handleViewportPointerDown, true); } catch (e) {}
    try { board.containerObj.removeEventListener('keydown', handleViewportKeyDown, true); } catch (e) {}
    try { window.removeEventListener('pointerup', handleViewportPointerUp, true); } catch (e) {}
    try { window.removeEventListener('pointercancel', handleViewportPointerCancel, true); } catch (e) {}
  };
  board.containerObj.addEventListener('wheel', handleViewportWheel, { capture: true, passive: false });
  board.containerObj.addEventListener('pointerdown', handleViewportPointerDown, true);
  window.addEventListener('pointerup', handleViewportPointerUp, true);
  window.addEventListener('pointercancel', handleViewportPointerCancel, true);
  board.containerObj.addEventListener('keydown', handleViewportKeyDown, true);
  board.__coordViewportCleanup = cleanupViewportIntentListeners;

  const resetViewButton = createViewResetButton(board.containerObj, () => {
    if (!isCurrentBoard()) return;
    // A queued boundingbox event from the last gesture must not overwrite
    // the authored bounds with the aspect-fitted renderer bounds.
    userViewportPointerActive = false;
    userViewportIntentUntil = 0;
    if (board.__liaSceneMode === '3d') {
      resetCoordinateView3D(board);
      return;
    }

    const { clientWidth, clientHeight } = board.containerObj;
    const bbox = computeResizeBBox(clientWidth, clientHeight, initialBBox, initialBBox);
    // JSXGraph's aspect lock preserves unequal units after a one-axis zoom.
    // Fit both axes explicitly, then re-enable the lock for subsequent zooms.
    board.setBoundingBox(bbox, false, 'reset');
    board.keepaspectratio = true;
    board.fullUpdate();
    if (!board.__liaDgsFullscreenActive) {
      board.__coordExportBBox = initialBBox.slice();
      board.__restoreLockUntil = 0;
      saveBoardState(board, cfg.id, initialBBox);
    }
  });

  function isCurrentBoard(): boolean {
    return !!board && !!board.containerObj && board.containerObj.isConnected !== false &&
      !!window.__boards && window.__boards[cfg.id] === board;
  }

  function applyAppearance(): void {
    if (cfg.border) {
      applyBoardFrame(board);
    } else {
      try {
        board.containerObj.style.border = 'none';
        board.containerObj.style.borderRadius = '0';
        board.containerObj.style.background = 'transparent';
        board.containerObj.style.position = 'relative';
        board.containerObj.style.display = 'block';
        board.containerObj.style.marginLeft = '0';
        board.containerObj.style.marginRight = 'auto';
        board.containerObj.style.boxSizing = 'border-box';
        board.containerObj.style.touchAction = 'auto';
      } catch (e) {}
      try {
        const nav = board.containerObj.querySelector('.JXG_navigation') as HTMLElement | null;
        if (nav) nav.style.display = 'none';
      } catch (e) {}
    }
    applyNavColors(board);
    if (cfg.grid) applyGridColor(board, getAccentColor());
    if (cfg.axes) {
      applyAxisColors(board);
      updateViewportAxes(board);
    }
    if (cfg.border) {
      ensureResizeHandle(board, initialBBox, cfg.id, applyAppearance);
    } else {
      try {
        const handle = board.containerObj.querySelector('.lia-jxg-resize-handle') as HTMLElement | null;
        if (handle) handle.remove();
      } catch (e) {}
    }
    if (board.__coordMinimized === true) {
      ensureCoordinateRestoreButton(board, initialBBox, cfg.id, applyAppearance);
      applyCoordinateBoardMinimizedAppearance(board);
    }
  }

  function applyAll(): void {
    applyAppearance();
    scheduleExternalBootstraps();
  }

  function applyPublicHook(): void {
    applyAppearance();
    runExternalBootstraps();
  }

  window.__liaCoordHooks = window.__liaCoordHooks || {};
  window.__liaCoordHooks[cfg.id] = applyPublicHook;


  // JSXGraph 1.14 looks up ClipFull on the document, which cannot see
  // inside <jsx-graph>'s shadow root. Let the SVG viewport size its own clip.
  const clip = board.renderer?.defs?.querySelector('clipPath[id$="_ClipFull"] > rect');
  clip?.setAttribute('width', '100%');
  clip?.setAttribute('height', '100%');

  // Initial sizing.
  const hadSavedState = restoreSavedBoardState(board, initialBBox, cfg.id);
  if (!hadSavedState) fitBoardSize(board, initialBBox, cfg.width, initialRatio, cfg.id);

  function finalize(): void {
    applyAll();
    try { board.containerObj.style.visibility = 'visible'; } catch (e) {}
    requestAnimationFrame(function() {
      requestAnimationFrame(function() {
        if (isCurrentBoard()) scheduleLayoutRefit();
      });
    });
  }

  if (hadSavedState) {
    let shown = false;
    const showBoard = function(): void {
      if (shown) return;
      shown = true;
      restoreSavedBoardState(board, initialBBox, cfg.id);
      finalize();
    };
    requestAnimationFrame(function() {
      restoreSavedBoardState(board, initialBBox, cfg.id);
      requestAnimationFrame(showBoard);
    });
    setTimeout(showBoard, 120);
  } else {
    finalize();
  }

  // Color scheme change.
  let colorSchemeMediaQuery: MediaQueryList | null = null;
  let colorSchemeHandler: (() => void) | null = null;
  try {
    colorSchemeMediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
    colorSchemeHandler = function(): void { if (isCurrentBoard()) applyAppearance(); };
    if (colorSchemeMediaQuery && typeof colorSchemeMediaQuery.addEventListener === 'function') {
      colorSchemeMediaQuery.addEventListener('change', colorSchemeHandler);
    } else if (colorSchemeMediaQuery && typeof (colorSchemeMediaQuery as any).addListener === 'function') {
      (colorSchemeMediaQuery as any).addListener(colorSchemeHandler);
    }
  } catch (e) {}

  // Keep the board inside the available content width. Besides real window
  // resizes, this also covers layout changes such as sidebars or slide panels.
  let layoutResizeRAF = 0;
  let lastAvailableWidth = getConstrainedAncestorWidth(board.containerObj);
  let lastRenderedWidth = readRenderedOuterSize(board.containerObj, 'width');
  let lastRenderedHeight = readRenderedOuterSize(board.containerObj, 'height');

  function scheduleLayoutRefit(): void {
    if (!isCurrentBoard()) {
      try { board.__coordContentResizeObserver?.disconnect(); } catch (e) {}
      window.removeEventListener('resize', scheduleLayoutRefit);
      return;
    }
    if (board.__liaDgsFullscreenActive) return;
    if (layoutResizeRAF) return;
    layoutResizeRAF = requestAnimationFrame(function() {
      layoutResizeRAF = 0;
      if (!isCurrentBoard()) return;
      if (board.__liaDgsFullscreenActive) return;
      lastAvailableWidth = getConstrainedAncestorWidth(board.containerObj);
      fitBoardSize(board, initialBBox, cfg.width, initialRatio, cfg.id);
      lastRenderedWidth = readRenderedOuterSize(board.containerObj, 'width');
      lastRenderedHeight = readRenderedOuterSize(board.containerObj, 'height');
      applyAppearance();
    });
  }

  window.addEventListener('resize', scheduleLayoutRefit);

  try {
    if (board.__coordContentResizeObserver) board.__coordContentResizeObserver.disconnect();
    const observedContainers = Array.from(new Set([
      board.containerObj,
      ...getBoardContentContainers(board.containerObj)
    ]));
    if (observedContainers.length && typeof ResizeObserver === 'function') {
      board.__coordContentResizeObserver = new ResizeObserver(function() {
        if (!isCurrentBoard()) {
          try { board.__coordContentResizeObserver?.disconnect(); } catch (e) {}
          return;
        }
        const availableWidth = getConstrainedAncestorWidth(board.containerObj);
        const renderedWidth = readRenderedOuterSize(board.containerObj, 'width');
        const renderedHeight = readRenderedOuterSize(board.containerObj, 'height');
        const availableWidthUnchanged = Math.abs(availableWidth - lastAvailableWidth) < 1;
        const renderedSizeUnchanged =
          Math.abs(renderedWidth - lastRenderedWidth) < 1 &&
          Math.abs(renderedHeight - lastRenderedHeight) < 1;
        if (availableWidthUnchanged && renderedSizeUnchanged) return;
        lastAvailableWidth = availableWidth;
        lastRenderedWidth = renderedWidth;
        lastRenderedHeight = renderedHeight;
        scheduleLayoutRefit();
      });
      observedContainers.forEach(function(container) {
        try { board.__coordContentResizeObserver.observe(container); } catch (e) {}
      });
    }
  } catch (e) {
    board.__coordContentResizeObserver = null;
  }

  // Bounding-box change (pan/zoom).
  let bboxRAF = 0;
  let boardStateSaveTimer = 0;
  const scheduleBoardStateSave = function(): void {
    if (boardStateSaveTimer) window.clearTimeout(boardStateSaveTimer);
    boardStateSaveTimer = window.setTimeout(function() {
      boardStateSaveTimer = 0;
      if (isCurrentBoard()) saveBoardState(board, cfg.id, initialBBox);
    }, 140);
  };
  board.on('boundingbox', function() {
    if (bboxRAF) return;
    bboxRAF = requestAnimationFrame(function() {
      bboxRAF = 0;
      if (board.__liaDgsFullscreenActive) {
        userViewportPointerActive = false;
        userViewportIntentUntil = 0;
      } else if (userViewportPointerActive || Date.now() <= userViewportIntentUntil) {
        board.__coordExportBBox = getSafeBBox(board, initialBBox);
      }
      scheduleBoardStateSave();

      try {
        if (cfg.axes) updateViewportAxes(board);
        // Axis titles perform their own change checks and need no board batch.
        if (window.__refreshAxisTitlesForBoard) window.__refreshAxisTitlesForBoard(cfg.id);
      } catch (e) {}
    });
  });

  // Theme color polling (accent color for grid).
  let lastGridColor = '';
  const themePoll = window.setInterval(function() {
    if (!isCurrentBoard()) {
      try {
        if (typeof board.__coordCleanup === 'function') board.__coordCleanup();
      } catch (e) {}
      return;
    }
    if (!cfg.grid) return;
    const c = getAccentColor();
    if (!c || c === lastGridColor) return;
    lastGridColor = c;
    applyGridColor(board, c);
  }, 400);

  board.__coordCleanup = function(): void {
    resetViewButton.remove();
    try { disposeCoordinateView3D(board); } catch (e) {}
    cleanupViewportIntentListeners();
    try { window.clearInterval(themePoll); } catch (e) {}
    try {
      if (layoutResizeRAF) cancelAnimationFrame(layoutResizeRAF);
      layoutResizeRAF = 0;
    } catch (e) {}
    try {
      if (bboxRAF) cancelAnimationFrame(bboxRAF);
      bboxRAF = 0;
    } catch (e) {}
    try {
      if (boardStateSaveTimer) {
        window.clearTimeout(boardStateSaveTimer);
        boardStateSaveTimer = 0;
        saveBoardState(board, cfg.id, initialBBox);
      }
    } catch (e) {}
    try { board.__coordContentResizeObserver?.disconnect(); } catch (e) {}
    board.__coordContentResizeObserver = null;
    try { window.removeEventListener('resize', scheduleLayoutRefit); } catch (e) {}
    try {
      if (colorSchemeMediaQuery && colorSchemeHandler) {
        if (typeof colorSchemeMediaQuery.removeEventListener === 'function') {
          colorSchemeMediaQuery.removeEventListener('change', colorSchemeHandler);
        } else if (typeof (colorSchemeMediaQuery as any).removeListener === 'function') {
          (colorSchemeMediaQuery as any).removeListener(colorSchemeHandler);
        }
      }
    } catch (e) {}
    try {
      if (window.__liaCoordHooks && window.__liaCoordHooks[cfg.id] === applyPublicHook) {
        delete window.__liaCoordHooks[cfg.id];
      }
    } catch (e) {}
    board.__coordCleanup = null;
  };
}

// Keep the complete board initializer in the bundle. Some layout templates
// rewrite their child HTML at blank lines; an inline multi-paragraph initializer
// can then be split and evaluated as invalid JavaScript.
export function initializeCoordinateBoard(jxgbox: HTMLElement, spec: string): any {
  const cfg = parseCoordSpec(spec);
  if (cfg.staticMode && cfg.mode === '2d') {
    return initializeStaticCoordinateBoard(jxgbox, cfg);
  }

  // A LiveEditor remount may replace a static board with a dynamic one using
  // a different id in the same physical host. Release both container-owned
  // registries before subsystem bootstrap, then preserve the historical
  // same-id cleanup for hosts that were replaced outright.
  disposeStaticCoordinateBoardsInContainer(jxgbox);
  disposeStaticCoordinateBoard(cfg.id);
  disposeInteractiveCoordinateBoardsInContainer(jxgbox);
  try {
    if (window.__ensureCoordinateDynamicRuntime) window.__ensureCoordinateDynamicRuntime();
  } catch (e) {}

  JXG.Options.text.useMathJax = true;

  const initialBBox = [cfg.xmin, cfg.ymax, cfg.xmax, cfg.ymin];
  const initialRatio = (cfg.ymax - cfg.ymin) / (cfg.xmax - cfg.xmin);

  const presetState = loadStoredBoardState(cfg.id);
  prepareBoardContainer(jxgbox, cfg.width, initialRatio, presetState);

  const board = JXG.JSXGraph.initBoard(jxgbox, {
    axis: false,
    grid: false,
    showNavigation: false,
    showCopyright: true,
    boundingbox: presetState ? presetState.bbox.slice() : initialBBox.slice(),
    keepaspectratio: true,
    resize: { enabled: false },
    zoom: {
      enabled: cfg.border,
      wheel: cfg.border,
      needShift: false,
      factorX: 1.15,
      factorY: 1.15,
    },
    pan: {
      enabled: cfg.border,
      needShift: false,
      needTwoFingers: false,
    },
  });

  board.__liaBoardId = cfg.id;
  board.__liaBoardConfig = cfg;
  board.__liaSceneMode = cfg.mode;
  board.__liaSceneViewMode = cfg.mode;
  createBoardDecorations(board, cfg, getNeutralColor(), getAccentColor());
  wireBoard(board, cfg, initialBBox, initialRatio);
  if (cfg.mode === '3d') {
    const entry = ensureCoordinateView3D(board, cfg);
    if (cfg.viewMode === '2d') setCoordinateViewMode(entry, '2d');
  }
  mountCoordinateView3DControls(board, jxgbox);
  return board;
}
