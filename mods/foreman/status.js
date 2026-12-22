// Status bar (26px) and owner of the engine. Counts are the active project's.
import { div } from "gpui-kit";
import { h_flex } from "gpui-base";
import { theme, agents } from "herdr";
import { Engine } from "./engine.js";
import { PROJECT_COLOR } from "./projects.js";
import { checking, badge, dot, windowTitle, orderedAgents, activeProject, othersNeedingYou, boardOf } from "./lib.js";

export class Status {
  init(cx) {
    if (checking()) return;
    this.engine = new Engine();
    this.engine.start(cx);
  }

  render() {
    this.engine?.observe(agents()); // every agent, every project
    const t = theme();
    const project = activeProject();
    const list = orderedAgents(project);
    const name = project?.name ?? "Foreman";
    const others = othersNeedingYou().length;
    const n = (s) => list.filter((a) => a.status === s).length;
    const needs = n("blocked");
    const title = `Foreman · ${name}${needs ? ` · ${needs} needs you` : n("working") ? ` · ${n("working")} working` : ""}${others ? ` · ${others} elsewhere` : ""}`;
    if (this.engine && title !== this.title) { this.title = title; windowTitle(title); }
    const c = boardOf(project).counts;
    const sep = () => div().text_color(t.border).child("│");
    const count = (status, num, word) => h_flex().gap(5).items_center().text_color(status === "blocked" && num ? t.blocked : t.muted)
      .child(dot(t, num || status !== "blocked" ? status : "idle", 6)).child(`${num} ${word}`);
    return h_flex().size_full().px(12).gap(10).items_center().bg(t.chrome).border_t(1).border_color(t.border).text_size(11.5).text_color(t.muted)
      .child(h_flex().gap(6).items_center().child(badge(project?.color ?? PROJECT_COLOR, 8)).child(div().text_color(t.foreground).child(name)))
      .child(sep())
      .child(count("working", n("working"), "working"))
      .child(count("blocked", needs, "needs you"))
      .child(count("done", n("done"), "finished"))
      .child(sep())
      .child(div().truncate().child(`${c["needs-triage"]} to triage · ${c["ready-for-agent"]} ready for agent · ${c["ready-for-human"]} ready for human · ${c.claimed} in progress`))
      .child(div().flex_1())
      .child(div().truncate().text_color(t.dim).child("Ctrl+Shift+G agents/terminals · B board · J next agent · D new agent · A issue · I changes · Y drawer"));
  }
}
