// Which rows of the full diff to draw. Herdr stops a render after about 50 ms, and drawing every
// row of a few-hundred-line file takes longer. Rows away from the viewport become blank blocks
// of the same height, so the scrollbar and the position stay right.
const OVERSCAN = 400; // px drawn above and below the viewport
const LINE = 20, CHAR = 7.8; // one wrapped line of 13px code, and one character

export class DiffWindow {
  constructor(scroll) {
    this.scroll = scroll;
    this.id = null;
    this.heights = new Map();
    this.top = 0;
    this.bottom = 0;
    this.total = 0;
  }

  // A row's drawn height once known, else a guess from its text (long lines wrap).
  height(entry) {
    const known = this.heights.get(entry.key);
    if (known != null) return known;
    if (entry.gap) return 30;
    const { row } = entry;
    if (row.kind === "hunk" || row.kind === "meta") return 29;
    const length = this.split ? Math.max(row.old?.text.length ?? 0, row.new?.text.length ?? 0) : row.text.length;
    return 26 + LINE * Math.max(0, Math.ceil(length / this.columns) - 1);
  }

  // The children of the scroll area: draw(entry, index) for what is near the viewport, or near
  // entry `reveal`, and blank(height) for each run of the rest. Notes (comments) are few and as
  // tall as what they hold: always drawn. `reveal` comes back as its place among the children.
  render(id, entries, split, reveal, draw, blank) {
    const size = this.scroll.viewport_size();
    const width = size.width || 1000, view = size.height || 1200;
    if (id !== this.id || width !== this.width) {
      this.id = id;
      this.width = width;
      this.heights.clear();
    }
    this.split = split;
    this.columns = Math.max(20, Math.floor((split ? width / 2 - 86 : width - 139) / CHAR));
    const heights = entries.map((entry) => (entry.comments ? 0 : this.height(entry)));
    let y = this.scroll.offset().y;
    if (reveal != null) {
      y = -view / 2;
      for (let i = 0; i < reveal; i++) y += heights[i];
    }
    this.top = y - OVERSCAN;
    this.bottom = y + view + OVERSCAN;
    const children = [];
    let at = 0, gap = 0, revealed = null;
    const flush = () => {
      if (gap) children.push(blank(gap));
      gap = 0;
    };
    entries.forEach((entry, index) => {
      if (entry.comments && !entry.comments.length) return;
      const next = at + heights[index];
      if (entry.comments || index === reveal || (next > this.top && at < this.bottom)) {
        flush();
        if (index === reveal) revealed = children.length;
        children.push(draw(entry, index));
      } else gap += heights[index];
      at = next;
    });
    flush();
    this.total = at;
    return { children, revealed };
  }

  measure(entry, height) {
    this.heights.set(entry.key, height);
  }

  // The view scrolled close to the edge of what is drawn.
  stale() {
    if (!this.id) return false;
    const y = this.scroll.offset().y, view = this.scroll.viewport_size().height;
    return (this.top > 0 && y < this.top + OVERSCAN / 2)
      || (this.bottom < this.total && y + view > this.bottom - OVERSCAN / 2);
  }
}
