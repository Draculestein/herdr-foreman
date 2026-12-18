// Project dialog (from the header's project badge; props {key}, default the active project):
// saves the project to foreman.json, the project list projects.js reads, or removes it. A
// project Foreman worked out by itself (not listed) is saved as it is now, its tracker folder
// included, so saving never moves its issues to another store. The file is written only if it
// still holds what the dialog read (writeTextFile's `expected`), so a hand edit isn't lost.
import { div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { props, closeOverlay, theme, spaces, knownAgents, readTextFile, writeTextFile, pickFolder, home } from "herdr";
import { RED, MONO, badge, programTile, checking, projectState, activeProject, tilde } from "./lib.js";
import { CONFIG, PROJECT_COLOR } from "./projects.js";

const SWATCHES = [PROJECT_COLOR, "#6fa8dc", "#8fc4a8", "#e8a55a", "#e07a6f", "#d4c46a", "#7fc8c8", "#a3aebb"];
const HEX = /^#[0-9a-f]{6}$/i;
const expand = (p) => (p === "~" ? home() : p.startsWith("~/") ? home() + p.slice(1) : p);

export class ProjectDialog {
  init(cx) {
    const p = props() ?? {};
    this.p = p;
    this.project = (p.key ? projectState().list.find((x) => x.key === p.key) : activeProject()) ?? null;
    const x = this.project;
    const watch = (key, s) => {
      s.on("focus", (_e, cx) => { this.focus = key; cx.notify(); });
      s.on("blur", (_e, cx) => { if (this.focus === key) this.focus = null; cx.notify(); });
      s.on("change", (_e, cx) => cx.notify());
      return s;
    };
    this.name = watch("name", InputState.new({ placeholder: "Project name" }));
    this.root = watch("root", InputState.new({ placeholder: "~/code/project" }));
    this.tasks = watch("tasks", InputState.new({ placeholder: "Folder holding the tracker's .beads" }));
    this.color = watch("color", InputState.new({ placeholder: PROJECT_COLOR }));
    this.name.set_value(x?.name ?? "");
    this.root.set_value(tilde(x?.root ?? ""));
    this.tasks.set_value(tilde(x?.tasks ?? ""));
    this.color.set_value(x?.color ?? PROJECT_COLOR);
    this.picked = new Set(x?.agents ?? []);
    this.programs = [];
    if (checking()) return;
    cx.spawn(async (cx) => {
      try {
        const space = spaces().find((s) => s.active);
        this.programs = (await knownAgents({ on: space?.machine })).filter((a) => a.installed || this.picked.has(a.key));
      } catch (e) {
        this.agentNote = `couldn't check installed agents: ${e.message ?? e}`;
      }
      cx.notify();
    });
  }

  get remote() { return Boolean(this.project?.root.includes(":")); }

  // Reads foreman.json fresh, lets `change` edit its projects, writes it back if untouched since.
  write(cx, change) {
    if (this.busy) return;
    this.busy = true;
    this.error = null;
    cx.spawn(async (cx) => {
      try {
        const text = await readTextFile(CONFIG());
        let doc = {};
        if (text?.trim()) {
          try { doc = JSON.parse(text); } catch (e) { throw new Error(`foreman.json isn't valid JSON (${e.message}); fix it by hand first`); }
        }
        const projects = { ...(doc.projects ?? {}) };
        change(projects);
        await writeTextFile(CONFIG(), JSON.stringify({ ...doc, projects }, null, 2) + "\n", text ?? null);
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
    const name = this.name.value().trim(), root = this.root.value().trim(), tasks = this.tasks.value().trim();
    const color = this.color.value().trim() || PROJECT_COLOR;
    const fail = !name ? "Name the project."
      : !root.startsWith("/") && !root.startsWith("~") ? "The root is a folder path (absolute or ~/…)."
      : tasks && !tasks.startsWith("/") && !tasks.startsWith("~") ? "The tracker folder is a path (absolute or ~/…)."
      : !HEX.test(color) ? "The color is a hex color like #c9a0e8."
      : null;
    if (fail) { this.error = fail; cx.notify(); return; }
    const old = this.project?.listed ? this.project.name : null;
    const entry = { root: tilde(expand(root)), color, ...(tasks ? { tasks: tilde(expand(tasks)) } : {}),
      ...(this.picked.size ? { agents: [...this.picked] } : {}) };
    this.write(cx, (projects) => {
      if (name !== old && name in projects) throw new Error(`foreman.json already has a project named ${name}`);
      if (old) delete projects[old];
      projects[name] = entry;
    });
  }

  remove(cx) {
    if (!this.confirmRemove || Date.now() - this.confirmRemove > 4000) { this.confirmRemove = Date.now(); cx.notify(); return; }
    const name = this.project.name;
    this.write(cx, (projects) => { delete projects[name]; });
  }

  async choose(input, cx) {
    const folder = await pickFolder({ prompt: "Choose" });
    if (folder) { input.set_value(tilde(folder)); cx.notify(); }
  }

  render(cx) {
    const t = theme(), x = this.project;
    const label = (text, extra) => h_flex().pt(14).pb(6).gap(8).items_baseline()
      .child(div().text_size(11.5).text_color(t.muted).child(text))
      .when(Boolean(extra), (el) => el.child(div().text_size(11).text_color(t.dim).child(extra)));
    const field = (key) => (el) => el.rounded(7).border_1().border_color(this.focus === key ? t.accent : t.input).bg(t.background)
      .text_size(12.5).text_color(t.foreground);
    const btn = (id, text, { primary, danger, onClick, disabled, tooltip } = {}) => h_flex().id(id).h(32).px(14).flex_none().items_center().rounded(7)
      .border_1().border_color(primary ? t.solid : danger ? RED + "88" : t.input).bg(primary ? t.solid : t.raised)
      .text_color(primary ? t.solid_foreground : danger ? RED : t.foreground).text_size(12.5).font_medium()
      .when(!disabled, (el) => el.cursor_pointer().hover((s) => s.opacity(0.88)).on_click((_e, cx) => onClick(cx)))
      .when(Boolean(disabled), (el) => el.opacity(0.5))
      .when(Boolean(tooltip), (el) => el.tooltip(tooltip))
      .child(text);
    const pathRow = (key, input) => h_flex().gap(8).items_center()
      .child(Input.new(input).flex_1().h(34).px(10).font_family(MONO).map(field(key)))
      .child(btn(`fm-pj-pick-${key}`, "Choose…", { onClick: (cx) => cx.spawn(async (cx) => this.choose(input, cx)) }));
    const color = this.color.value().trim();
    const disabled = !x || this.remote || this.busy;
    return v_flex().id("fm-project-dialog").size_full().bg(t.popover).text_color(t.foreground)
      .child(h_flex().flex_none().px(18).pt(16).pb(4).gap(8).items_center()
        .child(badge(HEX.test(color) ? color : PROJECT_COLOR, 12))
        .child(div().flex_1().text_size(15).font_semibold().child(!x ? "Project" : x.listed ? "Project" : "Save as project"))
        .child(div().text_size(11).text_color(t.dim).child("Esc")))
      .child(v_flex().id("fm-pj-scroll").flex_1().min_h(0).px(18).pb(8).overflow_y_scrollbar()
        .when(!x, (el) => el.child(div().pt(12).text_size(12).text_color(t.muted).child("Open a space to pick a project.")))
        .when(this.remote, (el) => el.child(div().pt(12).text_size(12).text_color(t.muted)
          .child("A project on another machine can't be listed: foreman.json roots are folders on this machine.")))
        .when(Boolean(x) && !this.remote, (el) => el
          .when(!x.listed, (el) => el.child(div().pt(8).text_size(11.5).text_color(t.dim)
            .child("Foreman worked this project out from the space's folder. Saving lists it in foreman.json, tracker folder included, so its issues stay where they are.")))
          .child(label("Name"))
          .child(Input.new(this.name).h(34).px(10).map(field("name")))
          .child(label("Root", "spaces inside it belong to this project"))
          .child(pathRow("root", this.root))
          .child(label("Tracker folder", "holds the beads store (.beads); inside the root if a jailed agent needs it"))
          .child(pathRow("tasks", this.tasks))
          .child(label("Color"))
          .child(h_flex().gap(6).items_center()
            .children(SWATCHES.map((c) => div().id(`fm-pj-sw-${c}`).size(22).flex_none().rounded(5).cursor_pointer().bg(c)
              .border_2().border_color(color.toLowerCase() === c ? t.foreground : t.popover)
              .on_click((_e, cx) => { this.color.set_value(c); cx.notify(); })))
            .child(Input.new(this.color).w(110).h(30).px(8).font_family(MONO).map(field("color"))))
          .child(label("Agents", this.agentNote ?? (this.picked.size ? "Foreman starts only these here" : "none picked: any installed agent")))
          .child(h_flex().gap(6).flex_wrap().children(this.programs.map((a) => {
            const on = this.picked.has(a.key);
            return h_flex().id(`fm-pj-ag-${a.key}`).h(30).px(10).gap(7).items_center().rounded(6).cursor_pointer().text_size(12)
              .border_1().border_color(on ? t.accent : t.input).bg(on ? t.selected : t.raised)
              .text_color(on ? t.foreground : t.muted).hover((s) => s.bg(t.hover))
              .on_click((_e, cx) => { on ? this.picked.delete(a.key) : this.picked.add(a.key); cx.notify(); })
              .child(programTile(t, a, 16)).child(a.name ?? a.key);
          })))))
      .when(Boolean(this.error), (el) => el.child(div().flex_none().px(18).pb(4).text_size(11.5).text_color(RED).child(this.error)))
      .child(h_flex().flex_none().px(18).py(12).gap(8).items_center().border_t(1).border_color(t.border)
        .when(Boolean(x?.listed), (el) => el.child(btn("fm-pj-remove", this.confirmRemove && Date.now() - this.confirmRemove < 4000 ? "Click again to remove" : "Remove", {
          danger: true, disabled: this.busy, onClick: (cx) => this.remove(cx),
          tooltip: `Takes it out of foreman.json. Its tracker at ${tilde(x?.tasks)} stays; this folder's board then uses a store of its own.`,
        })))
        .child(div().flex_1())
        .child(btn("fm-pj-cancel", "Cancel", { onClick: () => closeOverlay(this.p.overlay) }))
        .child(btn("fm-pj-save", "Save", { primary: true, disabled, onClick: (cx) => this.save(cx) })));
  }
}
