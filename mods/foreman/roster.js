// Agents view: every agent of the active project, by status, with what it's doing and the issue
// you handed it; row actions Open / Interrupt / Close. Recent events beside it when wide.
import { div } from "gpui-kit";
import { v_flex, h_flex, Scrollbar } from "gpui-base";
import { focused, theme, shared, setAgentOrder, settings } from "herdr";
import {
  MONO, LABEL, dot, duration, clock, orderedAgents, sinceOf, rightNow, openAgent, activeProject, workLabel,
  programTile, smallButton, paneOf, relFolder, openNewAgent,
} from "./lib.js";
import { interrupt, closeAgent } from "./actions.js";

const GROUPS = ["blocked", "working", "done", "idle"];
const ARM = 4000; // a Close click stays armed this long

export class Roster {
  init(cx) {
    this.width = 1200; this.hovered = null; this.armed = null;
    cx.timer.every(15000, (cx) => cx.notify());
  }

  card(t, id, body) { return v_flex().id(id).bg(t.surface).border_1().border_color(t.border).rounded(10).min_w(0).overflow_hidden().child(body); }

  actions(t, a) {
    const armed = this.armed?.address === a.address && Date.now() - this.armed.at < ARM;
    return h_flex().flex_none().gap(4)
      .child(smallButton(t, `fm-open-${a.address}`, "Open", () => openAgent(a)))
      .when(a.status === "working", (el) => el.child(smallButton(t, `fm-int-${a.address}`, "Interrupt", () => interrupt(a))))
      .child(smallButton(t, `fm-close-${a.address}`, armed ? "Close?" : "Close", (cx) => {
        if (armed) { this.armed = null; closeAgent(a); }
        else { this.armed = { address: a.address, at: Date.now() }; cx.timer.after(ARM, (cx) => cx.notify()); }
        cx.notify();
      }, { danger: armed, tooltip: armed ? "Click again to end this agent's terminal" : "End this agent (closes its pane)" }));
  }

  row(t, a, watched, now, root) {
    const since = sinceOf(a), hover = this.hovered === a.address, label = workLabel(a), pane = paneOf(a.address);
    return h_flex().id(`fm-ag-${a.address}`).h(32).px(10).gap(8).flex_none().items_center().rounded(7).cursor_pointer().text_size(12)
      .when(a.address === watched, (el) => el.bg(t.selected)).hover((s) => s.bg(t.hover))
      .on_hover((on, cx) => { if (on) this.hovered = a.address; else if (this.hovered === a.address) this.hovered = null; cx.notify(); })
      .on_click(() => openAgent(a))
      .child(div().w(8).flex_none().flex().justify_center().child(dot(t, a.status, 7)))
      .child(programTile(t, a.program, 16))
      .child(div().w(92).flex_none().truncate().font_medium().text_color(t.foreground).child(a.program?.name ?? "Agent"))
      .child(div().w(120).flex_none().truncate().text_color(t.muted).child(a.tab_name))
      .child(h_flex().w(150).flex_none().min_w(0).gap(5).items_baseline()
        .child(div().min_w(0).truncate().font_family(MONO).text_size(11).text_color(t.dim).child(relFolder(pane?.cwd, root) || "?"))
        .when(Boolean(pane?.branch), (el) => el.child(div().flex_none().max_w(70).truncate().font_family(MONO).text_size(10.5).text_color(t.dim).child(pane.branch))))
      .child(div().w(160).flex_none().min_w(0).truncate().text_size(11).text_color(label ? t.muted : t.dim).child(label ?? "—"))
      .child(div().flex_1().min_w(0).truncate().text_color(a.status === "blocked" ? t.blocked : t.muted).child(rightNow(a) || LABEL[a.status] || ""))
      .when(hover, (el) => el.child(this.actions(t, a)))
      .when(!hover, (el) => el.child(div().w(50).flex_none().text_right().text_size(11.5).text_color(t.dim).child(since ? duration(now - since) : "")));
  }

  agentsCard(t, list, watched, now, root) {
    const head = (s) => div().text_size(10.5).text_color(t.dim).child(s.toUpperCase()), rows = [];
    for (const g of GROUPS) {
      const members = list.filter((a) => a.status === g);
      if (!members.length) continue;
      rows.push(h_flex().id(`fm-group-${g}`).h(26).px(10).pt(6).gap(6).items_center().text_size(11.5).font_medium()
        .child(div().text_color(t[g] ?? t.dim).child(LABEL[g] ?? g)).child(div().text_color(t.dim).child(String(members.length))));
      rows.push(...members.map((a) => this.row(t, a, watched, now, root)));
    }
    return this.card(t, "fm-agents", v_flex().p(6).gap(2)
      .child(h_flex().h(30).px(10).gap(6).items_center()
        .child(div().text_size(13).font_semibold().text_color(t.foreground).child("Agents"))
        .child(div().text_size(12).text_color(t.dim).child(String(list.length)))
        .child(div().flex_1())
        .child(div().text_size(11).text_color(t.dim).child("click: open")))
      .child(h_flex().h(20).px(10).gap(8).items_center().border_b(1).border_color(t.border)
        .child(div().w(32).flex_none()).child(div().w(92).flex_none().child(head("Agent")))
        .child(div().w(120).flex_none().child(head("Tab"))).child(div().w(150).flex_none().child(head("Folder")))
        .child(div().w(160).flex_none().child(head("Issue"))).child(div().flex_1().child(head("Right now")))
        .child(div().w(50).flex_none().text_right().child(head("In state"))))
      .when(!list.length, (el) => el.child(h_flex().p(10).gap(10).items_center()
        .child(div().text_size(12).text_color(t.dim).child("No agents running here."))
        .child(smallButton(t, "fm-empty-new", "New agent", () => openNewAgent()))))
      .children(rows)).w_full();
  }

  // Full height beside the agents; every event of the project kept (engine keeps the last 200).
  recentCard(t) {
    const p = activeProject(), events = [...(shared("foreman.events") ?? [])].filter((e) => !p || e.project === p.key).reverse();
    return this.card(t, "fm-recent", v_flex().size_full().p(12).gap(4)
      .child(div().h(22).flex_none().text_size(13).font_semibold().text_color(t.foreground).child("Recent"))
      .when(!events.length, (el) => el.child(div().text_size(12).text_color(t.dim).child("Nothing yet.")))
      .when(events.length > 0, (el) => el.child(div().flex_1().min_h(0).relative()
        .child(v_flex().id("fm-recent-list").absolute().inset_0().overflow_y_scroll()
          .children(events.map((e) => h_flex().h(22).flex_none().gap(8).items_center().text_size(12)
            .child(div().w(34).flex_none().text_size(11).text_color(t.dim).child(clock(e.at)))
            .child(div().size(6).flex_none().rounded(3).bg(t[e.status] ?? t.dim))
            .child(div().flex_1().min_w(0).truncate().text_color(e.status === "blocked" ? t.blocked : t.muted).child(e.text)))))
        .child(Scrollbar.vertical("fm-recent-list").absolute().inset_0())))).w(300).h_full().flex_none();
  }

  render() {
    const t = theme(), now = Date.now(), project = activeProject(), list = orderedAgents(project);
    setAgentOrder(list.map((a) => a.address));
    const watched = focused()?.agent, wide = this.width / (Number(settings().zoom) || 1) >= 1100;
    const root = project && !project.root.includes(":") ? project.root : null;
    return h_flex().id("fm-roster-root").size_full().px(16).py(14).gap(12).bg(t.canvas).on_size_change((size, cx) => { this.width = size.width; cx.notify(); })
      .child(div().flex_1().min_w(0).h_full()
        .child(v_flex().id("fm-roster-scroll").size_full().overflow_y_scrollbar().child(this.agentsCard(t, list, watched, now, root))))
      .when(wide, (el) => el.child(this.recentCard(t)));
  }
}
