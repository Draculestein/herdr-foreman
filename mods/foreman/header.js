// Header (44px): project, other projects with an agent asking, Agents|Board|Terminals, space
// picker, Changes, Terminal, Issue, New agent; and the mod's commands. Owns the Changes target
// (target.js): in Terminals view it resolves which checkout the focused terminal works in.
import { div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { spaces, focused, theme, exec, setShared, openOverlay, nextCommand } from "herdr";
import { PROJECT_COLOR } from "./projects.js";
import {
  checking, badge, dot, button, tilde, centerView, changesOn, showChanges, drawerOn, showDrawer, focusAgent, pinChanges, setView, openIssue, openNewAgent, openTerminal, openProject,
  nextAttention, activeProject, othersNeedingYou, projectState, GREEN, RED, MONO,
} from "./lib.js";
import { focusedTerminal, titleFragment, changesPick, changesTarget, checkouts, resolveTarget, diffBase } from "./target.js";

// Lines of the untracked files (text only: -I counts a binary file as 0); `git diff` leaves them out.
const UNTRACKED = "git --no-optional-locks ls-files -z --others --exclude-standard | xargs -0 -r grep -c -h -I '' --";

const RESOLVE_AGAIN = 30000; // an agent may move into a worktree after it starts
const CHECKOUTS_AGAIN = 60000;

export class Header {
  init(cx) {
    this.stat = { add: 0, del: 0 };
    this.resolvedAt = 0;
    if (checking()) return;
    cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand();
        this.command(c);
        cx.notify();
      }
    });
    cx.timer.every(10000, (cx) => {
      if (centerView() !== "terms") return;
      // An open review shouldn't move to another checkout while you read it: only look again
      // when there is no checkout yet.
      const settled = changesOn() && changesTarget()?.source !== "none";
      this.resolve(cx, !settled && Date.now() - this.resolvedAt > RESOLVE_AGAIN);
      this.numstat(cx);
    });
  }

  command(c) {
    if (c === "toggle") setView(centerView() === "terms" ? "agents" : "terms");
    else if (c === "next") {
      const a = nextAttention(focused()?.agent);
      if (a) focusAgent(a.address);
    } else if (c === "agents" || c === "board" || c === "terms") setView(c);
    else if (c === "changes") this.toggleChanges();
    else if (c === "drawer") this.toggleDrawer();
    else if (c === "terminal") openTerminal();
    else if (c === "issue") openIssue();
    else if (c === "agent") openNewAgent();
    else if (c === "project") openProject();
  }

  toggleChanges() { showChanges(!changesOn(), changesTarget()?.terminal); }

  // Outside the review the key opens both: it asks for the terminal under the review.
  toggleDrawer() {
    if (centerView() !== "terms") return;
    showDrawer(!changesOn() || !drawerOn(), changesTarget()?.terminal);
  }

  // Publishes shared("foreman.changes") for the focused terminal when what decides it changed.
  resolve(cx, force = false) {
    const term = focusedTerminal(), project = activeProject();
    if (!term.address && changesTarget()?.space === term.space) return; // a tab without terminals
    const root = project && !project.root.includes(":") ? project.root : null;
    const sig = JSON.stringify([term.address, term.cwd, term.on, titleFragment(term.title), changesPick(term.address), root]);
    if (!force && sig === this.targetSig) return;
    if (this.resolving) { this.again = true; return; }
    this.targetSig = sig;
    this.resolving = true;
    cx.spawn(async (cx) => {
      try {
        if (root && (this.checkoutRoot !== root || Date.now() - this.checkoutsAt > CHECKOUTS_AGAIN)) {
          this.checkouts = await checkouts(root);
          this.checkoutRoot = root;
          this.checkoutsAt = Date.now();
        }
        const r = await resolveTarget(term, root, root ? this.checkouts : null);
        const next = { terminal: term.address, space: term.space, tab: term.tab, cwd: r.cwd, on: term.on, source: r.source };
        if (JSON.stringify(next) !== JSON.stringify(changesTarget())) setShared("foreman.changes", next);
        await pinChanges(next);
      } catch (e) {
        console.log(`foreman: resolving the Changes folder failed: ${e.message ?? e}`);
      } finally {
        this.resolving = false;
        this.resolvedAt = Date.now();
        if (this.again) { this.again = false; this.resolve(cx, true); }
        this.numstat(cx);
      }
    });
  }

  numstat(cx) {
    const target = changesTarget();
    if (!target?.cwd || this.loading) return;
    this.statKey = `${target.on}\0${target.cwd}`;
    this.loading = true;
    cx.spawn(async (cx) => {
      try {
        const { cwd, on } = target;
        const base = await diffBase(cwd, on);
        const r = await exec("git", ["--no-optional-locks", "diff", base, "--numstat"], { cwd, on, timeout: 8000 });
        let add = 0, del = 0;
        if (r.code === 0) for (const line of r.stdout.split("\n")) {
          const [a, d] = line.split("\t");
          add += Number(a) || 0; del += Number(d) || 0;
        }
        const u = await exec("sh", ["-c", UNTRACKED], { cwd, on, timeout: 8000 });
        for (const n of u.stdout.split("\n")) add += Number(n) || 0;
        this.stat = { add, del };
      } catch {
        this.stat = { add: 0, del: 0 };
      } finally {
        this.loading = false;
        cx.notify();
      }
    });
  }

  segmented(t, view) {
    const pill = (id, label) => div().id(`fm-seg-${id}`).h(22).px(10).flex().items_center().rounded(5).text_size(12).cursor_pointer()
      .border_1().border_color(view === id ? t.border : t.canvas).bg(view === id ? t.surface : t.canvas)
      .text_color(view === id ? t.foreground : t.muted)
      .on_click(() => setView(id)).child(label);
    return h_flex().h(26).p(1).gap(1).items_center().rounded(6).bg(t.canvas).border_1().border_color(t.border)
      .child(pill("agents", "Agents")).child(pill("board", "Board")).child(pill("terms", "Terminals"));
  }

  spacePicker(t) {
    const all = spaces();
    const s = all.find((x) => x.active);
    if (!s) return div();
    return h_flex().id("fm-space-picker").h(26).px(8).gap(7).items_center().rounded(5).cursor_pointer().text_size(12)
      .border_1().border_color(t.input).bg(t.raised).hover((x) => x.bg(t.hover))
      .on_click(() => openOverlay({ mod: "foreman", kind: "popup", width: 300, height: Math.min(48 + all.length * 30, 420), props: { role: "spaces" } }))
      .child(dot(t, s.status, 7))
      .child(div().max_w(160).truncate().text_color(t.foreground).child(s.name))
      .when(Boolean(s.branch), (el) => el.child(div().max_w(140).truncate().font_family(MONO).text_size(11).text_color(t.dim).child(s.branch)))
      .child(div().text_color(t.dim).child(`· ${all.length} space${all.length === 1 ? "" : "s"}`))
      .child(svg("mods/foreman/icons/chevron-down.svg").size(12).text_color(t.dim));
  }

  changesToggle(t) {
    const on = changesOn();
    return h_flex().id("fm-changes-toggle").h(26).px(9).gap(6).items_center().rounded(5).cursor_pointer().text_size(12)
      .border_1().border_color(on ? t.accent : t.input).bg(on ? t.selected : t.raised).text_color(t.foreground)
      .hover((x) => x.bg(t.hover))
      .tooltip("Switch between the terminal and what its checkout changed since its branch left the default branch, untracked files included (Ctrl+Shift+I)")
      .on_click(() => this.toggleChanges())
      .child(svg("mods/foreman/icons/branch.svg").size(13).text_color(t.muted))
      .child("Changes")
      .child(div().font_family(MONO).text_size(11).text_color(GREEN).child(`+${this.stat.add}`))
      .child(div().font_family(MONO).text_size(11).text_color(RED).child(`−${this.stat.del}`));
  }

  // Other projects with an agent asking; clicking goes to the first one.
  othersChip(t, others) {
    const names = others.map((o) => o.project.name);
    const total = others.reduce((n, o) => n + o.count, 0);
    return h_flex().id("fm-others").h(24).px(8).gap(6).items_center().rounded(5).cursor_pointer().flex_none()
      .border_1().border_color(t.blocked + "88").bg(t.raised).text_size(11.5).text_color(t.blocked)
      .hover((x) => x.bg(t.hover))
      .tooltip(`An agent asks in ${names.join(", ")}`)
      .on_click(() => focusAgent(others[0].agent.address))
      .child(dot(t, "blocked", 6))
      .child(others.length === 1 ? `${names[0]}: ${total} need you` : `${total} need you elsewhere`);
  }

  render(cx) {
    const t = theme();
    const view = centerView();
    if (view === "terms" && !checking()) {
      this.resolve(cx);
      const target = changesTarget();
      if (target?.cwd && `${target.on}\0${target.cwd}` !== this.statKey) this.numstat(cx);
    }
    const project = activeProject();
    const others = othersNeedingYou();
    const error = projectState().error;
    return h_flex().size_full().px(14).gap(12).items_center().bg(t.chrome).border_b(1).border_color(t.border)
      .child(h_flex().id("fm-project").h(28).px(6).gap(8).items_center().flex_none().rounded(5).cursor_pointer()
        .hover((x) => x.bg(t.hover))
        .tooltip(!project ? "Open a space to pick a project"
          : `Tracker: ${tilde(project.tasks)}. Click to ${project.listed ? "edit the project" : "save it as a project"}`)
        .on_click(() => openProject())
        .child(badge(project?.color ?? PROJECT_COLOR, 10))
        .child(div().text_size(13).font_semibold().text_color(t.foreground).child(project?.name ?? "No project"))
        .when(Boolean(project), (el) => el.child(div().max_w(200).truncate().font_family(MONO).text_size(11).text_color(t.dim).child(tilde(project.root)))))
      .when(Boolean(error), (el) => el.child(div().max_w(220).truncate().text_size(11.5).text_color(RED).child(error)))
      .when(others.length > 0, (el) => el.child(this.othersChip(t, others)))
      .child(this.segmented(t, view))
      .when(view === "terms", (el) => el.child(this.spacePicker(t)))
      .child(div().flex_1())
      .when(view === "terms", (el) => el.child(this.changesToggle(t)))
      .child(button(t, "fm-terminal", { label: "Terminal", icon: "terminal", tooltip: "New shell tab in this space", onClick: () => openTerminal() }))
      .child(button(t, "fm-issue", { label: "Issue", icon: "plus", tooltip: "New issue (Ctrl+Shift+A)", onClick: () => openIssue() }))
      .child(button(t, "fm-new-agent", { label: "New agent", icon: "play", primary: true, tooltip: "Start an agent (Ctrl+Shift+D)", onClick: () => openNewAgent() }));
  }
}
