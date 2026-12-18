// Run: nix shell nixpkgs#bun -c bun test mods/foreman/test
import { describe, expect, test } from "bun:test";
import { buildBoard, roleOf, handoffKey, repos } from "../model.js";

const NOW = Date.parse("2026-11-24T12:00:00");
const STORE = "/s";
const item = (id, over = {}) => ({
  store: STORE, id, title: id, type: "task", status: "open", labels: [], parent: null, blockers: [], assignee: null,
  created: "2026-11-20T00:00:00Z", updated: "2026-11-20T00:00:00Z", closed_at: null, close_reason: null, ...over,
});
const epic = (id, over = {}) => item(id, { type: "epic", ...over });
const board = (items, { handoffs = {}, live = [], epic = null } = {}) => buildBoard({ items, handoffs, live: new Set(live), now: NOW, epic });
const ids = (list) => list.map((c) => c.id);

describe("roles", () => {
  test("the skills' triage roles, in both store vocabularies", () => {
    expect(roleOf(item("a", { status: "open" }))).toBe("ready-for-agent");
    expect(roleOf(item("a", { status: "ready-for-agent" }))).toBe("ready-for-agent");
    expect(roleOf(item("a", { status: "needs-triage" }))).toBe("needs-triage");
    expect(roleOf(item("a", { status: "ready-for-human" }))).toBe("ready-for-human");
    expect(roleOf(item("a", { status: "open", assignee: "agent" }))).toBe("claimed");
    expect(roleOf(item("a", { status: "closed", labels: ["wontfix"] }))).toBe("wontfix");
    expect(roleOf(item("a", { status: "wontfix" }))).toBe("wontfix");
    expect(roleOf(item("a", { status: "superseded" }))).toBe("done");
    expect(roleOf(item("a", { status: "deferred" }))).toBe("parked");
  });

  test("repos come from repo: labels", () => {
    expect(repos(item("a", { labels: ["repo:api", "x", "repo:admin"] }))).toEqual(["admin", "api"]);
  });
});

describe("board", () => {
  test("epics are not cards; closed items show only when closed today", () => {
    const b = board([
      epic("fm-1"),
      item("fm-2", { parent: "fm-1" }),
      item("fm-3", { status: "closed", closed_at: "2026-11-24T09:00:00" }),
      item("fm-4", { status: "closed", closed_at: "2026-11-20T09:00:00" }),
    ]);
    expect(ids(b.columns["ready-for-agent"])).toEqual(["fm-2"]);
    expect(ids(b.done)).toEqual(["fm-3"]);
    expect(b.columns["ready-for-agent"][0].epic).toBe("fm-1");
    expect(b.epics).toEqual([{ id: "fm-1", title: "fm-1", kind: "spec", open: 1 }]);
  });

  test("unblocked cards come first, then oldest", () => {
    const b = board([
      item("fm-1", { created: "2026-11-21T00:00:00Z" }),
      item("fm-2", { created: "2026-11-19T00:00:00Z", blockers: ["fm-1"] }),
      item("fm-3", { created: "2026-11-22T00:00:00Z", blockers: ["fm-gone"] }), // blocker outside the read: long closed
    ]);
    expect(ids(b.columns["ready-for-agent"])).toEqual(["fm-1", "fm-3", "fm-2"]);
    expect(b.columns["ready-for-agent"][2].blocked).toBe(true);
  });

  test("a hand-off links the agent while its terminal lives and the item is open", () => {
    const handoffs = { [handoffKey(STORE, "fm-1")]: { address: "t1", at: 1 }, [handoffKey(STORE, "fm-2")]: { address: "t2", at: 2 },
      [handoffKey(STORE, "fm-3")]: { address: "t1", at: 3 } };
    const b = board([item("fm-1"), item("fm-2"), item("fm-3", { status: "closed", closed_at: "2026-11-24T09:00:00" })], { handoffs, live: ["t1"] });
    expect(b.columns["ready-for-agent"].find((c) => c.id === "fm-1").agent).toBe("t1");
    expect(b.columns["ready-for-agent"].find((c) => c.id === "fm-2").agent).toBeNull(); // t2 is gone
    expect(ids(b.byAgent.t1)).toEqual(["fm-1"]); // fm-3 closed
  });

  test("the epic filter keeps only that epic's tickets, but agents still see theirs", () => {
    const handoffs = { [handoffKey(STORE, "fm-9")]: { address: "t1", at: 1 } };
    const b = board([epic("fm-1"), item("fm-2", { parent: "fm-1" }), item("fm-9")], { handoffs, live: ["t1"], epic: "fm-1" });
    expect(ids(b.columns["ready-for-agent"])).toEqual(["fm-2"]);
    expect(ids(b.byAgent.t1)).toEqual(["fm-9"]);
  });
});
