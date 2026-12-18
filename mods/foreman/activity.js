// Foreman: what an agent is doing, from its session log (Claude Code, Codex) or its screen.
import { exec, hc, home } from "herdr";

const TAIL_BYTES = 160000;
const MAX_STEPS = 30;
const PROBE_TIMEOUT = 8000;

// $1 = project dir. Prints the newest session's tail; exit 3 when none.
const CLAUDE_SCRIPT = `f=$(ls -t "$1"/*.jsonl 2>/dev/null | head -n 1)
[ -n "$f" ] || exit 3
tail -c ${TAIL_BYTES} "$f"`;

// $1 = sessions dir, $2 = JSON-quoted cwd. Newest 40 rollouts of the last 3 days;
// prints the tail of the first whose head mentions the cwd; exit 3 when none.
const CODEX_SCRIPT = `[ -d "$1" ] || exit 3
{ find "$1" -name 'rollout-*.jsonl' -mtime -3 -exec stat -c '%Y %n' {} + 2>/dev/null ||
  find "$1" -name 'rollout-*.jsonl' -mtime -3 -exec stat -f '%m %N' {} + 2>/dev/null; } |
  sort -rn | head -n 40 | cut -d' ' -f2- | {
    while IFS= read -r f; do
      if head -c 16384 "$f" | grep -qF -- "$2"; then tail -c ${TAIL_BYTES} "$f"; exit 0; fi
    done
    exit 3
  }`;

const BOX_ONLY = /^[\s─━│┃╭╮╰╯┌┐└┘├┤┬┴┼═║╔╗╚╝╠╣╦╩╬▔▁▏▕╌╍┄┅┈┉-]*$/;
const BOX_EDGE = /^[\s│┃║▏▕]+|[\s│┃║▏▕]+$/g;
const PROMPT = /^[>›$❯]/;
// Key hints ("esc to interrupt", "Alt+H hide", "↑/↓ move · ⎋cancel") and hc's own read header.
const KEY_HINT = /esc to|\b(ctrl|alt|shift|cmd|meta)\+|shift\+tab|\? for shortcuts|⎋|↑\/↓|^\[hc\]/i;
const BULLET = /^[⏺●•✻✳⎿]\s*/;
const TEST_CMD =
  /(^|[\s;&|(])((npm|pnpm|yarn|bun)\s+(run\s+)?test\b|pytest\b|vitest\b|jest\b|cargo\s+(nextest\s+run|test)\b|go\s+test\b|nix\s+flake\s+check\b)/;
const SEARCH_CMD = /^(rg|grep|egrep|fgrep|fd|find)\b/;
const READ_CMD = /^(cat|head|tail|ls|sed\s+-n)\b/;

function oneLine(s, max) {
  const t = String(s ?? "").replace(/\s+/g, " ").trim();
  return t.length > max ? t.slice(0, max - 1) + "…" : t;
}

function firstLine(s, max) {
  return oneLine(String(s ?? "").trim().split("\n")[0], max);
}

function shortPath(p) {
  const parts = String(p ?? "").split("/").filter(Boolean);
  return parts.slice(-2).join("/");
}

function parseJson(s) {
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
}

function time(ts) {
  const t = Date.parse(ts);
  return Number.isFinite(t) ? t : null;
}

// Drops leading `cd dir &&` hops so the real command gets classified.
function stripCd(cmd) {
  let c = cmd.trim();
  for (let m; (m = c.match(/^cd\s+("[^"]*"|'[^']*'|\S+)\s*(&&|;)\s*/)); ) c = c.slice(m[0].length);
  return c;
}

function commitMessage(cmd) {
  const heredoc = cmd.match(/-m\s+"?\$\(cat\s+<<-?\s*['"]?(\w+)['"]?\s*\n([\s\S]*?)\n\s*\1/);
  if (heredoc) return heredoc[2].trim().split("\n")[0];
  const m = cmd.match(/\s-[a-zA-Z]*m\s*(?:"((?:[^"\\]|\\.)*)"|'([^']*)'|(\S+))/);
  return m ? (m[1] ?? m[2] ?? m[3]).replace(/\\(.)/g, "$1").split("\n")[0] : null;
}

function shellStep(command) {
  const cmd = stripCd(String(command ?? ""));
  if (TEST_CMD.test(cmd)) return { kind: "T", label: "Test: " + firstLine(cmd, 60) };
  if (/\bgit\s+commit\b/.test(cmd)) {
    const msg = commitMessage(cmd);
    if (msg) return { kind: "G", label: "Commit: " + oneLine(msg, 72) };
  }
  if (/\bgit\s+push\b/.test(cmd)) return { kind: "G", label: "Git push" };
  if (SEARCH_CMD.test(cmd)) return { kind: "S", label: firstLine(cmd, 80) };
  if (READ_CMD.test(cmd)) return { kind: "R", label: firstLine(cmd, 80) };
  return { kind: "$", label: "$ " + firstLine(cmd, 80) };
}

// Codex shell args: an argv array or a string; unwraps `bash -lc "<cmd>"`.
function shellCommand(command) {
  if (Array.isArray(command)) {
    const shell = /(^|\/)(ba|z|da)?sh$/.test(command[0] ?? "");
    if (shell && /^-l?c$|^-cl$/.test(command[1] ?? "") && command.length >= 3) return String(command[2]);
    return command.join(" ");
  }
  const s = String(command ?? "");
  const m = s.match(/^(?:\/\S*\/)?(?:ba|z|da)?sh\s+-l?c\s+(?:"((?:[^"\\]|\\.)*)"|'([^']*)')\s*$/);
  return m ? (m[1] !== undefined ? m[1].replace(/\\(.)/g, "$1") : m[2]) : s;
}

function patchStep(patch) {
  const text = String(patch ?? "");
  const file = text.match(/^\*\*\* (?:Update|Add|Delete) File: (.+)$/m);
  const added = text.split("\n").filter((l) => l.startsWith("+") && !l.startsWith("+++")).length;
  return { kind: "E", label: `Edit ${file ? shortPath(file[1].trim()) : "files"} +${added}` };
}

export function toolLabel(name, input) {
  const i = input && typeof input === "object" ? input : {};
  switch (name) {
    case "Read":
      return { kind: "R", label: "Read " + shortPath(i.file_path ?? i.path) };
    case "Edit":
    case "MultiEdit":
    case "NotebookEdit":
      return { kind: "E", label: "Edit " + shortPath(i.file_path ?? i.notebook_path ?? i.path) };
    case "Write":
      return { kind: "W", label: "Write " + shortPath(i.file_path ?? i.path) };
    case "Bash":
    case "shell":
    case "local_shell":
    case "exec_command":
    case "shell_command":
      return shellStep(shellCommand(i.command ?? i.cmd ?? ""));
    case "apply_patch":
      return patchStep(typeof input === "string" ? input : i.input ?? i.patch);
    case "Grep":
      return { kind: "S", label: oneLine("Grep " + (i.pattern ?? "") + (i.path ? " in " + shortPath(i.path) : ""), 80) };
    case "Glob":
      return { kind: "S", label: oneLine("Glob " + (i.pattern ?? ""), 80) };
    case "WebFetch":
      return { kind: "F", label: oneLine("Fetch " + (i.url ?? ""), 80) };
    case "WebSearch":
    case "web_search":
      return { kind: "F", label: oneLine("Search " + (i.query ?? ""), 80) };
    case "Task":
    case "Agent":
    case "spawn_agent":
      return { kind: "A", label: oneLine("Agent: " + (i.description ?? i.subagent_type ?? i.task_name ?? i.message ?? ""), 80) };
    case "TodoWrite":
    case "update_plan":
      return { kind: "·", label: "Update todos" };
  }
  const mcp = /^mcp__(.+?)__(.+)$/.exec(name ?? "");
  if (mcp) return { kind: "M", label: `${mcp[1]}: ${mcp[2]}` };
  return { kind: "·", label: oneLine(name ?? "tool", 80) };
}

function jsonLines(text) {
  const lines = String(text ?? "").split("\n");
  lines.shift(); // the tail cut the first line
  const out = [];
  for (const line of lines) {
    if (!line.trim()) continue;
    const obj = parseJson(line);
    if (obj && typeof obj === "object") out.push(obj);
  }
  return out;
}

// Steps keyed by call id; unresolved ones stay "running" (probe() settles them).
function stepLog() {
  const steps = [];
  const byId = new Map();
  return {
    use(id, at, { kind, label }) {
      const step = { at, kind, label, dur: null, state: "running" };
      steps.push(step);
      if (id) byId.set(id, step);
    },
    result(id, at, error) {
      const step = byId.get(id);
      if (!step || step.state !== "running") return;
      step.state = error ? "error" : "done";
      if (at != null && step.at != null) step.dur = Math.max(0, at - step.at);
    },
    finish(asked, said) {
      const last = steps.slice(-MAX_STEPS);
      const open = last.length && last[last.length - 1].state === "running" ? last[last.length - 1] : null;
      return { asked, said, pending: open ? open.label : null, steps: last };
    },
  };
}

function claudePrompt(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content) || content.some((b) => b?.type === "tool_result")) return null;
  const text = content.find((b) => b?.type === "text" && typeof b.text === "string" && !b.text.trimStart().startsWith("<"));
  return text ? text.text : null;
}

export function parseClaude(text) {
  const log = stepLog();
  let asked = null;
  let said = null;
  for (const line of jsonLines(text)) {
    if (line.isSidechain || !line.message) continue;
    const at = time(line.timestamp);
    const content = line.message.content;
    if (line.type === "assistant" && Array.isArray(content)) {
      for (const block of content) {
        if (block?.type === "tool_use") log.use(block.id, at, toolLabel(block.name, block.input));
        else if (block?.type === "text" && block.text?.trim()) said = oneLine(block.text, 200);
      }
    } else if (line.type === "user") {
      if (Array.isArray(content)) {
        for (const block of content) {
          if (block?.type === "tool_result") log.result(block.tool_use_id, at, block.is_error === true);
        }
      }
      if (line.isMeta) continue;
      const prompt = claudePrompt(content);
      if (prompt && prompt.trim() && !prompt.trimStart().startsWith("<")) asked = oneLine(prompt, 200);
    }
  }
  return log.finish(asked, said);
}

function outputText(output) {
  if (typeof output === "string") return output;
  if (Array.isArray(output)) return output.map((b) => (typeof b === "string" ? b : b?.text ?? "")).join("\n");
  if (output && typeof output === "object") return JSON.stringify(output);
  return "";
}

function exitCode(output) {
  const text = outputText(output);
  const m = text.match(/"exit_code"\s*:\s*(-?\d+)/) ?? text.match(/^Exit code:\s*(-?\d+)/m);
  return m ? Number(m[1]) : 0;
}

// Codex desktop wraps tools in a JS `exec` script: classify its first `tools.<name>(…)` call.
function execScriptStep(script) {
  const s = String(script ?? "");
  const call = s.match(/tools\.(\w+)\s*\(/);
  if (!call) return { kind: "·", label: "exec" };
  const rest = s.slice(call.index + call[0].length);
  const str = (re) => {
    const m = rest.match(re);
    return m ? parseJson('"' + m[1] + '"') ?? m[1] : null;
  };
  if (call[1] === "exec_command") {
    const cmd = str(/["']?cmd["']?\s*:\s*"((?:[^"\\]|\\.)*)"/);
    if (cmd != null) return shellStep(cmd);
  }
  if (call[1] === "apply_patch") {
    const lit = s.match(/"((?:[^"\\]|\\.)*?\*\*\* Begin Patch(?:[^"\\]|\\.)*)"|`([^`]*\*\*\* Begin Patch[^`]*)`/);
    return patchStep(lit ? lit[2] ?? parseJson('"' + lit[1] + '"') ?? lit[1] : "");
  }
  if (call[1] === "web__run") return { kind: "F", label: "Web" };
  return toolLabel(call[1], null);
}

function codexCall(p) {
  if (p.type === "local_shell_call") return shellStep(shellCommand(p.action?.command));
  if (p.type === "custom_tool_call") {
    if (p.name === "exec") return execScriptStep(p.input);
    return toolLabel(p.name, p.name === "apply_patch" ? String(p.input ?? "") : parseJson(p.input) ?? { input: p.input });
  }
  const args = typeof p.arguments === "string" ? parseJson(p.arguments) ?? { input: p.arguments } : p.arguments;
  return toolLabel(p.name, args);
}

function codexText(content, kind) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return null;
  const texts = content.filter((b) => b?.type === kind && typeof b.text === "string").map((b) => b.text);
  return texts.length ? texts : null;
}

export function parseCodex(text) {
  const log = stepLog();
  let asked = null;
  let said = null;
  for (const line of jsonLines(text)) {
    if (line.type !== "response_item" || !line.payload || typeof line.payload !== "object") continue;
    const p = line.payload;
    const at = time(line.timestamp);
    switch (p.type) {
      case "function_call":
      case "custom_tool_call":
      case "local_shell_call":
        log.use(p.call_id ?? p.id, at, codexCall(p));
        break;
      case "function_call_output":
      case "custom_tool_call_output":
      case "local_shell_call_output":
        log.result(p.call_id ?? p.id, at, exitCode(p.output) !== 0);
        break;
      case "message": {
        if (p.role === "user") {
          const texts = codexText(p.content, "input_text");
          const prompt = [].concat(texts ?? []).filter((t) => {
            const s = t.trimStart();
            return s && !s.startsWith("<") && !s.startsWith("# AGENTS.md instructions");
          }).pop();
          if (prompt) asked = oneLine(prompt, 200);
        } else if (p.role === "assistant") {
          const texts = [].concat(codexText(p.content, "output_text") ?? []).filter((t) => t.trim());
          if (texts.length) said = oneLine(texts[texts.length - 1], 200);
        }
        break;
      }
    }
  }
  return log.finish(asked, said);
}

export function screenLine(text) {
  let best = null;
  let bullet = null;
  for (const raw of String(text ?? "").split("\n")) {
    if (BOX_ONLY.test(raw)) continue;
    const line = raw.replace(BOX_EDGE, "").trim();
    if (!line || BOX_ONLY.test(line) || PROMPT.test(line) || KEY_HINT.test(line)) continue;
    best = line;
    if (BULLET.test(line)) bullet = line;
  }
  const pick = bullet ?? best;
  return pick ? oneLine(pick.replace(BULLET, ""), 200) : "";
}

function agentKind(agent) {
  const names = [agent?.app, agent?.program?.key].filter((s) => typeof s === "string");
  if (names.some((s) => /claude/i.test(s))) return "claude";
  if (names.some((s) => /codex/i.test(s))) return "codex";
  return "screen";
}

async function readLog(kind, cwd) {
  const root = home();
  const args =
    kind === "claude"
      ? [CLAUDE_SCRIPT, root + "/.claude/projects/" + cwd.replace(/[^a-zA-Z0-9]/g, "-")]
      : [CODEX_SCRIPT, root + "/.codex/sessions", JSON.stringify(cwd)];
  try {
    const r = await exec("sh", ["-c", args[0], "sh", ...args.slice(1)], { timeout: PROBE_TIMEOUT });
    return r.code === 0 && r.stdout ? r.stdout : null;
  } catch {
    return null;
  }
}

async function readScreen(address) {
  try {
    const r = await hc(["read", address, "--lines", "40"]);
    return screenLine(r.stdout);
  } catch {
    return "";
  }
}

function settle(steps, status) {
  steps.forEach((step, i) => {
    if (step.state !== "running") return;
    const last = i === steps.length - 1;
    step.state = last && status === "working" ? "running" : last && status === "blocked" ? "waiting" : "done";
  });
}

function titleText(title) {
  return String(title ?? "").replace(/^[^\p{L}\p{N}]+/u, "").trim();
}

export async function probe(agent, cwd, shared) {
  try {
    const address = String(agent?.address ?? "");
    const status = agent?.status;
    let kind = agentKind(agent);
    if (address.includes("/") || shared === true || !cwd) kind = "screen";
    let parsed = null;
    if (kind !== "screen") {
      const text = await readLog(kind, cwd);
      if (text) {
        try {
          parsed = kind === "claude" ? parseClaude(text) : parseCodex(text);
        } catch {
          parsed = null;
        }
      }
      if (!parsed) kind = "screen";
    }
    const { asked = null, said = null, pending = null, steps = [] } = parsed ?? {};
    settle(steps, status);
    let now;
    if (status === "blocked") {
      now = pending ? "Asks to run · " + pending : await readScreen(address);
    } else if (status === "working") {
      let running = null;
      for (const s of steps) if (s.state === "running") running = s;
      now = running?.label ?? steps[steps.length - 1]?.label ?? (await readScreen(address));
    } else {
      now = titleText(agent?.title) || said || asked || "";
    }
    return { source: kind, now, asked, said, pending, steps };
  } catch {
    return { source: "screen", now: "", asked: null, said: null, pending: null, steps: [] };
  }
}
