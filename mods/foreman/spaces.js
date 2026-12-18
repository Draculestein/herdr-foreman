// Space picker popup (opened from the header in Terminals view).
import { div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { spaces, theme, run, props, closeOverlay } from "herdr";
import { MONO, dot } from "./lib.js";

export class SpacePicker {
  render() {
    const t = theme();
    const all = spaces();
    return v_flex().id("fm-spaces").size_full().p(5).bg(t.popover).text_size(12.5).overflow_y_scrollbar()
      .child(div().px(8).pt(4).pb(6).text_size(11).text_color(t.dim).child("Spaces"))
      .children(all.map((s) => h_flex().id(`fm-space-${s.id}`).h(30).flex_none().px(8).gap(8).items_center().rounded(7).cursor_pointer()
        .when(s.active, (el) => el.bg(t.selected))
        .hover((x) => x.bg(t.hover))
        .on_click(() => { closeOverlay(props().overlay); run("space.select", { id: s.id }); })
        .child(dot(t, s.status, 7))
        .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(s.name))
        .when(Boolean(s.branch), (el) => el.child(div().max_w(110).truncate().font_family(MONO).text_size(11).text_color(t.dim).child(s.branch)))));
  }
}
