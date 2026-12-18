// Dialogs (600 wide), by props().mode: "issue" (a new issue in a triage role, optionally handed
// to a new agent as it's saved), "agent" (start an
// agent where you say), "item" (one issue or epic: edit, role, notes, send, close). Opened with
// openIssue() / openNewAgent() / openItem({id, store}); the project is fixed when it opens: the
// one whose store is `store`, else the active space's.
import { div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, TextareaState, Textarea } from "gpui-base";
import { props, closeOverlay, theme, spaces, agents, shared } from "herdr";
import { MONO, RED, dot, programTile, clock, checking, activeProject, projectState, tilde, openItem, openHandoff, storeOf, repoList } from "./lib.js";
import { createIssue, updateItem, closeItem, addNote, loadItem } from "./store.js";
import { agentsFor, newAgent, handOffNew } from "./actions.js";
import { COLUMNS, ROLE_LABEL, SETTABLE, roleOf, isEpic, isMap, isClosed, handoffKey, handoffMessage } from "./model.js";

const NOTES = 6;
const ROLE_STATUS = Object.fromEntries(COLUMNS.map((c) => [c.role, c.status]));
const ROLE_HINT = {
  "needs-triage": "/triage picks it up.",
  "needs-info": "Waiting on more information.",
  "ready-for-agent": "Fully specified: hand it to an agent from the board.",
  "ready-for-human": "Needs you: judgment, access, manual testing or a merge.",
};

export class ItemDialog {
  init(cx) {
    const p = props() ?? {};
    this.p = p;
    this.mode = p.mode ?? (p.id ? "item" : "issue");
    this.id = p.id ?? null;
    this.project = p.store ? projectState().list.find((x) => x.tasks === p.store) ?? null : activeProject();
    this.store = p.store ?? this.project?.tasks ?? null;
    this.repos = [];
    const watch = (key, s) => {
      s.on("focus", (_e, cx) => { this.focus = key; cx.notify(); });
      s.on("blur", (_e, cx) => { if (this.focus === key) this.focus = null; cx.notify(); });
      return s;
    };
    if (this.mode === "agent") {
      this.name = watch("name", InputState.new({ placeholder: "optional, e.g. api tests" }));
      this.prompt = watch("prompt", TextareaState.new({ placeholder: "optional: what to start on", rows: 5 }));
      this.name.on("submit", (_e, cx) => this.start(cx));
      this.agents = [];
      this.pick = 0;
      this.folder = null; // null: the project root
      this.background = false;
      this.name.focus();
      cx.timer.after(600, () => this.name.focus());
    } else {
      this.title = watch("title", InputState.new({ placeholder: "What needs doing" }));
      this.body = watch("body", TextareaState.new({ placeholder: "Details, links, acceptance…", rows: 6 }));
      this.title.on("submit", (_e, cx) => this.save(cx));
      if (this.mode === "issue") {
        this.picked = new Set();
        this.agents = [];
        this.dispatch = null; // index into this.agents: start it on the new issue
        this.background = false;
        this.role = "needs-triage";
        this.title.focus();
        cx.timer.after(600, () => this.title.focus());
      } else {
        this.note = watch("note", InputState.new({ placeholder: "Add a note… (Enter)" }));
        this.note.on("submit", (_e, cx) => this.addNote(cx));
        this.reason = watch("reason", InputState.new({ placeholder: "closed by you" }));
        this.reason.on("submit", (_e, cx) => this.close(cx, this.confirmClose));
        this.role = null; // a role picked here, applied on Save
        this.log = [];
        this.loading = Boolean(this.id && this.store);
      }
    }
    if (checking()) return;
    if (this.mode === "agent") cx.spawn(async (cx) => { await this.loadAgents(cx); await this.loadRepos(cx); });
    else if (this.mode === "issue") cx.spawn(async (cx) => { await this.loadRepos(cx); await this.loadAgents(cx); });
    else if (this.loading) cx.spawn(async (cx) => this.load(cx));
  }

  async loadRepos(cx) {
    try { this.repos = await repoList(this.project?.root); }
    catch (e) { this.repoNote = `couldn't list repos: ${e.message ?? e}`; }
    cx.notify();
  }

  async loadAgents(cx) {
    if (!this.project) return;
    this.agentNote = "checking installed agents…";
    try {
      this.agents = await agentsFor(this.project);
      const only = this.project.agents;
      this.agentNote = this.agents.length ? (only ? `only ${only.join(", ")} for ${this.project.name}` : null)
        : only ? `${only.join(", ")} not installed; ${this.project.name} allows no other agent` : "no installed agents found";
    } catch (e) {
      this.agentNote = `couldn't check installed agents: ${e.message ?? e}`;
    }
    cx.notify();
  }

  async load(cx) {
    try {
      const x = await loadItem(this.store, this.id);
      this.title.set_value(x.title);
      this.body.set_value(x.body);
      this.log = x.log;
      this.item = x;
    } catch (e) {
      this.error = String(e.message ?? e);
    } finally {
      this.loading = false;
      cx.notify();
    }
  }

  fail(cx, text) {
    this.error = text;
    cx.notify();
  }

  // Runs a store write, then closes the dialog; a failure stays in the dialog.
  write(cx, fn) {
    if (this.busy) return;
    this.busy = true;
    this.error = null;
    cx.spawn(async (cx) => {
      try {
        await fn();
        closeOverlay(this.p.overlay);
      } catch (e) {
        this.error = String(e.message ?? e);
        this.busy = false;
        cx.notify();
      }
    });
    cx.notify();
  }

  save(cx) {
    if (this.loading) return;
    const title = this.title.value().trim();
    if (!title) return this.fail(cx, "Give it a title.");
    if (!this.store) return this.fail(cx, "Open a space first: issues belong to the active space's project.");
    const body = this.body.value();
    if (this.mode === "issue") {
      const agent = this.dispatch == null ? null : this.agents[this.dispatch];
      const project = this.project, background = this.background;
      if (agent && !Object.values(projectState().bySpace).includes(project?.key)) {
        return this.fail(cx, `Open a space in ${project?.name ?? "this project"} first: the agent starts there.`);
      }
      this.write(cx, async () => {
        const id = await createIssue(this.store, { title, body: body.trim(), repos: [...this.picked], role: this.role });
        if (agent) handOffNew(project, { store: this.store, id }, agent, handoffMessage({ id, title }), background);
      });
    } else {
      const was = this.item;
      const role = this.role && this.role !== roleOf(was) ? this.role : null;
      this.write(cx, () => updateItem(this.store, this.id, {
        title: title !== was?.title ? title : null, body: body !== was?.body ? body : null, role, claimed: roleOf(was) === "claimed",
      }));
    }
  }

  start(cx) {
    if (!this.project) return this.fail(cx, "Open a space first: agents start in the active space's project.");
    const agent = this.agents[this.pick];
    if (!agent) return this.fail(cx, "Pick an agent.");
    const local = !this.project.root.includes(":");
    try {
      newAgent(this.project, {
        agent, background: this.background,
        folder: local ? (this.folder ? `${this.project.root}/${this.folder}` : this.project.root) : null,
        name: this.name.value().trim() || null,
        prompt: this.prompt.value().trim().replace(/\s*\n\s*/g, " ") || null, // one line: a newline would send early
      });
      closeOverlay(this.p.overlay);
    } catch (e) {
      this.fail(cx, String(e.message ?? e));
    }
  }

  addNote(cx) {
    const text = this.note.value().trim();
    if (!text || !this.id || this.busy) return;
    this.busy = true;
    cx.spawn(async (cx) => {
      try {
        await addNote(this.store, this.id, text);
        this.note.set_value("");
        this.log = (await loadItem(this.store, this.id)).log;
      } catch (e) {
        this.error = String(e.message ?? e);
      } finally {
        this.busy = false;
        cx.notify();
      }
    });
  }

  // First click asks for a reason, the second closes: resolved, or won't fix.
  close(cx, how) {
    if (this.confirmClose !== how) { this.confirmClose = how; this.reason.focus(); cx.notify(); return; }
    const reason = this.reason.value().trim() || (how === "wontfix" ? "won't fix" : "closed by you");
    this.write(cx, () => closeItem(this.store, this.id, reason, { wontfix: how === "wontfix" }));
  }

  // Another item (or the hand-off popup) replaces this dialog.
  open(id) {
    closeOverlay(this.p.overlay);
    openItem({ id, store: this.store });
  }

  render(cx) {
    const t = theme();
    const ui = {
      label: (text, extra) => h_flex().pt(14).pb(6).gap(8).items_baseline()
        .child(div().text_size(11.5).text_color(t.muted).child(text))
        .when(Boolean(extra), (el) => el.child(div().text_size(11).text_color(t.dim).child(extra))),
      field: (key) => (el) => el.rounded(7).border_1().border_color(this.focus === key ? t.accent : t.input).bg(t.background)
        .text_size(12.5).text_color(t.foreground),
      btn: (bid, text, { primary, danger, onClick, disabled, tooltip }) => h_flex().id(bid).h(32).px(14).flex_none().items_center().rounded(7)
        .border_1().border_color(primary ? t.solid : danger ? RED + "88" : t.input).bg(primary ? t.solid : t.raised)
        .text_color(primary ? t.solid_foreground : danger ? RED : t.foreground).text_size(12.5).font_medium()
        .when(!disabled, (el) => el.cursor_pointer().hover((s) => s.opacity(0.88)).on_click((_e, cx) => onClick(cx)))
        .when(Boolean(disabled), (el) => el.opacity(0.5))
        .when(Boolean(tooltip), (el) => el.tooltip(tooltip))
        .child(text),
      // A toggle chip: selected = accent border on the selected background.
      toggle: (bid, on, text, onClick, lead) => h_flex().id(bid).h(30).px(10).gap(7).items_center().rounded(6).cursor_pointer()
        .border_1().border_color(on ? t.accent : t.input).bg(on ? t.selected : t.raised).text_size(12)
        .text_color(on ? t.foreground : t.muted).hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => { onClick(); cx.notify(); })
        .when(Boolean(lead), (el) => el.child(lead))
        .child(text),
      check: (on) => div().size(12).flex_none().rounded(3).border_1().border_color(on ? t.accent : t.input).bg(on ? t.foreground : t.background),
      roles: (current, onPick) => h_flex().gap(6).flex_wrap().children(SETTABLE.map((r) =>
        ui.toggle(`fm-dlg-role-${r}`, current === r, ROLE_LABEL[r], () => onPick(r), dot(t, ROLE_STATUS[r], 6)))),
    };
    const body = this.mode === "agent" ? this.renderAgent(t, ui) : this.mode === "issue" ? this.renderIssue(t, ui) : this.renderItem(t, ui);
    return v_flex().id("fm-item-dialog").size_full().bg(t.popover).text_color(t.foreground)
      .child(h_flex().flex_none().px(18).pt(16).pb(4).items_center()
        .child(div().flex_1().text_size(15).font_semibold().child(body.heading))
        .when(Boolean(this.project), (el) => el.child(div().pr(10).text_size(11.5).text_color(t.dim).child(this.project.name)))
        .child(div().text_size(11).text_color(t.dim).child(this.loading ? "loading…" : "Esc")))
      .child(v_flex().id("fm-dlg-scroll").flex_1().min_h(0).px(18).pb(8).overflow_y_scrollbar().children(body.content))
      .when(Boolean(this.error), (el) => el.child(div().flex_none().px(18).pb(4).text_size(11.5).text_color(RED).child(this.error)))
      .child(h_flex().flex_none().px(18).py(12).gap(8).items_center().border_t(1).border_color(t.border)
        .children(body.left ?? [])
        .child(div().flex_1())
        .child(ui.btn("fm-dlg-cancel", "Cancel", { onClick: () => closeOverlay(this.p.overlay) }))
        .child(body.primary));
  }

  repoChips(ui) {
    return h_flex().gap(6).flex_wrap().children(this.repos.map((r) => {
      const on = this.picked.has(r);
      return ui.toggle(`fm-dlg-repo-${r}`, on, r, () => (on ? this.picked.delete(r) : this.picked.add(r)), ui.check(on));
    }));
  }

  repoNoteText() {
    if (!this.project) return "open a space first";
    if (this.project.root.includes(":")) return "not listed for a remote project";
    return this.repoNote ?? (this.repos.length ? null : "no git repos under the project root");
  }

  renderIssue(t, ui) {
    return {
      heading: "New issue",
      content: [
        ui.label("Title"),
        Input.new(this.title).h(34).px(10).map(ui.field("title")),
        ui.label("Details", "the agent gets these too"),
        Textarea.new(this.body).px(10).py(8).map(ui.field("body")),
        ui.label("Repos", this.repoNoteText() ?? "the repos it touches"),
        this.repoChips(ui),
        ui.label("Role"),
        ui.roles(this.role, (r) => { this.role = r; }),
        div().pt(8).text_size(11.5).text_color(t.dim).child(ROLE_HINT[this.role]),
        ui.label("Dispatch", this.agentNote ?? "start an agent on it as it's saved"),
        h_flex().gap(6).flex_wrap()
          .child(ui.toggle("fm-dlg-disp-none", this.dispatch == null, "Don't dispatch", () => { this.dispatch = null; }))
          .children(this.agents.map((a, i) => ui.toggle(`fm-dlg-disp-${i}`, this.dispatch === i, a.name ?? a.key ?? "Agent",
            () => { this.dispatch = i; }, programTile(t, a, 16))))
          .when(this.dispatch != null, (el) => el.child(ui.toggle("fm-dlg-disp-bg", this.background, "in background",
            () => { this.background = !this.background; }, ui.check(this.background)))),
        ...(this.dispatch == null ? [] : [div().pt(8).text_size(11.5).text_color(t.dim)
          .child(`Saves it as ${ROLE_LABEL[this.role] ?? this.role}, then opens a ${this.background ? "background " : ""}tab named after the issue at the project root running ${this.agents[this.dispatch]?.name ?? "the agent"}, told to work on it.`)]),
      ],
      primary: ui.btn("fm-dlg-save", this.busy ? "Saving…" : this.dispatch == null ? "Save" : "Save & dispatch",
        { primary: true, disabled: this.busy, onClick: (cx) => this.save(cx) }),
    };
  }

  renderAgent(t, ui) {
    const space = spaces().find((s) => s.active);
    const agent = this.agents[this.pick];
    const local = this.project && !this.project.root.includes(":");
    const where = !local ? "the space's folder" : tilde(this.folder ? `${this.project.root}/${this.folder}` : this.project.root);
    const what = !this.project ? "Open a space first: agents start in the active space's project."
      : !space ? "Open a space first."
      : !agent ? "Pick an agent."
      : `Opens a ${this.background ? "background " : ""}tab${this.name.value().trim() ? ` "${this.name.value().trim()}"` : ""} in ${where} running ${agent.name ?? agent.key}`
        + `${local ? `, with the tracker at ${tilde(this.project.tasks)}` : ""}.`;
    const folder = (id, on, text, onPick) => ui.toggle(`fm-dlg-dir-${id}`, on, text, onPick);
    return {
      heading: "New agent",
      content: [
        ui.label("Agent", this.agentNote),
        h_flex().gap(6).flex_wrap().children(this.agents.map((a, i) => {
          const on = this.pick === i;
          return h_flex().id(`fm-dlg-ag-${i}`).h(30).px(10).gap(7).items_center().rounded(6).cursor_pointer().text_size(12)
            .border_1().border_color(on ? t.solid : t.input).bg(on ? t.solid : t.raised)
            .text_color(on ? t.solid_foreground : t.foreground).hover((s) => s.opacity(0.88))
            .on_click((_e, cx) => { this.pick = i; cx.notify(); })
            .child(programTile(t, a, 16)).child(a.name ?? a.key ?? "Agent");
        })),
        ...(local ? [
          ui.label("Folder", this.repoNoteText()),
          h_flex().gap(6).flex_wrap()
            .child(folder("root", !this.folder, "project root", () => { this.folder = null; }))
            .children(this.repos.map((r) => folder(r, this.folder === r, r, () => { this.folder = r; }))),
        ] : []),
        ui.label("Tab name"),
        Input.new(this.name).h(34).px(10).map(ui.field("name")),
        ui.label("First message"),
        Textarea.new(this.prompt).px(10).py(8).map(ui.field("prompt")),
        h_flex().pt(10)
          .child(ui.toggle("fm-dlg-bg", this.background, "Start in background", () => { this.background = !this.background; }, ui.check(this.background))),
        div().pt(10).text_size(11.5).text_color(t.dim).child(what),
        // A jail (bubblewrap) mounts only the folder it starts in.
        ...(local && this.folder && !this.project.tasks.startsWith(`${this.project.root}/${this.folder}/`) ? [
          div().pt(6).text_size(11.5).text_color(t.blocked).child(`A jailed agent sees only ${this.folder}: the tracker at ${tilde(this.project.tasks)} is outside it.`),
        ] : []),
      ],
      primary: ui.btn("fm-dlg-start", "Start", { primary: true, disabled: !agent || !this.project, onClick: (cx) => this.start(cx) }),
    };
  }

  renderItem(t, ui) {
    const items = storeOf(this.project)?.doc?.items ?? [];
    const byId = new Map(items.map((x) => [x.id, x]));
    const x = byId.get(this.id) ?? this.item ?? null;
    const role = x ? roleOf(x) : null;
    const epic = x ? isEpic(x) : false;
    const kind = !x ? null : epic ? (isMap(x) ? "map" : "spec") : "issue";
    const closed = x ? isClosed(x) : false;

    const tag = (text) => div().flex_none().h(20).px(7).rounded(5).border_1().border_color(t.border).bg(t.raised)
      .font_family(MONO).text_size(11).text_color(t.muted).flex().items_center().child(text);
    // One clickable line for a linked item: role dot · mono id · title.
    const link = (bid, id) => {
      const o = byId.get(id);
      const r = o ? roleOf(o) : null;
      return h_flex().id(bid).h(26).px(6).gap(8).items_center().rounded(6).cursor_pointer().text_size(12)
        .hover((st) => st.bg(t.hover)).on_click(() => this.open(id))
        .child(r ? dot(t, ROLE_STATUS[r] ?? (r === "done" ? "done" : "idle"), 6) : div().size(6).flex_none())
        .child(div().flex_none().font_family(MONO).text_size(11.5).text_color(t.muted).child(id))
        .child(div().flex_1().min_w(0).truncate().text_color(o ? t.foreground : t.dim).child(o?.title ?? "closed or not in the store"))
        .when(Boolean(r), (el) => el.child(div().flex_none().text_size(11).text_color(t.dim).child(ROLE_LABEL[r] ?? r)));
    };
    const sentTo = x ? shared("foreman.handoffs")?.[handoffKey(this.store, x.id)]?.address : null;
    const handed = sentTo ? agents().find((a) => a.address === sentTo) : null;

    const content = [
      h_flex().pt(8).gap(6).items_center().flex_wrap()
        .when(Boolean(role) && !epic, (el) => el.child(h_flex().flex_none().h(22).px(8).gap(6).items_center().rounded(5).border_1().border_color(t.border)
          .bg(t.raised).text_size(11.5).text_color(t.muted).child(dot(t, ROLE_STATUS[role] ?? "idle", 6)).child(ROLE_LABEL[role] ?? role)))
        .when(Boolean(x?.assignee), (el) => el.child(div().text_size(11.5).text_color(t.dim).child(`claimed by ${x.assignee}`)))
        .when(Boolean(handed), (el) => el.child(div().text_size(11.5).text_color(t.dim).child(`sent to ${handed.program?.name ?? "Agent"} · ${handed.tab_name}`)))
        .when(Boolean(closed && x?.close_reason), (el) => el.child(div().text_size(11.5).text_color(t.dim).child(x.close_reason)))
        .children((x?.labels ?? []).map(tag)),
      ui.label("Title"),
      Input.new(this.title).h(34).px(10).map(ui.field("title")),
      ui.label("Description"),
      Textarea.new(this.body).px(10).py(8).map(ui.field("body")),
    ];

    if (x && !epic && !closed) {
      content.push(ui.label("Role", role === "claimed" ? "picking one drops the claim" : "applied on Save"),
        ui.roles(this.role ?? role, (r) => { this.role = r; }));
    }
    if (x?.parent) content.push(ui.label("Parent"), link("fm-dlg-parent", x.parent));
    if (x?.blockers?.length) content.push(ui.label("Blocked by", `${x.blockers.length}`), ...x.blockers.map((b) => link(`fm-dlg-blk-${b}`, b)));
    if (epic) {
      const kids = items.filter((i) => i.parent === this.id);
      if (kids.length) content.push(ui.label("Tickets", `${kids.filter((k) => !isClosed(k)).length} open`), ...kids.map((k) => link(`fm-dlg-tk-${k.id}`, k.id)));
    }
    if (x && !epic && !closed) {
      content.push(h_flex().pt(12).child(ui.btn("fm-dlg-send", "Send to agent…", { onClick: () => { closeOverlay(this.p.overlay); openHandoff({ id: this.id, store: this.store }); } })));
    }

    if (this.id) {
      const notes = [...this.log].reverse().slice(0, NOTES);
      content.push(ui.label("Notes", this.log.length ? `${this.log.length}` : null),
        Input.new(this.note).h(32).px(10).map(ui.field("note")),
        ...notes.map((n) => h_flex().pt(6).gap(8).items_start().text_size(11.5)
          .child(div().w(34).flex_none().text_size(11).text_color(t.dim).child(n.at ? clock(Date.parse(n.at)) : ""))
          .child(div().w(52).flex_none().truncate().font_family(MONO).text_size(11).text_color(n.by === "agent" ? t.working : t.dim).child(n.by))
          .child(div().flex_1().min_w(0).text_color(t.muted).child(n.text))));
    }

    const off = this.busy || this.loading;
    const left = !this.id || closed ? [] : [
      ...(this.confirmClose ? [Input.new(this.reason).w(160).h(32).px(10).map(ui.field("reason"))] : []),
      ui.btn("fm-dlg-close", this.confirmClose === "done" ? "Really close?" : "Close", { danger: true, disabled: off, onClick: (cx) => this.close(cx, "done") }),
      ...(epic ? [] : [ui.btn("fm-dlg-wontfix", this.confirmClose === "wontfix" ? "Really won't fix?" : "Won't fix", { danger: true, disabled: off, onClick: (cx) => this.close(cx, "wontfix") })]),
    ];
    return {
      heading: `${this.id ?? "?"}${kind ? ` · ${kind}` : ""}`,
      content,
      left,
      primary: ui.btn("fm-dlg-save", this.busy ? "Saving…" : "Save", { primary: true, disabled: off || !this.item, onClick: (cx) => this.save(cx) }),
    };
  }
}
