import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { checkProof, reviewRequired } from "./checks.mjs";
import { findingStep, retryProblem, roundsOf } from "./findings.mjs";

// How a task is proven: the choice in the plan, the review with judged findings, the test before the fix, the
// use before the acceptance and the hidden tests that stay in the project.

const here = path.dirname(fileURLToPath(import.meta.url));
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "regenza-proof-"));
after(() => fs.rmSync(scratch, { recursive: true, force: true }));

// The CLI with a fake Codex: it writes FAKE_FILE and answers FAKE_ANSWER.
const fake = path.join(scratch, "fake-codex.mjs");
fs.writeFileSync(fake, `#!${process.execPath}
import fs from "node:fs";
import path from "node:path";
const args = process.argv.slice(2);
if (args.includes("--version")) { console.log("fake"); process.exit(0); }
fs.appendFileSync(process.env.FAKE_CALLS, JSON.stringify(fs.readFileSync(0, "utf8")) + "\\n");
if (args.includes("--output-schema")) fs.copyFileSync(args[args.indexOf("--output-schema") + 1], process.env.FAKE_CALLS + ".schema");
if (process.env.FAKE_FILE) { const file = path.join(args[args.indexOf("-C") + 1], process.env.FAKE_FILE); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, process.env.FAKE_TEXT ?? "line\\n"); }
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
  const plan = (id, extra = {}) => ok(["plan", "--task", "-"], { input: { id, brief: "Change it", allowed_paths: ["src/"], acceptance: [["test", "-f", "src/a.txt"]], executor: "codex", ...extra } });
  const run = (id, extra, ...flags) => cli(["run", "--approved", plan(id, extra).plan_id, "--wait", ...flags], { env: { FAKE_FILE: `src/${id}.txt` } });
  const swap = (id, acceptance, ...rest) => cli(["amend", "--run", id, "--acceptance", typeof acceptance === "string" ? acceptance : JSON.stringify(acceptance), ...rest]);
  return { dir, repo, git, cli, ok, prompts, plan, run, swap };
}


const USED = ["--used", "ran it", "--not-seen", "none"];
const CRITERIA = { kind: "criteria", why: "text only" };
const LOGIC = { kind: "hidden", why: "a rule with edge cases" };
const finding = (extra = {}) => ({ severity: "high", kind: "defect", file: "src/sum.txt", line: 1, summary: "wrong when empty", failure_scenario: "an empty list", ...extra });
const report = (findings, files = ["src/sum.txt"]) => JSON.stringify({ summary: "read", diff_read: true, files_reviewed: files, limitations: [], supplemental_sha256: null, resolutions: [], notes: [], stale_notes: [], findings });

// A project whose product is src/sum.txt, and hidden tests that look for words in it.
function project(name) {
  const made = setup(name);
  const { dir, cli, ok, plan } = made;
  const hidden = (word) => {
    const source = path.join(dir, `${word}.src.sh`);
    fs.writeFileSync(source, `# needs ${word}\ngrep -q ${word} src/sum.txt\n`);
    return { source, target: `tests/${word}.hidden.sh` };
  };
  const logic = (extra = {}) => ({ acceptance: [["sh", "tests/first.hidden.sh"]], tests: { hidden: [hidden("first")] }, proof: LOGIC, ...extra });
  const work = (args, text) => cli([...args, "--wait"], { env: { FAKE_FILE: "src/sum.txt", FAKE_TEXT: text } });
  const start = (id, extra, text = "first\n") => { const { plan_id } = plan(id, extra); return work(["run", "--approved", plan_id], text); };
  const again = (id, text, ...rest) => work(["run", "--run", id, ...rest], text);
  const review = (id, findings, files) => ok(["review", "--run", id, "--executor", "codex", "--model", "gpt-other"], { env: { FAKE_ANSWER: report(findings, files) } });
  const judge = (id, list) => cli(["review", "--run", id, "--judge", JSON.stringify(list)]);
  const addTest = (id, item, word, extra = {}) => cli(["amend", "--run", id, "--add-test", JSON.stringify({ finding: item, ...hidden(word), criterion: ["sh", `tests/${word}.hidden.sh`], ...extra })]);
  const accept = (id, ...rest) => cli(["finish", "--run", id, "--accepted", "yes", ...USED, ...rest]);
  return { ...made, hidden, logic, start, again, review, judge, addTest, accept };
}
const CONFIRMED = (id, extra = {}) => ({ id, status: "confirmed", why: "the code does it", ...extra });
const REJECTED = (id) => ({ id, status: "rejected", why: "the caller never sends it" });

test("the plan needs the proof, a reason and the test it promises", () => {
  const { cli, logic, hidden } = project("choice");
  const base = { id: "c", brief: "Change it", allowed_paths: ["src/"], acceptance: [["true"]], executor: "codex", model: "gpt-author" };
  const planned = (extra) => cli(["plan", "--task", "-"], { input: { ...base, ...extra } });
  const visible = { visible: ["src/a.txt"] };
  for (const extra of [{}, { proof: "hidden" }, { proof: { kind: "criteria" } }, { proof: { kind: "criteria", why: " " } }, { proof: { kind: "other", why: "x" } }, { proof: { kind: [], why: "x" } },
    { proof: { kind: ["criteria", "property"], why: "x" }, tests: { hidden: [hidden("a")] } }, { proof: LOGIC }, { proof: { kind: "property", why: "x" } }, { proof: LOGIC, allowed_paths: ["lib/"], tests: visible },
    { proof: CRITERIA, tests: { hidden: [hidden("a")] } }, { proof: { ...CRITERIA, bug: true } }, { proof: { ...CRITERIA, bug: "yes" } }, { proof: { ...CRITERIA, extra: 1 } }, { proof: { ...LOGIC, tests_from: "c" } }, { proof: { ...LOGIC, tests_from: "Not an id" } }]) {
    assert.equal(planned(extra).error, "proof_required", JSON.stringify(extra));
  }
  const { choice, plan } = planned(logic());
  assert.deepEqual([choice.proof, choice.review_required, plan.proof], [{ kind: ["hidden"], why: LOGIC.why }, true, LOGIC]);
  assert.equal(planned({ proof: CRITERIA }).choice.review_required, false);
  assert.equal(planned({ ...logic(), proof: { kind: ["hidden", "property"], why: "x" } }).ok, true);
  assert.equal(reviewRequired({}, ["src/a"]), false);
  assert.doesNotThrow(() => checkProof({ proof: { ...LOGIC, tests_from: "writer" } }));
});

test("the answer about the property testing library is kept for the project", () => {
  const { cli, ok, logic } = project("library");
  const property = { ...logic(), id: "p", brief: "Change it", allowed_paths: ["src/"], executor: "codex", proof: { kind: "property", why: "any list" } };
  assert.equal(cli(["plan", "--task", "-"], { input: property }).ok, true);
  assert.equal(cli(["init", "--repo-local", "--property-tests", "maybe"]).error, "invalid_arguments");
  assert.equal(ok(["init", "--repo-local", "--property-tests", "no"]).config.property_tests, false);
  assert.deepEqual([ok(["init", "--show"]).sources.property_tests, cli(["plan", "--task", "-"], { input: property }).error], ["repo", "proof_required"]);
  assert.equal(cli(["plan", "--task", "-"], { input: { ...property, proof: LOGIC } }).ok, true);
});

test("a bug whose test passes on the base stops before the executor, without an attempt", () => {
  const { dir, cli, prompts, plan, start, logic } = project("bug");
  const easy = path.join(dir, "easy.sh");
  fs.writeFileSync(easy, "test -f src/a.txt # already\n");
  // Another criterion that fails does not count: it is not the test of the bug.
  const wrong = logic({ proof: { ...LOGIC, bug: true }, acceptance: [["sh", "tests/easy.hidden.sh"], ["test", "-f", "src/sum.txt"]], tests: { hidden: [{ source: easy, target: "tests/easy.hidden.sh" }] } });
  const stopped = start("bug", wrong);
  assert.deepEqual([stopped.error, stopped.criteria, prompts().length], ["bug_not_reproduced", [["sh", "tests/easy.hidden.sh"]], 0]);
  assert.equal(plan("bug", wrong).attempts_used, 0);
  assert.equal(start("bug", logic({ proof: { ...LOGIC, bug: true } })).run.status, "verified");
  // A command that does not name the test could fail for another reason.
  const unnamed = cli(["plan", "--task", "-"], { input: { id: "un", brief: "Change it", allowed_paths: ["src/"], executor: "codex", ...logic({ proof: { ...LOGIC, bug: true }, acceptance: [["test", "-f", "src/sum.txt"]] }) } });
  assert.deepEqual([unnamed.error, unnamed.field], ["proof_required", "acceptance"]);
});

test("logic needs a review by another model, or the words of the user; criteria alone do not", () => {
  const { ok, cli, start, logic, accept, review, judge } = project("review");
  start("plain", { proof: CRITERIA });
  assert.equal(cli(["finish", "--run", "plain", "--accepted", "yes"]).error, "use_required");
  assert.equal(cli(["finish", "--run", "plain", "--accepted", "yes", "--used", "ran it"]).error, "use_required");
  assert.equal(accept("plain").ok, true);
  start("same", logic({ model: "gpt-other" }));
  assert.equal(accept("same").error, "review_required");
  const own = review("same", []);
  assert.equal(accept("same").error, "review_required", JSON.stringify(own));
  assert.equal(accept("same", "--user-said", " ").error, "invalid_arguments");
  // Going on without another reviewer does not cover a problem that this one found.
  review("same", [finding()]);
  judge("same", [CONFIRMED("R2-1", { no_test: "x" })]);
  const covered = accept("same", "--user-said", "go on without it");
  assert.equal(covered.error, "confirmed_findings");
  judge("same", [REJECTED("R2-1")]);
  const waived = accept("same", "--user-said", "go on without it");
  assert.deepEqual([waived.ok, waived.run.verdict.review_waived, waived.run.verdict.user_said], [true, true, "go on without it"]);
  assert.equal(ok(["deliver", "--run", "same", "--yes"]).report.review_waived, true);
  start("other", logic({ model: "gpt-author", allowed_paths: ["src/sum.txt"], allow_dirty_base: true }), "first, again\n");
  review("other", []);
  const accepted = accept("other", "--user-said", "looks good");
  assert.deepEqual([accepted.ok, accepted.run.verdict.review_waived], [true, undefined]);
});

test("a confirmed defect becomes a failing test before the fix; the rest does not hold or reach the executor", () => {
  const { ok, cli, prompts, start, again, logic, review, judge, addTest, accept, hidden } = project("fix");
  start("fix", logic({ model: "gpt-author" }));
  const reviewed = review("fix", [finding(), finding({ summary: "false alarm" }), finding({ kind: "out_of_scope", summary: "renamed a file" }), finding({ severity: "low", summary: "small thing" })]);
  assert.match(reviewed.next_action.command, /--judge/);
  assert.equal(accept("fix").error, "review_findings");
  assert.equal(accept("fix", "--user-said", "ok").error, "review_findings", "the user does not judge for the coordinator");
  assert.equal(again("fix", "x\n").error, "review_findings");
  for (const bad of [[], [{ id: "R9-9", status: "confirmed", why: "x" }], [{ id: "R1-1", status: "maybe", why: "x" }], [{ id: "R1-1", status: "confirmed" }], [{ ...REJECTED("R1-1"), no_test: "x" }], [{ ...CONFIRMED("R1-1"), more: 1 }]]) {
    assert.equal(judge("fix", bad).error, "invalid_arguments", JSON.stringify(bad));
  }
  assert.equal(addTest("fix", "R1-1", "second").error, "invalid_arguments", "not judged yet");
  const judged = judge("fix", [CONFIRMED("R1-1"), REJECTED("R1-2")]);
  assert.match(judged.next_action[0].command, /amend .*--add-test/);
  assert.equal(accept("fix").error, "finding_without_test");
  assert.equal(again("fix", "x\n").error, "finding_without_test");
  assert.equal(addTest("fix", "R1-2", "second").error, "invalid_arguments", "rejected");
  // A test that passes now proves nothing, and one that nothing runs neither.
  assert.equal(cli(["amend", "--run", "fix", "--add-test", JSON.stringify({ finding: "R1-1", source: hidden("first").source, target: "tests/more.hidden.sh", criterion: ["sh", "tests/more.hidden.sh"] })]).error, "test_already_passes");
  assert.equal(addTest("fix", "R1-1", "second", { criterion: ["true"] }).error, "invalid_arguments");
  assert.equal(addTest("fix", "R1-1", "first").error, "hidden_test_conflict");
  const added = addTest("fix", "R1-1", "second");
  assert.deepEqual([added.ok, added.fails_now.length, added.added.target], [true, 1, "tests/second.hidden.sh"], JSON.stringify(added));
  const fixed = again("fix", "first second\n");
  assert.equal(fixed.run.status, "verified", JSON.stringify(fixed));
  const last = prompts().at(-1);
  assert.match(last, /wrong when empty/);
  assert.match(last, /a coordinator test that you do not receive failed/);
  assert.doesNotMatch(last, /false alarm|renamed a file|small thing|second\.hidden|needs second/);
  assert.equal(accept("fix").error, "review_required", "another diff, another review");
  review("fix", [finding({ severity: "low", summary: "a detail" })]);
  assert.equal(accept("fix").ok, true);
  const { delivered, report: told } = ok(["deliver", "--run", "fix", "--yes"]);
  assert.deepEqual(delivered.tests.sort(), ["tests/first.hidden.sh", "tests/second.hidden.sh"]);
  assert.deepEqual([told.used, told.not_seen, told.findings_left.map((item) => [item.summary, item.status])], ["ran it", "none", [["a detail", "not_judged"]]]);
});

test("a defect that cannot be reproduced goes with the reason, and a weak test needs none", () => {
  const { start, again, logic, review, judge, accept } = project("no-test");
  start("nt", logic({ model: "gpt-author" }));
  review("nt", [finding(), finding({ kind: "weak_test", severity: "medium", summary: "asserts nothing" })]);
  assert.match(judge("nt", [CONFIRMED("R1-1", { no_test: "only with two machines" }), CONFIRMED("R1-2")]).next_action.command, /run .*--run nt/);
  assert.equal(accept("nt").error, "confirmed_findings");
  assert.equal(accept("nt", "--user-said", "take it", "--accept-findings", "R1-1").error, "confirmed_findings");
  const taken = accept("nt", "--user-said", "take it", "--accept-findings", "R1-1,R1-2");
  assert.deepEqual([taken.ok, taken.run.verdict.accepted_findings], [true, ["R1-1", "R1-2"]]);
  assert.equal(again("nt", "first better\n").run.status, "verified");
});

test("each added test proves its own finding, also in a command they share", () => {
  const { cli, start, logic, review, judge, hidden } = project("shared");
  start("sh", logic({ model: "gpt-author" }));
  review("sh", [finding(), finding({ summary: "another" })]);
  judge("sh", [CONFIRMED("R1-1"), CONFIRMED("R1-2")]);
  const all = ["sh", "-c", "for t in tests/*.hidden.sh; do sh $t || exit 1; done"];
  const add = (item, word, target) => cli(["amend", "--run", "sh", "--add-test", JSON.stringify({ finding: item, source: hidden(word).source, target, criterion: all })]);
  assert.equal(add("R1-1", "second", "tests/second.hidden.sh").ok, true);
  assert.equal(add("R1-2", "first", "tests/passes.hidden.sh").error, "test_already_passes");
  assert.equal(add("R1-2", "third", "tests/third.hidden.sh").ok, true);
});

test("a damaged review stops the acceptance until another one takes its place", () => {
  const { start, logic, review, accept, ok } = project("damaged");
  start("dm", logic({ model: "gpt-author" }));
  review("dm", []);
  fs.writeFileSync(ok(["status", "--run", "dm"]).run.reviews[0].file, "{}");
  review("dm", [finding()]);
  fs.writeFileSync(ok(["status", "--run", "dm"]).run.reviews[1].file, "{}");
  assert.equal(accept("dm").error, "review_required");
  review("dm", []);
  assert.equal(accept("dm").ok, true);
});

test("after three rounds the user decides: take it, or one more", () => {
  const { cli, start, again, logic, review, judge, accept } = project("rounds");
  start("r", logic({ model: "gpt-author", max_attempts: 9 }));
  const round = (n) => { review("r", [finding()]); return judge("r", [CONFIRMED(`R${n}-1`, { no_test: "x" })]); };
  round(1);
  assert.equal(again("r", "first 2\n").ok, true);
  round(2);
  assert.equal(again("r", "first 3\n").ok, true);
  assert.match(round(3).next_action[0].command, /--user-said/);
  assert.deepEqual([again("r", "first 4\n").error, accept("r").error, accept("r").rounds], ["review_rounds_exhausted", "review_rounds_exhausted", 3]);
  assert.equal(again("r", "first 4\n", "--user-said", "one more").ok, true);
  round(4);
  assert.equal(again("r", "first 5\n").error, "review_rounds_exhausted");
  const { run } = cli(["status", "--run", "r"]);
  assert.deepEqual([run.review_limit, run.extended.map((item) => item.user_said), roundsOf(run)], [4, ["one more"], 4]);
  // The suggested command has everything it takes.
  const { command } = accept("r").next_action[0];
  assert.match(command, /--user-said .* --accept-findings R4-1 --used .* --not-seen /);
  assert.equal(accept("r", "--user-said", "fine as it is", "--accept-findings", "R4-1").ok, true);
});

test("the hidden tests go along with the delivery, and never over something else", () => {
  const { repo, git, ok, start, logic, accept, hidden } = project("along");
  fs.mkdirSync(path.join(repo, "tests"));
  fs.writeFileSync(path.join(repo, "tests", "second.hidden.sh"), "mine\n");
  start("go", logic({ tests: { hidden: [hidden("first"), hidden("second")] }, acceptance: [["sh", "tests/first.hidden.sh"], ["sh", "tests/second.hidden.sh"]] }), "first second\n");
  accept("go", "--user-said", "no reviewer today");
  const listed = ok(["deliver", "--run", "go"]);
  assert.deepEqual(listed.tests, ["tests/first.hidden.sh", "tests/second.hidden.sh"]);
  const { delivered, warnings } = ok(["deliver", "--run", "go", "--yes"]);
  assert.deepEqual([delivered.tests, delivered.tests_not_copied, warnings.map((item) => item.code)], [["tests/first.hidden.sh"], ["tests/second.hidden.sh"], ["hidden_test_not_copied"]]);
  assert.match(fs.readFileSync(path.join(repo, "tests", "first.hidden.sh"), "utf8"), /needs first/);
  assert.equal(fs.readFileSync(path.join(repo, "tests", "second.hidden.sh"), "utf8"), "mine\n");
  assert.equal(git(repo, "diff", "--cached", "--name-only"), "");
  // The user may drop a test that went along: the worktree still has nothing to lose.
  fs.rmSync(path.join(repo, "tests", "first.hidden.sh"));
  assert.equal(ok(["cleanup", "--run", "go", "--yes"]).ok, true);
});

test("an adjustment after the delivery reads the tests that are now in the checkout, and may not change them", () => {
  const { repo, cli, ok, start, logic, accept } = project("adjust");
  start("one", logic({ allowed_paths: ["src/", "tests/"], proof: { ...LOGIC, bug: true } }));
  accept("one", "--user-said", "ok");
  ok(["deliver", "--run", "one", "--yes"]);
  fs.appendFileSync(path.join(repo, "tests", "first.hidden.sh"), "# the user added this\n");
  const planned = ok(["plan", "--task", "-"], { input: { id: "two", follows: "one", brief: "Say it twice" } });
  assert.deepEqual([planned.follows.approval_needed, planned.plan.tests.visible, planned.plan.tests.hidden, planned.plan.proof], [[], ["tests/first.hidden.sh"], [], LOGIC]);
  const changed = cli(["run", "--approved", planned.plan_id, "--wait"], { env: { FAKE_FILE: "tests/first.hidden.sh", FAKE_TEXT: "true\n" } });
  assert.equal(changed.error, "tests_tampered", JSON.stringify(changed));
  const three = ok(["plan", "--task", "-"], { input: { id: "three", follows: "one", brief: "Say it twice" } });
  assert.equal(cli(["run", "--approved", three.plan_id, "--wait"], { env: { FAKE_FILE: "src/sum.txt", FAKE_TEXT: "first first\n" } }).run.status, "verified");
  accept("three", "--user-said", "ok");
  assert.equal(ok(["deliver", "--run", "three", "--yes"]).applied, true);
  assert.match(fs.readFileSync(path.join(repo, "tests", "first.hidden.sh"), "utf8"), /the user added this/);
  // Changing the proof is changing what the user approved.
  assert.deepEqual(ok(["plan", "--task", "-"], { input: { id: "four", follows: "three", brief: "x", proof: { ...LOGIC, why: "other" } } }).follows.approval_needed, ["proof"]);
});

test("tests written by another run: the acceptance waits for them", () => {
  const { cli, ok, start, accept } = project("from");
  const logic = { proof: { ...LOGIC, tests_from: "writer" }, acceptance: [["sh", "-c", "for t in tests/*.sh; do [ ! -f $t ] || sh $t || exit 1; done"]] };
  assert.equal(start("maker", logic).run.status, "verified");
  const waiting = accept("maker", "--user-said", "ok");
  assert.equal(waiting.error, "proof_missing");
  assert.match(waiting.next_action.command, /--with-tests-from writer/);
  const { plan_id } = ok(["plan", "--task", "-"], { input: { id: "writer", brief: "Write the test", allowed_paths: ["tests/"], acceptance: [["true"]], executor: "codex", proof: { ...CRITERIA, why: "only tests" } } });
  cli(["run", "--approved", plan_id, "--wait"], { env: { FAKE_FILE: "tests/x.sh", FAKE_TEXT: "grep -q first src/sum.txt\n" } });
  assert.equal(cli(["verify", "--run", "maker", "--with-tests-from", "writer"]).ok, true);
  assert.equal(accept("maker", "--user-said", "ok").ok, true);
});

test("the reviewer reads the context that the request points to", () => {
  const { repo, cli, start, review, prompts } = project("seen");
  fs.writeFileSync(path.join(repo, "rules.md"), "The rule\n");
  start("rd", { proof: CRITERIA, model: "gpt-author", context_files: ["rules.md"] });
  review("rd", []);
  const [, dir] = /as context are in (\S+), outside the copy/.exec(prompts().at(-1));
  assert.equal(path.basename(dir), "context");
  assert.equal(fs.existsSync(dir), false, "removed with the rest of the review");
  // The executor may write there: a review by another text, or without it, does not count.
  const { context_dir } = cli(["status", "--run", "rd"]).run;
  const rules = path.join(context_dir, "rules.md");
  const refused = (why) => {
    const calls = prompts().length;
    assert.throws(() => review("rd", []), /"error":"context_files_changed"/, why);
    assert.equal(prompts().length, calls, `${why}: no reviewer is called`);
  };
  fs.symlinkSync(rules, path.join(context_dir, "more.md"));
  refused("a link added");
  fs.rmSync(path.join(context_dir, "more.md"));
  review("rd", []);
  const elsewhere = `${context_dir}-elsewhere`;
  fs.renameSync(context_dir, elsewhere);
  fs.symlinkSync(elsewhere, context_dir);
  refused("a link in the place of the folder, with the same content");
  fs.unlinkSync(context_dir);
  fs.renameSync(elsewhere, context_dir);
  review("rd", []);
  fs.rmSync(rules);
  fs.writeFileSync(rules, "An easier rule\n");
  refused("changed");
  fs.rmSync(context_dir, { recursive: true, force: true });
  refused("gone");
});

test("a review by a Claude subagent stops too when the context is not the same", () => {
  const { repo, cli, start } = project("agent");
  fs.writeFileSync(path.join(repo, "rules.md"), "The rule\n");
  start("ag", { proof: CRITERIA, model: "gpt-author", context_files: ["rules.md"] });
  const env = { CLAUDECODE: "1" };
  const ask = () => cli(["review", "--run", "ag", "--executor", "claude", "--model", "opus"], { env });
  const { handoff } = ask();
  assert.match(fs.readFileSync(handoff.prompt_file, "utf8"), /as context are in/);
  fs.writeFileSync(handoff.record_file, report([]));
  const record = () => cli(["review", "--run", "ag", "--record", handoff.record_file, "--model", "opus", "--diff-hash", handoff.diff_hash], { env });
  const rules = path.join(cli(["status", "--run", "ag"]).run.context_dir, "rules.md");
  fs.rmSync(rules);
  fs.writeFileSync(rules, "An easier rule\n");
  assert.deepEqual([record().error, ask().error, ask().handoff], ["context_files_changed", "context_files_changed", undefined]);
  fs.writeFileSync(rules, "The rule\n");
  assert.equal(record().review?.valid, true);
});

test("a test added later is checked against the context that the executor received", () => {
  const { repo, start, logic, review, judge, addTest } = project("kept");
  fs.writeFileSync(path.join(repo, "rules.md"), "See second.hidden.sh\n");
  start("kc", logic({ model: "gpt-author", context_files: ["rules.md"] }));
  fs.writeFileSync(path.join(repo, "rules.md"), "Nothing here now\n");
  review("kc", [finding()]);
  judge("kc", [CONFIRMED("R1-1")]);
  assert.equal(addTest("kc", "R1-1", "second").error, "hidden_test_exposed");
});

test("a context file that names a hidden test is refused before the run", () => {
  const { repo, cli, logic } = project("context");
  const planned = (extra) => cli(["plan", "--task", "-"], { input: { id: "cx", brief: "Follow plan.md", allowed_paths: ["src/"], executor: "codex", ...logic(), ...extra } });
  fs.mkdirSync(path.join(repo, "card"));
  fs.writeFileSync(path.join(repo, "card", "plan.md"), "## Tests\n- [ ] The first test of the folder tests/ holds\n");
  assert.equal(planned({ context_files: ["card/"] }).ok, true);
  for (const name of ["tests/first.hidden.sh", "first.hidden.sh"]) {
    fs.writeFileSync(path.join(repo, "card", "plan.md"), `- [ ] It holds, see ${name}.\n`);
    const refused = planned({ context_files: ["card/plan.md"] });
    assert.deepEqual([refused.error, refused.field], ["hidden_test_exposed", "context_files"], name);
    assert.match(refused.message, /card\/plan\.md/);
  }
  assert.equal(planned({}).ok, true, "without the context, nothing names it");
  fs.writeFileSync(path.join(repo, "card", "plan.md"), "Like tests/first.hidden.sh.old and first.hidden.js, in tests/. Each test-case counts.\n");
  const similar = planned({ context_files: ["card/plan.md"] });
  assert.equal(similar.ok, true, "another file with a similar name is not the test");
  fs.writeFileSync(path.join(repo, "card", "plan.md"), "Now it names first.hidden.sh.\n");
  const late = cli(["run", "--approved", similar.plan_id, "--wait"]);
  assert.equal(late.error, "hidden_test_exposed", "the context changed after the plan");
  fs.copyFileSync(logic().tests.hidden[0].source, path.join(repo, "card", "plan.md"));
  assert.equal(cli(["run", "--approved", similar.plan_id, "--wait"]).error, "hidden_test_exposed", "the test itself, under another name");
});

test("a run approved before the proof existed ends with the rules it had", () => {
  const { dir, cli, ok, start, logic } = project("old");
  start("old", logic());
  const file = path.join(dir, "state");
  const runs = fs.readdirSync(file, { recursive: true }).find((name) => name.endsWith(path.join("runs", "old.json")));
  const { proof, ...run } = JSON.parse(fs.readFileSync(path.join(file, runs), "utf8"));
  fs.writeFileSync(path.join(file, runs), JSON.stringify(run));
  assert.equal(cli(["finish", "--run", "old", "--accepted", "yes"]).ok, true);
  const { delivered, report: told } = ok(["deliver", "--run", "old", "--yes"]);
  assert.deepEqual([delivered.tests, told], [undefined, undefined]);
  assert.deepEqual([findingStep({ reviews: [] }), retryProblem({ reviews: [] })], [null, {}]);
});
