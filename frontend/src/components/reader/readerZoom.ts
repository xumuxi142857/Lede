/** One step per wheel notch. Accumulate the small deltas from trackpads. */
export function wheelSteps() {
  let previous = -Infinity;
  let direction = 0;
  let travel = 0;
  return (e: Pick<WheelEvent, 'deltaY' | 'deltaMode' | 'timeStamp'>) => {
    if (!e.deltaY) return 0;
    const next = -Math.sign(e.deltaY);
    const distance = Math.abs(e.deltaY) * (e.deltaMode === 1 ? 32 : e.deltaMode === 2 ? 100 : 1);
    const first = next !== direction || e.timeStamp - previous > 200;
    direction = next;
    previous = e.timeStamp;
    travel += distance;
    if (!first && travel < 60) return 0;
    travel = 0;
    return direction;
  };
}

export function readerSize(size: number) {
  return Math.max(13, Math.min(26, Math.round(size)));
}

// Preserve a point in the same word or PDF page across a reflow. CSS scroll
// anchoring alone tends to align the beginning of a long paragraph instead.
export function zoomAnchor(area: HTMLElement, selector: string, event?: WheelEvent) {
  const box = area.getBoundingClientRect();
  const inside = event && event.target instanceof Node && area.contains(event.target);
  const x = inside ? event.clientX : box.left + box.width / 2;
  const y = inside ? event.clientY : box.top + box.height * 0.4;
  const hit = (left: number, top: number) => document.elementsFromPoint(left, top)
    .find(el => area.contains(el) && el.matches(selector));
  // When zoom starts on a gutter or the space between paragraphs, use the
  // nearest visible line, not the top of the entire document.
  const mid = box.left + box.width / 2;
  // In a two-column spread mid is the divider. Probe the nearest column
  // first, then its neighbour if the spread ends part way down the page.
  const side = x > mid ? 1 : -1;
  const offset = box.width * 0.18 * side;
  const near = (top: number) => (x === mid && top === y ? undefined : hit(mid, top)) ??
    hit(mid + offset, top) ?? hit(mid - offset, top);
  const target = hit(x, y) ?? near(y) ?? near(y + 24) ?? near(y - 24);
  if (!target) return;
  const before = target.getBoundingClientRect();
  const rx = (x - before.left) / Math.max(1, before.width);
  const ry = (y - before.top) / Math.max(1, before.height);
  return () => {
    if (!area.contains(target)) return;
    const after = target.getBoundingClientRect();
    area.scrollTop += after.top + ry * after.height - y;
    if (area.scrollWidth > area.clientWidth) area.scrollLeft += after.left + rx * after.width - x;
  };
}
