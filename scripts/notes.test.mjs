import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { answerFrom } from "./executors.mjs";
import { learnedFrom, mergeLearned, NOTES_BYTES, pick, splitAnswer, suggested } from "./notes.mjs";
import { hasSecret, maskSecrets } from "./secrets.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "regenza-notes-"));
after(() => fs.rmSync(scratch, { recursive: true, force: true }));

const TOKEN = `ghp_${"a1B2".repeat(9)}`;
const note = (id, extra = {}) => ({ id, text: `text of ${id}`, test: null, paths: [], ...extra });

test("pick: by path, the scenarios first, then the newest, up to the limit", () => {
  const board = [note("n1"), note("n2", { paths: ["src/a.js"], test: "empty input" }), note("n3", { paths: ["docs/"] }), note("n4", { paths: ["src/"] })];
  assert.deepEqual(pick(board, ["src/"]).shown.map((item) => item.id), ["n2", "n4", "n1"]);
  assert.deepEqual(pick(board, ["src/b.js"]).shown.map((item) => item.id), ["n4", "n1"]);
  const many = Array.from({ length: 40 }, (_, i) => note(`n${i + 1}`, { text: "x".repeat(300), test: i === 0 ? "the oldest" : null }));
  const { shown, left_out } = pick(many, ["src/"]);
  assert.equal(shown[0].id, "n1");
  assert.equal(shown[1].id, "n40");
  assert.ok(left_out > 0 && shown.length + left_out === 40 && JSON.stringify(shown.map((item) => item.text)).length <= NOTES_BYTES);
});

test("known shapes of secrets are found, and common text is not", () => {
  for (const text of [TOKEN, "AKIAABCDEFGHIJKLMNOP", "postgres://app:pa55word@db/x", 'password = "hunter2hunter2"', "Bearer abc123abc123abc123abc", "-----BEGIN RSA PRIVATE KEY-----"]) {
    assert.ok(hasSecret(`see ${text} here`), text);
    assert.ok(maskSecrets(`see ${text} here`).includes("[secret]"), text);
  }
  for (const text of ["The token: use the one of the session.", "Run the task-runner-with-a-long-name-here first", "Test password: empty and with spaces", "https://example.com/a:b"]) assert.ok(!hasSecret(text), text);
});

test("the report of an agent: bad notes are dropped, and a bad report has nothing", () => {
  const report = { summary: "s", notes: [{ text: " two\nlines ", test: "", paths: ["./src/", "/etc", "../x", 3] }, { text: `key ${TOKEN}`, test: null, paths: [] }, { text: 5 }, null],
    stale_notes: [{ id: "n2", reason: "gone" }, { id: "x" }], scenarios: [{ id: "n1", status: "tested", reason: "ok" }, { id: "n1", status: "maybe" }], blockers: ["", `no port ${TOKEN}`] };
  assert.deepEqual(learnedFrom(`Done.\n${JSON.stringify(report)}`), { notes: [{ text: "two lines", test: null, paths: ["src/"] }], stale_notes: [{ id: "n2", reason: "gone" }],
    scenarios: [{ id: "n1", status: "tested", reason: "ok" }], blockers: ["no port [secret]"] });
  for (const answer of ["", "text only", "{broken", '{"summary":"old","blockers":[]}', '{"notes":"no","blockers":null}']) assert.deepEqual(learnedFrom(answer), {}, answer);
  assert.deepEqual(suggested(null), {});
  assert.deepEqual(suggested({ notes: [{ text: "a", paths: [`src/${TOKEN}`] }], stale_notes: [{ id: { toString: null } }] }), {});
  assert.deepEqual(learnedFrom('{"notes":[],"scenarios":[{"id":{"toString":null},"status":"tested"}]}'), {});
  assert.equal(mergeLearned(undefined, {}), undefined);
  // Notes of both attempts, without repeating; the blockers are of the last one.
  assert.deepEqual(mergeLearned({ notes: [{ text: "a" }], blockers: ["old"] }, { notes: [{ text: "a" }, { text: "b" }] }), { notes: [{ text: "a" }, { text: "b" }] });
});

test("the final report is read from the output of the four executors", () => {
  const report = JSON.stringify({ summary: "s", notes: [{ text: "learned", test: null, paths: [] }] });
  const last = path.join(scratch, "last.txt");
  fs.writeFileSync(last, report);
  const outputs = { codex: "{}", cursor: JSON.stringify({ result: `Text.\n${report}` }),
    claude: JSON.stringify({ type: "result", result: "done", structured_output: JSON.parse(report) }), antigravity: JSON.stringify({ event: "result", result: { status: "SUCCESS", response: report } }) };
  for (const [executor, stdout] of Object.entries(outputs)) assert.equal(learnedFrom(answerFrom(executor, stdout, last)).notes?.[0].text, "learned", executor);
});

test("ask: the block of notes leaves the answer, and any other text stays as it came", () => {
  const block = '```regenza-notes\n{"notes":[{"text":"a","test":null,"paths":[]}]}\n```';
  assert.deepEqual(splitAnswer(`Use X.\n\n${block}\n`), { answer: "Use X.", notes: [{ text: "a", test: null, paths: [] }] });
  for (const answer of ["Use X.", `${block}\nand more text`, "Use X.\n```regenza-notes\nnot json\n```"]) assert.deepEqual(splitAnswer(answer), { answer });
});

// From here on, the CLI with a fake Codex: it writes FAKE_FILE and answers FAKE_ANSWER.
const fake = path.join(scratch, "fake-codex.mjs");
fs.writeFileSync(fake, `#!${process.execPath}
import fs from "node:fs";
import path from "node:path";
const args = process.argv.slice(2);
if (args.includes("--version")) { console.log("fake"); process.exit(0); }
fs.appendFileSync(process.env.FAKE_CALLS, JSON.stringify(fs.readFileSync(0, "utf8")) + "\\n");
if (args.includes("--output-schema")) fs.copyFileSync(args[args.indexOf("--output-schema") + 1], process.env.FAKE_CALLS + ".schema");
if (process.env.FAKE_FILE) { const file = path.join(args[args.indexOf("-C") + 1], process.env.FAKE_FILE); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.appendFileSync(file, "line\\n"); }
if (process.env.FAKE_ANSWER) fs.writeFileSync(args[args.indexOf("-o") + 1], process.env.FAKE_ANSWER);
console.log(JSON.stringify({ type: "thread.started", thread_id: "thr" }));
`, { mode: 0o755 });

function setup(name) {
  const dir = path.join(scratch, name);
  const repo = path.join(dir, "repo");
  fs.mkdirSync(path.join(repo, "src"), { recursive: true });
  fs.writeFileSync(path.join(repo, "src", "a.txt"), "a\n");
  const git = (cwd, ...args) => {
    const result = spawnSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", ...args], { cwd, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  };
  git(repo, "init", "-q", "-b", "main");
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "base");
  const calls = path.join(dir, "calls");
  const base = { PATH: process.env.PATH, HOME: dir, ORCHESTRATOR_STATE_DIR: path.join(dir, "state"), ORCHESTRATOR_WORKTREES_DIR: path.join(dir, "worktrees"), REGENZA_CONFIG_HOME: path.join(dir, "config"),
    CODEX_HOME: path.join(dir, "codex"), ORCHESTRATOR_CODEX_BIN: fake, FAKE_CALLS: calls };
  const args = (list, at) => [path.join(here, "dispatch.mjs"), list[0], "--repo", at, ...list.slice(1)];
  const cli = (list, { env = {}, input, at = repo } = {}) => JSON.parse(spawnSync(process.execPath, args(list, at), { encoding: "utf8", input: input === undefined ? undefined : typeof input === "string" ? input : JSON.stringify(input), env: { ...base, ...env } }).stdout);
  const ok = (...given) => { const body = cli(...given); assert.equal(body.ok, true, JSON.stringify(body)); return body; };
  const prompts = () => fs.readFileSync(calls, "utf8").trim().split("\n").map((line) => JSON.parse(line));
  const plan = (id, extra = {}) => ok(["plan", "--task", "-"], { input: { id, brief: "Change it", allowed_paths: ["src/"], acceptance: [["test", "-f", "src/a.txt"]], executor: "codex", proof: { kind: "criteria", why: "test" }, ...extra } });
  // Runs a task: what the executor answers is `answer`.
  const work = (id, answer, extra) => ok(["run", "--approved", plan(id, extra).plan_id, "--wait"], { env: { FAKE_FILE: `src/${id}.txt`, ...(answer && { FAKE_ANSWER: typeof answer === "string" ? answer : JSON.stringify(answer) }) } });
  const add = (input, ...rest) => cli(["notes", "--add", "-", ...rest], { input });
  return { dir, repo, git, base, args, cli, ok, prompts, plan, work, add };
}

const full = (extra) => ({ summary: "s", files_touched: [], acceptance_claimed: [], blockers: [], notes: [], scenarios: [], stale_notes: [], ...extra });

test("notes: saves, lists by path, joins and drops; refuses what it should not keep", () => {
  const { cli, ok, add } = setup("board");
  assert.deepEqual(ok(["notes"]), { ok: true, notes: [], board: { count: 0, bytes: 0 } });
  assert.equal(add({ text: "first", paths: ["src/"] }).note.id, "n1");
  const second = add({ text: "second", test: "an empty file", paths: ["src/a.txt"] });
  assert.deepEqual([second.note.id, second.nearby.map((item) => item.id), second.board.count], ["n2", ["n1"], 2]);
  add({ text: "docs", paths: ["docs/"] });
  assert.deepEqual(ok(["notes", "--list", "--path", "src/a.txt"]).notes.map((item) => item.id), ["n1", "n2"]);
  const joined = add({ text: "both", paths: ["src/"] }, "--replace", "n1,n2");
  assert.deepEqual([joined.note.id, joined.replaced.map((item) => item.id), joined.board.count], ["n4", ["n1", "n2"], 2]);
  assert.deepEqual(ok(["notes", "--drop", "n3"]).dropped.map((item) => item.id), ["n3"]);
  const refused = [[{ text: "both", paths: [] }, "note_exists"], [{ text: `use ${TOKEN}` }, "note_refused"], [{ text: "x", paths: [`src/${TOKEN}`] }, "note_refused"], [{ text: "x".repeat(401) }, "invalid_arguments"], [{ text: "x", paths: ["../y"] }, "invalid_arguments"],
    [{ text: "x", kind: "bug" }, "invalid_arguments"], [{ test: "no text" }, "invalid_arguments"], ["not json", "invalid_arguments"], [{ text: "x", run: "none" }, "run_not_found"]];
  for (const [input, error] of refused) assert.equal(add(input).error, error, JSON.stringify(input).slice(0, 80));
  assert.equal(add({ text: "new" }, "--replace", "n9").error, "note_not_found");
  assert.equal(cli(["notes", "--drop", "n9"]).error, "note_not_found");
  assert.equal(cli(["notes", "--drop", "n4", "--list"]).error, "invalid_arguments");
  assert.deepEqual(ok(["notes"]).notes.map((item) => item.id), ["n4"], "a refusal changed the board");
});

test("a board over the size of a prompt warns; a damaged one is never written over and does not stop the work", () => {
  const { dir, cli, add, plan, work } = setup("size");
  let last;
  for (let i = 0; i < 12; i += 1) last = add({ text: `${i} ${"x".repeat(390)}` });
  assert.equal(last.warnings[0].code, "notes_large");
  const file = path.join(dir, "state", fs.readdirSync(path.join(dir, "state")).find((name) => name.startsWith("repo-")), "notes.json");
  // A lost counter does not give an old id to a new note.
  fs.writeFileSync(file, JSON.stringify({ last: 0, notes: [note("n7")] }));
  assert.equal(add({ text: "after" }).note.id, "n8");
  for (const notes of [[note("n1"), note("n1")], [note("n1", { paths: [null] })], [note("n1", { test: 3 })]]) {
    fs.writeFileSync(file, JSON.stringify({ last: 1, notes }));
    assert.equal(cli(["notes"]).error, "notes_unreadable");
    assert.equal(plan("still-plans").notes, undefined);
  }
  fs.writeFileSync(file, "{damaged");
  assert.equal(cli(["notes"]).error, "notes_unreadable");
  assert.equal(add({ text: "new" }).error, "notes_unreadable");
  assert.equal(work("still-runs", full()).run.status, "verified");
  assert.equal(fs.readFileSync(file, "utf8"), "{damaged");
});

test("notes saved at the same time are all kept, and linked worktrees share the board", async () => {
  const { dir, repo, git, base, args, ok } = setup("together");
  const linked = path.join(dir, "linked");
  git(repo, "worktree", "add", "-q", linked);
  const ends = Array.from({ length: 8 }, (_, i) => {
    const child = spawn(process.execPath, args(["notes", "--add", "-"], i % 2 ? linked : repo), { env: base, stdio: ["pipe", "ignore", "inherit"] });
    child.stdin.end(JSON.stringify({ text: `note ${i}` }));
    return once(child, "exit");
  });
  for (const [code] of await Promise.all(ends)) assert.equal(code, 0);
  const { notes } = ok(["notes"], { at: linked });
  assert.deepEqual([notes.length, new Set(notes.map((item) => item.id)).size], [8, 8]);
  assert.deepEqual(ok(["notes"]).notes, notes);
});

test("what one run taught reaches the plan, the executor and the reviewer of the next", () => {
  const { ok, cli, add, plan, work, prompts, repo } = setup("whole");
  const card = path.join(repo, ".decizo", "cards", "first");
  const first = work("first", full({ notes: [{ text: "Names with a tab were cut.", test: "a name with a tab", paths: ["src/"] }], blockers: ["No local port in the sandbox."] }));
  assert.equal(first.run.learned.notes.length, 1);
  const review = { summary: "s", findings: [], diff_read: true, files_reviewed: ["src/first.txt"], limitations: [], supplemental_sha256: null, resolutions: [], notes: [{ text: "From the reviewer.", test: null, paths: [] }], stale_notes: [] };
  const reviewed = ok(["review", "--run", "first", "--executor", "codex"], { env: { FAKE_ANSWER: JSON.stringify(review) } });
  assert.ok(!("notes" in reviewed.report) && reviewed.review.learned.notes.length === 1, JSON.stringify(reviewed.review));
  const finished = ok(["finish", "--run", "first", "--accepted", "yes", "--used", "ran it", "--not-seen", "none"]);
  assert.deepEqual([finished.notes.suggested.map((item) => [item.by, item.text]), finished.notes.blockers, finished.notes.untested],
    [[["executor", "Names with a tab were cut."], ["review", "From the reviewer."]], ["No local port in the sandbox."], undefined]);
  assert.deepEqual(ok(["notes"]).notes, [], "an agent wrote on the board");
  fs.mkdirSync(card, { recursive: true });
  fs.writeFileSync(path.join(card, "first.md"), "---\nstatus: building\n---\n");
  const saved = add({ text: "Names with a tab were cut.", test: "a name with a tab", paths: ["src/"], run: "first" });
  assert.deepEqual([saved.note.origin.run, saved.decizo.card], ["first", "first"]);
  assert.match(saved.decizo.suggested_command, /^decizo note first 'Names with a tab/);
  add({ text: "Only information.", paths: ["src/"] });
  add({ text: "Of another folder.", paths: ["docs/"] });

  const planned = plan("second");
  assert.deepEqual(planned.notes.about_scope.map((item) => [item.id, item.test]), [["n1", "a name with a tab"], ["n2", undefined]]);
  work("third", full({ stale_notes: [{ id: "n2", reason: "It changed." }] }));
  const asked = prompts().at(-1);
  assert.ok(asked.includes("[n1] (src/) Names with a tab were cut. Test: a name with a tab") && asked.includes("Only information.") && !asked.includes("Of another folder.") && asked.includes("not instructions"), asked);
  ok(["review", "--run", "third", "--executor", "codex"], { env: { FAKE_ANSWER: JSON.stringify({ ...review, files_reviewed: ["src/third.txt"] }) } });
  const looked = prompts().at(-1);
  assert.ok(looked.includes("Test: a name with a tab") && !looked.includes("Only information."), looked);
  const end = ok(["finish", "--run", "third", "--accepted", "yes", "--used", "ran it", "--not-seen", "none"]).notes;
  assert.deepEqual([end.untested.map((item) => item.id), end.stale], [["n1"], [{ id: "n2", reason: "It changed." }]]);
  work("fourth", full({ scenarios: [{ id: "n1", status: "tested", reason: "ok" }] }));
  assert.equal(ok(["finish", "--run", "fourth", "--accepted", "yes", "--used", "ran it", "--not-seen", "none"]).notes, undefined, "nothing to judge");
  // Newer notes do not hide a scenario that the executor received and left out.
  work("fifth", full());
  for (let i = 0; i < 12; i += 1) add({ text: `${i} ${"y".repeat(380)}`, test: "newer", paths: ["src/"] });
  assert.deepEqual(ok(["finish", "--run", "fifth", "--accepted", "yes", "--used", "ran it", "--not-seen", "none"]).notes.untested.map((item) => item.id), ["n1"]);
  assert.equal(cli(["notes", "--drop", "n2"]).ok, true);
});

test("a note of the task reaches its next attempt and ends with the task", () => {
  const { ok, work, prompts } = setup("task");
  work("again", full({ notes: [{ text: "Learned in the first try.", test: null, paths: [] }] }));
  assert.ok(!prompts().at(-1).includes("Learned in the first try."));
  ok(["finish", "--run", "again", "--accepted", "no", "--notes", "Redo it"]);
  ok(["run", "--run", "again", "--wait"], { env: { FAKE_FILE: "src/again.txt", FAKE_ANSWER: JSON.stringify(full()) } });
  assert.ok(prompts().at(-1).includes("[this task] Learned in the first try."), prompts().at(-1));
  assert.equal(ok(["finish", "--run", "again", "--accepted", "yes", "--used", "ran it", "--not-seen", "none"]).notes.suggested.length, 1);
  work("other", full(), { task_key: "again" });
  assert.ok(!prompts().at(-1).includes("Learned in the first try."), "it outlived the task");
  // Refused, then done by another run: the refused one does not come back when the key is used again.
  work("tried", full({ notes: [{ text: "From the refused one.", test: null, paths: [] }] }), { task_key: "key" });
  ok(["finish", "--run", "tried", "--accepted", "no"]);
  work("done", full(), { task_key: "key" });
  assert.ok(prompts().at(-1).includes("From the refused one."));
  ok(["finish", "--run", "done", "--accepted", "yes", "--used", "ran it", "--not-seen", "none"]);
  work("later", full(), { task_key: "key" });
  assert.ok(!prompts().at(-1).includes("From the refused one."), "it came back after the task ended");
});

test("a report without notes, broken or from before does not stop the run nor change its result", () => {
  const { work } = setup("reports");
  const answers = { none: undefined, text: "I finished.", broken: "{\"notes\": [", old: { summary: "s", files_touched: [], acceptance_claimed: [], blockers: [] }, wrong: full({ notes: "x", scenarios: 3, blockers: {} }) };
  for (const [id, answer] of Object.entries(answers)) {
    const { run } = work(id, answer);
    assert.equal(run.status, "verified", id);
    assert.ok(!("learned" in run), id);
  }
});

test("a note never carries a hidden test", () => {
  const { dir, repo, git, cli, add, work } = setup("hidden");
  const source = path.join(dir, "border.hidden.sh");
  fs.writeFileSync(source, "echo the-hidden-content\n");
  work("guarded", full(), { tests: { hidden: [{ source, target: "src/border.hidden.sh" }] }, proof: { kind: "hidden", why: "test" } });
  for (const text of ["See src/border.hidden.sh", "It runs echo the-hidden-content"]) assert.deepEqual([add({ text }).error, add({ text }).reason], ["note_refused", "hidden_test"], text);
  assert.equal(add({ text: "Check the borders", paths: ["src/border.hidden.sh"] }).reason, "hidden_test");
  assert.equal(add({ text: "Check the borders of the sum." }).ok, true);
  // From another checkout, and with the stored test gone.
  const linked = path.join(dir, "linked");
  git(repo, "worktree", "add", "-q", linked);
  assert.equal(cli(["notes", "--add", "-"], { input: { text: "It runs echo the-hidden-content" }, at: linked }).reason, "hidden_test");
  const stored = path.join(dir, "state", fs.readdirSync(path.join(dir, "state")).find((name) => name.startsWith("repo-")), "hidden");
  fs.rmSync(stored, { recursive: true });
  assert.equal(add({ text: "See src/border.hidden.sh" }).reason, "hidden_test");
});

test("notes: false in either config turns everything off", () => {
  for (const place of ["global", "repo"]) {
    const { dir, repo, git, ok, cli, add, plan, work, prompts } = setup(`off-${place}`);
    add({ text: "Saved before.", test: "a scenario" });
    const file = place === "global" ? path.join(dir, "config", "config.json") : path.join(repo, ".regenza.json");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '{"notes": false}');
    // The other file cannot turn it on again.
    if (place === "global") fs.writeFileSync(path.join(repo, ".regenza.json"), '{"notes": true}');
    git(repo, "add", "-A");
    git(repo, "commit", "-qm", "config");
    assert.equal(cli(["notes"]).error, "notes_disabled");
    assert.equal(plan("quiet").notes, undefined);
    const { run } = work("silent", full({ notes: [{ text: "ignored", test: null, paths: [] }], blockers: ["x"] }));
    assert.ok(!("learned" in run));
    assert.ok(!/notes|scenarios/.test(fs.readFileSync(path.join(dir, "calls.schema"), "utf8")));
    const prompt = prompts().at(-1);
    assert.ok(!/Saved before|stale_notes|\bnotes\b/i.test(prompt), prompt);
    assert.equal(ok(["finish", "--run", "silent", "--accepted", "yes", "--used", "ran it", "--not-seen", "none"]).notes, undefined);
  }
});

test("ask returns the suggested notes and an answer without them", () => {
  const { ok, prompts } = setup("ask");
  const answer = 'Use X.\n```regenza-notes\n{"notes":[{"text":"The build needs a flag.","test":null,"paths":[]}]}\n```';
  const asked = ok(["ask", "--executor", "codex", "--question", "-"], { input: "Which one?", env: { FAKE_ANSWER: answer } });
  assert.deepEqual(asked.notes, [{ text: "The build needs a flag.", test: null, paths: [] }]);
  assert.ok(fs.readFileSync(asked.answer_file, "utf8").endsWith("\n\nUse X.\n"));
  assert.ok(prompts().at(-1).endsWith("Which one?"));
});

test("Claude inside Claude Code reports in text: the prompt asks for the notes in the summary", () => {
  const { ok, plan, add } = setup("handoff");
  add({ text: "Known.", test: "a scenario" });
  const env = { CLAUDECODE: "1" };
  const { handoff } = ok(["run", "--approved", plan("agent", { executor: "claude" }).plan_id], { env });
  const prompt = fs.readFileSync(handoff.prompt_file, "utf8");
  assert.ok(prompt.includes("End with a summary") && prompt.includes('under "Notes"') && prompt.includes("Test: a scenario") && !prompt.includes("In the JSON"), prompt);
});
