// Board view: the project's tracker in the skills' triage roles, one column each (Needs triage,
// Needs info, Ready for agent, Ready for human, In progress) plus Done today. Click a card for
// its dialog (Send to agent is there). An epic picker narrows to one spec or map; the choice
// is shared("foreman.boardEpic") = {project key: epic id}, set by the picker popup (epics.js).
// The search box narrows every column to items whose id or title has each typed word.
// Columns are virtual lists of fixed-height cards: a tracker holds hundreds of open items, and
// the board re-renders on every shared-state change (agent activity lands every few seconds).
import { div, svg } from "gpui-kit";
import { v_flex, h_flex, Scrollbar, v_virtual_list, InputState, Input } from "gpui-base";
import { theme, agents, shared, setShared, openOverlay } from "herdr";
import { MONO, dot, activeProject, boardOf, storeOf, openItem, smallButton, openIssue } from "./lib.js";
import { COLUMNS, repos, matchesQuery } from "./model.js";

const CARD = 96, GAP = 6; // card height (id row, two title lines, tag row) and the space under it

export const boardEpic = (project) => (project ? shared("foreman.boardEpic")?.[project.key] ?? null : null);
export function setBoardEpic(project, id) {
  setShared("foreman.boardEpic", { ...(shared("foreman.boardEpic") ?? {}), [project.key]: id });
}

export class Board {
  init() {
    this.epic = null;
    this.query = "";
    this.search = InputState.new({ placeholder: "Filter by id or title…" });
    this.search.on("change", (_e, cx) => { this.query = this.search.value().trim(); cx.notify(); });
    this.search.on("focus", (_e, cx) => { this.typing = true; cx.notify(); });
    this.search.on("blur", (_e, cx) => { this.typing = false; cx.notify(); });
  }

  searchBox(t) {
    const on = Boolean(this.query);
    return h_flex().flex_none().gap(4).items_center()
      .child(h_flex().id("fm-board-search").w(260).h(24).px(8).items_center().rounded(5).cursor_text()
        .border_1().border_color(this.typing || on ? t.accent : t.input).bg(t.background)
        .on_mouse_down("left", (_e, cx) => { cx.stop_propagation(); this.search.focus(); })
        .child(Input.new(this.search).flex_1().h_full().text_size(11.5).text_color(t.foreground)))
      .when(on, (el) => el.child(smallButton(t, "fm-board-search-clear", "Clear", (cx) => { this.search.set_value(""); this.query = ""; cx.notify(); })));
  }

  tag(t, text, { color, mono = false } = {}) {
    return div().flex_none().max_w(140).h(17).px(5).flex().items_center().rounded(4).bg(t.surface).border_1().border_color(t.border)
      .text_size(10).text_color(color ?? t.dim).when(mono, (el) => el.font_family(MONO)).child(div().truncate().child(text));
  }

  // Drawn inside a virtual list: no ids, handlers or tooltips (the list reports clicks).
  card(t, c, done, byAddress) {
    const agent = c.agent ? byAddress.get(c.agent) : null;
    const tags = repos(c);
    return div().h(CARD + GAP).pb(GAP).child(v_flex().h(CARD).p(8).gap(4).rounded(8).bg(t.raised).border_1().border_color(t.border)
      .overflow_hidden().cursor_pointer().hover((s) => s.border_color(t.input))
      .when(done, (el) => el.opacity(0.7))
      .child(h_flex().h(17).flex_none().gap(6).items_center()
        .child(div().flex_none().font_family(MONO).text_size(10.5).text_color(t.dim).child(c.id))
        .when(c.blocked, (el) => el.child(this.tag(t, "blocked", { color: t.blocked })))
        .when(c.role === "wontfix", (el) => el.child(this.tag(t, "won't fix")))
        .child(div().flex_1())
        .when(Boolean(agent), (el) => el.child(h_flex().flex_none().gap(4).items_center().child(dot(t, agent.status, 6, true))
          .child(div().max_w(90).truncate().text_size(10.5).text_color(t.muted).child(agent.program?.name ?? "Agent"))))
        .when(!agent && Boolean(c.assignee), (el) => el.child(div().max_w(90).truncate().font_family(MONO).text_size(10.5).text_color(t.dim).child(c.assignee))))
      .child(div().h(36).flex_none().overflow_hidden().text_size(12).text_color(done ? t.muted : t.foreground).child(c.title))
      .child(h_flex().h(17).flex_none().gap(4).items_center().overflow_hidden()
        .when(Boolean(c.epic) && !this.epic, (x) => x.child(this.tag(t, c.epic)))
        .children(tags.map((r) => this.tag(t, r, { mono: true })))));
  }

  column(t, id, label, status, cards, byAddress, { done = false, width } = {}) {
    const list = `fm-col-body-${id}`;
    return v_flex().id(`fm-col-${id}`).h_full().min_h(0).gap(6).p(8).rounded(10).bg(t.surface).border_1().border_color(t.border)
      .map((el) => (width ? el.w(width).flex_none() : el.flex_1().min_w(190)))
      .child(h_flex().h(22).px(2).gap(6).flex_none().items_center()
        .child(dot(t, status, 7))
        .child(div().text_size(12).font_semibold().text_color(t.foreground).child(label))
        .child(div().text_size(11.5).text_color(t.dim).child(String(cards.length))))
      .when(!cards.length, (el) => el.child(div().px(2).py(4).text_size(11.5).text_color(t.dim).child("—")))
      .when(cards.length > 0, (el) => el.child(div().flex_1().min_h(0).relative()
        .child(v_virtual_list(list, cards.length, CARD + GAP, (i) => cards[i].id,
          (range) => cards.slice(range.start, range.end).map((c) => this.card(t, c, done, byAddress))).size_full()
          .on_item_click((key) => { const c = cards.find((x) => x.id === key); if (c) openItem({ id: c.id, store: c.store }); }))
        .child(Scrollbar.vertical(list).absolute().inset_0())));
  }

  // "Epic: All ▾", or the chosen one with a clear button.
  epicPicker(t, project, epics) {
    const chosen = epics.find((e) => e.id === this.epic);
    return h_flex().min_w(0).gap(4).items_center()
      .child(h_flex().id("fm-epic-picker").h(24).px(8).gap(6).min_w(0).max_w(520).items_center().rounded(5).cursor_pointer()
        .border_1().border_color(chosen ? t.accent : t.input).bg(chosen ? t.selected : t.raised).text_size(11.5).text_color(chosen ? t.foreground : t.muted)
        .hover((s) => s.bg(t.hover))
        .on_click(() => openOverlay({ mod: "foreman", kind: "popup", width: 460, height: 440, props: { role: "epics", project: project?.key ?? null } }))
        .child(div().min_w(0).truncate().child(chosen ? `${chosen.kind} · ${chosen.title} · ${chosen.open} open` : `Epic: All · ${epics.length}`))
        .child(svg("mods/foreman/icons/chevron-down.svg").size(12).flex_none().text_color(t.dim)))
      .when(Boolean(chosen), (el) => el.child(smallButton(t, "fm-epic-clear", "All", () => setBoardEpic(project, null))));
  }

  render() {
    const t = theme(), project = activeProject(), store = storeOf(project);
    const all = boardOf(project).epics;
    this.epic = boardEpic(project);
    if (this.epic && !all.some((e) => e.id === this.epic)) this.epic = null; // closed or gone
    const b = boardOf(project, this.epic);
    const q = this.query, only = (cards) => (q ? cards.filter((c) => matchesQuery(c, q)) : cards);
    const byAddress = new Map(agents().map((a) => [a.address, a]));
    return v_flex().id("fm-board-root").size_full().px(16).py(12).gap(10).bg(t.canvas)
      .child(h_flex().flex_none().gap(10).items_center()
        .child(div().flex_none().text_size(13).font_semibold().text_color(t.foreground).child("Board"))
        .child(this.epicPicker(t, project, all))
        .child(this.searchBox(t))
        .child(div().flex_1())
        .when(Boolean(store?.error), (el) => el.child(div().max_w(320).truncate().text_size(11.5).text_color(t.blocked).child(store.error)))
        .when(!project, (el) => el.child(div().text_size(11.5).text_color(t.dim).child("Open a space to see its project's tracker")))
        .child(smallButton(t, "fm-board-new", "New issue", () => openIssue())))
      .child(h_flex().id("fm-board-cols").flex_1().min_h(0).gap(10).overflow_x_scrollbar()
        .children(COLUMNS.map((c) => this.column(t, c.role, c.label, c.status, only(b.columns[c.role]), byAddress)))
        .child(this.column(t, "done", "Done today", "done", only(b.done), byAddress, { done: true, width: 190 })));
  }
}
