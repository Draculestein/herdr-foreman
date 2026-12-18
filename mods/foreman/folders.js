// Checkout picker popup (from the Changes header; props {terminal, root}): the repos under the
// project root and their worktrees; type to filter (Enter picks the first match). Picking one
// pins it for that terminal; Auto goes back to what target.js finds.
import { div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, Scrollbar, v_virtual_list } from "gpui-base";
import { props, closeOverlay, theme } from "herdr";
import { MONO, checking, relFolder } from "./lib.js";
import { checkouts, changesPick, setChangesPick, checkoutLabel } from "./target.js";

const AUTO = { path: "", repo: "", branch: null, main: false };

export class FolderPicker {
  init(cx) {
    this.query = "";
    this.list = [];
    this.loading = true;
    this.input = InputState.new({ placeholder: "Filter repos, worktrees, branches…" });
    this.input.on("change", (_e, cx) => { this.query = this.input.value().trim().toLowerCase(); cx.notify(); });
    this.input.on("submit", () => { const first = this.rows()[this.query ? 0 : 1]; if (first) this.pick(first.path || null); });
    this.input.focus();
    cx.timer.after(300, () => this.input.focus());
    const root = props()?.root;
    if (checking() || !root) { this.loading = false; return; }
    cx.spawn(async (cx) => {
      try { this.list = await checkouts(root); }
      catch (e) { this.error = String(e.message ?? e); }
      this.loading = false;
      cx.notify();
    });
  }

  rows() {
    const q = this.query, root = props()?.root;
    const list = this.list.filter((c) => !q || relFolder(c.path, root).toLowerCase().includes(q) || (c.branch ?? "").toLowerCase().includes(q));
    return q ? list : [AUTO, ...list];
  }

  pick(path) {
    setChangesPick(props()?.terminal, path);
    closeOverlay(props().overlay);
  }

  render() {
    const t = theme(), root = props()?.root, rows = this.rows();
    const current = changesPick(props()?.terminal) ?? "";
    // Drawn inside a virtual list: no ids or handlers (the list reports clicks).
    const row = (c) => h_flex().h(28).px(8).gap(8).items_center().rounded(6).cursor_pointer()
      .when(c.path === current, (el) => el.bg(t.selected)).hover((s) => s.bg(t.hover))
      .child(div().w(54).flex_none().text_size(10.5).text_color(t.dim).child(!c.path ? "" : c.main ? "repo" : "worktree"))
      .child(div().flex_1().min_w(0).truncate().when(Boolean(c.path), (el) => el.font_family(MONO)).text_size(c.path ? 11.5 : 12).text_color(t.foreground)
        .child(c.path ? checkoutLabel(c.path, root) : "Auto: the terminal's checkout, else its agent's session"))
      .child(div().flex_none().max_w(170).truncate().font_family(MONO).text_size(10.5).text_color(t.dim).child(c.branch ?? ""));
    const note = this.error ?? (this.loading ? "Listing checkouts…" : !root ? "Remote projects aren't listed." : null);
    const height = Math.min(440, 6 * 2 + 30 + 4 + Math.max(1, rows.length) * 28 + (note ? 24 : 0));
    return v_flex().id("fm-folders").w_full().h(height).p(6).gap(4).bg(t.popover)
      .child(h_flex().id("fm-folders-input").flex_none().h(30).px(8).items_center().rounded(6).bg(t.background).border_1().border_color(t.accent).cursor_text()
        .on_mouse_down("left", (_e, cx) => { cx.stop_propagation(); this.input.focus(); })
        .child(Input.new(this.input).flex_1().h_full().text_size(12).text_color(t.foreground)))
      .when(Boolean(note), (el) => el.child(div().flex_none().px(8).py(4).text_size(11.5).text_color(this.error ? t.blocked : t.dim).child(note)))
      .when(!rows.length && !note, (el) => el.child(div().px(8).py(6).text_size(11.5).text_color(t.dim).child("Nothing matches.")))
      .when(rows.length > 0, (el) => el.child(div().flex_1().min_h(0).relative()
        .child(v_virtual_list("fm-folders-list", rows.length, 28, (i) => rows[i].path || "auto", (range) => rows.slice(range.start, range.end).map(row))
          .size_full().on_item_click((key) => this.pick(key === "auto" ? null : key)))
        .child(Scrollbar.vertical("fm-folders-list").absolute().inset_0())));
  }
}
