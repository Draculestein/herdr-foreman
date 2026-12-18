// The one engine (run by the status bar copy): stamps status changes, probes agent activity,
// resolves which project each space belongs to, follows every open project's store, links
// hand-offs to newly started agents and drops dead ones, and turns agent and issue changes into
// Recent lines. Foreman never writes item statuses on its own: agents do that through the
// skills. Publishes foreman.since / .activity / .events / .projects / .stores / .handoffs.
import { agents, spaces, panes, shared, setShared } from "herdr";
import { probe } from "./activity.js";
import { StoreReader, forgetStores, storeState } from "./store.js";
import { ProjectMap, loadConfig, spaceFolder } from "./projects.js";
import { roleOf, isEpic, isClosed, ROLE_LABEL } from "./model.js";
import { cwdOf, projectState, addEvent } from "./lib.js";

const FAST = 4000, SLOW = 30000, PER_TICK = 4, TICK = 2000;
const LINK_WAIT = 120000; // a new agent has this long to report before its hand-off is dropped
const kind = (a) => (/claude/i.test(a.app ?? a.program?.key ?? "") ? "claude" : /codex/i.test(a.app ?? a.program?.key ?? "") ? "codex" : "other");
const flat = (s) => (s === "done" ? "idle" : s);
const EVENT_STATUS = { claimed: "working", "ready-for-human": "blocked", done: "done" };

export class Engine {
  start(cx) {
    this.last = {};     // address → last probe ms
    this.busy = new Set();
    this.seen = {};     // address → last raw status seen by the engine
    this.roles = {};    // store → {item id → role}; a store's first read only records
    this.readers = new Map(); // store → StoreReader
    this.projects = new ProjectMap();
    this.started = Date.now();
    cx.timer.every(TICK, (cx) => this.tick(cx));
    cx.timer.every(TICK, (cx) => cx.spawn(async () => this.follow()));
    this.tick(cx);
    cx.spawn(async () => this.follow());
  }

  // Re-resolves projects when foreman.json or the spaces change, keeps one reader per project
  // store and polls them all.
  async follow() {
    if (this.following) return;
    this.following = true;
    try {
      const config = await loadConfig();
      const list = spaces();
      const paneList = panes();
      const sig = `${config.text}\0${list.map((s) => `${s.id}:${s.machine ?? ""}:${spaceFolder(s, paneList)}`).join("|")}`;
      if (sig !== this.sig) {
        const r = await this.projects.resolve(list, config.projects, paneList);
        this.sig = sig;
        setShared("foreman.projects", { ...r, error: config.error });
        const keep = new Set(r.list.map((p) => p.tasks));
        for (const s of keep) if (!this.readers.has(s)) this.readers.set(s, new StoreReader(s));
        for (const s of [...this.readers.keys()]) if (!keep.has(s)) this.readers.delete(s);
        forgetStores(keep);
      }
      await Promise.all([...this.readers.values()].map((r) => r.poll()));
    } finally {
      this.following = false;
    }
  }

  // Called on every render of the status copy (live agent and shared state changes re-render it).
  observe(list) {
    const now = Date.now();
    const since = { ...(shared("foreman.since") ?? {}) };
    let dirty = false;
    const { bySpace } = projectState();
    for (const a of list) {
      const prev = this.seen[a.address];
      this.seen[a.address] = a.status;
      if (since[a.address]?.s !== flat(a.status)) { since[a.address] = { s: flat(a.status), at: now }; dirty = true; }
      if (prev === undefined || prev === a.status) continue;
      this.last[a.address] = 0; // probe it on the next tick
      const who = `${a.program?.name ?? "Agent"} · ${a.tab_name}`;
      const project = bySpace[a.space] ?? null;
      if (a.status === "blocked") addEvent("blocked", `${who} needs you`, project);
      else if (a.status === "working" && prev === "blocked") addEvent("working", `${who} back to work`, project);
      else if (a.status === "working" && prev !== "working") addEvent("working", `${who} started working`, project);
      else if ((a.status === "done" || a.status === "idle") && prev === "working") addEvent("done", `${who} finished`, project);
    }
    // Forget long-gone agents (agents() is empty for a moment at start, so keep a month).
    const live = new Set(list.map((a) => a.address));
    for (const [k, v] of Object.entries(since)) if (!live.has(k) && now - v.at > 30 * 86400000) { delete since[k]; dirty = true; }
    if (dirty) setShared("foreman.since", since);
    // agents() is empty for a moment at start: judging hand-offs then would drop them all.
    if (list.length || now - this.started > 10000) this.observeHandoffs(list, now);
    this.observeStores();
  }

  // A hand-off to a new agent links once a terminal reports in that space under that tab name;
  // one whose terminal is gone, whose new agent never reported, or whose item closed is dropped.
  observeHandoffs(list, now) {
    const all = shared("foreman.handoffs") ?? {};
    const live = new Set(list.map((a) => a.address));
    const taken = new Set(Object.values(all).map((h) => h.address).filter(Boolean));
    let next = null;
    for (const [key, h] of Object.entries(all)) {
      const store = key.slice(0, key.lastIndexOf("#")), id = key.slice(key.lastIndexOf("#") + 1);
      const doc = storeState(store)?.doc;
      const item = doc?.items.find((x) => x.id === id);
      const closed = doc && (!item || isClosed(item)); // closed before today drops out of the read
      if (closed) { (next ??= { ...all }); delete next[key]; continue; }
      if (h.address) {
        if (!live.has(h.address)) { (next ??= { ...all }); delete next[key]; }
        continue;
      }
      const a = list.find((x) => x.space === h.space && x.tab_name === h.name && !taken.has(x.address));
      if (a) { taken.add(a.address); (next ??= { ...all })[key] = { ...h, address: a.address }; }
      else if (now - h.at > LINK_WAIT) { (next ??= { ...all }); delete next[key]; }
    }
    if (next) setShared("foreman.handoffs", next);
  }

  // Issue role changes become Recent lines ("fm-31 Export endpoint → Ready for agent").
  observeStores() {
    for (const p of projectState().list) {
      const doc = storeState(p.tasks)?.doc;
      if (!doc || doc === this.docs?.[p.tasks]) continue;
      (this.docs ??= {})[p.tasks] = doc;
      const roles = Object.fromEntries(doc.items.filter((x) => !isEpic(x)).map((x) => [x.id, roleOf(x)]));
      const old = this.roles[p.tasks];
      if (old) for (const x of doc.items) {
        const r = roles[x.id];
        if (!r || old[x.id] === r) continue;
        if (old[x.id] === undefined) { if (r !== "done" && r !== "wontfix") addEvent("idle", `${x.id} ${x.title} added`, p.key); continue; }
        addEvent(EVENT_STATUS[r] ?? "idle", `${x.id} ${x.title} → ${ROLE_LABEL[r] ?? r}`, p.key);
      }
      this.roles[p.tasks] = roles;
    }
  }

  tick(cx) {
    const list = agents();
    const now = Date.now();
    const due = list
      .filter((a) => !this.busy.has(a.address))
      .map((a) => ({ a, late: now - (this.last[a.address] ?? 0) - (a.status === "working" || a.status === "blocked" ? FAST : SLOW) }))
      .filter((x) => x.late >= 0)
      .sort((x, y) => y.late - x.late)
      .slice(0, PER_TICK);
    if (!due.length) return;
    // Agents of one kind sharing a folder can't be told apart from logs.
    const folders = {};
    const cwds = Object.fromEntries(list.map((a) => [a.address, cwdOf(a.address)]));
    for (const a of list) { const k = `${kind(a)}\0${cwds[a.address]}`; folders[k] = (folders[k] ?? 0) + 1; }
    for (const { a } of due) {
      this.busy.add(a.address);
      this.last[a.address] = now;
      const cwd = cwds[a.address];
      const sharedFolder = kind(a) !== "other" && folders[`${kind(a)}\0${cwd}`] > 1;
      cx.spawn(async () => {
        try {
          const r = await probe(a, cwd, sharedFolder);
          const all = { ...(shared("foreman.activity") ?? {}) };
          const live = new Set(agents().map((x) => x.address));
          for (const k of Object.keys(all)) if (!live.has(k)) delete all[k];
          if (live.has(a.address)) all[a.address] = { ...r, at: Date.now() };
          setShared("foreman.activity", all);
        } finally {
          this.busy.delete(a.address);
        }
      });
    }
  }
}
