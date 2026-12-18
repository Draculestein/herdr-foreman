// Hand-off dialog (props {id, store}): types a message about the issue into a running agent of
// its project, or starts a new agent with it as the first message. Records which terminal has
// it (actions.js), so the board and the agent row show the link; nothing else changes on the
// issue: the agent claims it through the tracker.
import { div } from "gpui-kit";
import { v_flex, h_flex, TextareaState, Textarea } from "gpui-base";
import { props, closeOverlay, theme } from "herdr";
import { RED, MONO, LABEL, dot, programTile, checking, projectState, orderedAgents, storeOf, paneOf, relFolder } from "./lib.js";
import { agentsFor, handOff, handOffNew } from "./actions.js";
import { handoffMessage } from "./model.js";

export class Handoff {
  init(cx) {
    const p = props() ?? {};
    this.p = p;
    this.project = projectState().list.find((x) => x.tasks === p.store) ?? null;
    const x = (storeOf(this.project)?.doc?.items ?? []).find((i) => i.id === p.id);
    this.card = { store: p.store, id: p.id, title: x?.title ?? p.id };
    this.message = TextareaState.new({ rows: 3 });
    this.message.set_value(handoffMessage(this.card));
    this.message.on("focus", (_e, cx) => { this.typing = true; cx.notify(); });
    this.message.on("blur", (_e, cx) => { this.typing = false; cx.notify(); });
    this.programs = [];
    this.background = false;
    if (checking() || !this.project) return;
    cx.spawn(async (cx) => {
      try { this.programs = await agentsFor(this.project); }
      catch (e) { this.error = `couldn't check installed agents: ${e.message ?? e}`; }
      cx.notify();
    });
  }

  text() { return this.message.value().trim().replace(/\s*\n\s*/g, " "); } // one line: a newline would send early

  run(cx, fn) {
    if (this.busy) return;
    const text = this.text();
    if (!text) { this.error = "Write what to tell the agent."; cx.notify(); return; }
    this.busy = true;
    this.error = null;
    cx.spawn(async (cx) => {
      try {
        await fn(text);
        closeOverlay(this.p.overlay);
      } catch (e) {
        this.error = String(e.message ?? e);
        this.busy = false;
        cx.notify();
      }
    });
    cx.notify();
  }

  agentRow(t, a, root) {
    const asking = a.status === "blocked";
    return h_flex().id(`fm-ho-ag-${a.address}`).h(32).px(8).gap(8).flex_none().items_center().rounded(7).text_size(12)
      .when(!asking, (el) => el.cursor_pointer().hover((s) => s.bg(t.hover)).on_click((_e, cx) => this.run(cx, (text) => handOff(this.project, this.card, a, text))))
      .when(asking, (el) => el.opacity(0.55).tooltip("Waiting on a prompt: answer it first"))
      .child(dot(t, a.status, 7))
      .child(programTile(t, a.program, 16))
      .child(div().w(90).flex_none().truncate().font_medium().text_color(t.foreground).child(a.program?.name ?? "Agent"))
      .child(div().w(110).flex_none().truncate().text_color(t.muted).child(a.tab_name))
      .child(div().flex_1().min_w(0).truncate().font_family(MONO).text_size(11).text_color(t.dim).child(relFolder(paneOf(a.address)?.cwd, root)))
      .child(div().flex_none().text_size(11).text_color(asking ? t.blocked : t.dim).child(LABEL[a.status]));
  }

  render() {
    const t = theme();
    const project = this.project;
    const root = project && !project.root.includes(":") ? project.root : null;
    const running = project ? orderedAgents(project) : [];
    return v_flex().id("fm-handoff").size_full().bg(t.popover).text_color(t.foreground)
      .child(h_flex().flex_none().px(18).pt(16).pb(4).gap(8).items_center()
        .child(div().flex_none().text_size(15).font_semibold().child(`Send ${this.card.id}`))
        .child(div().flex_1().min_w(0).truncate().text_size(12.5).text_color(t.muted).child(this.card.title))
        .child(div().flex_none().text_size(11).text_color(t.dim).child("Esc")))
      .child(v_flex().id("fm-ho-scroll").flex_1().min_h(0).px(18).pb(8).overflow_y_scrollbar()
        .child(div().pt(12).pb(6).text_size(11.5).text_color(t.muted).child("Message"))
        .child(Textarea.new(this.message).px(10).py(8).rounded(7).border_1().border_color(this.typing ? t.accent : t.input).bg(t.background)
          .text_size(12.5).text_color(t.foreground))
        .child(h_flex().pt(14).pb(6).gap(8).items_baseline()
          .child(div().text_size(11.5).text_color(t.muted).child("To a running agent"))
          .child(div().text_size(11).text_color(t.dim).child(running.length ? "click to send" : "none in this project")))
        .children(running.map((a) => this.agentRow(t, a, root)))
        .child(h_flex().pt(14).pb(6).gap(8).items_baseline()
          .child(div().text_size(11.5).text_color(t.muted).child("Or start one"))
          .child(div().text_size(11).text_color(t.dim).child(`tab "${this.card.id}" at the project root`)))
        .child(h_flex().gap(6).flex_wrap().items_center()
          .children(this.programs.map((g, i) => h_flex().id(`fm-ho-new-${i}`).h(30).px(10).gap(7).items_center().rounded(6).cursor_pointer().text_size(12)
            .border_1().border_color(t.input).bg(t.raised).hover((s) => s.bg(t.hover))
            .on_click((_e, cx) => this.run(cx, async (text) => handOffNew(project, this.card, g, text, this.background)))
            .child(programTile(t, g, 16)).child(`New ${g.name ?? g.key}`)))
          .child(h_flex().id("fm-ho-bg").h(30).px(10).gap(7).items_center().rounded(6).cursor_pointer().text_size(12)
            .text_color(this.background ? t.foreground : t.muted).hover((s) => s.bg(t.hover))
            .on_click((_e, cx) => { this.background = !this.background; cx.notify(); })
            .child(div().size(12).flex_none().rounded(3).border_1().border_color(this.background ? t.accent : t.input).bg(this.background ? t.foreground : t.background))
            .child("in background"))))
      .when(Boolean(this.error), (el) => el.child(div().flex_none().px(18).pb(4).text_size(11.5).text_color(RED).child(this.error)))
      .when(!project, (el) => el.child(div().flex_none().px(18).pb(10).text_size(11.5).text_color(t.dim).child("This issue's project has no open space.")));
  }
}
