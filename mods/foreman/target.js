// Which checkout Foreman's Changes panel (herdr-annotator, pinned by lib.js pinChanges) reviews. Agents start at the
// project root, which isn't a repo, and do their work in a repo or a worktree under it
// (<repo>/.claude/worktrees/<name>), so the focused pane's folder says nothing. For the
// focused terminal, in order: the checkout you picked for it, its own folder when that is a
// git checkout, the checkout its agent's session log mentions most (omp keeps one log per
// session, titled like the terminal; linked worktrees beat main checkouts), else its folder.
// Published as shared("foreman.changes") = {terminal, space, tab, cwd, on, source}; picks persist in
// shared("foreman.changesPick") = {address: folder}.
import { exec, home, shared, setShared, spaces, panes, focused } from "herdr";
import { relFolder } from "./lib.js";

export const changesTarget = () => shared("foreman.changes") ?? null;
export const changesPick = (address) => (address ? shared("foreman.changesPick")?.[address] ?? null : null);
export function setChangesPick(address, folder) {
  if (!address) return;
  const all = { ...(shared("foreman.changesPick") ?? {}) };
  if (folder) all[address] = folder;
  else delete all[address];
  setShared("foreman.changesPick", all);
}

// The focused terminal (a pane in a tab, also when its drawer copy has the keyboard):
// {address, space, tab, cwd, on, title}.
export function focusedTerminal() {
  const f = focused();
  const pane = f?.pane ? panes().find((p) => p.pane === f.pane) : f?.terminal ? panes().find((p) => p.terminal === f.terminal) : null;
  const space = spaces().find((s) => s.active);
  return { address: pane?.terminal ?? f?.terminal ?? null, space: f?.space ?? space?.id ?? null, tab: f?.tab ?? pane?.tab ?? null,
    cwd: pane?.cwd || f?.cwd || space?.folder || null, on: space?.machine ?? null, title: pane?.title ?? "" };
}

// The session title inside a terminal title: omp shows "π > <icon>TOPIC: summary".
const ICONS = /[\u{E000}-\u{F8FF}\u{F0000}-\u{10FFFD}]|\s[>›]\s/u;
export function titleFragment(title) {
  const last = String(title ?? "").split(ICONS).map((s) => s.trim()).filter(Boolean).pop() ?? "";
  return last.length >= 8 ? last : null;
}

// A checkout as a short label: under the project root "api" or "api › fm-2"
// (a worktree nested deeper keeps its repo and its own folder name); elsewhere ~-relative.
export function checkoutLabel(path, root) {
  if (!root || !path.startsWith(root + "/")) return relFolder(path, root);
  const parts = path.slice(root.length + 1).split("/").filter(Boolean);
  return parts.length > 2 ? `${parts[0]} › ${parts[parts.length - 1]}` : parts.join("/");
}

// Each git repo directly under `root`: its main checkout and linked worktrees, [{path, repo, branch, main}].
const WORKTREES = 'for d in "$1"/*/; do [ -e "$d.git" ] || continue; echo "repo $(basename "$d")"; git -C "$d" worktree list --porcelain; done';
export async function checkouts(root) {
  const r = await exec("sh", ["-c", WORKTREES, "sh", root], { timeout: 15000 });
  const list = [];
  let repo = null, cur = null;
  const flush = () => { if (cur && !cur.prunable) list.push(cur); cur = null; };
  for (const line of r.stdout.split("\n")) {
    if (line.startsWith("repo ")) { flush(); repo = line.slice(5); continue; }
    if (line.startsWith("worktree ")) {
      flush();
      cur = { path: line.slice(9), repo, branch: null, main: !list.some((c) => c.repo === repo) };
    } else if (!cur) continue;
    else if (line.startsWith("branch ")) cur.branch = line.slice(7).replace(/^refs\/heads\//, "");
    else if (line === "detached") cur.branch = "detached";
    else if (line.startsWith("prunable")) cur.prunable = true;
    else if (line === "") flush();
  }
  flush();
  return list;
}

// The checkout a session log works in: the linked worktree it mentions most, else the main
// checkout it mentions most (not counting mentions of worktrees nested in it). A few passing
// mentions (a standup reading the tracker) don't count. Pure.
const MIN_MENTIONS = 5;
export function pickCheckout(text, list, root) {
  const count = (s) => (s ? text.split(s).length - 1 : 0);
  const rel = (p) => (p.startsWith(root + "/") ? p.slice(root.length + 1) : p);
  const score = new Map();
  for (const c of list) {
    let n = c.main ? count(c.path) : count(rel(c.path)); // a relative path also matches inside the absolute one
    if (c.main) for (const d of list) if (d !== c && d.path.startsWith(c.path + "/")) n -= count(d.path);
    score.set(c, n);
  }
  const best = (main) => list.filter((c) => c.main === main && score.get(c) >= MIN_MENTIONS).sort((a, b) => score.get(b) - score.get(a))[0];
  return best(false) ?? best(true) ?? null;
}

// The tail of the newest omp session (any profile) for `cwd` whose title contains `fragment`.
const SESSION = `frag=$1; enc=$2
for d in "$HOME"/.omp/agent/sessions/"$enc" "$HOME"/.omp/profiles/*/agent/sessions/"$enc"; do
  [ -d "$d" ] && find "$d" -maxdepth 1 -name '*.jsonl' -mtime -14 -printf '%T@ %p\\n'
done | sort -rn | head -n 80 | cut -d' ' -f2- | {
  while IFS= read -r f; do
    if head -n 1 "$f" | grep -qF -- "$frag"; then tail -c 800000 "$f"; exit 0; fi
  done
  exit 3
}`;
async function sessionTail(cwd, fragment) {
  const h = home();
  if (!cwd.startsWith(h + "/")) return null;
  const enc = "-" + cwd.slice(h.length + 1).replace(/\//g, "-");
  const r = await exec("sh", ["-c", SESSION, "sh", JSON.stringify(fragment).slice(1, -1), enc], { timeout: 15000 });
  return r.code === 0 && r.stdout ? r.stdout : null;
}

const isCheckout = async (cwd, on) => {
  try { return (await exec("git", ["rev-parse", "--show-toplevel"], { cwd, on, timeout: 8000 })).code === 0; }
  catch { return false; }
};

// {cwd, source}: source "picked" | "terminal" | "session" | "none" (not a checkout; nothing found).
export async function resolveTarget(term, root, list) {
  const pick = changesPick(term.address);
  if (pick) return { cwd: pick, source: "picked" };
  if (!term.cwd) return { cwd: null, source: "none" };
  if (await isCheckout(term.cwd, term.on)) return { cwd: term.cwd, source: "terminal" };
  const fragment = titleFragment(term.title);
  if (root && !term.on && fragment && list?.length) {
    const text = await sessionTail(term.cwd, fragment);
    const c = text ? pickCheckout(text, list, root) : null;
    if (c) return { cwd: c.path, source: "session" };
  }
  return { cwd: term.cwd, source: "none" };
}

// Where the header's +/− counts from: the merge base with the default branch, else HEAD.
export async function diffBase(cwd, on) {
  const git = (args) => exec("git", ["--no-optional-locks", ...args], { cwd, on, timeout: 8000 });
  const origin = await git(["rev-parse", "--abbrev-ref", "origin/HEAD"]);
  const refs = [...(origin.code === 0 ? [origin.stdout.trim()] : []), "origin/main", "origin/master", "main", "master"];
  for (const ref of refs) {
    const base = await git(["merge-base", "HEAD", ref]);
    if (base.code === 0 && base.stdout.trim()) return base.stdout.trim();
  }
  return "HEAD";
}
