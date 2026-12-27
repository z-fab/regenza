import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { environmentFailed, runChecks, sandboxFailed } from "./checks.mjs";

// Criteria that the environment stops: noticed before the executor, and changed for the work already done.

const here = path.dirname(fileURLToPath(import.meta.url));
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "regenza-criteria-"));
after(() => fs.rmSync(scratch, { recursive: true, force: true }));

test("environmentFailed: denied writes and missing commands count; missing files and failed tests do not", () => {
  const check = (detail, exit_code = 1, extra = {}) => ({ argv: ["x"], exit_code, detail, ...extra });
  for (const [detail, code] of [
    ["sh: /out/x: Operation not permitted"], ["Error: EPERM: operation not permitted, open '/x/.vite-temp/a.mjs'"], ["PermissionError: [Errno 13] Permission denied: '/x'"],
    ["sh: 1: cannot create /out/x: Read-only file system", 2], ["open /x: permission denied\nFAIL"], ["Error: listen EACCES: permission denied 0.0.0.0:80"], ["{\n  errno: -1,\n  code: 'EPERM',\n  syscall: 'open'\n}"], ["npm error code EPERM\nnpm error x"],
    ["Error: Permission denied (os error 13)"], ["env: vitest: No such file or directory", 127], ["env: ‘vitest’: No such file or directory", 127],
    ["sh: vitest: command not found", 127], ["sh: line 1: vitest: command not found", 127], ["sh: 1: vitest: not found", 127],
    ["sandbox-exec: execvp() of 'vitest' failed: No such file or directory", 71], ["bwrap: execvp vitest: No such file or directory"],
    ["sandbox-exec: sandbox_apply: denied", 71], ["bwrap: setting up uid map: x"],
  ]) assert.equal(environmentFailed(check(detail, code)), true, detail);
  for (const [detail, code] of [
    ["sandbox-exec: execvp() of './new.sh' failed: No such file or directory", 71], ["bwrap: execvp ./new.sh: No such file or directory"],
    ["sh: tests/new.sh: No such file or directory", 127], ["sh: 1: ./new.sh: not found", 127], ["Error: ENOENT: no such file or directory, open 'a'"],
    ["Could not find 'tests/new.test.js'"], ["AssertionError: expected the message 'permission denied' for a guest"], ["page: not found", 1], ["env: ./new.sh: No such file or directory", 127], ["AssertionError: expected EACCES but received ENOENT"],
    ["AssertionError: EPERM !== EROFS"], ["AssertionError: PermissionError not raised"], ["+   code: 'EACCES'\n-   code: 'ENOENT'"], ["Operation not permitted for a guest"], ["", 1],
  ]) assert.equal(environmentFailed(check(detail, code)), false, detail);
  assert.equal(environmentFailed(check("EPERM", 0)), false);
  assert.equal(environmentFailed(check("EPERM", null, { timed_out: true })), false);
  assert.equal(sandboxFailed(check("sandbox-exec: execvp() of 'vitest' failed: No such file or directory", 71)), false);
  assert.equal(sandboxFailed(check("bwrap: setting up uid map: x")), true);
  // A crash did run: the task may be to fix it.
  assert.deepEqual([check("x", null, { signal: "SIGSEGV" })].map((item) => [sandboxFailed(item), environmentFailed(item)]), [[false, false]]);
  assert.equal(sandboxFailed(check("spawn bwrap ENOENT", null)), true);
});

// The CLI with a fake Codex: it writes FAKE_FILE and answers FAKE_ANSWER.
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
  const prompts = () => (fs.existsSync(calls) ? fs.readFileSync(calls, "utf8").trim().split("\n").map((line) => JSON.parse(line)) : []);
  const plan = (id, extra = {}) => ok(["plan", "--task", "-"], { input: { id, brief: "Change it", allowed_paths: ["src/"], acceptance: [["test", "-f", "src/a.txt"]], executor: "codex", proof: { kind: "criteria", why: "test" }, ...extra } });
  const run = (id, extra, ...flags) => cli(["run", "--approved", plan(id, extra).plan_id, "--wait", ...flags], { env: { FAKE_FILE: `src/${id}.txt` } });
  const swap = (id, acceptance, ...rest) => cli(["amend", "--run", id, "--acceptance", typeof acceptance === "string" ? acceptance : JSON.stringify(acceptance), ...rest]);
  return { dir, repo, git, cli, ok, prompts, plan, run, swap };
}

const PASSES = ["test", "-f", "src/a.txt"];
const outside = (dir) => ["sh", "-c", `echo x > '${path.join(dir, "outside.txt")}'`];
// Fails on the base as a new test does, and only after the work the environment stops it.
const late = (id, dir) => ["sh", "-c", `test -f src/${id}.txt || { echo still-missing; exit 1; }; echo x > '${path.join(dir, "outside.txt")}'`];

test("a criterion the environment stops on the base: no executor, no attempt, no worktree, and the id is free", () => {
  const { dir, repo, git, prompts, plan, run } = setup("base");
  for (const argv of [outside(dir), ["regenza-no-such-command"]]) {
    const stopped = run("early", { acceptance: [PASSES, argv] });
    assert.equal(stopped.error, "acceptance_cannot_run", JSON.stringify(stopped));
    assert.deepEqual(stopped.criteria.map((item) => item.argv), [argv]);
    assert.ok(stopped.criteria[0].detail && stopped.next_action[1].command.includes("--ignore-environment"), JSON.stringify(stopped));
  }
  assert.deepEqual(prompts(), []);
  assert.equal(git(repo, "worktree", "list").trim().split("\n").length, 1);
  assert.equal(git(repo, "branch", "--list", "regenza/*"), "");
  assert.equal(plan("early").attempts_used, 0);
  assert.equal(run("early").run.status, "verified");
});

test("--ignore-environment goes on with the same plan, and the end of the run proposes other criteria", () => {
  const { dir, cli, prompts, plan, run, swap } = setup("ignore");
  const { plan_id } = plan("on", { acceptance: [outside(dir)] });
  assert.equal(cli(["run", "--approved", plan_id, "--wait"]).error, "acceptance_cannot_run");
  const went = cli(["run", "--approved", plan_id, "--wait", "--ignore-environment"], { env: { FAKE_FILE: "src/on.txt" } });
  assert.equal(went.error, "acceptance_cannot_run", JSON.stringify(went));
  assert.deepEqual([prompts().length, went.run.status, went.run.environment_ignored, went.failed_on_base.length], [1, "failed", true, 1]);
  assert.match(went.next_action[0].command, /amend .*--run on --acceptance/);
  assert.match(cli(["status", "--run", "on"]).next_action[0].command, /amend .*--run on --acceptance/);
  assert.equal(cli(["run", "--run", "on", "--ignore-environment"]).error, "invalid_arguments");
  assert.equal(cli(["run", "--approved", plan_id, "--ignore-environment", "yes"]).error, "invalid_arguments");
  assert.equal(swap("on", [PASSES]).ok, true);
});

test("a new test that fails on the base goes on, and the coordinator sees why while nothing passed", () => {
  const { dir, cli, run } = setup("normal");
  const passed = run("fine", { acceptance: [["sh", "-c", "test -f src/fine.txt || { echo still-missing; exit 1; }"]] });
  assert.deepEqual([passed.run.status, passed.failed_on_base], ["verified", undefined]);
  const wrong = run("wrong", { acceptance: [["sh", "-c", "echo still-missing; exit 1"]] });
  assert.equal(wrong.error, "checks_failed");
  assert.match(wrong.failed_on_base[0].detail, /still-missing/);
  assert.match(cli(["status", "--run", "wrong"]).failed_on_base[0].detail, /still-missing/);
  assert.match(wrong.next_action.command, /run .*--run wrong/);
  assert.equal(run("late", { acceptance: [late("late", dir)] }).error, "acceptance_cannot_run");
});

test("other criteria for the work already done: bound to the diff, with the old ones kept and no attempt used", () => {
  const { dir, repo, cli, ok, prompts, run, swap } = setup("swap");
  const old = [PASSES, late("work", dir)];
  assert.equal(run("work", { acceptance: old }).error, "acceptance_cannot_run");
  const fixed = [PASSES, ["grep", "-q", "it's\\|line", "src/work.txt"]];
  for (const [value, error] of [["not json", "invalid_arguments"], ["[]", "invalid_contract"], ["null", "invalid_arguments"], [[["x", 3]], "invalid_contract"], [old, "invalid_arguments"]]) assert.equal(swap("work", value).error, error, String(value));
  assert.equal(cli(["amend", "--run", "work"]).error, "invalid_arguments");
  const proposed = swap("work", fixed);
  assert.deepEqual([proposed.proposal.previous_acceptance, proposed.proposal.acceptance, proposed.proposal.allowed_paths], [old, fixed, undefined]);
  const { worktree } = ok(["status", "--run", "work"]).run;
  fs.appendFileSync(path.join(worktree, "src", "work.txt"), "more\n");
  assert.equal(swap("work", fixed, "--approved", proposed.approval).error, "approval_mismatch");
  // The suggested command works as it is, quotes included.
  const { next_action, approval } = swap("work", fixed);
  assert.equal(swap("work", [PASSES], "--approved", approval).error, "approval_mismatch");
  const words = spawnSync("sh", ["-c", `for a in ${next_action.command.replace(/^regenza /, "")}; do printf '%s\\0' "$a"; done`], { encoding: "utf8" }).stdout.split("\0").slice(0, -1);
  const [verb, , , ...rest] = words;
  const { amendment } = ok([verb, ...rest]);
  assert.deepEqual([amendment.previous_acceptance, amendment.acceptance], [old, fixed]);
  const verified = ok(["verify", "--run", "work"]);
  assert.deepEqual([verified.run.status, verified.run.writes_used, verified.run.amendments.length, prompts().length], ["verified", 1, 1, 1]);
  assert.deepEqual(verified.verification.checks.map((item) => item.argv), fixed);
  ok(["finish", "--run", "work", "--accepted", "yes", "--used", "ran it", "--not-seen", "none"]);
  assert.equal(ok(["deliver", "--run", "work", "--yes"]).applied, true);
  assert.ok(fs.existsSync(path.join(repo, "src", "work.txt")));
  // An adjustment inherits the criteria in force, and not those of the first plan.
  const next = ok(["plan", "--task", "-"], { input: { id: "again", follows: "work", brief: "Adjust it" } });
  assert.deepEqual([next.plan.acceptance, next.follows.approval_needed], [fixed, []]);
});

test("best-of-n: each candidate stops on the base, the flag reaches all of them, and one alone does not change the criteria", () => {
  const { dir, ok, cli, plan, prompts, swap } = setup("group");
  const { plan_id } = plan("best", { executor: undefined, candidates: ["codex:one", "codex:two"], acceptance: [late("best", dir), outside(dir)] });
  const stopped = cli(["run", "--approved", plan_id, "--wait"]);
  assert.deepEqual(stopped.ranking.map((item) => item.error), ["acceptance_cannot_run", "acceptance_cannot_run"], JSON.stringify(stopped));
  for (const item of stopped.ranking) {
    assert.match(item.criteria[0].detail, /outside\.txt/);
    assert.ok(item.next_action[1].command.endsWith(`--approved ${plan_id} --ignore-environment`), JSON.stringify(item.next_action));
  }
  assert.deepEqual(prompts(), []);
  const went = cli(["run", "--approved", plan_id, "--wait", "--ignore-environment"], { env: { FAKE_FILE: "src/best.txt" } });
  assert.deepEqual(went.ranking.map((item) => item.error), ["acceptance_cannot_run", "acceptance_cannot_run"], JSON.stringify(went));
  assert.equal(prompts().length, 2);
  assert.match(ok(["status", "--run", "best-a"]).next_action[0].command, /plan --/);
  assert.equal(swap("best-a", [PASSES]).error, "invalid_arguments");
});

test("best-of-n inside Claude Code: a candidate stopped on the base stays in the ranking", () => {
  const { dir, cli, plan } = setup("native");
  for (const [id, candidates] of [["mixed", ["claude:opus", "codex:one"]], ["alone", ["claude:opus", "claude:sonnet"]]]) {
    const { plan_id } = plan(id, { executor: undefined, candidates, acceptance: [outside(dir)] });
    const stopped = cli(["run", "--approved", plan_id, "--wait"], { env: { CLAUDECODE: "1" } });
    assert.deepEqual(stopped.ranking?.map((item) => [item.error, item.criteria?.length]), [["acceptance_cannot_run", 1], ["acceptance_cannot_run", 1]], JSON.stringify(stopped));
  }
});

test("after other criteria, neither an old approval nor a review of the old ones counts", () => {
  const { dir, cli, ok, run, swap } = setup("old");
  const [first, second, third] = [[PASSES], [["test", "-s", "src/a.txt"]], [["test", "-r", "src/a.txt"]]];
  assert.equal(run("x", { acceptance: first }).run.status, "verified");
  const { handoff, next_action } = ok(["review", "--run", "x", "--executor", "claude"], { env: { CLAUDECODE: "1" } });
  assert.ok(handoff, "the review was not handed to a subagent");
  const report = path.join(dir, "review.json");
  fs.writeFileSync(report, JSON.stringify({ summary: "s", findings: [], diff_read: true, files_reviewed: ["src/x.txt"], limitations: [], supplemental_sha256: null, resolutions: [], notes: [], stale_notes: [] }));
  const reviewed = (action) => cli(["review", "--run", "x", "--record", report, "--diff-hash", action.command.match(/--diff-hash (\S+)/)[1]], { env: { CLAUDECODE: "1" } });
  const old = swap("x", second).approval;
  assert.equal(swap("x", second, "--approved", old).ok, true);
  assert.equal(reviewed(next_action).error, "diff_changed_before_review");
  assert.equal(swap("x", third, "--approved", swap("x", third).approval).ok, true);
  assert.equal(swap("x", second, "--approved", old).error, "approval_mismatch");
  ok(["verify", "--run", "x"]);
  const again = ok(["review", "--run", "x", "--executor", "claude"], { env: { CLAUDECODE: "1" } });
  assert.ok(again.next_action.command.includes(`--diff-hash ${again.handoff.diff_hash}`));
  const recorded = reviewed(again.next_action);
  assert.equal(recorded.review?.coverage.status, "complete", JSON.stringify(recorded));
});
