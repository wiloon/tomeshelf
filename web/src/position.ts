// Reading position as a Readium Locator: capture from the visible area and
// resolve a stored Locator back to a target (ADR-0005).

import type { Layout } from "./settings";

export type LocatorText = {
  before?: string;
  highlight?: string;
  after?: string;
};

export type LocatorLocations = {
  progression: number;
  totalProgression?: number;
  cssSelector?: string;
  characterOffset?: number;
};

// The character the user last clicked or selected on the spread, in the
// pages layout (ADR-0005 Clicked character): its block and offset, its
// quote, or both. It has no progression of its own.
export type LocatorClicked = {
  cssSelector?: string;
  characterOffset?: number;
  text?: LocatorText;
};

export type Locator = {
  href: string;
  locations: LocatorLocations;
  text?: LocatorText;
  clicked?: LocatorClicked;
};

// A character in the rendered article.
export type CharacterPoint = { node: Text; offset: number };

export type ResolvedPosition =
  | { kind: "character"; node: Text; offset: number }
  | { kind: "progression"; progression: number };

const highlightMax = 64;
const contextMax = 32;
const blockSelectorRe = /\[data-tomeshelf-block="(\d+)"\]/;
const exactBlockSelectorRe = /^\[data-tomeshelf-block="\d+"\]$/;

function* textNodes(root: Node): Generator<Text> {
  if (root.nodeType === Node.TEXT_NODE) {
    yield root as Text;
    return;
  }
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    yield node as Text;
  }
}

function charBox(node: Text, offset: number): DOMRect {
  const range = document.createRange();
  if (node.data.length === 0) {
    range.selectNodeContents(node);
    return range.getBoundingClientRect();
  }
  const start = Math.min(offset, node.data.length - 1);
  range.setStart(node, start);
  range.setEnd(node, start + 1);
  return range.getBoundingClientRect();
}

function isVisibleInViewport(box: DOMRect): boolean {
  return box.bottom > 0 && box.top < window.innerHeight;
}

function isVisibleInSpread(
  box: DOMRect,
  article: DOMRect,
  horizontal: { left: number; right: number },
): boolean {
  return (
    box.right > horizontal.left &&
    box.left < horizontal.right &&
    box.bottom > article.top + 1 &&
    box.top < article.bottom - 1
  );
}

function innermostBlock(node: Node, root: Element): Element | null {
  let el =
    node.nodeType === Node.ELEMENT_NODE
      ? (node as Element)
      : node.parentElement;
  while (el && el !== root) {
    if (el.hasAttribute("data-tomeshelf-block")) {
      return el;
    }
    el = el.parentElement;
  }
  return null;
}

function offsetWithin(root: Element, target: Text, offset: number): number {
  let n = 0;
  for (const node of textNodes(root)) {
    if (node === target) {
      return n + offset;
    }
    n += node.data.length;
  }
  return n + offset;
}

function atOffset(
  root: Element,
  offset: number,
): { node: Text; offset: number } | null {
  let n = 0;
  let last: Text | null = null;
  for (const node of textNodes(root)) {
    last = node;
    const next = n + node.data.length;
    if (offset < next) {
      return { node, offset: offset - n };
    }
    n = next;
  }
  if (last && offset === n && n > 0) {
    return { node: last, offset: last.data.length - 1 };
  }
  return null;
}

// A range can extend into another column even when its overflow ancestor
// clips it. Intersect the spread with each ancestor's horizontal scrollport.
function horizontalVisibility(
  node: Text,
  content: HTMLElement,
  article: DOMRect,
) {
  let left = article.left + 1;
  let right = article.right - 1;
  for (
    let el = node.parentElement;
    el && el !== content;
    el = el.parentElement
  ) {
    const style = getComputedStyle(el);
    if (
      !/^(auto|scroll|hidden|clip)$/.test(style.overflowX) ||
      style.display === "inline" ||
      style.display === "contents"
    ) {
      continue;
    }
    const clipLeft = el.getBoundingClientRect().left + el.clientLeft;
    left = Math.max(left, clipLeft);
    right = Math.min(right, clipLeft + el.clientWidth);
  }
  return { left, right };
}

function firstVisibleCharacter(
  content: HTMLElement,
  layout: Layout,
): { node: Text; offset: number } | null {
  const articleBox = content.getBoundingClientRect();
  for (const node of textNodes(content)) {
    const horizontal =
      layout === "pages"
        ? horizontalVisibility(node, content, articleBox)
        : null;
    if (horizontal && horizontal.left >= horizontal.right) {
      continue;
    }
    const text = node.data;
    for (let i = 0; i < text.length; i++) {
      if (/\s/.test(text.charAt(i))) {
        continue;
      }
      const box = charBox(node, i);
      if (box.width === 0 && box.height === 0) {
        continue;
      }
      const visible = horizontal
        ? isVisibleInSpread(box, articleBox, horizontal)
        : isVisibleInViewport(box);
      if (visible) {
        return { node, offset: i };
      }
    }
  }
  return null;
}

function quoteAround(
  content: HTMLElement,
  node: Text,
  offset: number,
): LocatorText {
  const text = content.textContent ?? "";
  const start = offsetWithin(content, node, offset);
  const highlight = text.slice(start, start + highlightMax);
  const before = text.slice(Math.max(0, start - contextMax), start);
  const after = text.slice(
    start + highlight.length,
    start + highlight.length + contextMax,
  );
  return { before, highlight, after };
}

function scrollProgressionAt(content: HTMLElement, scrollY: number): number {
  const rect = content.getBoundingClientRect();
  const absoluteTop = window.scrollY + rect.top;
  const past = scrollY - absoluteTop;
  const range = rect.height - window.innerHeight;
  if (range <= 0) {
    return 1;
  }
  return Math.min(1, Math.max(0, past / range));
}

function pagesProgression(content: HTMLElement): number {
  const range = content.scrollWidth - content.clientWidth;
  if (range <= 0) {
    return 1;
  }
  return Math.min(1, Math.max(0, content.scrollLeft / range));
}

// Progression within the document (ADR-0005). In the pages layout the caller
// must have extended the final spread first.
export function documentProgression(
  content: HTMLElement,
  layout: Layout,
): number {
  if (layout === "pages") {
    return pagesProgression(content);
  }
  return scrollProgressionAt(content, window.scrollY);
}

function scrollYForProgression(
  content: HTMLElement,
  progression: number,
): number {
  const rect = content.getBoundingClientRect();
  const absoluteTop = window.scrollY + rect.top;
  const range = rect.height - window.innerHeight;
  if (range <= 0) {
    return Math.max(0, absoluteTop);
  }
  const p = Math.min(1, Math.max(0, progression));
  return absoluteTop + p * range;
}

function blockNumber(el: Element | null): number | null {
  if (!el) {
    return null;
  }
  const n = el.getAttribute("data-tomeshelf-block");
  return n ? Number(n) : null;
}

// Parses the block number from a stored selector even when it matches nothing
// (ADR-0005 quote tie-break).
export function parseBlockNumber(selector: string | undefined): number | null {
  if (!selector) {
    return null;
  }
  const match = blockSelectorRe.exec(selector);
  return match ? Number(match[1]) : null;
}

function cssSelectorFor(block: Element): string {
  return `[data-tomeshelf-block="${block.getAttribute("data-tomeshelf-block")}"]`;
}

// The clicked character's block, offset and quote, measured like the anchor.
function describeClicked(
  content: HTMLElement,
  point: CharacterPoint,
): LocatorClicked {
  const block = innermostBlock(point.node, content);
  const clicked: LocatorClicked = {};
  if (block) {
    clicked.cssSelector = cssSelectorFor(block);
    clicked.characterOffset = offsetWithin(block, point.node, point.offset);
  }
  clicked.text = quoteAround(content, point.node, point.offset);
  return clicked;
}

// pagesProgression, when given, is the controller's measure of the shown
// spread (1 when no line follows it, ADR-0005). clicked is the pages
// layout's clicked character, if any.
export function captureLocator(
  content: HTMLElement,
  href: string,
  layout: Layout,
  pagesProgression?: number,
  clicked?: CharacterPoint | null,
): Locator {
  const locator = captureAnchor(content, href, layout, pagesProgression);
  if (layout === "pages" && clicked) {
    locator.clicked = describeClicked(content, clicked);
  }
  return locator;
}

function captureAnchor(
  content: HTMLElement,
  href: string,
  layout: Layout,
  pagesProgression?: number,
): Locator {
  const progression =
    layout === "pages" && pagesProgression !== undefined
      ? pagesProgression
      : documentProgression(content, layout);
  const anchor = firstVisibleCharacter(content, layout);
  if (!anchor) {
    return { href, locations: { progression } };
  }
  const block = innermostBlock(anchor.node, content);
  const text = quoteAround(content, anchor.node, anchor.offset);
  const locations: LocatorLocations = { progression };
  if (block) {
    locations.cssSelector = cssSelectorFor(block);
    locations.characterOffset = offsetWithin(block, anchor.node, anchor.offset);
  }
  return { href, locations, text };
}

type Occurrence = {
  node: Text;
  offset: number;
  block: Element | null;
};

function findQuoteOccurrences(
  content: HTMLElement,
  text: LocatorText,
): Occurrence[] {
  const highlight = text.highlight;
  if (highlight === undefined || highlight === "") {
    return [];
  }
  const before = text.before ?? "";
  const after = text.after ?? "";
  const haystack = content.textContent ?? "";
  const needle = before + highlight + after;
  const found: Occurrence[] = [];
  for (let i = 0; i <= haystack.length - needle.length; i++) {
    if (haystack.slice(i, i + needle.length) !== needle) {
      continue;
    }
    const start = i + before.length;
    const at = atOffset(content, start);
    if (!at) {
      continue;
    }
    found.push({
      node: at.node,
      offset: at.offset,
      block: innermostBlock(at.node, content),
    });
  }
  return found;
}

function progressionForOccurrence(
  content: HTMLElement,
  occ: Occurrence,
  layout: Layout,
): number {
  const box = charBox(occ.node, occ.offset);
  if (layout === "pages") {
    // The spread offset that holds the character, as a share of the range
    // (the final spread is already extended).
    const range = content.scrollWidth - content.clientWidth;
    if (range <= 0) {
      return 1;
    }
    const x =
      content.scrollLeft + box.left - content.getBoundingClientRect().left;
    return Math.min(1, Math.max(0, x / range));
  }
  const desired = window.scrollY + box.top;
  const maxScroll = Math.max(
    0,
    document.documentElement.scrollHeight - window.innerHeight,
  );
  const clamped = Math.min(Math.max(0, desired), maxScroll);
  return scrollProgressionAt(content, clamped);
}

function pickOccurrence(
  content: HTMLElement,
  occurrences: Occurrence[],
  locator: Locator,
  layout: Layout,
  pages?: PagesRestore,
): Occurrence | null {
  if (occurrences.length === 0) {
    return null;
  }
  const first = occurrences[0];
  if (occurrences.length === 1 && first) {
    return first;
  }
  // Prefer the number parsed from the selector, even when it matches nothing.
  const storedBlock = parseBlockNumber(locator.locations.cssSelector);
  const storedProgression = locator.locations.progression;

  const scored = occurrences.map((occ, index) => {
    const n = blockNumber(occ.block);
    const blockDist =
      storedBlock === null
        ? 0
        : n === null
          ? Number.POSITIVE_INFINITY
          : Math.abs(n - storedBlock);
    // In the pages layout, where restoring it would scroll: its line made
    // the spread start, since the marker can push it into the next column.
    const prog =
      layout === "pages" && pages
        ? pages.progressionOf(occ.node, occ.offset)
        : progressionForOccurrence(content, occ, layout);
    const progDist = Math.abs(prog - storedProgression);
    return { occ, blockDist, progDist, index };
  });

  scored.sort((a, b) => {
    if (storedBlock !== null && a.blockDist !== b.blockDist) {
      return a.blockDist - b.blockDist;
    }
    if (a.progDist !== b.progDist) {
      return a.progDist - b.progDist;
    }
    return a.index - b.index;
  });
  return scored[0]?.occ ?? null;
}

function resolveQuote(
  content: HTMLElement,
  locator: Locator,
  layout: Layout,
  pages?: PagesRestore,
): ResolvedPosition | null {
  if (!locator.text?.highlight) {
    return null;
  }
  const picked = pickOccurrence(
    content,
    findQuoteOccurrences(content, locator.text),
    locator,
    layout,
    pages,
  );
  if (!picked) {
    return null;
  }
  return { kind: "character", node: picked.node, offset: picked.offset };
}

function numberedBlock(content: HTMLElement, block: number) {
  return content.querySelector(`[data-tomeshelf-block="${block}"]`);
}

function numberedBlockOffset(
  content: HTMLElement,
  block: unknown,
  offset: unknown,
) {
  if (
    typeof block !== "number" ||
    !Number.isSafeInteger(block) ||
    block < 1 ||
    typeof offset !== "number" ||
    !Number.isSafeInteger(offset) ||
    offset < 0
  )
    return null;
  const el = numberedBlock(content, block);
  return el ? { el, offset, length: el.textContent?.length ?? 0 } : null;
}

export function resolveBlockCharacter(
  content: HTMLElement,
  block: unknown,
  offset: unknown,
): CharacterPoint | null {
  const point = numberedBlockOffset(content, block, offset);
  return point && point.offset < point.length
    ? atOffset(point.el, point.offset)
    : null;
}

type BlockOffset = { block: number; offset: number };

export type BlockRange = { start: BlockOffset; end: BlockOffset };

function* rangeTextSlices(range: Range) {
  for (const node of textNodes(range.commonAncestorContainer)) {
    if (!range.intersectsNode(node)) continue;
    const start = node === range.startContainer ? range.startOffset : 0;
    const end = node === range.endContainer ? range.endOffset : node.length;
    if (start < end) yield { node, start, end };
  }
}

export function firstVisibleRangeCharacter(range: Range) {
  for (const { node, start, end } of rangeTextSlices(range)) {
    for (const match of node.data.slice(start, end).matchAll(/\S/gu)) {
      const offset = start + match.index;
      const rect = charBox(node, offset);
      if (rect.width > 0 && rect.height > 0) return { node, offset, rect };
    }
  }
  return null;
}

export function captureBlockRange(
  content: HTMLElement,
  selection: Range,
): { range: BlockRange; text: string } | null {
  if (
    !content.contains(selection.commonAncestorContainer) ||
    !selection.toString().trim()
  )
    return null;

  let first: CharacterPoint | undefined;
  let last: CharacterPoint | undefined;
  for (const { node, start, end } of rangeTextSlices(selection)) {
    if (!node.data.slice(start, end).trim() && !innermostBlock(node, content))
      continue;
    first ??= { node, offset: start };
    last = { node, offset: end };
  }
  if (!first || !last) return null;

  const endpoint = (point: CharacterPoint) => {
    const block = innermostBlock(point.node, content);
    const number = blockNumber(block);
    return block && number !== null
      ? { block: number, offset: offsetWithin(block, point.node, point.offset) }
      : null;
  };
  const start = endpoint(first);
  const end = endpoint(last);
  if (!start || !end) return null;
  const range = { start, end };
  const resolved = resolveBlockRange(content, start, end);
  if (!resolved) return null;
  const trimmed = selection.cloneRange();
  trimmed.setStart(first.node, first.offset);
  trimmed.setEnd(last.node, last.offset);
  const text = resolved.toString();
  return text === trimmed.toString() ? { range, text } : null;
}

export function resolveBlockRange(
  content: HTMLElement,
  start: BlockOffset,
  end: BlockOffset,
): Range | null {
  // The stored order is by block number and then offset. Nested blocks can
  // also put an otherwise ordered pair of offsets in reverse DOM order.
  if (
    start.block > end.block ||
    (start.block === end.block && start.offset >= end.offset)
  )
    return null;
  const first = resolveBlockCharacter(content, start.block, start.offset);
  const last = numberedBlockOffset(content, end.block, end.offset);
  if (!first || !last || last.offset > last.length) return null;

  const range = content.ownerDocument.createRange();
  range.setStart(first.node, first.offset);
  if (last.offset === 0) {
    range.setEnd(last.el, 0);
  } else {
    const previous = atOffset(last.el, last.offset - 1);
    if (!previous) return null;
    range.setEnd(previous.node, previous.offset + 1);
  }
  return range.collapsed ? null : range;
}

export function resolveExactBlockRange(
  content: HTMLElement,
  span: BlockRange,
  text: string,
): Range | null {
  const range = resolveBlockRange(content, span.start, span.end);
  return range?.toString() === text ? range : null;
}

function resolveBlock(
  content: HTMLElement,
  locator: Locator,
): ResolvedPosition | null {
  const { cssSelector, characterOffset } = locator.locations;
  if (cssSelector === undefined || characterOffset === undefined) {
    return null;
  }
  // Scoped to #tomeshelf-content: content is that article.
  // Parse the number and query it ourselves: a stored selector is arbitrary
  // text, and anything but a block selector counts as a missing block.
  const n = exactBlockSelectorRe.test(cssSelector)
    ? parseBlockNumber(cssSelector)
    : null;
  const el = n === null ? null : numberedBlock(content, n);
  if (!el) {
    return null;
  }
  const at = atOffset(el, characterOffset);
  if (!at) {
    return null;
  }
  return { kind: "character", node: at.node, offset: at.offset };
}

// Resolves a Locator's clicked character (ADR-0005 Clicked character): by
// its quote, then by its block and offset. A repeated quote picks the
// occurrence fewest block numbers from the stored block, then the first at or
// after the restored spread start, then the first in document order. The
// spread start is an offset into the article's text, which the spread start
// marker never changes; null when no spread was restored. null when there is
// none or it does not resolve.
export function resolveClicked(
  content: HTMLElement,
  locator: Locator,
  spreadStart: number | null,
): CharacterPoint | null {
  const clicked = locator.clicked;
  if (!clicked) {
    return null;
  }
  const occurrences = clicked.text
    ? findQuoteOccurrences(content, clicked.text)
    : [];
  if (occurrences.length > 0) {
    const storedBlock = parseBlockNumber(clicked.cssSelector);
    const distance = (occ: Occurrence) => {
      if (storedBlock === null) {
        return 0;
      }
      const n = blockNumber(occ.block);
      return n === null ? Number.POSITIVE_INFINITY : Math.abs(n - storedBlock);
    };
    const nearest = Math.min(...occurrences.map(distance));
    const tied = occurrences.filter((occ) => distance(occ) === nearest);
    const atOrAfterStart =
      spreadStart === null
        ? undefined
        : tied.find((occ) => textKey(content, occ) >= spreadStart);
    const picked = atOrAfterStart ?? tied[0];
    return { node: picked.node, offset: picked.offset };
  }
  const byBlock = resolveBlock(content, {
    href: locator.href,
    locations: {
      progression: 0,
      cssSelector: clicked.cssSelector,
      characterOffset: clicked.characterOffset,
    },
  });
  return byBlock?.kind === "character"
    ? { node: byBlock.node, offset: byBlock.offset }
    : null;
}

// The offset of a character into the article's text.
function textKey(content: HTMLElement, point: CharacterPoint): number {
  const walker = document.createTreeWalker(content, NodeFilter.SHOW_TEXT);
  let key = 0;
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (n === point.node) {
      return key + point.offset;
    }
    key += (n as Text).length;
  }
  return key;
}

export function resolveLocator(
  content: HTMLElement,
  locator: Locator,
  layout: Layout = "scroll",
  pages?: PagesRestore,
): ResolvedPosition | null {
  if (layout === "pages") {
    // Measure occurrences against the extended final spread.
    pages?.prepareProgression();
  }
  return (
    resolveQuote(content, locator, layout, pages) ??
    resolveBlock(content, locator) ??
    (locator.locations.progression !== undefined
      ? {
          kind: "progression" as const,
          progression: locator.locations.progression,
        }
      : null)
  );
}

// Both anchors are resolved in this document, since stored progressions can
// measure different layouts. A progression-only Locator gives no text order.
export function precedesLocator(
  content: HTMLElement,
  viewing: Locator,
  resume: Locator,
  layout: Layout,
  pages?: PagesRestore,
): boolean {
  const from = resolveLocator(content, viewing, layout, pages);
  const to = resolveLocator(content, resume, layout, pages);
  if (from?.kind !== "character" || to?.kind !== "character") return false;
  const start = textKey(content, from);
  const end = textKey(content, to);
  if (start !== end) return start < end;
  const clicked = resolveClicked(content, resume, end);
  return clicked !== null && start < textKey(content, clicked);
}

export type LocatorPlacement = "restored" | "unresolved";

// Restores the viewing anchor before applying the Pages clicked character.
export function applyLocator(
  content: HTMLElement,
  locator: Locator,
  layout: Layout,
  pages?: PagesRestore,
): LocatorPlacement {
  if (layout === "pages" && !pages) return "unresolved";
  const resolved = resolveLocator(content, locator, layout, pages);
  if (!resolved) return "unresolved";
  if (!applyResolvedPosition(content, resolved, layout, pages)) {
    const progression = locator.locations.progression;
    if (progression === undefined) return "unresolved";
    applyResolvedPosition(
      content,
      { kind: "progression", progression },
      layout,
      pages,
    );
  }
  if (layout === "pages" && pages) {
    const clicked = resolveClicked(content, locator, pages.spreadStartKey());
    if (clicked) pages.applyClicked(clicked.node, clicked.offset);
  }
  return "restored";
}

export type PagesRestore = {
  // The shown spread's progression; 1 when no line follows it.
  progression: () => number;
  // Extends the final spread so progression measures are stable (ADR-0005).
  prepareProgression: () => void;
  // The progression restoring the character would give (ADR-0005 Quote).
  progressionOf: (node: Text, offset: number) => number;
  // Shows the spread holding the character.
  showCharacter: (node: Text, offset: number) => boolean;
  showProgression: (progression: number) => void;
  // The clicked character (ADR-0005 Clicked character), or null.
  clicked: () => CharacterPoint | null;
  // Makes the character the clicked one and keeps its line on the spread.
  applyClicked: (node: Text, offset: number) => void;
  // The shown spread start as an offset into the article's text.
  spreadStartKey: () => number;
};

// Scrolls so the resolved character sits at the top of the viewport (scroll)
// or on the visible spread (pages). The browser clamps the offset.
export function applyResolvedPosition(
  content: HTMLElement,
  resolved: ResolvedPosition,
  layout: Layout,
  pages?: PagesRestore,
): boolean {
  if (layout === "pages" && pages) {
    if (resolved.kind === "character") {
      return pages.showCharacter(resolved.node, resolved.offset);
    }
    pages.showProgression(resolved.progression);
    return true;
  }
  if (resolved.kind === "character") {
    const box = charBox(resolved.node, resolved.offset);
    window.scrollTo({
      top: window.scrollY + box.top,
      behavior: "instant",
    });
    return true;
  }
  window.scrollTo({
    top: scrollYForProgression(content, resolved.progression),
    behavior: "instant",
  });
  return true;
}
