import fs from "node:fs";
import path from "node:path";
import { namingTests } from "./acceptance.mjs";
import { differing, treeContent } from "./delivery.mjs";
import { runGit } from "./git.mjs";
import { latestReviews } from "./state.mjs";

const quoted = (text) => /^[\w./@%+,:-]+$/.test(text) ? text : `'${text.replaceAll("'", "'\\''")}'`;
const fileOption = (file) => `--file ${quoted(file.startsWith("-") ? `./${file}` : file)} `;

// What the runs of the card put in the main checkout and has no commit yet. Decizo needs the list when
// another card is under way, so that work in other files does not undo the delivery.
// `hidden` has the files that git ignores there, which Decizo cannot follow. `touched` has those that are no
// longer as delivered: the user may have adjusted them, or it may be other work.
function deliveredFiles(repo, card, task, runsFor) {
  const chain = task.follows?.chain || [];
  const runs = runsFor(repo).filter((r) => r.id !== task.id && r.delivered?.after && (chain.includes(r.id) || [r.task_key, r.id].includes(card)))
    .sort((x, y) => String(x.delivered.at).localeCompare(String(y.delivered.at)));
  const content = Object.assign(Object.create(null), ...[...runs, task].map((r) => r.delivered?.after || {}));
  const names = (args) => runGit(repo, args).split("\0");
  const changed = new Set([...names(["diff", "--name-only", "-z", "--no-renames", "HEAD"]), ...names(["ls-files", "--others", "--exclude-standard", "-z"])]);
  const head = treeContent(repo, "HEAD");
  // With the delivered content already in HEAD, what is changed in the file now is later work.
  const open = Object.keys(content).filter((file) => !file.startsWith(".decizo/") && (head.get(file) ?? null) !== content[file]).sort();
  return { files: open.filter((file) => changed.has(file)), hidden: open.filter((file) => !changed.has(file) && !head.has(file) && fs.lstatSync(path.join(repo, file), { throwIfNoEntry: false })),
    touched: differing(repo, Object.fromEntries(open.map((file) => [file, content[file]]))) };
}

// The file of a card, or null. A link that leads somewhere else does not count.
function cardFile(repo, card) {
  if (!card || !/^[a-z0-9][a-z0-9-]*$/.test(card)) return null;
  const file = path.join(repo, ".decizo", "cards", card, card + ".md");
  return fs.existsSync(file) && fs.realpathSync(file) === path.join(fs.realpathSync(repo), ".decizo", "cards", card, card + ".md") && fs.statSync(file).isFile() ? file : null;
}

// A note saved on the board may also belong to the card of the task: only the command, never the writing.
export function suggestNote(run, note) {
  try {
    const card = run && [run.task_key, run.id].find((id) => cardFile(run.repo, id));
    const text = note.text + (note.test ? ` Test: ${note.test}` : "");
    return card ? { decizo: { card, suggested_command: `decizo note ${card} ${quoted(text)}`, message: "Optional: only if the note also helps who reads the card." } } : {};
  } catch {
    return {};
  }
}

const oneLine = (text) => String(text ?? "").replace(/\s+/g, " ").trim();
const cut = (text, max) => ([...text].length > max ? `${[...text].slice(0, max - 1).join("")}…` : text);

// The command as it goes in a line of the Plan, or null when it would not be the same command there: it has
// spaces that Decizo joins, a mark that it reads, or is too long.
function asLine(argv) {
  const command = argv.map((arg) => quoted(String(arg))).join(" ");
  return command !== oneLine(command) || /\s—\s+(previous|failed|evidence|kept|stale)\b/.test(command) || command.length > 240 ? null : command;
}

// What the delivery proved, ready for the Plan of the card. Only text: the coordinator writes it.
export function proofsOf(run) {
  const { verdict, delivered } = run;
  const checks = delivered?.checks || [];
  if (!checks.length || !verdict) return {};
  // A hidden test that did not go along with the delivery ran, but the project does not have it.
  const kept = { hidden: (run.tests?.hidden || []).filter((item) => !delivered.tests?.includes(item.target)) };
  const passed = kept.hidden.length ? "passed, with hidden tests that are not in the project" : "passed";
  const evidence = checks.flatMap(({ argv, exit_code }, i) => {
    if (exit_code !== 0) return [];
    const command = namingTests(kept, [argv]).length ? null : asLine(argv);
    return [{ criterion: argv, line: `— evidence: ${command ?? `acceptance criterion ${i + 1} of the run`} → ${passed} (regenza ${run.id})` }];
  });
  const reviews = latestReviews(run).filter((item) => item.valid && item.diff_hash === verdict.diff_hash)
    .map((item) => `${item.executor}:${cut(item.effective_model || item.model || "default", 40)}${item.independence ? ` (${item.independence})` : ""}`);
  const left = verdict.findings_left || [];
  // What the user has to know first: the end is what gets cut.
  const note = cut([`Regenza ${run.id}.`,
    ...(verdict.review_waived ? [`Required review waived by the user: "${cut(oneLine(verdict.user_said), 60)}".`] : []),
    ...(left.length ? [`Findings left: ${left.length}.`] : []),
    ...(reviews.length ? [`Review: ${reviews.join(", ")}.`] : []),
    ...(left.length ? [`Left: ${left.map((item) => `${item.id} ${oneLine(item.summary)}`).join("; ")}.`] : [])].join(" "), 250);
  const unseen = oneLine(verdict.not_seen);
  return { evidence, ...(unseen && !/^none\.?$/i.test(unseen) ? { not_seen: unseen } : {}), note };
}

// Read-only hints. Never run commands from the checkout, move cards or change the run result
// when Decizo is not installed or the record is unreadable.
export async function suggestDecizo(task, result, runsFor, finishing = false, delivered = false) {
  if (!task || task.role === "explore") return;
  try {
    const repo = task.repo;
    for (const card of new Set([task.task_key, task.id])) {
      const file = cardFile(repo, card);
      if (!file) continue;
      const header = fs.readFileSync(file, "utf8").split(/^---\s*$/m)[1] || "";
      const status = /^status:[ \t]*"?(ready|building)"?[ \t]*$/m.exec(header)?.[1];
      if (!status || (!finishing && status !== "ready")) return;
      const hint = result.body.decizo = { card, status, suggested_command: "decizo brief " + card,
        message: "Check the whole card, its tasks and evidence before moving on." };
      const proofs = delivered && status === "building" ? proofsOf(task) : {};
      Object.assign(hint, proofs);
      if (/^hold:[ \t]*\S/m.test(header)) {
        hint.message = "Card on hold. Check the user's decision before resuming.";
        return;
      }
      if (status === "ready") {
        hint.message = "Card in Ready. After approval, record the start with the user's literal words.";
        hint.suggested_command = 'decizo move ' + card + ' building --user-said "<literal approval>"';
        return;
      }
      // A review covers only this run. Do not mistake a worktree without a commit for a delivery that is
      // already in the main checkout.
      if (runsFor(repo).some(r => r.id !== task.id && !task.follows?.chain.includes(r.id) && r.role !== "explore" &&
          r.status !== "cleaned" && !(r.group && r.verdict?.accepted === false) && !(delivered && r.status === "delivered" && r.delivered?.after) && !(task.group && r.group === task.group) && (r.task_key === card || r.id === card))) {
        hint.message = `The card has other runs. Check the combined delivery and its evidence.${proofs.evidence ? " Keep the evidence and the note of this one: write them in the Plan when no run of the card is open." : ""}`;
        return;
      }
      if (delivered) {
        hint.message = "The delivery is in the main checkout. If the card has no task left, write its evidence in the Plan, each line after the test it proves, and move it to review now, without asking. Add one --file for each file of the card changed outside Regenza. Decizo before 3.4.0 has no --file: leave it out. Final approval stays with the user.";
        const { files, hidden, touched } = deliveredFiles(repo, card, task, runsFor);
        if (hidden.length) hint.message += ` Git ignores ${hidden.join(", ")} here, so the delivery on the card does not cover it: tell the user.`;
        if (touched.length) hint.message += ` Changed since it was delivered: ${touched.join(", ")}. Before you move the card, check that the change is of this card, and tell the user if it is not.`;
        if (!files.length) {
          if (!hidden.length) hint.message += " Nothing of it is uncommitted, so there is no checkout to deliver: if a commit holds it, use --ref commit:<sha>.";
          return;
        }
        hint.suggested_command = "decizo move " + card + " review --ref checkout " + files.map(fileOption).join("") + `--note ${proofs.note ? quoted(`<what was delivered> ${proofs.note}`) : '"<what was delivered>"'}`;
        return;
      }
      hint.message = "Run the delivery, then record it on the card in the same turn with what was verified. Final approval stays with the user.";
      return;
    }
  } catch {
    // The integration is optional, even across different plugin versions.
  }
}
