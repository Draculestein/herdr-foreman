// Shared helpers for every Foreman role: layout lookups, status visuals, the board, projects.
import { div, svg, image } from 'gpui-kit';
import { h_flex } from 'gpui-base';
import * as herdr from 'herdr';
import {
  layout,
  shared,
  setShared,
  run,
  home,
  agents,
  panes,
  spaces,
  openOverlay,
  exec,
} from 'herdr';
import { buildBoard } from './model.js';
import { storeState } from './store.js';

export const MONO = 'JetBrains Mono';
export const RED = '#e07a6f';
export const GREEN = '#8fc4a8';

// `checking()` isn't in every herdr version: absent means a real window.
export const checking = () =>
  typeof herdr.checking === 'function' ? Boolean(herdr.checking()) : false;

// `setWindowTitle` isn't in every herdr version either: absent means the title stays Herdr's.
export function windowTitle(text) {
  if (typeof herdr.setWindowTitle === 'function') herdr.setWindowTitle(text);
}

export function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

// ---- Views: the center stack shows Agents, Board or Terminals ----

const VIEW_CHILD = { agents: 'fm-roster', board: 'fm-board', terms: 'fm-terms' };
export const VIEWS = Object.keys(VIEW_CHILD);
export function centerView() {
  const active = find(layout(), 'fm-center')?.active;
  return VIEWS.find((v) => VIEW_CHILD[v] === active) ?? 'agents';
}
// Terminals view shows the panes or, in their place, Changes: the full-width review with an
// optional drawer below it holding the reviewed terminal.
export const changesOn = () => find(layout(), 'fm-work')?.active === 'fm-review';
export const drawerOn = () => {
  const n = find(layout(), 'fm-drawer');
  return Boolean(n) && !n.hidden;
};
// An agent that wants you: its terminal, not its diff.
export function focusAgent(address) {
  if (changesOn()) run('layout.select', { stack: 'fm-work', child: 'main' });
  run('agent.focus', { terminal: address });
}
// Each switch also moves the keyboard to what it shows, with one command: annotator.focus
// arrives late and would take the keyboard back from a pane.focus sent after it.
export function showChanges(on, terminal) {
  run('layout.select', { stack: 'fm-work', child: on ? 'fm-review' : 'main' });
  if (on) run('annotator.focus');
  else if (terminal) run('pane.focus', { terminal });
}
// Opens the review too when it isn't shown.
export async function showDrawer(on, terminal) {
  if (on && !changesOn()) run('layout.select', { stack: 'fm-work', child: 'fm-review' });
  if (on && !find(layout(), 'fm-drawer')) await pinDrawer(terminal);
  run(on ? 'layout.show' : 'layout.hide', { id: 'fm-drawer' });
  if (!on) run('annotator.focus');
  else if (terminal) run('pane.focus', { terminal });
}

// Changes is herdr-annotator's full view. On its own it follows the focused terminal's folder,
// which for an agent at the project root isn't a checkout, so Foreman points it at the checkout
// target.js resolved, and the drawer at its terminal. The review reads shared("foreman.review")
// (its `follow` prop, nix/annotator.nix), never new props: those restart it and drop unsaved
// comments. The drawer has no such state and is set in the layout.
// Through the app CLI: the same layout.set sent with run() from here is dropped without a word.
export async function pinChanges(target) {
  const review = target?.cwd
    ? {
        scope: { repo: target.cwd, machine: target.on ?? null },
        space: target.space ?? null,
        tab: target.tab ?? null,
      }
    : null;
  if (JSON.stringify(review) !== JSON.stringify(shared('foreman.review') ?? null))
    setShared('foreman.review', review);
  await pinDrawer(target?.terminal);
}

// Herdr deletes a visible terminal block from the layout when its terminal ends, so a missing
// drawer is put back, closed, as in layouts/foreman.json.
const DRAWER = {
  id: 'fm-drawer',
  type: 'block',
  size: { weight: 1 },
  min: 120,
  hidden: true,
  radius: 10,
  background: 'background',
  border: { width: 1, color: 'border' },
};
async function pinDrawer(terminal) {
  const tree = JSON.parse(JSON.stringify(layout()));
  let drawer = find(tree, 'fm-drawer');
  if (!drawer) {
    const body = find(tree, 'fm-review-body');
    if (!body) return;
    drawer = { ...DRAWER };
    body.children.push(drawer);
  }
  const content = terminal ? { terminal } : { mod: 'foreman', props: { role: 'no-terminal' } };
  if (JSON.stringify(drawer.content) === JSON.stringify(content)) return;
  drawer.content = content;
  const r = await exec('herdr-app', ['do', 'layout.set', JSON.stringify({ layout: tree })], {
    timeout: 10000,
  });
  if (r.code !== 0 || r.stdout.includes('"error"'))
    throw new Error(`layout.set: ${(r.stderr || r.stdout).trim()}`);
}

export function setView(view) {
  run('layout.select', { stack: 'fm-center', child: VIEW_CHILD[view] ?? VIEW_CHILD.agents });
  if (changesOn()) showChanges(false);
}

export function openAgent(a) {
  setView('terms');
  run('pane.focus', { pane: a.pane });
}

// ---- Visuals ----

export const LABEL = { blocked: 'Needs you', working: 'Working', done: 'Finished', idle: 'Idle' };
export const RANK = { blocked: 0, working: 1, done: 2, idle: 3 };

export function duration(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h}h` : `${Math.floor(h / 24)}d`;
}

export function clock(ms) {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export function tilde(path) {
  if (!path) return '';
  const h = home();
  return path === h ? '~' : path.startsWith(h + '/') ? '~' + path.slice(h.length) : path;
}

// A folder as seen from the project root: "." for the root, "api/src" inside it.
export function relFolder(path, root) {
  if (!path) return '';
  if (root && path === root) return '.';
  if (root && path.startsWith(root + '/')) return path.slice(root.length + 1);
  return tilde(path);
}

// Status dot: working pulses, blocked/done fill, idle is a ring.
// `still`: no pulse (inside virtual lists, where an animation would repaint the whole list).
export function dot(t, status, size = 7, still = false) {
  const base = div().size(size).flex_none().rounded(size);
  if (status === 'idle' || !status) return base.border(1.5).border_color(t.idle ?? t.dim);
  const el = base.bg(t[status] ?? t.dim);
  return status === 'working' && !still
    ? el.loop('opacity', { from: 0.35, to: 1, period: 1100 })
    : el;
}

export function programTile(t, p, size = 16) {
  const glyph = size - 5;
  const pic = !p?.icon
    ? null
    : p.tint
      ? svg(p.icon)
          .size(glyph)
          .text_color(p.color ?? t.foreground)
      : image(p.icon).w(glyph).h(glyph);
  return div()
    .size(size)
    .flex_none()
    .rounded(4)
    .bg(p?.tile ?? t.raised)
    .flex()
    .items_center()
    .justify_center()
    .when(Boolean(pic), (el) => el.child(pic))
    .when(!pic, (el) =>
      el
        .text_size(10.5)
        .text_color(t.muted)
        .child((p?.name ?? '?').slice(0, 1)),
    );
}

export function button(t, id, { label, icon, primary, pressed, onClick, tooltip }) {
  return h_flex()
    .id(id)
    .h(26)
    .px(label ? 9 : 6)
    .gap(6)
    .flex_none()
    .items_center()
    .rounded(5)
    .text_size(12)
    .cursor_pointer()
    .border_1()
    .border_color(primary ? t.solid : pressed ? t.accent : t.input)
    .bg(primary ? t.solid : t.raised)
    .text_color(primary ? t.solid_foreground : t.foreground)
    .hover((s) => s.opacity(0.88))
    .when(Boolean(tooltip), (el) => el.tooltip(tooltip))
    .on_click((_e, cx) => {
      cx.stop_propagation();
      onClick(cx);
    })
    .when(Boolean(icon), (el) => el.child(svg(`mods/foreman/icons/${icon}.svg`).size(13)))
    .when(Boolean(label), (el) => el.child(label));
}

// A small row button that doesn't trigger the row's own click.
export function smallButton(
  t,
  id,
  label,
  onClick,
  { disabled = false, tooltip, danger = false } = {},
) {
  return div()
    .id(id)
    .h(22)
    .px(7)
    .flex()
    .flex_none()
    .items_center()
    .rounded(4)
    .text_size(11)
    .bg(t.surface)
    .border_1()
    .border_color(danger ? RED + '88' : t.input)
    .text_color(disabled ? t.dim : danger ? RED : t.foreground)
    .when(Boolean(tooltip), (el) => el.tooltip(tooltip))
    .when(!disabled, (el) => el.cursor_pointer().hover((s) => s.bg(t.hover)))
    .on_click((_e, cx) => {
      cx.stop_propagation();
      if (!disabled) onClick(cx);
    })
    .child(label);
}

export const badge = (color, size = 10) => div().size(size).flex_none().rounded(3).bg(color);

// ---- Board (model.js over the store and hand-offs). The active project's unless named. ----
// Memoized: shared() hands back a fresh copy on every read, so hand-offs compare by text.

const memo = new Map(); // project key + epic → {sig, doc, board}
const NONE = Object.freeze({});
export function boardOf(p, epic = null) {
  const live = new Set(agents().map((a) => a.address));
  if (!p) return buildBoard({ items: [], handoffs: NONE, live, now: Date.now() });
  const doc = storeState(p.tasks)?.doc ?? null;
  const handoffs = shared('foreman.handoffs') ?? NONE;
  const sig = `${new Date().toDateString()}|${[...live].join(',')}|${JSON.stringify(handoffs)}`;
  const key = `${p.key}\0${epic}`;
  const hit = memo.get(key);
  if (hit && hit.sig === sig && hit.doc === doc) return hit.board;
  const board = buildBoard({ items: doc?.items ?? [], handoffs, live, now: Date.now(), epic });
  memo.set(key, { sig, doc, board });
  return board;
}

// Open issues handed to this agent, newest hand-off first.
export const issuesOf = (a) => boardOf(projectOfSpace(a.space)).byAgent[a.address] ?? [];

// "fm-31 Retry failed webhooks" (+N when it has more).
export function workLabel(a) {
  const [first, ...rest] = issuesOf(a);
  return first ? `${first.id} ${first.title}${rest.length ? ` +${rest.length}` : ''}` : null;
}

// ---- Agents ----

// Roster order: Needs you, Working, Finished, Idle; newest change first inside a group. Only the
// active project's agents (all of them until projects are resolved).
export function orderedAgents(p = activeProject()) {
  const since = shared('foreman.since') ?? {};
  return agents()
    .filter((a) => inProject(a, p))
    .sort(
      (a, b) =>
        RANK[a.status] - RANK[b.status] ||
        (since[b.address]?.at ?? 0) - (since[a.address]?.at ?? 0) ||
        a.address.localeCompare(b.address),
    );
}

// Agents that want you, oldest first: asking (blocked), then finished while you weren't looking.
export function attention(p = activeProject()) {
  const since = shared('foreman.since') ?? {};
  return agents()
    .filter((a) => inProject(a, p) && (a.status === 'blocked' || a.status === 'done'))
    .sort(
      (a, b) =>
        RANK[a.status] - RANK[b.status] ||
        (since[a.address]?.at ?? 0) - (since[b.address]?.at ?? 0),
    );
}

// The agent after the one shown in the attention list (cycles).
export function nextAttention(focusedAddress) {
  const list = attention();
  if (!list.length) return null;
  const i = list.findIndex((a) => a.address === focusedAddress);
  return list[(i + 1) % list.length];
}

// Other open projects with an agent asking: [{project, agent, count}].
export function othersNeedingYou() {
  const p = activeProject();
  if (!p) return [];
  return projectState()
    .list.filter((x) => x.key !== p.key)
    .map((x) => ({
      project: x,
      list: agents().filter((a) => inProject(a, x) && a.status === 'blocked'),
    }))
    .filter((x) => x.list.length)
    .map((x) => ({ project: x.project, agent: x.list[0], count: x.list.length }));
}

export function addEvent(status, text, project = null) {
  const list = [...(shared('foreman.events') ?? []), { at: Date.now(), status, text, project }];
  setShared('foreman.events', list.slice(-200));
}

export const sinceOf = (a) => (shared('foreman.since') ?? {})[a.address]?.at ?? null;
export const activityOf = (a) => (shared('foreman.activity') ?? {})[a.address] ?? null;
export const paneOf = (address) => panes().find((p) => p.terminal === address) ?? null;
export const cwdOf = (address) => paneOf(address)?.cwd ?? null;

// Title without the spinner/status glyphs programs put in front.
export const cleanTitle = (s) => (s ?? '').replace(/^[^\p{L}\p{N}~/#]+/u, '').trim();

export function rightNow(a) {
  const act = activityOf(a);
  if (act?.now) return act.now;
  return cleanTitle(a.title) || '';
}

// ---- Projects (resolved by the engine; see projects.js) ----

export const projectState = () =>
  shared('foreman.projects') ?? { list: [], bySpace: {}, error: null };

export function projectOfSpace(spaceId) {
  const s = projectState();
  const key = s.bySpace[spaceId];
  return key ? (s.list.find((p) => p.key === key) ?? null) : null;
}

export function activeProject() {
  const s = spaces().find((x) => x.active);
  return s ? projectOfSpace(s.id) : null;
}

// No project yet (nothing resolved, no space open): everything counts.
export const inProject = (a, p) => !p || projectState().bySpace[a.space] === p.key;

export const storeOf = (p) => (p ? storeState(p.tasks) : null);

// The project root's direct children that are git repos (not asked on a remote root).
const REPOS = 'for d in "$1"/*/; do [ -e "$d.git" ] && basename "$d"; done';
export async function repoList(root) {
  if (!root || root.includes(':')) return [];
  const r = await exec('sh', ['-c', REPOS, 'sh', root]);
  return r.stdout
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean)
    .sort();
}

// ---- Dialogs and popups ----

const dialog = (props, height = 640) =>
  openOverlay({
    mod: 'foreman',
    kind: 'dialog',
    width: 600,
    height,
    props: { role: 'item', ...props },
  });
export const openIssue = () => dialog({ mode: 'issue' }, 760); // room for Dispatch below Role
export const openNewAgent = () => dialog({ mode: 'agent' });
export const openItem = ({ id, store }) => dialog({ mode: 'item', id, store });
export const openProject = () =>
  openOverlay({
    mod: 'foreman',
    kind: 'dialog',
    width: 600,
    height: 620,
    props: { role: 'project', key: activeProject()?.key ?? null },
  });
export const openHandoff = ({ id, store }) =>
  openOverlay({
    mod: 'foreman',
    kind: 'dialog',
    width: 520,
    height: 460,
    props: { role: 'handoff', id, store },
  });

// A plain shell tab in the active space, where you are in it: the focused pane's live folder
// when that pane is in the space, else its project's root, else the space's folder (which is
// often just ~). Shown in Terminals view.
export function openTerminal() {
  const space = spaces().find((s) => s.active);
  if (!space) return;
  const tabs = new Set(space.tabs.map((t) => t.id));
  const pane = panes().find((p) => p.focused && p.cwd && tabs.has(p.tab));
  const root = activeProject()?.root;
  const folder = pane?.cwd || (root && !root.includes(':') ? root : space.folder);
  run('tab.new', folder ? { space: space.id, folder } : { space: space.id });
  setView('terms');
}
