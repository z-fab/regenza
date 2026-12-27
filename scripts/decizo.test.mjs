import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { proofsOf, suggestDecizo } from "./decizo.mjs";

import os from "node:os";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "regenza-decizo-"));
test.after(() => fs.rmSync(scratch, { recursive: true, force: true }));

function git(cwd, args) {
  const result = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Test",
      GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_COMMITTER_NAME: "Test",
      GIT_COMMITTER_EMAIL: "test@example.com",
    },
  });
  if (result.status !== 0) throw new Error(result.stderr || result.stdout);
  return result.stdout.trim();
}

function makeRepo(name) {
  const repo = path.join(scratch, name);
  fs.rmSync(repo, { recursive: true, force: true });
  fs.mkdirSync(repo, { recursive: true });
  git(repo, ["init", "-b", "main"]);
  fs.writeFileSync(path.join(repo, "README.md"), "base\n");
  git(repo, ["add", "README.md"]);
  git(repo, ["-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-m", "base"]);
  return repo;
}

function writeCard(repo, id, status) {
  const dir = path.join(repo, ".decizo", "cards", id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${id}.md`), `---\nid: ${id}\nstatus: ${status}\n---\n`);
}

test("suggestDecizo: the task_key card counts; the id does not replace it", async () => {
  const repo = makeRepo("keys");
  writeCard(repo, "other", "building");
  writeCard(repo, "target", "ready");
  git(repo, ["add", ".decizo"]);
  git(repo, ["commit", "-m", "cards"]);
  const body = {};
  await suggestDecizo({ id: "target", task_key: "other", repo }, { body }, () => [], false);
  assert.equal(body.decizo, undefined, "other is in building: nothing to remind at plan, and target does not take its place");
  const only = {};
  await suggestDecizo({ id: "target", task_key: "absent", repo }, { body: only }, () => [], false);
  assert.equal(only.decizo?.card, "target", "without a card for the task_key, the id is the next candidate");
});

test("suggestDecizo: run with a ready card repeats the building reminder", async () => {
  const repo = makeRepo("run-ready");
  writeCard(repo, "feat", "ready");
  git(repo, ["add", ".decizo"]);
  git(repo, ["commit", "-m", "ready"]);
  const body = {};
  await suggestDecizo({ id: "feat", repo }, { body }, () => [], false);
  assert.equal(body.decizo?.status, "ready");
  assert.match(body.decizo.suggested_command, /move feat building/);
});
test("Regenza imports nothing outside its own directory (decizo is optional)", () => {
  const dir = path.dirname(new URL(import.meta.url).pathname);
  for (const file of fs.readdirSync(dir).filter((f) => f.endsWith(".mjs") && !f.endsWith(".test.mjs"))) {
    const src = fs.readFileSync(path.join(dir, file), "utf8");
    assert.doesNotMatch(src, /import\(?\s*["']\.\.\//, file + " imports something outside scripts/");
  }
});

test("suggestDecizo: building without the decizo plugin gives only the read reminder", async () => {
  const repo = makeRepo("no-plugin");
  writeCard(repo, "card", "building");
  const body = {};
  await suggestDecizo({ id: "card", repo }, { body }, () => [], true);
  assert.equal(body.decizo?.suggested_command, "decizo brief card");
  const done = {};
  fs.writeFileSync(path.join(repo, "new.txt"), "new\n");
  await suggestDecizo({ id: "card", repo, delivered: { after: { "new.txt": `100644 ${git(repo, ["hash-object", "new.txt"])}` } } }, { body: done }, () => [], true, true);
  assert.match(done.decizo?.suggested_command, /^decizo move card review --ref checkout /, "after deliver, the hint is the move to review");
  const open = {};
  await suggestDecizo({ id: "card", repo }, { body: open }, () => [{ id: "part2", task_key: "card", status: "running" }], true, true);
  assert.equal(open.decizo?.suggested_command, "decizo brief card", "with another run open, the card is not ready for review");
});

test("suggestDecizo: after deliver, the command names the uncommitted files of the runs of the card, ready for the shell", async () => {
  const repo = makeRepo("files");
  writeCard(repo, "card", "building");
  const entry = (file) => `100644 ${git(repo, ["hash-object", file])}`;
  for (const file of ["gone.txt", "saved.txt"]) fs.writeFileSync(path.join(repo, file), "old\n");
  const saved = entry("saved.txt");
  git(repo, ["add", "-A"]);
  git(repo, ["commit", "-m", "card"]);
  fs.rmSync(path.join(repo, "gone.txt"));
  // Committed as it was delivered, and then changed by other work.
  fs.writeFileSync(path.join(repo, "saved.txt"), "later work\n");
  const names = ["it's $new.txt", "first.txt", "part.txt", "--report", "=sh", "other.txt", "out.log"];
  for (const file of names) fs.writeFileSync(path.join(repo, file), "new\n");
  fs.writeFileSync(path.join(repo, ".git/info/exclude"), "*.log\n");
  const after = (...files) => ({ at: "2026-01-02", after: Object.fromEntries(files.map((file) => [file, file === "saved.txt" ? saved : file === "gone.txt" ? null : files[0] === "part.txt" ? `100644 ${"1".repeat(40)}` : `100644 ${git(repo, ["hash-object", "first.txt"])}`])) });
  const runs = [
    { id: "one", task_key: "card", status: "delivered", delivered: after("first.txt", "saved.txt") },
    { id: "beside", task_key: "card", status: "delivered", delivered: after("--report", "=sh", "out.log") },
    { id: "part", task_key: "card", status: "cleaned", delivered: after("part.txt") },
    { id: "else", task_key: "else", status: "delivered", delivered: after("other.txt") },
  ];
  const body = {};
  await suggestDecizo({ id: "two", task_key: "card", repo, follows: { chain: ["one"] }, delivered: after("gone.txt", "it's $new.txt") }, { body }, () => runs, true, true);
  assert.match(body.decizo.message, /Git ignores out\.log here/);
  assert.match(body.decizo.message, /Changed since it was delivered: part\.txt\./);
  for (const shell of ["sh", ...(fs.existsSync("/bin/zsh") ? ["/bin/zsh"] : [])]) {
    const { stdout } = spawnSync(shell, ["-c", body.decizo.suggested_command.replace(/^decizo/, "printf '%s\\n'")], { encoding: "utf8" });
    const files = ["./--report", "=sh", "first.txt", "gone.txt", "it's $new.txt", "part.txt"].flatMap((file) => ["--file", file]);
    assert.deepEqual(stdout.trim().split("\n"), ["move", "card", "review", "--ref", "checkout", ...files, "--note", "<what was delivered>"]);
  }
  const older = {};
  await suggestDecizo({ id: "two", task_key: "card", repo, delivered: after("first.txt") }, { body: older }, () => [{ id: "old", task_key: "card", status: "delivered", delivered: {} }], true, true);
  assert.equal(older.decizo.suggested_command, "decizo brief card", "the files of an older delivery are not known");
  const ignored = {};
  await suggestDecizo({ id: "card", repo, delivered: after("out.log") }, { body: ignored }, () => [], true, true);
  assert.equal(ignored.decizo.suggested_command, "decizo brief card");
  assert.doesNotMatch(ignored.decizo.message, /Nothing of it/);
  const committed = {};
  await suggestDecizo({ id: "card", repo, delivered: after("saved.txt") }, { body: committed }, () => [], true, true);
  assert.equal(committed.decizo.suggested_command, "decizo brief card", "without a file, the command would deliver the whole folder");
  assert.match(committed.decizo.message, /commit:<sha>/);
});

const accepted = (extra = {}, verdict = {}) => ({ id: "two", task_key: "card", verdict: { accepted: true, diff_hash: "d", not_seen: "none", ...verdict },
  delivered: { after: {}, checks: [{ argv: ["npm", "test"], exit_code: 0 }] }, reviews: [{ valid: true, executor: "codex", model: "m", independence: "cross_family", diff_hash: "d", label: "a" }], ...extra });

test("the evidence is one line per criterion that Decizo can read, whatever the command has", () => {
  const checks = [["npm", "test"], ["sh", "-c", "echo 'a → b' — evidence: x -> y\n  exit 0"], ["sh", "-c", "x".repeat(900)], ["sh", "-c", "a\u00a0b"]].map((argv) => ({ argv, exit_code: 0 }));
  const { evidence } = proofsOf(accepted({ delivered: { checks: [...checks, { argv: ["false"], exit_code: 1 }] } }));
  assert.equal(evidence.length, 4, "a criterion that failed proves nothing");
  assert.deepEqual(evidence.map((item) => item.line).slice(1), [2, 3, 4].map((n) => `— evidence: acceptance criterion ${n} of the run → passed (regenza two)`), "a command changed or cut would be another one");
  assert.equal(evidence[0].line, "— evidence: npm test → passed (regenza two)");
  for (const { line } of evidence) {
    assert.doesNotMatch(line, /[\n\r]/);
    assert.equal(line.split("—").length, 2, line);
    assert.equal(line.slice(line.lastIndexOf(" → ") + 3), "passed (regenza two)");
    assert.ok(line.length < 300);
  }
});

test("the note says who reviewed, what the user waived and what was left, and stays short", () => {
  assert.equal(proofsOf(accepted()).note, "Regenza two. Review: codex:m (cross_family).");
  assert.equal(proofsOf(accepted()).not_seen, undefined);
  assert.equal(proofsOf(accepted({}, { not_seen: "The phone\nlayout" })).not_seen, "The phone layout");
  assert.equal(proofsOf(accepted({ reviews: [{ valid: true, executor: "codex", model: null, effective_model: "real", diff_hash: "d", label: "a" }] })).note, "Regenza two. Review: codex:real.");
  const taken = proofsOf(accepted({ tests: { hidden: [{ target: "tests/a.test.js", names: ["tests/a.test.js"] }] }, delivered: { checks: [["node", "tests/a.test.js"], ["npm", "test"]].map((argv) => ({ argv, exit_code: 0 })) } }));
  assert.deepEqual(taken.evidence.map((item) => item.line), ["acceptance criterion 1 of the run", "npm test"].map((name) => `— evidence: ${name} → passed, with hidden tests that are not in the project (regenza two)`));
  const two = proofsOf(accepted({ tests: { hidden: ["a", "b"].map((n) => ({ target: `tests/${n}.test.js`, names: [`tests/${n}.test.js`] })) } }));
  assert.match(two.evidence[0].line, /evidence: npm test →/, "a command that names neither test keeps its text");
  const waived = proofsOf(accepted({ reviews: [{ valid: true, executor: "codex", model: "old", diff_hash: "other", label: "a" }] }, { review_waived: true, user_said: "go on — without it" })).note;
  assert.equal(waived, 'Regenza two. Required review waived by the user: "go on — without it".');
  const long = proofsOf(accepted({}, { findings_left: Array.from({ length: 40 }, (_, i) => ({ id: `R1-${i}`, summary: "s".repeat(90) })) })).note;
  assert.ok(long.length <= 250 && long.includes("Findings left: 40. Review: codex:m (cross_family). Left: R1-0"), long);
  assert.deepEqual(proofsOf({ id: "old", delivered: { after: {} } }), {}, "a run from before has nothing to give");
});

test("the evidence comes with each delivery of a card in building, and the command only with the last", async () => {
  const repo = makeRepo("evidence");
  writeCard(repo, "card", "building");
  fs.writeFileSync(path.join(repo, "new.txt"), "new\n");
  const run = { ...accepted(), repo };
  run.delivered.after = { "new.txt": `100644 ${git(repo, ["hash-object", "new.txt"])}` };
  const at = async (runs, task = run) => { const body = {}; await suggestDecizo(task, { body }, () => runs, true, true); return body.decizo; };
  const open = await at([{ id: "part2", task_key: "card", status: "running" }]);
  assert.deepEqual([open.evidence.length, open.suggested_command], [1, "decizo brief card"]);
  assert.equal((await at([{ id: "loser", task_key: "card", status: "verified", group: "g", verdict: { accepted: false } }])).suggested_command.slice(0, 23), "decizo move card review", "a refused candidate is not open work");
  const last = await at([]);
  assert.equal(last.evidence.length, 1);
  assert.match(last.suggested_command, /--note '<what was delivered> Regenza two\. Review: codex:m \(cross_family\)\.'$/);
  for (const status of ["ready", "review", "done"]) {
    writeCard(repo, "card", status);
    assert.equal((await at([]))?.evidence, undefined, status);
  }
  assert.equal(await at([], { ...run, task_key: "absent" }), undefined, "no card, no hint");
  const before = {};
  writeCard(repo, "card", "building");
  await suggestDecizo(run, { body: before }, () => [], true);
  assert.equal(before.decizo.evidence, undefined, "only after the delivery");
});
