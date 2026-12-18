// What the buttons do (any copy): start an agent, hand an issue to one, interrupt,
// close. Agents are yours: Foreman starts them where you say and never ties a tab to an item.
// The one link it keeps is a hand-off record, shared("foreman.handoffs") =
// {"<store>#<id>": {address, space, name, at}}: which terminal an issue was sent to. It lives as
// long as that terminal (a /new inside the agent keeps it); `address` is null until a newly
// started agent reports (the engine fills it in from the tab's name and space).
import { spaces, knownAgents, notify, run, focused, shared, setShared, hc } from "herdr";
import { allowed } from "./projects.js";
import { handoffKey } from "./model.js";
import { addEvent, setView, projectState } from "./lib.js";

// Agents get herdr-core's environment, not this window's, so the store travels in argv.
// bd reads beads.role from git config in the agent's folder and warns on every command
// without it; GIT_CONFIG_* sets it for this process tree only.
const ENV = (store) => [`BEADS_DIR=${store}/.beads`, "BEADS_ACTOR=agent",
  "GIT_CONFIG_COUNT=1", "GIT_CONFIG_KEY_0=beads.role", "GIT_CONFIG_VALUE_0=maintainer"];

// The agents a project may start (checked on the active space's machine).
export async function agentsFor(project) {
  const space = spaces().find((s) => s.active);
  return (await knownAgents({ on: space?.machine })).filter((a) => a.installed && allowed(project, a));
}

// A space of the project to start in: the active one when it is.
function spaceOf(project) {
  const bySpace = projectState().bySpace;
  const mine = spaces().filter((s) => bySpace[s.id] === project.key);
  const space = mine.find((s) => s.active) ?? mine[0];
  if (!space) throw new Error(`open a space in ${project.name} first`);
  return space;
}

/**
 * A new agent tab: `agent` a knownAgents() entry, `folder` absolute (default the project root),
 * `name` the tab name (optional), `prompt` its first message (optional). Foreground: Terminals
 * view on the new tab; background: back to the tab you were on. Returns {space, name}.
 */
export function newAgent(project, { agent, folder, name, prompt, background }) {
  if (!allowed(project, agent)) throw new Error(`${project.name} allows only ${project.agents.join(", ")}`);
  const space = spaceOf(project);
  const local = !project.root.includes(":");
  const back = focused()?.tab;
  const argv = local ? ["env", ...ENV(project.tasks), ...agent.run] : agent.run; // the store is local
  const args = { space: space.id, argv, ...(name ? { name } : {}), ...(prompt ? { task: prompt } : {}) };
  const where = folder ?? (local ? project.root : null);
  if (where) args.folder = where;
  run("tab.new", args);
  if (background && back) run("tab.select", { id: back });
  else if (!background) setView("terms");
  return { space: space.id, name };
}

function recordHandoff(card, entry) {
  setShared("foreman.handoffs", { ...(shared("foreman.handoffs") ?? {}), [handoffKey(card.store, card.id)]: { ...entry, at: Date.now() } });
}

async function send(address, text) {
  const r = await hc(["send", address, text]);
  if (r.code !== 0) {
    let msg = (r.stderr || r.stdout).trim();
    try { msg = JSON.parse(r.stdout).error?.message ?? msg; } catch {}
    throw new Error(msg || `hc send exited ${r.code}`);
  }
}

// Types `text` into a running agent and records the hand-off. A blocked agent is asking
// something else: refused, so the message isn't taken as its answer.
export async function handOff(project, card, a, text) {
  if (a.status === "blocked") throw new Error(`${a.program?.name ?? "that agent"} is waiting on a prompt; answer it first`);
  await send(a.address, text);
  recordHandoff(card, { address: a.address, space: a.space, name: a.tab_name });
  addEvent("working", `${card.id} → ${a.program?.name ?? "Agent"} · ${a.tab_name}`, project.key);
  run("agent.focus", { terminal: a.address });
}

// Starts an agent with `text` as its first message, in a tab named after the issue; the
// engine links its terminal once it reports.
export function handOffNew(project, card, agent, text, background) {
  const { space, name } = newAgent(project, { agent, name: card.id, prompt: text, background });
  recordHandoff(card, { address: null, space, name });
  addEvent("working", `${card.id} → new ${agent.name ?? agent.key}`, project.key);
}

export function interrupt(a) {
  hc(["interrupt", a.address]).then((r) => {
    if (r.code !== 0) notify({ title: "Interrupt failed", body: (r.stderr || r.stdout || "").trim(), level: "error" });
  }, (e) => notify({ title: "Interrupt failed", body: String(e), level: "error" }));
}

// Closing its pane ends the terminal; the last pane closes the tab.
export function closeAgent(a) {
  run("pane.close", { pane: a.pane });
}
