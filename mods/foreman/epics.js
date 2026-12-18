// Epic picker popup (opened from the board): type to filter (Enter picks the first match),
// click to narrow the board to one spec or map. Epics with open tickets come first.
import { div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, Scrollbar, v_virtual_list } from "gpui-base";
import { props, closeOverlay, theme } from "herdr";
import { MONO, boardOf, projectState } from "./lib.js";
import { boardEpic, setBoardEpic } from "./board.js";

const ALL = { id: "", kind: "", title: "All issues", open: null };

export class EpicPicker {
  init(cx) {
    this.query = "";
    this.input = InputState.new({ placeholder: "Filter epics…" });
    this.input.on("change", (_e, cx) => { this.query = this.input.value().trim().toLowerCase(); cx.notify(); });
    this.input.on("submit", () => { const first = this.rows()[this.query ? 0 : 1]; if (first) this.pick(first.id || null); });
    this.input.focus();
    cx.timer.after(300, () => this.input.focus());
  }

  project() { return projectState().list.find((p) => p.key === props()?.project) ?? null; }

  rows() {
    const q = this.query;
    const epics = boardOf(this.project()).epics
      .filter((e) => !q || e.title.toLowerCase().includes(q) || e.id.toLowerCase().includes(q))
      .sort((a, b) => (b.open > 0) - (a.open > 0) || a.title.localeCompare(b.title));
    return q ? epics : [ALL, ...epics];
  }

  pick(id) {
    const project = this.project();
    if (project) setBoardEpic(project, id);
    closeOverlay(props().overlay);
  }

  render() {
    const t = theme();
    const current = boardEpic(this.project()) ?? "";
    const rows = this.rows();
    // Drawn inside a virtual list: no ids or handlers (the list reports clicks).
    const row = (e) => h_flex().h(28).px(8).gap(8).items_center().rounded(6).cursor_pointer()
      .when(e.id === current, (el) => el.bg(t.selected)).hover((s) => s.bg(t.hover))
      .child(div().w(30).flex_none().text_size(10.5).text_color(t.dim).child(e.kind))
      .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.foreground).child(e.title))
      .child(div().flex_none().font_family(MONO).text_size(10.5).text_color(t.dim).child(e.open == null ? "" : `${e.open} open`));
    // The popup sizes to its content, so a flex_1 list would collapse to 0px: give it real height.
    const height = Math.min(440, 6 * 2 + 30 + 4 + Math.max(1, rows.length) * 28);
    return v_flex().id("fm-epics").w_full().h(height).p(6).gap(4).bg(t.popover)
      .child(h_flex().id("fm-epics-input").flex_none().h(30).px(8).items_center().rounded(6).bg(t.background).border_1().border_color(t.accent).cursor_text()
        .on_mouse_down("left", (_e, cx) => { cx.stop_propagation(); this.input.focus(); })
        .child(Input.new(this.input).flex_1().h_full().text_size(12).text_color(t.foreground)))
      .when(!rows.length, (el) => el.child(div().px(8).py(6).text_size(11.5).text_color(t.dim).child("No epic matches.")))
      .when(rows.length > 0, (el) => el.child(div().flex_1().min_h(0).relative()
        .child(v_virtual_list("fm-epics-list", rows.length, 28, (i) => rows[i].id || "all", (range) => rows.slice(range.start, range.end).map(row))
          .size_full().on_item_click((key) => this.pick(key === "all" ? null : key)))
        .child(Scrollbar.vertical("fm-epics-list").absolute().inset_0())));
  }
}
