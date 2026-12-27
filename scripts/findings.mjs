import fs from "node:fs";
import { fail, next, quote, step } from "./output.mjs";
import { hash, latestReviews } from "./state.mjs";

// What the coordinator decided about each finding of a review, and which ones hold the delivery. Only for runs
// whose contract has `proof`: the others keep the rules they were approved with.

export const KINDS = ["defect", "weak_test", "out_of_scope", "convention"];
// Reviews of different diffs before the user has to decide.
export const MAX_ROUNDS = 3;

// The rest goes to the summary for the user, and does not hold the delivery.
const holds = (item) => ["high", "medium"].includes(item.severity) && ["defect", "weak_test"].includes(item.kind ?? "defect");

function stored(item) {
  try {
    const { report } = JSON.parse(fs.readFileSync(item.file, "utf8"));
    return hash(report) === item.report_hash ? report.findings : null;
  } catch {
    return null;
  }
}

// Findings of the reviews of the last reviewed diff, or null when a stored review cannot be read: that is not
// the same as no finding. A valid review made after the damaged one takes its place.
export function findingsOf(run, reviews = latestReviews(run)) {
  const read = reviews.map((item) => (item.findings ? stored(item) : []));
  const damaged = read.lastIndexOf(null);
  if (damaged >= 0 && !reviews.some((item, i) => i > damaged && item.valid)) return null;
  return read.flatMap((found) => found || []);
}

const statusOf = (run, item) => run.judged?.[item.id]?.status;
const brief = ({ id, severity, kind, file, line, summary }) => ({ id, severity, kind: kind ?? "defect", file, line, summary });

// Findings the executor receives: with `proof`, only the ones the coordinator confirmed.
export function findingsToFix(run) {
  if (run.proof) return (findingsOf(run) || []).filter((item) => statusOf(run, item) === "confirmed");
  return latestReviews(run).filter((item) => item.findings).flatMap((item) => (stored(item) || []).slice(0, 20));
}

// Findings that go with the delivery, for the summary to the user.
export function findingsLeft(run) {
  const left = (run.proof && findingsOf(run) || []).filter((item) => statusOf(run, item) !== "rejected");
  return left.length ? { findings_left: left.map((item) => ({ ...brief(item), status: statusOf(run, item) ?? "not_judged" })) } : {};
}

// Each reviewed diff with a confirmed problem is one round, however many reviewers read it.
export const roundsOf = (run) => new Set(Object.values(run.judged || {}).filter((item) => item.status === "confirmed" && item.holds).map((item) => item.diff_hash)).size;
const limitOf = (run) => run.review_limit ?? MAX_ROUNDS;

const stop = (error, run, findings, next_action, extra = {}) => ({ code: 8, body: { error, findings: findings.map(brief), ...extra, next_action, run } });

const judgeNext = (run, items) => next(`review --run ${run.id} --judge ${quote(JSON.stringify(items.map(({ id }) => ({ id, status: "confirmed|rejected", why: "<what the code shows>" }))))}`,
  "Check each finding in the code and record what you found. Only the confirmed ones go to the executor.");

const testNext = (run, item) => next(`amend --run ${run.id} --add-test '{"finding":"${item.id}","source":"<file outside the repository>","target":"<path in the repository>","criterion":["<command>","<target>"]}'`,
  `Write a test that fails because of ${item.id}, and add it before the fix. If it cannot be reproduced, judge it again with "no_test" and the reason.`);

export const acceptAnyway = (run, why, found = []) => next(`finish --run ${run.id} --accepted yes --user-said '<their words>'${found.length ? ` --accept-findings ${found.map((item) => item.id).join(",")}` : ""} --used '<what you ran and saw>' --not-seen '<what you did not check>'`, why);

const untested = (run, items) => items.filter((item) => (item.kind ?? "defect") === "defect" && !run.judged[item.id].test && !run.judged[item.id].no_test);

const exhausted = (run, confirmed) => stop("review_rounds_exhausted", run, confirmed, [
  acceptAnyway(run, "Show the findings to the user. Only if they decide to take the work with them.", confirmed),
  next(`run --run ${run.id} --user-said '<their words>'`, "Only if they ask for one more round.")], { rounds: roundsOf(run) });

const confirmedOf = (run, held) => held.filter((item) => statusOf(run, item) === "confirmed");

// What to do with the findings: judge them, reproduce them, and only then fix them.
export function findingStep(run) {
  const held = (findingsOf(run) || []).filter(holds);
  const open = held.filter((item) => !statusOf(run, item));
  if (open.length) return stop("review_findings", run, open, judgeNext(run, open));
  const confirmed = confirmedOf(run, held);
  if (!confirmed.length) return null;
  if (roundsOf(run) >= limitOf(run)) return exhausted(run, confirmed);
  const missing = untested(run, confirmed);
  if (missing.length) return stop("finding_without_test", run, missing, missing.map((item) => testNext(run, item)));
  return stop("confirmed_findings", run, confirmed, step.retry(run.id, "The executor receives the confirmed findings and the criteria that fail because of them."));
}

// What stops the acceptance. The user can take the work with confirmed findings, each one named: their words
// about something else, such as going on without a review, do not cover them.
export function findingProblem(run, reviews, { user_said, accepted_findings = [] } = {}) {
  if (findingsOf(run, reviews) === null) return stop("review_required", run, [], step.review(run.id, "A stored review cannot be read: review again."));
  if (!reviews.length) return null;
  const problem = findingStep(run);
  const taken = user_said && confirmedOf(run, (findingsOf(run) || []).filter(holds)).every((item) => accepted_findings.includes(item.id));
  return problem?.body.error !== "review_findings" && taken ? null : problem;
}

// What stops another attempt. `said` asks for one more round after the limit: returns the new limit in `extend`.
export function retryProblem(run, said) {
  const problem = run.proof && findingStep(run);
  if (!problem || problem.body.error === "confirmed_findings") return {};
  if (problem.body.error !== "review_rounds_exhausted" || !said) return { problem };
  const again = findingStep({ ...run, review_limit: roundsOf(run) + 1 });
  return again && again.body.error !== "confirmed_findings" ? { problem: again } : { extend: roundsOf(run) + 1 };
}

// The words of the user, given in a flag.
export function userSaid(opts) {
  const said = opts["user-said"];
  if (said === undefined) return undefined;
  if (typeof said !== "string" || !said.trim()) fail("invalid_arguments", "--user-said needs what the user said, in their words.", { flag: "--user-said" });
  return said.trim();
}

// Reads the judgements of --judge against the findings of the run.
export function readJudgements(run, text) {
  const bad = (detail) => fail("invalid_arguments", `--judge: ${detail}`, { flag: "--judge" });
  let list;
  try { list = JSON.parse(text); } catch { bad('needs a JSON list, such as [{"id":"R1-1","status":"confirmed","why":"..."}].'); }
  const known = findingsOf(run);
  const { diff_hash } = latestReviews(run).at(-1) || {};
  if (!known) bad("a stored review cannot be read. Review again.");
  if (!Array.isArray(list) || !list.length) bad("needs a list with at least one finding.");
  const words = (value) => typeof value === "string" && value.trim();
  return Object.fromEntries(list.map((item) => {
    if (!known.some((finding) => finding.id === item?.id)) bad(`there is no finding ${item?.id} in the last review (${known.map((finding) => finding.id).join(", ") || "it has none"}).`);
    if (Object.keys(item).some((key) => !["id", "status", "why", "no_test"].includes(key))) bad(`${item.id} accepts id, status, why and no_test.`);
    if (!["confirmed", "rejected"].includes(item.status)) bad(`the status of ${item.id} is confirmed or rejected.`);
    if (!words(item.why)) bad(`${item.id} needs why: what the code shows.`);
    if (item.no_test !== undefined && (item.status !== "confirmed" || !words(item.no_test))) bad(`no_test of ${item.id} is the reason why a confirmed finding cannot be reproduced.`);
    const before = run.judged?.[item.id];
    return [item.id, { status: item.status, why: item.why.trim(), ...(item.no_test ? { no_test: item.no_test.trim() } : {}), ...(before?.test ? { test: before.test } : {}), holds: holds(known.find((finding) => finding.id === item.id)), diff_hash, at: new Date().toISOString() }];
  }));
}
