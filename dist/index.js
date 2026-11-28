// @bun
// src/index.ts
import { appendFile } from "fs/promises";
import { Plugin } from "@opencode/plugin";
// package.json
var version = "0.4.3";

// src/copies.ts
var REGISTRY = Symbol.for("opencode-lodestar.copies");
function joinCopies(scope = globalThis, own = version) {
  const holder = scope;
  const registry = holder[REGISTRY] ??= { copies: new Set, next: 0 };
  const self = { version: own, order: registry.next++ };
  registry.copies.add(self);
  return {
    leads: () => leader(registry.copies) === self,
    leave: () => void registry.copies.delete(self)
  };
}
function leader(copies) {
  let best;
  for (const copy of copies) {
    if (!best)
      best = copy;
    else {
      const newer = compareVersions(copy.version, best.version);
      if (newer > 0 || newer === 0 && copy.order > best.order)
        best = copy;
    }
  }
  return best;
}
function compareVersions(a, b) {
  const parse = (value) => {
    const [core = "", pre] = value.split("-", 2);
    return { parts: core.split(".").map((part) => Number.parseInt(part, 10) || 0), pre };
  };
  const left = parse(a);
  const right = parse(b);
  for (let index = 0;index < 3; index++) {
    const difference = (left.parts[index] ?? 0) - (right.parts[index] ?? 0);
    if (difference !== 0)
      return Math.sign(difference);
  }
  if (left.pre === right.pre)
    return 0;
  if (left.pre === undefined)
    return 1;
  if (right.pre === undefined)
    return -1;
  return left.pre.localeCompare(right.pre, "en", { numeric: true });
}

// src/files.ts
import { readFile, stat } from "fs/promises";
import path from "path";

// src/limits.ts
var RESTORE_TASK_TOKENS = 3000;
var RESTORE_REQUESTS = 3;
var RESTORE_REQUEST_TOKENS = 1000;
var REQUEST_CHARS = 16000;
var CALLS_KEPT = 5;
var TEST_TAIL_LINES = 20;
var TEST_TAIL_CHARS = 2000;
var RESTORE_DIFF_TOKENS = 3000;
var RESTORE_DIFF_CONTEXT = 10;
var RESTORE_STATUS_LINES = 20;
var RESTORE_READ_FILES = 3;
var RESTORE_READ_TOKENS = 1200;
var RANGES_KEPT = 4;
var RESTORE_LINE_CHARS = 1000;
var RESTORE_FILES = 5;
var RESTORE_OTHER_FILES = 20;
var RESTORE_FILE_TOKENS = 5000;
var RESTORE_SKILL_TOKENS = 5000;
var RESTORE_SKILLS_TOTAL = 25000;
var RESTORE_PLAN_TOKENS = 5000;
var RESTORE_SHARE = 0.2;
var RESTORE_MIN_TOKENS = 3000;
var RESTORE_MAX_TOKENS = 40000;
var RESTORE_RECENT_SHARE = 0.1;
var RESTORE_RECENT_TOKENS = 20000;
var RECENT_CHARS = 1e5;
var RECENT_STEP_CHARS = 8000;
var QUICK_REPEAT_CALLS = 5;
var RECITE_AFTER_TOOL_CALLS = 8;
var STALE_CHECK_FILES = 50;
var SHELL_RUNS_KEPT = 20;
var SHELL_RUN_SLACK_MS = 2000;
var PROGRESS_NOTES = 3;
var PROGRESS_NOTE_CHARS = 600;

// src/files.ts
var EDIT_TOOLS = new Set(["edit", "write", "multiedit"]);
var SHELL_TOOLS = new Set(["shell", "bash"]);
var MAX_RECORDS = 200;
async function diskState(file) {
  try {
    const info = await stat(file);
    return info.isFile() ? { mtimeMs: info.mtimeMs, size: info.size } : undefined;
  } catch {
    return;
  }
}
async function readText(file) {
  try {
    return await readFile(file, "utf8");
  } catch {
    return;
  }
}
var lastUsed = (record) => Math.max(record.readAt ?? 0, record.editedAt ?? 0);
function contentText(content) {
  if (typeof content === "string")
    return content;
  if (!Array.isArray(content))
    return "";
  return content.flatMap((part) => part?.type === "text" && typeof part.text === "string" ? [part.text] : []).join(`
`);
}
function readRange(content) {
  const match = contentText(content).match(/^Read file .*, lines (\d+)-(\d+)/m);
  if (!match)
    return;
  const start = Number(match[1]);
  const end = Number(match[2]);
  return start >= 1 && end >= start ? [start, end] : undefined;
}
function addRange(ranges, range) {
  let [start, end] = range;
  const rest = [];
  for (const [from, to] of ranges ?? []) {
    if (from <= end + 1 && to >= start - 1) {
      start = Math.min(start, from);
      end = Math.max(end, to);
    } else
      rest.push([from, to]);
  }
  return [...rest, [start, end]].slice(-RANGES_KEPT);
}
function touchedFiles(tool, input, output, directory) {
  const resolve = (value) => typeof value === "string" && value ? path.resolve(directory, value) : undefined;
  const fields = input ?? {};
  const file = resolve(fields.path ?? fields.filePath);
  if (tool === "read" && file)
    return { read: [file], edited: [] };
  if (EDIT_TOOLS.has(tool) && file)
    return { read: [], edited: [file] };
  if (tool === "patch") {
    const applied = (output ?? {}).applied ?? [];
    const edited = applied.flatMap((item) => {
      const target = item.type === "delete" ? undefined : resolve(item.target);
      return target ? [target] : [];
    });
    return { read: [], edited };
  }
  return { read: [], edited: [] };
}
function recordShellRun(state, start, end) {
  state.shellRuns = [...state.shellRuns ?? [], { start, end }].slice(-SHELL_RUNS_KEPT);
}
async function recordTool(state, input) {
  const touched = touchedFiles(input.tool, input.input, input.output, input.directory);
  for (const [files, field] of [
    [touched.read, "readAt"],
    [touched.edited, "editedAt"]
  ]) {
    for (const file of files) {
      const record = state.files[file] ??= { path: file };
      record[field] = input.now;
      record.seen = await diskState(file);
      record.reported = undefined;
      const range = field === "readAt" ? readRange(input.content) : undefined;
      if (range)
        record.ranges = addRange(record.ranges, range);
    }
  }
  const records = Object.values(state.files);
  if (records.length > MAX_RECORDS) {
    for (const record of records.sort((a, b) => lastUsed(a) - lastUsed(b)).slice(0, records.length - MAX_RECORDS)) {
      delete state.files[record.path];
    }
  }
  return touched.read.length + touched.edited.length > 0;
}

// src/tokens.ts
var estimateTokens = (text) => Math.ceil(text.length / 4);
function keepStart(text, tokens) {
  const limit = tokens * 4;
  return text.length <= limit ? text : `${text.slice(0, limit)}
[\u2026 cut to about ${tokens} tokens]`;
}
function keepEnds(text, tokens) {
  const limit = tokens * 4;
  if (text.length <= limit)
    return text;
  const half = Math.floor(limit / 2);
  return `${text.slice(0, half)}
[\u2026 about ${estimateTokens(text.slice(half, -half))} tokens left out \u2026]
${text.slice(-half)}`;
}
function promptTokens(tokens) {
  const usage = tokens;
  if (typeof usage?.input !== "number")
    return;
  const read = typeof usage.cache?.read === "number" ? usage.cache.read : 0;
  const write = typeof usage.cache?.write === "number" ? usage.cache.write : 0;
  return usage.input + read + write;
}

// src/messages.ts
var CHECKPOINT = "<conversation-checkpoint>";
function contentTokens(messages) {
  return estimateTokens(JSON.stringify(messages.map((message) => message.content)));
}
function systemTokens(system) {
  if (!Array.isArray(system))
    return estimateTokens(JSON.stringify(system ?? []));
  return system.reduce((sum, part) => {
    const text = part?.text;
    return sum + (typeof text === "string" ? estimateTokens(text) : estimateTokens(JSON.stringify(part ?? "")));
  }, 0);
}
function requestTokens(request) {
  return systemTokens(request.system) + estimateTokens(JSON.stringify(request.tools ?? {})) + contentTokens(request.messages);
}
function promptSize(request, measured, measuredID) {
  if (measured === undefined)
    return requestTokens(request);
  const messages = request.messages;
  const counted = measuredID === undefined ? -1 : messages.findIndex((message) => message.id === measuredID);
  const reply = counted >= 0 ? counted : messages.findLastIndex((message) => message.role === "assistant");
  return measured + (reply < 0 ? 0 : contentTokens(messages.slice(reply)));
}
function parts(message) {
  const content = message.content;
  if (typeof content === "string")
    return [{ type: "text", text: content }];
  return Array.isArray(content) ? content : [];
}
function textOf(message) {
  return parts(message).flatMap((part) => part.type === "text" && typeof part.text === "string" ? [part.text] : []).join(`
`);
}
function checkpointIndex(messages) {
  return messages.findLastIndex((message) => message.role === "user" && textOf(message).startsWith(CHECKPOINT));
}
function userMessage(messages, text) {
  const parts = [{ type: "text", text }];
  const host = messages[0]?.constructor;
  if (typeof host?.user === "function")
    return host.user(text);
  const sample = messages.find((message) => message.role === "user");
  const own = sample?.constructor;
  if (typeof own === "function" && own !== Object) {
    try {
      const made = new own({ role: "user", content: parts });
      if (made.role === "user")
        return made;
    } catch {}
  }
  if (messages.some((message) => ("metadata" in message)))
    return { role: "user", content: parts, metadata: {} };
  return;
}
var NOTICE = /^lodestar (is (on|off)\.|did not understand)/;
function removeNotices(messages) {
  for (let index = messages.length - 1;index >= 0; index--) {
    const text = textOf(messages[index]);
    if (text.length < 300 && NOTICE.test(text))
      messages.splice(index, 1);
  }
}
function insertNearEnd(messages, message, notBefore = 0) {
  const at = messages.at(-1)?.role === "user" ? messages.length - 1 : messages.length;
  messages.splice(Math.max(at, notBefore), 0, message);
}

// src/reminders.ts
import path2 from "path";
function recitation(state) {
  if (state.toolStreak < RECITE_AFTER_TOOL_CALLS || state.recited)
    return;
  return `<lodestar-reminder>You have made ${state.toolStreak} tool calls since you last wrote to the user. Before your next tool call, write one or two sentences: what is done so far, and what you will do next. Then carry on in the same response.</lodestar-reminder>`;
}
var duringShell = (state, time) => (state.shellRuns ?? []).some((run) => time >= run.start - SHELL_RUN_SLACK_MS && time <= run.end + SHELL_RUN_SLACK_MS);
async function staleFiles(state) {
  const records = Object.values(state.files).filter((record) => record.seen).sort((a, b) => lastUsed(b) - lastUsed(a)).slice(0, STALE_CHECK_FILES);
  const changed = [];
  const deleted = [];
  for (const record of records) {
    const seen = record.seen;
    if (!seen)
      continue;
    const now = await diskState(record.path);
    if (!now) {
      if (record.reported !== "deleted") {
        if (!(state.shellRuns ?? []).some((run) => run.end >= lastUsed(record)))
          deleted.push(record.path);
        record.reported = "deleted";
      }
      continue;
    }
    if (now.mtimeMs === seen.mtimeMs && now.size === seen.size)
      continue;
    if (duringShell(state, now.mtimeMs)) {
      record.seen = now;
      continue;
    }
    const reported = record.reported;
    if (reported && reported !== "deleted" && reported.mtimeMs === now.mtimeMs && reported.size === now.size)
      continue;
    changed.push(record.path);
    record.reported = now;
  }
  return { changed, deleted };
}
function staleNotice(state, files) {
  if (files.changed.length === 0 && files.deleted.length === 0)
    return;
  const relative = (file) => state.directory ? path2.relative(state.directory, file) || file : file;
  const lines = [
    ...files.changed.length > 0 ? [`These files changed on disk after you last read or edited them: ${files.changed.map(relative).join(", ")}. Read them again before you edit them.`] : [],
    ...files.deleted.length > 0 ? [`These files were deleted: ${files.deleted.map(relative).join(", ")}.`] : []
  ];
  return `<lodestar-reminder>${lines.join(" ")}</lodestar-reminder>`;
}

// src/restore.ts
import { createHash } from "crypto";
import { homedir } from "os";
import path4 from "path";

// src/changes.ts
import { execFile } from "child_process";
import { realpath } from "fs/promises";
import path3 from "path";
var GIT_TIMEOUT_MS = 5000;
function git(directory, args) {
  return new Promise((resolve) => {
    execFile("git", ["-c", "core.quotepath=off", ...args], {
      cwd: directory,
      timeout: GIT_TIMEOUT_MS,
      maxBuffer: 8 * 1024 * 1024,
      env: { ...process.env, GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" }
    }, (error, stdout) => resolve(error ? undefined : stdout));
  });
}
async function inside(root, file) {
  const real = await realpath(file).catch(() => realpath(path3.dirname(file)).then((directory) => path3.join(directory, path3.basename(file)), () => {
    return;
  }));
  if (!real)
    return;
  const relative = path3.relative(root, real);
  return relative && !relative.startsWith("..") && !path3.isAbsolute(relative) ? relative : undefined;
}
async function changesOf(directory, files, context) {
  const top = (await git(directory, ["rev-parse", "--show-toplevel"]))?.trim();
  if (!top)
    return;
  const root = await realpath(top).catch(() => top);
  const located = await Promise.all(files.map(async (file) => ({ file, relative: await inside(root, file) })));
  const tracked = new Map(located.flatMap(({ file, relative }) => relative ? [[relative, file]] : []));
  const specs = [...tracked.keys()].map((relative) => `:(literal)${relative}`);
  const diffs = new Map;
  if (specs.length > 0) {
    const hasHead = await git(root, ["rev-parse", "--verify", "-q", "HEAD"]) !== undefined;
    const diff = await git(root, [
      "diff",
      ...hasHead ? ["HEAD"] : [],
      `-U${context}`,
      "--no-color",
      "--no-ext-diff",
      "--no-textconv",
      "--",
      ...specs
    ]);
    for (const chunk of (diff ?? "").split(/^(?=diff --git )/m)) {
      const name = chunk.match(/^\+\+\+ b\/(.*)$/m)?.[1] ?? chunk.match(/^--- a\/(.*)$/m)?.[1];
      const file = name === undefined ? undefined : tracked.get(name);
      if (file && chunk.trim())
        diffs.set(file, chunk.trimEnd());
    }
  }
  const status = (await git(root, ["status", "--short", "--untracked-files=normal"]) ?? "").split(`
`).filter(Boolean);
  return { diffs, status };
}

// src/restore.ts
var PLAN_DIR = path4.join(homedir(), ".opencode", "plan");
function windowOf(limit, fallback) {
  const input = limit?.input || 0;
  const context = limit?.context || 0;
  return (input && context ? Math.min(input, context) : input || context) || fallback;
}
function restoreBudget(room, window) {
  const fromRoom = Math.max(RESTORE_MIN_TOKENS, RESTORE_SHARE * (room ?? 0));
  return Math.floor(Math.min(RESTORE_MAX_TOKENS, RESTORE_SHARE * window, fromRoom));
}
var numbered = (lines, first = 1) => lines.map((line, index) => `${first + index}: ${line.length > RESTORE_LINE_CHARS ? `${line.slice(0, RESTORE_LINE_CHARS)}\u2026` : line}`).join(`
`);
var linesOf = (text) => (text.endsWith(`
`) ? text.slice(0, -1) : text).split(`
`);
function fenced(text, language = "") {
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  const fence = "`".repeat(Math.max(3, longest + 1));
  return `${fence}${language}
${text}
${fence}`;
}
var normalize = (text) => text.replace(/\s+/g, " ").trim();
var isPlan = (record) => record.path.startsWith(PLAN_DIR + path4.sep);
var OPENING = "<restored-context>";
var CARRY_ON = "The conversation was compacted. Carry on from where you left off; don't start the task over, and if the work is already done, say so briefly instead of inventing more.";
var FROM_DISK = " The code and changes below were read from disk right after the compaction, so you don't need to read them again unless they change.";
var NOT_EVERYTHING = "This is only what you used recently, not the whole project. Before a change that may reach other files, such as a rename, search the code for every place it affects.";
var BEFORE_FINISHING = ["", "Before you finish:", "- Check your changes against each point of the user's request.", "- Run the tests that cover your changes."];
var CLOSING = "</restored-context>";
async function buildRestoration(state, window, summaryKey, visible = "", base = 0) {
  const room = Math.max(0, (state.compactedTokens ?? 0) - base);
  const total = restoreBudget(room, window);
  const anyEdited = Object.values(state.files).some((record) => record.editedAt && !isPlan(record));
  const frame = [OPENING, CARRY_ON + FROM_DISK, NOT_EVERYTHING, "", "", ...anyEdited ? BEFORE_FINISHING : [], CLOSING].join(`
`);
  let budget = total - estimateTokens(frame);
  const sections = [];
  const sizes = {};
  const take = (name, text) => {
    const tokens = estimateTokens(text);
    if (tokens > budget)
      return false;
    budget -= tokens;
    sections.push(text);
    sizes[name] = tokens;
    return true;
  };
  const relative = (file) => state.directory ? path4.relative(state.directory, file) || file : file;
  const shown = new Set;
  const restored = new Set;
  const present = normalize(visible);
  const [first, ...later] = state.requests ?? [];
  const missing = later.filter((request) => !present.includes(normalize(request)));
  const taskSection = (firstTokens) => {
    const parts = [];
    if (first && !present.includes(normalize(first))) {
      parts.push(`The user's request, word for word. Where the summary leaves out a detail, it is here.

${fenced(keepEnds(first, firstTokens))}`);
    }
    if (missing.length > 0) {
      parts.push(`${parts.length > 0 ? "The user's later messages" : "The user's latest messages"}, oldest first:

${missing.map((request) => fenced(keepEnds(request, RESTORE_REQUEST_TOKENS))).join(`

`)}`);
    }
    return parts.length > 0 ? `## Your task

${parts.join(`

`)}` : undefined;
  };
  const task = taskSection(RESTORE_TASK_TOKENS);
  if (task && !take("task", task)) {
    const over = estimateTokens(task) - budget;
    const shorter = taskSection(Math.max(100, Math.min(RESTORE_TASK_TOKENS, estimateTokens(first ?? "")) - over - 50));
    if (shorter)
      take("task", shorter);
  }
  const work = [];
  const keptRecent = /<recent-context>\s*\S/.test(visible);
  const steps = state.lean || keptRecent ? [] : latestSteps(state.recent ?? [], recentBudget(room, budget));
  if (steps.length > 0) {
    work.push(`Your last steps, oldest first, with what they returned:

${steps.map(renderStep).join(`

`)}`);
  } else if (state.calls?.length) {
    work.push(`Your last tool calls, oldest first:

${state.calls.map((call) => `- ${call.what}${call.outcome ? `: ${call.outcome}` : ""}`).join(`
`)}`);
  }
  const test = state.lastTest;
  if (test && !steps.some((step) => step.text && step.what.includes(test.command.slice(0, 60)))) {
    const ending = test.exit === undefined ? "" : `, which ended with exit ${test.exit}`;
    work.push(`Your latest test run was \`${test.command}\`${ending}. The end of its output:

${fenced(test.tail || "(no output)")}`);
  }
  if (work.length > 0)
    take("state", `## Where you left off

${work.join(`

`)}`);
  const records = Object.values(state.files);
  const edited = records.filter((record) => record.editedAt && !isPlan(record)).sort((a, b) => (b.editedAt ?? 0) - (a.editedAt ?? 0));
  if (edited.length > 0 && !state.lean) {
    const changes = await describeChanges(state, edited, relative, budget);
    if (changes && take("changes", changes.text)) {
      for (const file of changes.files) {
        shown.add(file);
        restored.add(file);
      }
    }
  }
  const reading = [];
  const readingFiles = [];
  for (const record of records.filter((record) => !record.editedAt && record.ranges?.length && !isPlan(record)).sort((a, b) => lastUsed(b) - lastUsed(a))) {
    if (state.lean || reading.length >= RESTORE_READ_FILES)
      break;
    const text = await readText(record.path);
    if (text === undefined)
      continue;
    const lines = linesOf(text);
    const chosen = [];
    let tokens = 0;
    for (const [start, end] of [...record.ranges ?? []].reverse()) {
      if (start > lines.length)
        continue;
      const size = estimateTokens(numbered(lines.slice(start - 1, Math.min(end, lines.length)), start));
      if (tokens + size > RESTORE_READ_TOKENS)
        break;
      tokens += size;
      chosen.push([start, Math.min(end, lines.length)]);
    }
    if (chosen.length === 0)
      continue;
    chosen.sort((a, b) => a[0] - b[0]);
    const label = chosen.map(([start, end]) => `${start}-${end}`).join(", ");
    const body = chosen.map(([start, end]) => fenced(numbered(lines.slice(start - 1, end), start))).join(`

`);
    reading.push(`### ${relative(record.path)}, lines ${label}

${body}`);
    readingFiles.push(record.path);
  }
  for (let count = reading.length;count > 0; count--) {
    const intro = `## Code you were reading

The parts of these files you read last, as they are on disk now, with line numbers.`;
    if (!take("reading", `${intro}

${reading.slice(0, count).join(`

`)}`))
      continue;
    for (const file of readingFiles.slice(0, count)) {
      shown.add(file);
      restored.add(file);
    }
    break;
  }
  if (state.notes.length > 0 && !state.lean)
    take("notes", `## Your latest progress notes

${state.notes.map((note) => `- ${note}`).join(`
`)}`);
  const planRecord = records.filter((record) => record.editedAt && isPlan(record)).sort((a, b) => lastUsed(b) - lastUsed(a))[0];
  const planText = planRecord && await readText(planRecord.path);
  if (planRecord && planText && !state.lean)
    take("plan", `## Plan (${planRecord.path})

${keepStart(planText, RESTORE_PLAN_TOKENS)}`);
  const others = [];
  for (const record of records.filter((record) => !shown.has(record.path) && !isPlan(record)).sort((a, b) => lastUsed(b) - lastUsed(a))) {
    if (others.length >= RESTORE_OTHER_FILES)
      break;
    if (await diskState(record.path))
      others.push(record);
  }
  if (others.length > 0) {
    take("others", `## Other files you used earlier

Only their paths are kept. Open one when your next step needs something from it; you don't need to read them all again.

${groupByDirectory(others, relative)}`);
  }
  const skillSections = [];
  let skillBudget = Math.min(RESTORE_SKILLS_TOTAL, budget);
  for (const skill of state.lean ? [] : Object.values(state.skills).sort((a, b) => b.at - a.at)) {
    const body = `### Skill: ${skill.name}

${keepStart(skill.text, RESTORE_SKILL_TOKENS)}`;
    const tokens = estimateTokens(body);
    if (tokens > skillBudget)
      break;
    skillBudget -= tokens;
    skillSections.push(body);
  }
  if (skillSections.length > 0) {
    take("skills", `## Skills you loaded earlier

Their instructions still apply. You already ran them for the request that loaded them, so don't run them again for that request.

${skillSections.join(`

`)}`);
  }
  if (sections.length === 0)
    return;
  const text = [
    OPENING,
    CARRY_ON + (restored.size > 0 ? FROM_DISK : ""),
    NOT_EVERYTHING,
    "",
    sections.join(`

`),
    ...edited.length > 0 ? BEFORE_FINISHING : [],
    CLOSING
  ].join(`
`);
  return {
    text,
    tokens: estimateTokens(text),
    at: Date.now(),
    summaryKey,
    sections: sizes,
    budget: total,
    room,
    files: {
      restored: [...restored].map(relative),
      listed: sizes.others === undefined ? [] : others.map((record) => relative(record.path))
    }
  };
}
function recentBudget(room, left) {
  return Math.floor(Math.min(RESTORE_RECENT_TOKENS, RESTORE_RECENT_SHARE * room, left / 2));
}
function latestSteps(recent, budget) {
  const chosen = [];
  let used = 0;
  for (const step of [...recent].reverse()) {
    if (step.tool === "read")
      continue;
    const tokens = estimateTokens(renderStep(step));
    if (used + tokens > budget)
      break;
    used += tokens;
    chosen.unshift(step);
  }
  return chosen;
}
function renderStep(step) {
  const line = step.what === "You wrote" ? "- You wrote:" : `- ${step.what}${step.outcome ? `: ${step.outcome}` : ""}`;
  return step.text ? `${line}

${fenced(step.text)}` : line;
}
function groupByDirectory(records, relative) {
  const folders = new Map;
  for (const record of records) {
    const file = relative(record.path);
    const folder = path4.dirname(file);
    const mark = record.editedAt ? record.readAt ? "read, changed" : "changed" : "read";
    folders.set(folder, [...folders.get(folder) ?? [], `${path4.basename(file)} (${mark})`]);
  }
  return [...folders].map(([folder, names]) => `- ${folder === "." ? "" : `${folder}/: `}${names.join(", ")}`).join(`
`);
}
async function describeChanges(state, edited, relative, limit) {
  const parts = [];
  const restored = [];
  let room = limit - 200;
  const whole = [];
  const large = [];
  for (const record of edited.slice(0, RESTORE_FILES)) {
    const text = await readText(record.path);
    if (text === undefined)
      continue;
    const content = numbered(linesOf(text));
    const tokens = estimateTokens(content);
    if (tokens <= RESTORE_FILE_TOKENS && tokens <= room) {
      room -= tokens;
      whole.push(`### ${relative(record.path)}

${fenced(content)}`);
      restored.push(record.path);
    } else
      large.push(record.path);
  }
  if (whole.length > 0)
    parts.push(`Their current contents, with line numbers:

${whole.join(`

`)}`);
  const directory = state.directory ?? process.cwd();
  let context = RESTORE_DIFF_CONTEXT;
  let changes = await changesOf(directory, large, context);
  const size = (diffs) => estimateTokens([...diffs.values()].join(`
`));
  if (changes && size(changes.diffs) > RESTORE_DIFF_TOKENS) {
    context = 3;
    changes = await changesOf(directory, large, context) ?? changes;
  }
  const diffs = [];
  let budget = Math.min(RESTORE_DIFF_TOKENS, room);
  for (const file of large) {
    const diff = changes?.diffs.get(file);
    if (!diff || estimateTokens(diff) > budget)
      continue;
    budget -= estimateTokens(diff);
    room -= estimateTokens(diff);
    diffs.push(diff);
    restored.push(file);
  }
  if (diffs.length > 0) {
    parts.push(`Too large to show whole, so here is \`git diff HEAD\` with ${context} lines of context:

${fenced(diffs.join(`
`), "diff")}`);
  }
  const left = large.filter((file) => !restored.includes(file));
  if (left.length > 0)
    parts.push(`Also changed, too large to show here: ${left.map(relative).join(", ")}. Read them again when you need them.`);
  if (changes && changes.status.length > 0) {
    const lines = changes.status.slice(0, RESTORE_STATUS_LINES);
    const more = changes.status.length - lines.length;
    const status = `\`git status --short\`:

${fenced(lines.join(`
`) + (more > 0 ? `
\u2026 and ${more} more` : ""))}`;
    if (estimateTokens(status) <= room)
      parts.push(status);
  }
  if (parts.length === 0)
    return;
  return { text: `## Files you changed

${parts.join(`

`)}`, files: restored };
}
function describeRestoration(restoration) {
  const names = Object.keys(restoration.sections);
  return `lodestar restored ${names.length > 0 ? names.join(", ") : "nothing"} after compaction (~${Math.max(1, Math.round(restoration.tokens / 1000))}k tokens).`;
}
var summaryKeyOf = (summary) => createHash("sha256").update(summary.trim()).digest("hex");
function summaryFromCheckpoint(text) {
  const match = text.match(/<summary>\n([\s\S]*?)\n<\/summary>/);
  return match?.[1] ?? text;
}

// src/state.ts
var empty = () => ({ files: {}, notes: [], skills: {}, toolStreak: 0, recited: false });

class Store {
  storage;
  cache = new Map;
  loading = new Map;
  pending = new Map;
  constructor(storage) {
    this.storage = storage;
  }
  key(sessionID) {
    return `session/${sessionID}`;
  }
  async get(sessionID) {
    const cached = this.cache.get(sessionID);
    if (cached)
      return cached;
    let loading = this.loading.get(sessionID);
    if (!loading) {
      loading = this.storage.get(this.key(sessionID)).catch(() => {
        return;
      }).then((value) => {
        const state = { ...empty(), ...value ?? {} };
        this.cache.set(sessionID, state);
        this.loading.delete(sessionID);
        return state;
      });
      this.loading.set(sessionID, loading);
    }
    return loading;
  }
  save(sessionID) {
    clearTimeout(this.pending.get(sessionID));
    this.pending.set(sessionID, setTimeout(() => {
      this.pending.delete(sessionID);
      const state = this.cache.get(sessionID);
      if (state)
        this.storage.set(this.key(sessionID), JSON.parse(JSON.stringify(state))).catch(() => {});
    }, 200));
  }
  async remove(sessionID) {
    clearTimeout(this.pending.get(sessionID));
    this.pending.delete(sessionID);
    this.cache.delete(sessionID);
    await this.storage.remove(this.key(sessionID)).catch(() => {});
  }
}

// src/switch.ts
var KEY = "enabled";

class Switch {
  storage;
  configured;
  override;
  constructor(storage, configured) {
    this.storage = storage;
    this.configured = configured;
  }
  async load() {
    try {
      const saved = await this.storage.get(KEY);
      if (typeof saved === "boolean")
        this.override = saved;
    } catch {}
  }
  get on() {
    return this.override ?? this.configured ?? true;
  }
  get source() {
    return this.override !== undefined ? "command" : this.configured !== undefined ? "config" : "default";
  }
  async set(value) {
    this.override = value;
    await this.storage.set(KEY, value).catch(() => {});
  }
}
function configured(options) {
  const value = options?.enabled;
  return typeof value === "boolean" ? value : undefined;
}
function parseAction(text) {
  const word = text.trim().toLowerCase().split(/\s+/)[0] ?? "";
  if (word === "" || word === "status")
    return "status";
  if (word === "on" || word === "off")
    return word;
  return;
}
var USAGE = "lodestar did not understand that. Use /lodestar on, /lodestar off, or /lodestar status.";
function describe(state) {
  if (state.on)
    return "lodestar is on. It restores what you were working on after each compaction.";
  const how = state.source === "config" ? "`enabled` is false in its options. Run /lodestar on to turn it on" : "Run /lodestar on to turn it on again";
  return `lodestar is off. It records and restores nothing. ${how}.`;
}

// src/work.ts
import path5 from "path";
var TEST_COMMAND = /(^|[\s;&|(/])(pytest|py\.test|tox|nox|jest|vitest|mocha|phpunit|rspec|ctest)\b|\b(go|cargo|dotnet|mix|swift|deno|bun) test\b|\b(npm|pnpm|yarn)( run)? test|\bmake (test|check)\b|\bunittest\b|\b(mvn|gradlew?)\b.*\btest\b/;
var isTestCommand = (command) => TEST_COMMAND.test(command);
function oneLine(text, chars) {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > chars ? `${line.slice(0, chars)}\u2026` : line;
}
function tail(text) {
  const lines = text.replace(/\s+$/, "").split(`
`).slice(-TEST_TAIL_LINES).join(`
`);
  return lines.length > TEST_TAIL_CHARS ? `\u2026${lines.slice(-TEST_TAIL_CHARS)}` : lines;
}
function keepHeadAndTail(text, chars) {
  if (text.length <= chars)
    return text;
  const head = Math.floor(chars * 0.6);
  const tail = chars - head;
  return `${text.slice(0, head)}
[\u2026 ${text.length - head - tail} characters left out \u2026]
${text.slice(-tail)}`;
}
function addRecent(state, step) {
  const steps = [...state.recent ?? [], step];
  let size = steps.reduce((sum, item) => sum + item.what.length + (item.text?.length ?? 0), 0);
  while (steps.length > 1 && size > RECENT_CHARS) {
    const dropped = steps.shift();
    size -= (dropped?.what.length ?? 0) + (dropped?.text?.length ?? 0);
  }
  state.recent = steps;
}
function recordText(state, text) {
  const trimmed = text.trim();
  if (trimmed)
    addRecent(state, { what: "You wrote", text: keepHeadAndTail(trimmed, RECENT_STEP_CHARS) });
}
function describeCall(tool, input, output, content, directory) {
  const fields = input ?? {};
  const relative = (file) => path5.relative(directory, path5.resolve(directory, file)) || file;
  if (typeof fields.command === "string")
    return `${tool} \`${oneLine(fields.command, 200)}\``;
  if (typeof fields.pattern === "string") {
    const where = typeof fields.path === "string" ? ` in ${relative(fields.path)}` : "";
    return `${tool} \`${oneLine(fields.pattern, 120)}\`${where}`;
  }
  const touched = touchedFiles(tool, input, output, directory);
  const files = [...touched.read, ...touched.edited];
  if (files.length > 0) {
    const range = tool === "read" ? readRange(content) : undefined;
    return `${tool} ${files.map(relative).join(", ")}${range ? `, lines ${range[0]}-${range[1]}` : ""}`;
  }
  const file = fields.path ?? fields.filePath;
  if (typeof file === "string")
    return `${tool} ${relative(file)}`;
  const first = Object.values(fields).find((value) => typeof value === "string");
  return typeof first === "string" ? `${tool} ${oneLine(first, 120)}` : tool;
}
function recordCall(state, call) {
  const fields = call.output ?? {};
  const exit = typeof fields.exit === "number" ? fields.exit : undefined;
  const outcome = call.error !== undefined ? `failed: ${oneLine(call.error, 200)}` : exit !== undefined ? `exit ${exit}` : undefined;
  const what = describeCall(call.tool, call.input, call.output, call.content, call.directory);
  state.calls = [...state.calls ?? [], { what, ...outcome ? { outcome } : {} }].slice(-CALLS_KEPT);
  const returned = call.tool === "read" ? "" : call.error ?? contentText(call.content).trim();
  addRecent(state, {
    tool: call.tool,
    what,
    ...outcome ? { outcome } : {},
    ...returned ? { text: keepHeadAndTail(returned, RECENT_STEP_CHARS) } : {}
  });
  const command = call.input?.command;
  if (SHELL_TOOLS.has(call.tool) && typeof command === "string" && isTestCommand(command)) {
    const output = call.error ?? (contentText(call.content) || String(call.output?.output ?? ""));
    state.lastTest = { command: oneLine(command, 300), ...exit !== undefined ? { exit } : {}, tail: tail(output) };
  }
}
function recordRequest(state, text) {
  const request = text.trim().slice(0, REQUEST_CHARS);
  if (!request)
    return;
  const requests = state.requests ?? [];
  if (requests.includes(request))
    return;
  const [first, ...later] = [...requests, request];
  state.requests = [first, ...later.slice(-RESTORE_REQUESTS)];
}

// src/index.ts
var DEFAULT_WINDOW = 200000;
var EVENTS = ["session.deleted", "session.compaction.ended", "session.text.ended", "session.skill.activated", "session.step.ended"];
var src_default = Plugin.define({
  id: "opencode-lodestar",
  async setup(ctx) {
    const disabled = new Set((process.env.LODESTAR_DISABLE ?? "").split(",").map((name) => name.trim().toUpperCase()));
    const on = (feature) => !disabled.has(feature);
    const tracePath = process.env.LODESTAR_TRACE;
    const trace = (entry) => {
      if (tracePath)
        appendFile(tracePath, `${JSON.stringify({ at: Date.now(), ...entry })}
`).catch(() => {});
    };
    const copy = joinCopies();
    const power = new Switch(ctx.storage, configured(ctx.options));
    await power.load();
    const active = () => copy.leads() && power.on;
    const store = new Store(ctx.storage);
    const registrations = [];
    const windows = new Map;
    async function contextWindow(model) {
      if (!model)
        return DEFAULT_WINDOW;
      const key = `${model.providerID}/${model.id}`;
      const known = windows.get(key);
      if (known)
        return known;
      try {
        const result = await ctx.model.list();
        const models = Array.isArray(result) ? result : result.data ?? [];
        const info = models.find((candidate) => candidate.providerID === model.providerID && (candidate.modelID ?? candidate.id) === model.id);
        const window = windowOf(info?.limit, DEFAULT_WINDOW);
        windows.set(key, window);
        return window;
      } catch {
        return DEFAULT_WINDOW;
      }
    }
    async function directoryOf(sessionID, state) {
      if (!state.directory) {
        try {
          const info = await ctx.session.get({ sessionID });
          state.directory = info.location?.directory;
        } catch {}
      }
      return state.directory ?? process.cwd();
    }
    const building = new Map;
    function ensureSnapshot(sessionID, summary, visible, model, size) {
      const running = building.get(sessionID);
      if (running)
        return running;
      const job = (async () => {
        const state = await store.get(sessionID);
        const key = summaryKeyOf(summary);
        if (state.snapshot?.summaryKey === key)
          return state.snapshot;
        await directoryOf(sessionID, state);
        const window = await contextWindow(model);
        const base = size();
        const restoration = await buildRestoration(state, window, key, visible, base);
        state.snapshot = restoration ? { text: restoration.text, tokens: restoration.tokens, at: restoration.at, summaryKey: key, note: describeRestoration(restoration) } : { text: "", tokens: 0, at: Date.now(), summaryKey: key };
        store.save(sessionID);
        trace({
          sessionID,
          feature: "T2",
          event: "snapshot",
          tokens: state.snapshot.tokens,
          note: state.snapshot.note,
          sections: restoration?.sections,
          budget: restoration?.budget,
          room: restoration?.room,
          base,
          window,
          compactedTokens: state.compactedTokens,
          compactedMeasured: state.compactedMeasured,
          lean: state.lean,
          files: restoration?.files,
          text: state.snapshot.text
        });
        return state.snapshot;
      })().finally(() => building.delete(sessionID));
      building.set(sessionID, job);
      return job;
    }
    async function restoreInto(sessionID, request, only) {
      const messages = request.messages;
      const index = checkpointIndex(messages);
      const checkpoint = messages[index];
      if (!checkpoint)
        return;
      const summary = summaryFromCheckpoint(textOf(checkpoint));
      let snapshot;
      if (only !== undefined) {
        const state = await store.get(sessionID);
        if (summaryKeyOf(summary) !== only || state.snapshot?.summaryKey !== only)
          return;
        snapshot = state.snapshot;
      } else {
        const visible = messages.slice(index).map(textOf).join(`
`);
        snapshot = await ensureSnapshot(sessionID, summary, visible, request.model, () => requestTokens(request));
      }
      const message = snapshot?.text ? userMessage(messages, snapshot.text) : undefined;
      if (!message || !snapshot)
        return;
      messages.splice(index + 1, 0, message);
      return snapshot.summaryKey;
    }
    const carried = new Map;
    const shellStarts = new Map;
    registrations.push(await ctx.tool.hook("execute.before", async (event) => {
      if (!active())
        return;
      if (SHELL_TOOLS.has(event.tool))
        shellStarts.set(event.id, Date.now());
    }));
    registrations.push(await ctx.tool.hook("execute.after", async (event) => {
      if (!active())
        return;
      const state = await store.get(event.sessionID);
      const directory = await directoryOf(event.sessionID, state);
      state.toolStreak++;
      state.callsSinceCompaction = (state.callsSinceCompaction ?? 0) + 1;
      if (SHELL_TOOLS.has(event.tool)) {
        const now = Date.now();
        recordShellRun(state, shellStarts.get(event.id) ?? now, now);
        shellStarts.delete(event.id);
      }
      if (event.status === "completed") {
        const { output, content } = event.result;
        await recordTool(state, { tool: event.tool, input: event.input, output, content, directory, now: Date.now() });
        recordCall(state, { tool: event.tool, input: event.input, output, content, directory });
      } else {
        recordCall(state, { tool: event.tool, input: event.input, error: event.error.message, directory });
      }
      store.save(event.sessionID);
    }));
    registrations.push(await ctx.session.hook("prompt", async (event) => {
      if (!active())
        return;
      const state = await store.get(event.sessionID);
      recordRequest(state, event.prompt.text);
      store.save(event.sessionID);
    }));
    registrations.push(await ctx.session.hook("compaction", async (event) => {
      if (!copy.leads())
        return;
      const messages = event.messages;
      removeNotices(messages);
      if (!power.on)
        return;
      const state = await store.get(event.sessionID);
      state.compactedTokens = promptSize(event, state.measuredPrompt, state.measuredMessage);
      state.compactedMeasured = state.measuredPrompt;
      state.lean = !!state.snapshot && (state.callsSinceCompaction ?? Number.POSITIVE_INFINITY) <= QUICK_REPEAT_CALLS;
      store.save(event.sessionID);
      const key = carried.get(event.sessionID);
      if (on("T2") && key !== undefined)
        await restoreInto(event.sessionID, event, key);
    }));
    registrations.push(await ctx.session.hook("context", async (event) => {
      if (!copy.leads())
        return;
      const messages = event.messages;
      removeNotices(messages);
      carried.delete(event.sessionID);
      if (!power.on)
        return;
      const state = await store.get(event.sessionID);
      let changed = false;
      let floor = 0;
      if (on("T2")) {
        const key = await restoreInto(event.sessionID, event);
        if (key !== undefined) {
          carried.set(event.sessionID, key);
          floor = checkpointIndex(messages) + 2;
        }
      }
      if (on("T6")) {
        const files = await staleFiles(state);
        const notice = staleNotice(state, files);
        const message = notice ? userMessage(messages, notice) : undefined;
        if (files.changed.length + files.deleted.length > 0)
          changed = true;
        if (message) {
          insertNearEnd(messages, message, floor);
          trace({ sessionID: event.sessionID, feature: "T6", changed: files.changed, deleted: files.deleted });
        }
      }
      if (on("T4")) {
        const reminder = recitation(state);
        const message = reminder ? userMessage(messages, reminder) : undefined;
        if (message) {
          insertNearEnd(messages, message, floor);
          state.recited = true;
          changed = true;
          trace({ sessionID: event.sessionID, feature: "T4", toolStreak: state.toolStreak });
        }
      }
      if (changed)
        store.save(event.sessionID);
    }));
    registrations.push(await ctx.command.transform((editor) => editor.add({
      name: "lodestar",
      description: "Turn lodestar on or off: /lodestar on, off, or status",
      execute: async (input) => {
        if (!copy.leads())
          return;
        const action = parseAction(input.prompt.text);
        if (action === "on" || action === "off")
          await power.set(action === "on");
        const text = action ? describe(power) : USAGE;
        await ctx.session.synthetic({ sessionID: input.sessionID, text, description: text, resume: false });
      }
    })));
    const abort = new AbortController;
    async function handle(event) {
      if (!active())
        return;
      const data = event.data ?? {};
      const sessionID = typeof data.sessionID === "string" ? data.sessionID : undefined;
      if (!sessionID)
        return;
      if (event.type === "session.deleted") {
        carried.delete(sessionID);
        return store.remove(sessionID);
      }
      const state = await store.get(sessionID);
      if (event.type === "session.step.ended") {
        const prompt = promptTokens(data.tokens);
        if (prompt !== undefined) {
          state.measuredPrompt = prompt;
          state.measuredMessage = typeof data.assistantMessageID === "string" ? data.assistantMessageID : undefined;
        }
        return;
      }
      if (event.type === "session.compaction.ended") {
        state.callsSinceCompaction = 0;
        state.measuredPrompt = undefined;
        state.measuredMessage = undefined;
        store.save(sessionID);
      }
      if (event.type === "session.text.ended" && typeof data.text === "string" && data.text.trim()) {
        recordText(state, data.text);
        if (state.toolStreak > 0) {
          const note = data.text.trim().replace(/\s+/g, " ");
          state.notes = [...state.notes, note.length > PROGRESS_NOTE_CHARS ? `${note.slice(0, PROGRESS_NOTE_CHARS)}\u2026` : note].slice(-PROGRESS_NOTES);
        }
        state.toolStreak = 0;
        state.recited = false;
        store.save(sessionID);
      }
      if (event.type === "session.skill.activated" && typeof data.name === "string" && typeof data.text === "string") {
        state.skills[data.name] = { name: data.name, text: data.text, at: Date.now() };
        store.save(sessionID);
      }
    }
    (async () => {
      while (!abort.signal.aborted) {
        try {
          for await (const event of ctx.event.subscribe({ signal: abort.signal, types: [...EVENTS] })) {
            await handle(event).catch(() => {});
          }
        } catch {}
        if (!abort.signal.aborted)
          await new Promise((resolve) => setTimeout(resolve, 1000));
      }
    })();
    return async () => {
      copy.leave();
      abort.abort();
      for (const registration of registrations)
        await registration.dispose();
    };
  }
});
export {
  src_default as default
};
