// The board model: pure functions, no herdr imports (tested in test/model.test.js).
// Turns the store's items and the hand-offs Foreman recorded into board columns.
//
// Vocabulary (the skills' words; the project's tracker doc sets them): triage roles are
// statuses (needs-triage, needs-info, ready-for-human; ready-for-agent = `open`, or a literal
// `ready-for-agent` status), wontfix = closed with label `wontfix` (or a `wontfix` status).
// Claimed = `in_progress` or an assignee. An epic is bd type `epic` (a spec, or a map when
// labelled `wayfinder:map` or `kind:map`); its children are tickets. Repos are `repo:<dir>` labels.

// Board columns, in order. `done` (closed today) is shown apart.
export const COLUMNS = [
  { role: "needs-triage", label: "Needs triage", status: "idle" },
  { role: "needs-info", label: "Needs info", status: "idle" },
  { role: "ready-for-agent", label: "Ready for agent", status: "working" },
  { role: "ready-for-human", label: "Ready for human", status: "blocked" },
  { role: "claimed", label: "In progress", status: "working" },
];
export const ROLE_LABEL = Object.fromEntries([...COLUMNS.map((c) => [c.role, c.label]),
  ["done", "Done"], ["wontfix", "Won't fix"], ["parked", "Parked"]]);
// The roles a person sets by hand (the skills' quick state override); `claimed` is the agent's.
export const SETTABLE = ["needs-triage", "needs-info", "ready-for-agent", "ready-for-human"];

const labelValues = (x, prefix) => (x.labels ?? []).filter((l) => l.startsWith(prefix)).map((l) => l.slice(prefix.length));
export const repos = (x) => labelValues(x, "repo:").sort();
export const isEpic = (x) => x.type === "epic";
export const isMap = (x) => (x.labels ?? []).some((l) => l === "wayfinder:map" || l === "kind:map");
const CLOSED = new Set(["closed", "wontfix", "superseded", "resolved"]);
export const isClosed = (x) => CLOSED.has(x.status);

export function roleOf(x) {
  if (x.status === "wontfix" || (x.status === "closed" && (x.labels ?? []).includes("wontfix"))) return "wontfix";
  if (isClosed(x)) return "done";
  if (x.status === "in_progress" || x.assignee) return "claimed";
  if (x.status === "open" || x.status === "ready-for-agent") return "ready-for-agent";
  if (x.status === "needs-triage" || x.status === "needs-info" || x.status === "ready-for-human") return x.status;
  return "parked"; // deferred, pinned, blocked-by-status, unknown custom statuses
}

// The hand-off record key: items are unique per store.
export const handoffKey = (store, id) => `${store}#${id}`;

// What "Send to agent" types by default: one line (a newline would send it early).
export const handoffMessage = (x) => `Work on ${x.id} (${x.title}) from the issue tracker.`;

// The board filter: every word of `query` is in the item's id or title (case-insensitive), so
// "hs-8n0" narrows to that prefix and "dlq retention" to titles with both words.
export function matchesQuery(x, query) {
  const words = String(query ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const id = x.id.toLowerCase(), title = (x.title ?? "").toLowerCase();
  return words.every((w) => id.includes(w) || title.includes(w));
}

function sameDay(iso, now) {
  if (!iso) return false;
  const d = new Date(iso), n = new Date(now);
  return d.getFullYear() === n.getFullYear() && d.getMonth() === n.getMonth() && d.getDate() === n.getDate();
}

/**
 * @param {{items: any[], handoffs: Record<string, {address: string, at: number}>, live: Set<string>,
 *          now: number, epic?: string | null}} input
 * `live`: addresses of running agents (a hand-off to a gone terminal shows no agent).
 * `epic`: only that epic's tickets.
 * Returns {columns: {[role]: card[]}, done: card[], epics: [{id, title, kind, open}], counts, byAgent}.
 * A card is the item plus {role, blocked, epic (title), agent (address)}. `byAgent`: address →
 * cards handed to it that are still open, newest hand-off first.
 */
export function buildBoard({ items, handoffs, live, now, epic = null }) {
  const byId = new Map(items.map((x) => [x.id, x]));
  const epicOf = (x) => {
    for (let p = byId.get(x.parent), hops = 0; p && hops < 20; p = byId.get(p.parent), hops++) if (isEpic(p)) return p;
    return null;
  };
  const columns = Object.fromEntries(COLUMNS.map((c) => [c.role, []]));
  const done = [], byAgent = {}, openUnder = new Map();
  for (const x of items) {
    if (isEpic(x)) continue;
    const role = roleOf(x);
    const parent = epicOf(x);
    if (parent && role !== "done" && role !== "wontfix") openUnder.set(parent.id, (openUnder.get(parent.id) ?? 0) + 1);
    const h = handoffs[handoffKey(x.store, x.id)];
    const agent = h && live.has(h.address) ? h.address : null;
    const card = { ...x, role, epic: parent?.title ?? null, epicId: parent?.id ?? null, agent, handedAt: agent ? h.at : null,
      blocked: x.blockers.some((b) => byId.has(b) && !isClosed(byId.get(b))) };
    if (agent && role !== "done" && role !== "wontfix") (byAgent[agent] ??= []).push(card);
    if (epic && card.epicId !== epic) continue;
    if (role === "done" || role === "wontfix") { if (sameDay(x.closed_at, now)) done.push(card); }
    else if (columns[role]) columns[role].push(card);
  }
  // Unblocked first, then oldest first: the top of Ready for agent is what to hand off next.
  const order = (a, b) => (a.blocked - b.blocked) || (a.created ?? "").localeCompare(b.created ?? "") || a.id.localeCompare(b.id);
  for (const list of Object.values(columns)) list.sort(order);
  done.sort((a, b) => (b.closed_at ?? "").localeCompare(a.closed_at ?? ""));
  for (const list of Object.values(byAgent)) list.sort((a, b) => b.handedAt - a.handedAt);
  const epics = items.filter((x) => isEpic(x) && !isClosed(x))
    .map((x) => ({ id: x.id, title: x.title, kind: isMap(x) ? "map" : "spec", open: openUnder.get(x.id) ?? 0 }))
    .sort((a, b) => a.title.localeCompare(b.title));
  const counts = Object.fromEntries(COLUMNS.map((c) => [c.role, columns[c.role].length]));
  counts.done = done.length;
  return { columns, done, epics, counts, byAgent };
}
