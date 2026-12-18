// Changes panel header (44px, above herdr-annotator's panel): which checkout it reviews and why
// (target.js), and a picker to choose another for the focused terminal. The panel itself
// switches between Uncommitted, Branch and Commit.
import { div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { theme, openOverlay } from "herdr";
import { MONO, activeProject } from "./lib.js";
import { changesTarget, focusedTerminal, checkoutLabel } from "./target.js";

const SOURCE = {
  picked: "picked for this terminal",
  terminal: "the terminal's folder",
  session: "where its agent's session log works",
  none: "not a git checkout: pick the repo or worktree",
};

export class ChangesHead {
  render() {
    const t = theme(), target = changesTarget(), project = activeProject();
    const root = project && !project.root.includes(":") ? project.root : null;
    const address = target?.terminal ?? focusedTerminal().address;
    // The top of a card whose bottom is the annotator panel, under it.
    return h_flex().size_full().px(12).gap(10).items_center().bg(t.chrome).rounded_t(10).border_1().border_color(t.border)
      .child(h_flex().id("fm-ch-folder").flex_1().h(26).px(8).gap(6).min_w(0).items_center().rounded(5).cursor_pointer()
        .border_1().border_color(target?.source === "none" ? t.blocked + "88" : t.input).bg(t.raised).hover((s) => s.bg(t.hover))
        .tooltip("Pick the repo or worktree to diff for this terminal")
        .on_click(() => openOverlay({ mod: "foreman", kind: "popup", width: 520, height: 440, props: { role: "folders", terminal: address, root } }))
        .child(svg("mods/foreman/icons/branch.svg").size(12).flex_none().text_color(t.dim))
        .child(div().min_w(0).truncate().font_family(MONO).text_size(11.5).text_color(t.foreground)
          .child(target?.cwd ? checkoutLabel(target.cwd, root) : "No terminal focused"))
        .child(div().flex_1().min_w(0).truncate().text_size(10.5).text_color(target?.source === "none" ? t.blocked : t.dim)
          .child(target ? SOURCE[target.source] ?? "" : ""))
        .child(svg("mods/foreman/icons/chevron-down.svg").size(12).flex_none().text_color(t.dim)));
  }
}
