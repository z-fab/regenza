#!/usr/bin/env node
import fs from "node:fs";
import { observe } from "./activity.mjs";
import { askOrPanel } from "./ask.mjs";
import { cleanup } from "./cleanup.mjs";
import { deliver } from "./deliver.mjs";
import { doctor, init, VERSION } from "./doctor.mjs";
import { finish } from "./finish.mjs";
import { repoTop } from "./git.mjs";
import { cancel } from "./group.mjs";
import { settle, summarize } from "./jobs.mjs";
import { suggestDecizo } from "./decizo.mjs";
import { notes } from "./notes.mjs";
import { commandsFor, complete, errorResult, fail } from "./output.mjs";
import { amend, plan } from "./plan.mjs";
import { stopActive } from "./process.mjs";
import { review } from "./review.mjs";
import { launch, supervise } from "./run.mjs";
import { dispatcherStamp, readRun, runsFor, stateRoot, validId } from "./state.mjs";
import { status, waitRun } from "./status.mjs";
import { verify } from "./verify.mjs";

// Exits only after the whole answer is written: a pipe takes it in parts (64 KB on macOS and Linux).
async function emit(code, payload) {
  const { error, message, ...body } = complete({ code, body: payload }).body;
  process.stdout.on("error", () => {}); // The reader closed the pipe: the exit code still counts.
  await new Promise((resolve) => { process.stdout.write(`${JSON.stringify({ ok: code === 0, error, message, ...body }, null, 2)}\n`, resolve); });
  process.exit(code);
}

function parseArgs(argv) {
  const [cmd, ...rest] = argv;
  const opts = {};
  for (let i = 0; i < rest.length; i += 1) {
    const token = rest[i];
    if (!token.startsWith("--")) {
      fail("invalid_arguments", `Unexpected argument: ${token}`);
    }
    const key = token.slice(2);
    const next = rest[i + 1];
    if (next === undefined || next.startsWith("--")) {
      opts[key] = true;
      continue;
    }
    if (opts[key] === undefined) {
      opts[key] = next;
    } else if (Array.isArray(opts[key])) {
      opts[key].push(next);
    } else {
      opts[key] = [opts[key], next];
    }
    i += 1;
  }
  return { cmd, opts };
}

const HELP = {
  doctor: "doctor [--repo <repo>] [--canary [executor]]  For each executor: installed, version, login, sandbox test, confirmed usage limit and available models with their family. Also tests the sandbox of the acceptance criteria (criteria_sandbox).",
  init: "init [--repo <repo>] [--show | --harnesses a,b --never x,y:glob --implement e:m --review e:m --ask e:m,e:m --property-tests yes|no [--repo-local]]  Without flags, returns what doctor found and the questions for the user; with flags, writes the config. --property-tests has the answer of the user about using a property testing library.",
  plan: 'plan --repo <repo> --task -  JSON on stdin. Example {"id":"fix","brief":"Fix the form","allowed_paths":["src/"],"acceptance":[["npm","test"]],"proof":{"kind":"criteria","why":"only text changes"},"executor":"codex"}. proof is required: kind hidden (a test the executor does not see), property (a rule for any input), both in a list, or criteria (only the commands); why in one line; bug true when the test must fail on the original code; tests_from with the run that writes the hidden tests. executor is required when the config has no implement default. Optional: model and effort (without them the CLI default applies), risk normal|high, task_key (links runs of the same task; id is the run), max_attempts (default 4 per task_key), timeout_sec, context_files, setup, allow_dirty_base (only for local changes inside allowed_paths), tests ({"visible":["tests/a.test.js"],"hidden":[{"source":"/outside/b.test.js","target":"tests/b.test.js"}]}: coordinator tests; visible is read-only and the executor never sees hidden), follows (the id of a delivered run: an adjustment that starts from the main checkout as it is now, uncommitted delivery included, and inherits its contract; give only id, brief and what changes) and candidates (["codex:<m>","cursor:<m>"], 2 or 3, instead of executor and model: best-of-n, one run per candidate). Guard: a change in the main checkout inside allowed_paths, or in the worktree .git/HEAD, blocks verify, review, acceptance and deliver; any other change in the main checkout is listed in main_changes and acceptance requires --ack <ack_hash>.',
  run: "run --repo <repo> (--approved <plan_id> [--ignore-environment] | --run <id> [--user-said '<words>']) [--wait]  Only after the user approves in the chat. Returns the id at once; a detached supervisor prepares the worktree, executes and verifies, within the contract timeout_sec. --run repeats the approved run in the same worktree, with feedback from the previous attempt (failed acceptance criteria and open findings) and the session resumed when the CLI allows it. --user-said asks for one more round of fixes after the limit. --wait waits for the end (run + wait). A plan with candidates starts one run per candidate and returns the group.",
  wait: "wait --repo <repo> (--run <id> | --group <id>) [--timeout-sec N]  Waits for the run to finish and returns its result, with the same exit code. If the wait times out first, exits with code 9 (wait_timeout) and the run continues. A run that is with a Claude subagent comes back at once, with the next step. With --group, waits for all candidates and returns the ranking; exits with no_eligible_candidate if none passed.",
  cancel: "cancel --repo <repo> (--run <id> | --group <id>)  Stops the executor and the supervisor, marks the run as cancelled and keeps the diff. With --group, stops every best-of-n candidate still running.",
  status: "status --job <id> | --repo <repo> [--run <id> [--diff] | --group <id>]  With --run, returns the activity (phase, last line, times) and the next_action. A dead supervisor becomes interrupted. With --group, returns the best-of-n candidates and, once all have finished, the ranking.",
  verify: "verify --repo <repo> --run <id> [--with-tests-from <run>]  Collects and verifies the current diff. With coordinator tests, the acceptance criteria run in a disposable copy. --with-tests-from adds, as hidden tests, the files written by another verified run; it refuses a path another hidden test already uses.",
  amend: "amend --run <id> (--add-test '<json>' | [--allow-path <path>]... [--acceptance '<json>'] [--approved <hash>])  Proposes more paths or other criteria for the work already done, and applies them with --approved, after the user's ok. --acceptance has all the criteria, such as [[\"npm\",\"test\"]]. --add-test adds a hidden test that reproduces a confirmed finding, with no new approval; it has to fail on the current work: {\"finding\":\"R1-1\",\"source\":\"/outside/a.test.js\",\"target\":\"tests/a.test.js\",\"criterion\":[\"node\",\"--test\",\"tests/a.test.js\"]}.",
  review: "review --repo <repo> --run <id> (--judge '<json>' | [--executor <e> [--model <m>]] [--effort e] [--follow-up] [--record <review.json> --diff-hash <h> [--model <m>]] [--focus \"...\"] [--attach a.png,b.png] [--only-attachments] [--timeout-sec 1800] [--job <id>] [--retry-on-timeout])  --judge records what you found in the code about each finding, such as [{\"id\":\"R1-1\",\"status\":\"confirmed|rejected\",\"why\":\"...\"}], with no_test and the reason when a confirmed one cannot be reproduced. Without --executor, uses the review default from the config. The author's executor is allowed with another model; the independence (cross_family, same_family_other_model, same_model_clean_context) is recorded. Inside Claude Code, Claude comes back as handoff.prompt_file; --record stores the subagent JSON, with the diff_hash of the handoff. The reviewer reads a disposable copy made by git, never the worktree.",
  ask: "ask [--repo <repo>] [--base <ref>] [--panel e:m,e:m[,e:m] | --executor <e> [--model <m>]] [--effort e] --question <file|-> [--out <file; directory for a panel>] [--check] [--timeout-sec 1800] [--job <id>] [--retry-on-timeout] [--attach ...] [--only-attachments]  Without --executor or --panel, uses the ask default from the config. --check validates without running. Inside Claude Code, Claude comes back as handoff.prompt_file. A change in the main checkout during the consultation is listed in main_changes.",
  finish: "finish --run <id> [--accepted yes|no] [--used <text> --not-seen <text>] [--notes <text>] [--user-said <words> [--accept-findings R1-1,R1-2]] [--ack <ack_hash>] [--cleanup]  Records the acceptance or rejection. Acceptance needs --used, with what you ran and saw (or why there is nothing to run), and --not-seen, with what you did not check (or none). --user-said has the words of the user when they accept without the review; --accept-findings names the confirmed findings they take. In a rejection, the rejection note goes to the executor in the next run --run. Accepting a best-of-n candidate refuses the others. Acceptance requires --ack when the main checkout changed outside the scope (main_changes). After deliver, --cleanup removes the worktree and the branch in the same step.",
  deliver: "deliver --repo <repo> --run <id> [--yes [--setup-after-patch]]  Only for an accepted run. Checks the accepted patch on the current HEAD in a disposable worktree (it applies cleanly and passes the acceptance criteria, after the plan setup.command) and applies it to the main checkout, without commit or stage; the coordinator commits when the user approves. Without --yes it only lists the files; with --yes it applies them, which the approval of the plan covers. --setup-after-patch runs setup.command after the patch, which executes the executor's code outside the sandbox: only with the user's approval of the files that control it.",
  notes: 'notes [--repo <repo>] [--list [--path <path>]... | --add <file|-> [--replace n1,n2] | --drop n1,n2]  The notes board of the repository, which plan, the executors and the reviewers read. --add takes JSON, on stdin with -: {"text":"what was learned","test":"scenario that later work should check, or null","paths":["src/"],"run":"<run it came from>"}; only text is required, and without paths the note is about the whole repository. --replace takes out the notes that the new one joins or shortens.',
  cleanup: "cleanup --repo <repo> (--list | --merged --yes | --run <id> --yes [--discard] [--delete-branch])  A run that was refused, has no diff, or whose content is all in the main checkout or in a commit (delivered or applied by hand) is removed without --discard. One with content that is only in the worktree, a staged change or a commit of its own requires --discard, and the reason names the files.",
};

async function main() {
  process.once("SIGTERM", () => stopActive("SIGTERM"));
  process.once("SIGINT", () => stopActive("SIGINT"));
  try {
    const argv = process.argv.slice(2);
    if (!argv[0] || argv[0] === "help" || argv[0] === "--help" || argv.includes("--help") || argv.includes("-h")) {
      const cmd = argv[0] && !argv[0].startsWith("-") && argv[0] !== "help" ? argv[0] : argv[1];
      await emit(0, HELP[cmd] ? { usage: HELP[cmd] } : { commands: HELP });
    }
    if (["--version", "-v", "version"].includes(argv[0])) await emit(0, { version: VERSION });
    const { cmd, opts } = parseArgs(argv);
    if (typeof opts.repo === "string" && fs.existsSync(opts.repo)) commandsFor(fs.realpathSync(opts.repo));
    if (cmd === "supervise") {
      await supervise(opts);
      process.exit(0);
    }
    if (HELP[cmd] && validId(opts.run)) settle(opts.repo || process.cwd(), opts.run);
    let result;
    if (cmd === "doctor") result = doctor(opts);
    else if (cmd === "init") result = init(opts);
    else if (cmd === "amend") result = amend(opts);
    else if (cmd === "finish") {
      result = finish(opts);
      if (opts.accepted === "yes" && result.code === 0) {
        await suggestDecizo(readRun(repoTop(opts.repo || process.cwd()), opts.run), result, runsFor, true);
      }
    }
    else if (cmd === "deliver") {
      result = deliver(opts);
      if (result.body.applied === true) {
        await suggestDecizo(readRun(repoTop(opts.repo || process.cwd()), opts.run), result, runsFor, true, true);
      }
    }
    else if (cmd === "plan") {
      result = plan(opts);
      await suggestDecizo(result.body.plan, result, runsFor);
    }
    else if (cmd === "run") result = await launch(opts);
    else if (cmd === "wait") result = await waitRun(opts);
    else if (cmd === "cancel") result = cancel(opts);
    else if (cmd === "verify") result = verify(opts);
    else if (cmd === "review") result = await observe(stateRoot(), cmd, opts, dispatcherStamp, review);
    // --check only validates: it opens no job (the --job id stays free for the real consultation).
    else if (cmd === "ask") result = opts.check === true ? await askOrPanel(opts) : await observe(stateRoot(), cmd, opts, dispatcherStamp, askOrPanel);
    else if (cmd === "cleanup") result = cleanup(opts);
    else if (cmd === "notes") result = notes(opts);
    else if (cmd === "status") result = status(opts);
    else {
      fail("unknown_command", `Unknown command: ${cmd}. Run help to see the list.`, { command: cmd });
    }
    if (["run", "wait", "cancel", "verify"].includes(cmd)) result = summarize(result);
    await emit(result.code, result.body);
  } catch (error) {
    const { code, body } = errorResult(error);
    await emit(code, body);
  }
}

main();
