import fs from "node:fs";
import path from "node:path";
import { contextNames, missingCriteria, namingTests, protectedCriteria, runCriteria, storeTests, uncitedHidden } from "./acceptance.mjs";
import { checkTask, environmentFailed, overlapsScope, proofKinds, reviewRequired } from "./checks.mjs";
import { staleWorktreesSummary } from "./cleanup.mjs";
import { loadConfig, parseSpec, repoDefaultWarning } from "./config.mjs";
import { chooseSpec, insideClaudeCode } from "./executors.mjs";
import { findingsOf } from "./findings.mjs";
import { followBase, inherit } from "./follow.mjs";
import { repoTop } from "./git.mjs";
import { dirtySplit, guardFailed, guardStatus } from "./guard.mjs";
import { loadTask } from "./input.mjs";
import { blockedRun, budget, pending, saveRunSnapshot, stopRun, weakProof } from "./lifecycle.mjs";
import { cliModel, effortWarnings } from "./models.mjs";
import { planNotes } from "./notes.mjs";
import { fail, next, quote, step } from "./output.mjs";
import { ensureDir, hash, readRun, repoKey, runsFor, validId, withLock, writeRun } from "./state.mjs";
import { jobActive, jobsFor } from "./supervisor.mjs";
import { assertSetupCommand, computeDiffHash, contextFiles, copiedContext, resolveSha, submodulePaths, trustedGitDir } from "./workspace.mjs";

// Approved plan: contract, warnings and scope extension.

function newCriteria(value) {
  if (value === undefined) return null;
  try {
    return JSON.parse(value);
  } catch {
    return fail("invalid_arguments", `--acceptance requires all the criteria as JSON, such as '[["npm","test"]]'.`, { flag: "--acceptance" });
  }
}

const ADD_TEST = '{"finding":"R1-1","source":"/outside/a.test.js","target":"tests/a.test.js","criterion":["node","--test","tests/a.test.js"]}';

// Adds a hidden test that reproduces a confirmed finding. It only adds a demand, so it needs no new approval, and
// it has to fail on the current work: the next attempt receives that failure, without the test.
function addTest(repo, run, text) {
  const bad = (detail) => fail("invalid_arguments", `--add-test: ${detail}`, { flag: "--add-test" });
  let given;
  try { given = JSON.parse(text); } catch { bad(`needs JSON, such as ${ADD_TEST}.`); }
  if (!given || typeof given !== "object" || Object.keys(given).some((key) => !["finding", "source", "target", "criterion"].includes(key))) bad(`accepts finding, source, target and criterion, such as ${ADD_TEST}.`);
  if (!run.proof) bad("is for runs planned with proof.");
  const blocked = blockedRun(run);
  if (blocked) return blocked;
  const known = (findingsOf(run) || []).some((item) => item.id === given.finding);
  if (!known || run.judged?.[given.finding]?.status !== "confirmed") bad(`${given.finding} is not a confirmed finding of the last review. Judge it first with review --judge.`);
  const guard = guardStatus(run);
  if (!guard.ok) return guardFailed(run, guard);
  const diff = computeDiffHash(run);
  const problem = pending(run, diff, "verify");
  if (problem) return problem;
  const hidden = [{ source: given.source, target: given.target }];
  const acceptance = given.criterion && !run.acceptance.some((argv) => hash(argv) === hash(given.criterion)) ? [...run.acceptance, given.criterion] : run.acceptance;
  const { context_files, setup } = readPlan({ repo, approved: run.plan_id }).task;
  const contract = { brief: run.brief, allowed_paths: run.allowed_paths, acceptance, tests: { ...(run.tests?.visible.length ? { visible: run.tests.visible } : {}), hidden } };
  checkTask(contract);
  const taken = [...(run.tests?.hidden || []).map((item) => item.target), ...diff.paths].filter((file) => overlapsScope(file, given.target));
  if (taken.length) return { code: 8, body: { error: "hidden_test_conflict", message: `The path of the test is taken by ${taken.join(", ")}. Give another target.`, paths: taken, next_action: step.status(run.id), run } };
  const present = contextOf(repo, context_files);
  const stored = storeTests(repo, run.base_sha, contract, { exposed: exposedPaths(repo, { setup }, present) });
  // What the executor has is the copy made when the run started, not what is in the checkout now.
  contextNames(stored.tests.hidden, copiedContext(run.context_dir));
  const uncited = uncitedHidden(given.criterion ? [given.criterion] : acceptance, stored.tests.hidden);
  if (uncited.length) bad(`no criterion runs ${given.target}. Give the command in criterion.`);
  const tests = { visible: run.tests?.visible || [], hidden: [...(run.tests?.hidden || []), ...stored.tests.hidden] };
  // Alone among the ones added for this diff: another one failing in the same command would pass for this one.
  const others = (run.amendments || []).filter((item) => item.added_test && item.diff_hash === diff.diff_hash).map((item) => item.added_test);
  const alone = { ...tests, hidden: tests.hidden.filter((item) => !others.includes(item.target)) };
  const { checks } = runCriteria({ ...run, tests: alone, acceptance: given.criterion ? [given.criterion] : acceptance }, run.worktree, { gitDir: trustedGitDir(run), all: true });
  const failing = checks.filter((check) => check.exit_code !== 0);
  if (!failing.length) return { code: 8, body: { error: "test_already_passes", next_action: step.status(run.id), run } };
  if (failing.every(environmentFailed)) return { code: 8, body: { error: "acceptance_cannot_run", fails_now: failing, next_action: step.status(run.id, "Fix the command of the test and add it again."), run } };
  const at = new Date().toISOString();
  // The tests added before for this same diff fail too: the executor hears of all of them.
  const earlier = run.verification?.passed === false && run.verification.diff_hash === diff.diff_hash ? run.verification.checks.filter((check) => check.exit_code !== 0 && !failing.some(({ argv }) => hash(argv) === hash(check.argv))) : [];
  const verification = { plan_id: run.plan_id, base_sha: run.base_sha, diff_hash: diff.diff_hash, passed: false, checks: [...earlier, ...failing.map((check) => ({ ...check, hidden: true }))], at };
  const saved = saveRunSnapshot(repo, run, { ...run, tests, acceptance, status: "failed", verification, verdict: null,
    judged: { ...run.judged, [given.finding]: { ...run.judged[given.finding], test: given.target } },
    amendments: [...(run.amendments || []), { run: run.id, task_key: run.task_key, finding: given.finding, added_test: given.target, ...(acceptance === run.acceptance ? {} : { previous_acceptance: run.acceptance, acceptance }), diff_hash: diff.diff_hash, at }] });
  if (!saved) return stopRun("run_changed_since_snapshot", step.status(run.id));
  return { code: 0, body: { added: { finding: given.finding, target: given.target }, fails_now: failing.map(({ argv, exit_code, detail }) => ({ argv, exit_code, detail })), budget: budget(repo, saved),
    ...(stored.warnings.length ? { warnings: stored.warnings } : {}),
    next_action: step.retry(saved.id, "Read fails_now first: the test has to fail because of the finding, and not because the test is wrong. Add the tests of the other confirmed findings, and then run this.") } };
}

// Changes what the user approved, for the work already done: more paths, or other criteria.
export function amend(opts) {
  const repo = repoTop(opts.repo || process.cwd());
  if (opts["add-test"] !== undefined) {
    if (opts["allow-path"] !== undefined || opts.acceptance !== undefined || opts.approved !== undefined) fail("invalid_arguments", "--add-test goes alone: it needs no approval.", { flag: "--add-test" });
    return addTest(repo, readRun(repo, opts.run), opts["add-test"]);
  }
  return withLock(repo, () => {
    const run = readRun(repo, opts.run);
    if (!run.plan_id || !fs.existsSync(run.worktree)) return stopRun("new_plan_required", step.plan(), run);
    const blocked = blockedRun(run);
    if (blocked) return blocked;
    const paths = [...new Set([...run.allowed_paths, ...[opts["allow-path"] ?? []].flat()])];
    const added = paths.filter((file) => !run.allowed_paths.includes(file));
    if (opts["allow-path"] !== undefined && !added.length) fail("invalid_arguments", "Give --allow-path with a new path.", { flag: "--allow-path" });
    const acceptance = newCriteria(opts.acceptance);
    if (!acceptance && !added.length) fail("invalid_arguments", "Give --allow-path with a new path, or --acceptance with all the criteria.");
    if (acceptance && run.group) fail("invalid_arguments", "The candidates of a best-of-n share the criteria: make a new plan to change them.", { flag: "--acceptance" });
    const judged = { allowed_paths: paths, acceptance: acceptance ?? run.acceptance, tests: run.tests };
    checkTask({ brief: run.brief, allowed_paths: paths, acceptance: judged.acceptance, ...(run.tests?.visible.length && { tests: { visible: run.tests.visible } }) });
    if (acceptance && hash(acceptance) === hash(run.acceptance)) fail("invalid_arguments", "--acceptance has the criteria the run already has.", { flag: "--acceptance" });
    if (run.tests?.hidden.some((item) => paths.some((file) => !file.endsWith("/") && overlapsScope(item.target, file)))) {
      fail("hidden_test_exposed", "--allow-path names a hidden test, and the executor would read that path in the scope.", { flag: "--allow-path" });
    }
    const { diff_hash } = computeDiffHash(run);
    const proposal = { run: run.id, task_key: run.task_key,
      ...(added.length ? { previous: run.allowed_paths, allowed_paths: paths } : {}),
      ...(acceptance ? { previous_acceptance: run.acceptance, acceptance } : {}), diff_hash };
    // Only what the user approves: the run, what changes and the diff they saw. An earlier change makes it another
    // proposal, so an old approval does not bring back what was replaced.
    const approval = hash({ run: run.id, after: run.amendments?.length || 0, allowed_paths: paths, ...(acceptance ? { acceptance } : {}), diff_hash });
    const command = [`amend --run ${run.id}`, ...added.map((file) => `--allow-path ${quote(file)}`), ...(acceptance ? [`--acceptance ${quote(JSON.stringify(acceptance))}`] : [])].join(" ");
    const warnings = acceptance ? [...uncitedHidden(acceptance, run.tests?.hidden), ...missingFiles(repo, run.base_sha, { ...judged, risk: run.risk })] : [];
    if (!opts.approved) return { code: 0, body: { proposal, approval, ...(warnings.length ? { warnings } : {}),
      next_action: next(`${command} --approved ${approval}`, `Only after the user approves ${acceptance ? "the change in the chat, seeing the old and the new criteria and why. A new criterion was not tried on the base" : "the scope extension in the chat"}.`) } };
    if (opts.approved !== approval) return stopRun("approval_mismatch", next(command, "Shows the current proposal and its hash."), run);
    const amendment = { ...proposal, approval, at: new Date().toISOString() };
    const saved = writeRun(repo, { ...run, allowed_paths: paths, acceptance: judged.acceptance, amendments: [...(run.amendments || []), amendment],
      verification: null, verdict: null, reviews: [],
      archived_reviews: [...(run.archived_reviews || []), ...(run.reviews || [])] });
    return { code: 0, body: { amendment, budget: budget(repo, saved), next_action: step.verify(saved.id, `The ${acceptance ? "criteria" : "scope"} changed: the previous verification and review no longer count.`) } };
  });
}

// The context files that are still in the checkout: a run may outlive them.
const contextOf = (repo, list = []) => { const left = list.filter((file) => fs.existsSync(path.join(repo, file))); return left.length ? contextFiles(repo, left) : []; };

// Checkout directories and files the contract hands to the executor: a hidden test must not be there.
function exposedPaths(repo, task, context) {
  const linked = [...(task.setup?.link || []), ...(task.setup?.symlink || [])].map((rel) => path.join(repo, String(rel)));
  return [...context.map((file) => file.real), ...linked.filter((file) => fs.existsSync(file)).map((file) => fs.realpathSync(file))];
}

function savePlan(repo, contract) {
  const id = hash(contract);
  const file = path.join(repoKey(repo).dir, "plans", id + ".json");
  ensureDir(path.dirname(file));
  fs.writeFileSync(file, JSON.stringify(contract), { mode: 0o600 });
  return id;
}

// Only for Claude through the CLI does Regenza deny the executor access to the state.
function hiddenReadable(executors) {
  return [...new Set(executors)].filter((executor) => executor !== "claude" || insideClaudeCode()).map((executor) => ({ code: "hidden_tests_readable", executor,
    message: `${executor === "claude" ? "The Claude Code subagent" : `The ${executor} CLI`} does not block reads of the Regenza state, where the hidden tests are. The executor is not given the path, but may find them if it searches the disk. Delete the source files after plan.` }));
}

export function plan(opts) {
  const repo = repoTop(opts.repo || process.cwd());
  let previous;
  const { candidates, ...task } = loadTask(opts.task, (given) => {
    if (given.follows === undefined) return given;
    const found = inherit(repo, given, (run) => readPlan({ repo, approved: run.plan_id }).task);
    previous = found.previous;
    return found.task;
  }, { propertyTests: loadConfig(repo).config.property_tests !== false });
  const quota = budget(repo, { ...task, follows: previous });
  if (quota.remaining < (candidates?.length || 1)) {
    return { code: 3, body: { error: "cap_reached", ...quota, ...(candidates && { message: `Each candidate uses one attempt of the task_key: there are ${candidates.length}, and ${quota.remaining} left.` }) } };
  }
  if (candidates && !validId(`${task.id}-a`)) fail("invalid_contract", "With candidates, the id can have at most 39 characters: each run gets a suffix.", { field: "id" });
  const effective = loadConfig(repo);
  const { config } = effective;
  const requested = candidates ? candidates.map((item) => ({ ...parseSpec(item, "candidates"), effort: task.effort })) : [task];
  const choices = requested.map((item) => chooseSpec("implement", item, config));
  const followed = previous && followBase(repo, task, previous);
  if (followed) {
    task.allowed_paths = followed.allowed_paths;
    task.follows = followed.follows;
    if (followed.tests) task.tests = followed.tests;
    else delete task.tests;
  }
  const dirtyPaths = followed ? { in_scope: [], outside: followed.outside } : dirtySplit(repo, task.allowed_paths);
  const dirty = dirtyPaths.in_scope.length > 0;
  if (dirty && task.allow_dirty_base !== true) {
    fail("dirty_checkout", `Dirty checkout inside the task scope (${dirtyPaths.in_scope.slice(0, 5).join(", ")}). The worktree starts from HEAD and would not see these changes. Confirm in the chat whether the task can use only the committed base before setting allow_dirty_base.`, { paths: dirtyPaths.in_scope });
  }
  if (task.setup?.command) assertSetupCommand(task.setup.command);
  const context = contextFiles(repo, task.context_files);
  const base = followed ? followed.base : resolveSha(repo, "HEAD");
  const tests = task.tests && storeTests(repo, base, task, { exposed: exposedPaths(repo, task, context), context, inherited: previous?.run.tests?.hidden });
  if (task.proof.bug && !namingTests(tests?.tests, task.acceptance).length) {
    fail("proof_required", "No criterion names the test of the bug, so nothing can show that it fails on the original code. Add a criterion with its path or its folder.", { field: "acceptance" });
  }
  const shared = { ...task, repo, base_sha: base, task_key: task.task_key ?? task.id, dirty, ...(tests && { tests: tests.tests }) };
  // Best-of-n: one contract per candidate, with its own id, and the group contract, which is the approved one.
  const contract = candidates
    ? { ...shared, group: task.id, candidates: choices.map(({ spec }, i) => {
        const id = `${task.id}-${"abc"[i]}`;
        return { id, ...spec, plan_id: savePlan(repo, { ...shared, ...spec, id, group: task.id }) };
      }) }
    : { ...shared, ...choices[0].spec };
  const id = savePlan(repo, contract);
  const stale = staleWorktreesSummary(repo);
  const outside = dirtyPaths.outside.length
    ? { dirty_outside_scope: { paths: dirtyPaths.outside.slice(0, 20), count: dirtyPaths.outside.length, note: "Outside allowed_paths: the worktree does not see these changes. If the executor needs any of them, commit first or mention it in the brief." } }
    : {};
  const contextSummary = context.length ? { context: { files: context.length, bytes: context.reduce((n, f) => n + f.bytes, 0), note: "Read-only copy of the current checkout, made in prepare." } } : {};
  const submodules = submodulePaths(repo);
  const warnings = [...effective.warnings, ...(choices[0].why === "config" ? repoDefaultWarning(effective, "implement") : []), ...choices.flatMap(({ spec }) => effortWarnings(spec)),
    ...(followed?.warnings || []), ...(tests?.warnings || []), ...uncitedHidden(task.acceptance, tests?.tests.hidden),
    ...(submodules.length ? [{ code: "submodules_missing", paths: submodules, message: `The repository has submodules (${submodules.join(", ")}): the worktree comes without them. If the task needs that code, use setup.command with git submodule update --init.` }] : []),
    ...(tests?.tests.hidden.length ? hiddenReadable(choices.map(({ spec }) => spec.executor)) : []),
    ...scopeOverlaps(repo, task.allowed_paths), ...unlistedCriteria(repo, base, task), ...missingFiles(repo, base, task),
    ...(candidates ? [{ code: "candidates_cost", message: `Best-of-n: ${candidates.length} executors do the same task, using ${candidates.length} times the quota of one run. Say so when you ask for approval.` }] : [])];
  const describe = ({ spec, why }) => ({ executor: spec.executor, model: spec.model ?? "CLI default", effective_model: cliModel(spec) ?? "CLI default", effort: spec.effort ?? "CLI default", why, family: spec.family });
  const proof = { proof: { ...task.proof, kind: proofKinds(task.proof) } };
  const review_required = reviewRequired(task, task.allowed_paths);
  const choice = candidates ? { candidates: choices.map((item, i) => ({ run: contract.candidates[i].id, ...describe(item) })), ...proof, review_required } : { ...describe(choices[0]), ...proof, review_required };
  const why = !followed || followed.shown.approval_needed.length ? "Only after the user approves this plan in the chat."
    : "Run it now: the request of the user covers it, because the scope, the criteria and the model are those they approved. Tell them what is in follows.user_changes.";
  return { code: 0, body: { plan: contract, plan_id: id, ...(followed ? { follows: followed.shown } : {}), choice, ...quota, ...outside, ...contextSummary, ...planNotes(repo, task.allowed_paths), ...(warnings.length ? { warnings } : {}), ...(stale ? { stale_worktrees: stale } : {}), next_action: next(`run --approved ${id}`, why) } };
}

// Open runs of the repository (not cleaned, delivered or refused), including those the supervisor is
// still preparing, whose allowed_paths overlap the plan's. Only warns.
function scopeOverlaps(repo, allowed) {
  const runs = runsFor(repo);
  const open = [...runs.filter((run) => !["cleaned", "delivered"].includes(run.status) && run.verdict?.accepted !== false),
    ...jobsFor(repo).filter((job) => jobActive(job) && !runs.some((run) => run.id === job.id))];
  return open.map((run) => ({ run: run.id, paths: allowed.filter((item) => (run.allowed_paths || []).some((other) => overlapsScope(item, other))) }))
    .filter((item) => item.paths.length)
    .map((item) => ({ code: "scope_overlap", ...item, message: `Run ${item.run}, still open, also touches ${item.paths.join(", ")}.` }));
}

// A criterion that cites a base file covered only by its directory: if the executor changes it, verify
// fails with acceptance_tampered. Better to know before spending the run.
function unlistedCriteria(repo, base, task) {
  const paths = protectedCriteria(repo, base, task);
  return paths.length ? [{ code: "acceptance_file_not_listed", paths,
    message: `The acceptance criteria cite ${paths.join(", ")}, which allowed_paths covers only by directory: if the executor changes or removes one of them, verify fails. If it should change the file, list the exact path.` }] : [];
}

// A criterion that cites a file that does not exist yet and that the executor may create.
function missingFiles(repo, base, task) {
  const paths = missingCriteria(repo, base, task);
  return paths.length ? [{ code: "acceptance_file_missing", paths,
    message: `The acceptance criteria cite ${paths.join(", ")}, which does not exist in the base. If the executor creates it, ${weakProof(task.risk)}` }] : [];
}

export function readPlan(opts) {
  if (opts.task || typeof opts.approved !== "string" || !/^[a-f0-9]{64}$/.test(opts.approved)) {
    fail("invalid_arguments", "Use plan --task - and, after approval in the chat, run --approved <plan_id>.", { flag: "--approved" });
  }
  const repo = repoTop(opts.repo || process.cwd());
  const file = path.join(repoKey(repo).dir, "plans", opts.approved + ".json");
  if (!fs.existsSync(file)) fail("plan_not_found", "Unknown plan in this repository.");
  const task = JSON.parse(fs.readFileSync(file, "utf8"));
  if (hash(task) !== opts.approved || task.repo !== repo) fail("plan_changed", "The plan changed. Create a new plan.");
  return { repo, task };
}
