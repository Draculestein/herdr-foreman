// The project's issue tracker: beads (`bd`), one store per project, a folder holding .beads
// (see projects.js). The skills and the agents use the same store through BEADS_DIR; Foreman
// reads it and writes only where the person decides (new issue, role, notes, edits, close).
// Every read and write is a bd subprocess run in that folder. The engine follows every open
// project's store. The items live in module memory (`storeState(store)` = {doc: {items} | null,
// error, at}), which every copy of the mod shares; shared("foreman.stores") carries only a
// small stamp per store so every copy re-renders. Shared values are persisted and copied on
// every read, and a tracker of hundreds of items there made each render too slow to finish.
// Items carry `store`, so writes always go back to the store they came from.
import { exec, readTextFile, setShared } from "herdr";
import { isClosed } from "./model.js";

const FULL = 60000, RETRY = 10000;
const lastLine = (s) => (s ?? "").trim().split("\n").filter((l) => !/^\s*(warning:|Warning:|Fix:|Or:|Run 'bd)/.test(l)).pop() ?? "";

export async function bd(store, args, actor = "foreman") {
  const r = await exec("bd", ["--actor", actor, ...args], { cwd: store, timeout: 30000 });
  if (r.code !== 0) throw new Error(lastLine(r.stderr) || lastLine(r.stdout) || `bd exited ${r.code}`);
  return r.stdout;
}

const json = (text) => {
  const j = JSON.parse(text || "[]");
  return Array.isArray(j) ? j : [j];
};

function toItem(store, i) {
  return {
    store, id: i.id, title: i.title ?? "", type: i.issue_type ?? "task", status: i.status, labels: i.labels ?? [],
    parent: i.parent ?? null,
    blockers: (i.dependencies ?? []).filter((d) => d.type === "blocks").map((d) => d.depends_on_id),
    assignee: i.assignee || null, created: i.created_at ?? null, updated: i.updated_at ?? null,
    closed_at: i.closed_at ?? null, close_reason: i.close_reason ?? null,
  };
}

// Everything open (frozen triage statuses need --all), plus what closed since local midnight
// ("Done today"). A blocker missing from the read is long closed.
async function readItems(store) {
  const d = new Date();
  const midnight = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const all = json(await bd(store, ["list", "--json", "-n", "0", "--all"])).map((i) => toItem(store, i));
  return all.filter((x) => !isClosed(x) || (Date.parse(x.closed_at ?? "") || 0) >= midnight);
}

// Publish a read that started at `started`; an older read finishing late never wins.
const states = new Map(); // store → {doc, error, at}
export const storeState = (store) => (store ? states.get(store) ?? null : null);

function stamp() {
  setShared("foreman.stores", Object.fromEntries([...states].map(([k, v]) => [k, { at: v.at, error: v.error, n: v.doc?.items.length ?? null }])));
}

function publish(store, items, error, started) {
  const cur = states.get(store);
  if (cur?.at && cur.at > started) return;
  states.set(store, { doc: items ? { items } : cur?.doc ?? null, error, at: started });
  stamp();
}

export async function refresh(store) {
  const started = Date.now();
  try { publish(store, await readItems(store), null, started); }
  catch (e) { publish(store, null, `beads: ${e.message ?? e}`, started); }
}

// Stores no open project uses any more are forgotten (their files stay).
export function forgetStores(keep) {
  let gone = false;
  for (const k of [...states.keys()]) if (!keep.has(k)) { states.delete(k); gone = true; }
  if (gone) stamp();
}

// First use only (a project's tracker usually exists already): the triage roles as custom
// statuses, frozen so `bd ready` returns exactly the frontier.
async function ensureStore(store) {
  if (await readTextFile(`${store}/.beads/metadata.json`)) return;
  const r = await exec("mkdir", ["-p", store]);
  if (r.code !== 0) throw new Error(lastLine(r.stderr) || `can't create ${store}`);
  await bd(store, ["init", "--quiet", "--non-interactive", "--prefix", "fm", "--skip-agents", "--skip-hooks"]);
  await bd(store, ["config", "set", "issue_id_mode", "counter"]);
  await bd(store, ["config", "set", "status.custom", "needs-triage:frozen,needs-info:frozen,ready-for-human:frozen"]);
  // bd init makes the store a git repo; naming the role there silences bd's per-command warning.
  await exec("git", ["config", "beads.role", "maintainer"], { cwd: store });
}

// How to tell the store changed. Embedded Dolt rewrites its manifest on every commit, whoever
// made it: one small file read. A Dolt server keeps its data elsewhere, so ask it for the
// database's hash (working set included): one quick bd call.
async function changeSignal(store) {
  const meta = JSON.parse((await readTextFile(`${store}/.beads/metadata.json`)) ?? "{}");
  if (meta.dolt_mode === "server") return async () => bd(store, ["sql", "--json", "select dolt_hashof_db() as h"]).catch((e) => `error: ${e.message ?? e}`);
  const manifest = `${store}/.beads/embeddeddolt/${meta.dolt_database ?? "fm"}/.dolt/noms/manifest`;
  return async () => readTextFile(manifest).catch(() => null);
}

// One per followed store, polled by the engine's tick. Until the store is set up (bd missing,
// init failed) it retries every RETRY; after that it re-lists when the change signal moves.
export class StoreReader {
  constructor(store) {
    this.store = store;
    this.tried = 0;
  }

  async poll() {
    if (this.polling) return;
    this.polling = true;
    try {
      if (!this.signal) {
        if (Date.now() - this.tried < RETRY) return;
        this.tried = Date.now();
        try {
          await ensureStore(this.store);
          this.signal = await changeSignal(this.store);
        } catch (e) {
          publish(this.store, null, `beads: ${e.message ?? e}`, Date.now());
          return;
        }
      }
      const text = await this.signal();
      const due = !this.full || Date.now() - this.full > FULL; // also rolls "Done today" over at midnight
      if (text !== this.seen || due) {
        this.seen = text;
        this.full = Date.now();
        await refresh(this.store);
      }
    } finally {
      this.polling = false;
    }
  }
}

// ---- Writes (any copy), all as the person. Each one re-reads so every view updates at once. ----

// The store's custom status names (asked once per store): a store that defines `ready-for-agent`
// or `wontfix` as statuses gets those; otherwise ready-for-agent is `open` and wontfix a label.
const customs = new Map();
async function customStatuses(store) {
  if (!customs.has(store)) {
    const j = JSON.parse(await bd(store, ["statuses", "--json"]) || "{}");
    customs.set(store, new Set((j.custom_statuses ?? []).map((s) => s.name)));
  }
  return customs.get(store);
}

// The bd status for a triage role (the person's quick state override).
async function statusFor(store, role) {
  if (role === "ready-for-agent") return (await customStatuses(store)).has("ready-for-agent") ? "ready-for-agent" : "open";
  return role; // needs-triage, needs-info, ready-for-human
}

// A new issue in one of the triage roles (default needs-triage, for /triage). Returns its id.
export async function createIssue(store, { title, body, repos, role = "needs-triage" }) {
  if (!store) throw new Error("no store for this space yet");
  const args = ["create", title, "--silent", "-s", await statusFor(store, role)];
  if (body) args.push("-d", body);
  if (repos?.length) args.push("-l", repos.map((r) => `repo:${r}`).join(","));
  const id = lastLine(await bd(store, args, "you"));
  await refresh(store);
  return id;
}

// `role`: one of the triage roles; moving a claimed item also drops its claim.
export async function updateItem(store, id, { title, body, role, claimed }) {
  const args = ["update", id];
  if (title != null) args.push("--title", title);
  if (body != null) args.push("-d", body);
  if (role) args.push("-s", await statusFor(store, role), ...(claimed ? ["--assignee", ""] : []));
  if (args.length > 2) await bd(store, args, "you");
  await refresh(store);
}

// Resolved (closed with the reason), or won't fix: the store's `wontfix` status plus a comment
// saying why when it has one, else closed with the wontfix label.
export async function closeItem(store, id, reason, { wontfix = false } = {}) {
  if (wontfix && (await customStatuses(store)).has("wontfix")) {
    await bd(store, ["update", id, "-s", "wontfix", "--assignee", "", "--force"], "you");
    if (reason) await bd(store, ["comments", "add", id, reason], "you");
  } else {
    if (wontfix) await bd(store, ["update", id, "--add-label", "wontfix"], "you");
    await bd(store, ["close", id, "--force", ...(reason ? ["--reason", reason] : [])], "you");
  }
  await refresh(store);
}

export async function addNote(store, id, text) {
  await bd(store, ["comments", "add", id, text], "you");
  await refresh(store);
}

// One item with its description and comments, for the dialog.
export async function loadItem(store, id) {
  const [i] = json(await bd(store, ["show", id, "--json"]));
  const comments = json(await bd(store, ["comments", id, "--json"]));
  return {
    ...toItem(store, i), body: i.description ?? "",
    log: comments.map((c) => ({ at: c.created_at, by: c.author ?? "", text: c.text })),
  };
}
