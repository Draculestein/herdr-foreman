// Projects: which tracker store each space belongs to (herdr's model: one window, a space per
// repo or workspace). foreman.json in the app home may list projects:
//   { "projects": { "Acme": { "root": "~/code/acme", "color": "#…", "tasks": "…",
//                                     "agents": ["jailed-agent"] } } }
// `agents` (programs.json / knownAgents keys) is the only set Foreman may start for that
// project; without it any installed agent may run.
// A space is where its first terminal is now (herdr's own rule for naming spaces), else its
// `folder` (where new terminals start, often just ~). A space there inside a listed root belongs
// to it (longest root wins). Otherwise that folder is its own project root; a git worktree outside
// every root counts as its main repo. The engine copy resolves spaces and publishes shared("foreman.projects"):
//   { list: [{key, name, root, color, tasks, agents, listed}], bySpace: {spaceId: key} }
// `listed`: from foreman.json (the header's project dialog, project.js, writes it).
import { appHome, home, readTextFile, exec } from "herdr";

export const PROJECT_COLOR = "#c9a0e8";
export const CONFIG = () => `${appHome()}/foreman.json`;
const DATA = () => `${home()}/.local/share/foreman`;

const expand = (p) => (p === "~" ? home() : p.startsWith("~/") ? home() + p.slice(1) : p);
const trim = (p) => (p.length > 1 ? p.replace(/\/+$/, "") : p);
const slug = (s) => s.replace(/[^\p{L}\p{N}._-]+/gu, "-").replace(/^[-.]+|-+$/g, "") || "project"; // no hidden store folders
const inside = (path, root) => path === root || path.startsWith(root === "/" ? "/" : root + "/");
const nameOf = (root) => (root === home() ? "home" : root.split("/").filter(Boolean).pop() ?? root);

// FNV-1a: a short stable suffix so two folders with the same name keep separate stores.
function hash(s) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(16).padStart(8, "0").slice(0, 6);
}

// {text, projects: [{key, name, root, color, tasks, agents, listed}], error}. `text` lets callers skip re-parsing.
export async function loadConfig() {
  const text = (await readTextFile(CONFIG()).catch(() => null)) ?? "";
  if (!text.trim()) return { text, projects: [], error: null };
  let j;
  try { j = JSON.parse(text); } catch (e) { return { text, projects: [], error: `foreman.json: ${e.message}` }; }
  const projects = Object.entries(j?.projects ?? {})
    .filter(([, p]) => typeof p?.root === "string" && p.root)
    .map(([name, p]) => {
      const root = trim(expand(p.root));
      const agents = Array.isArray(p.agents) ? p.agents.filter((a) => typeof a === "string" && a) : null;
      return {
        key: root, name, root,
        color: /^#[0-9a-f]{6}$/i.test(p.color ?? "") ? p.color : PROJECT_COLOR,
        tasks: typeof p.tasks === "string" && p.tasks ? trim(expand(p.tasks)) : `${DATA()}/${slug(name)}`,
        agents,
        listed: true,
      };
    });
  return { text, projects, error: null };
}

const implicit = (root) => ({ key: root, name: nameOf(root), root, color: PROJECT_COLOR, tasks: `${DATA()}/${slug(nameOf(root))}-${hash(root)}`, agents: null, listed: false });

// May Foreman start this knownAgents() entry for the project?
export const allowed = (project, agent) => !project?.agents || project.agents.includes(agent.key);
const listed = (projects, path) => projects.filter((p) => inside(path, p.root)).sort((a, b) => b.root.length - a.root.length)[0] ?? null;

export class ProjectMap {
  constructor() {
    this.repo = new Map(); // folder → main repo folder | null (git asked once per folder)
  }

  async mainRepo(folder) {
    if (this.repo.has(folder)) return this.repo.get(folder);
    const r = await exec("git", ["-C", folder, "rev-parse", "--path-format=absolute", "--git-common-dir"], { timeout: 5000 }).catch(() => null);
    const dir = r?.code === 0 ? r.stdout.trim() : "";
    const main = dir.endsWith("/.git") ? dir.slice(0, -5) : null;
    this.repo.set(folder, main);
    return main;
  }

  // Remote spaces keep a store here, keyed by machine and folder; git isn't asked there.
  async projectFor(space, projects, where) {
    if (space.machine) {
      const root = `${space.machine}:${where || "~"}`;
      return { ...implicit(root), name: `${space.machine}:${nameOf(where || "~")}` };
    }
    const folder = trim(where || home());
    const hit = listed(projects, folder);
    if (hit) return hit;
    const main = await this.mainRepo(folder);
    if (main) return listed(projects, main) ?? implicit(main);
    return implicit(folder);
  }

  // `paneList`: panes(), for each space's first terminal folder.
  async resolve(spaceList, projects, paneList) {
    const byKey = new Map(), bySpace = {};
    for (const s of spaceList) {
      const p = await this.projectFor(s, projects, spaceFolder(s, paneList));
      byKey.set(p.key, p);
      bySpace[s.id] = p.key;
    }
    return { list: [...byKey.values()], bySpace };
  }
}

// Where a space is now: its first tab's first terminal's live folder, else its `folder`.
export function spaceFolder(space, paneList) {
  for (const tab of space.tabs) {
    const p = paneList.find((x) => x.tab === tab.id && x.terminal && x.cwd);
    if (p) return p.cwd;
  }
  return space.folder;
}
