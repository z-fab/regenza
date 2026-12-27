# Decizo (optional)

Regenza works without the decizo plugin and never imports it. When the repository has `.decizo/` and the `task_key` or `id` matches a card, some results have a `decizo` field with a hint:

- Card in `ready`: the command to record the start, with the user's approval in their own words. It appears in `plan`, in `run` and when you accept.
- Card in `building`: in `finish --accepted yes`, `decizo brief <card>` and a reminder to deliver. In `deliver --yes`, what the delivery proved and the command to move the card to review, with the files that the runs of the card delivered.
- Card on hold: a reminder to check the user's decision before going on.
- Note saved with the `run` of a card: in `notes --add`, the command to add it to the card too, if it helps who reads the card.

## The contract does not repeat the Plan

The Plan of the card says what has to be delivered and what must hold. The contract has only what that part still needs:

- `task_key`: the id of the card. Give each part its own `id`. The parts share `max_attempts`: with more than two, raise it and tell the user. Parts at the same time use the same executor; another executor starts only after the earlier part is cleaned up (`previous_work_pending`).
- `brief`: the task of the Plan to do, in a few lines, and "Follow design.md and plan.md in the context". Do not copy their rules.
- `context_files`: `.decizo/cards/<card>/design.md` and `plan.md`. The executor gets a read-only copy.
- Scope, criteria, `proof` and hidden tests, as always.

The Design and the Plan never name a hidden test: the executor reads them, and `plan` refuses it with `hidden_test_exposed`.

The tests of the Plan are the minimum. Write every other test you find necessary, even if the Plan does not have it.

## One approval

When the user approves the Plan and you told them which parts go to another agent, to which model and where, that approval is the ok for the contract. Do not ask again. Ask only when the contract has something they did not see:

- a path outside what the Plan describes;
- a `setup.command`;
- another executor or model, or `candidates`;
- a warning that changes the risk or the cost.

## The evidence goes back to the Plan

`deliver --yes` returns, in `decizo`:

- `evidence`: one `line` for each criterion that passed, such as `— evidence: npm test → passed (regenza fix-login)`. Put it after the test of the Plan that it proves, and mark that test. One criterion can prove several tests, and one that proves none stays out. A command that does not fit in a line comes as the number of the criterion.
- `not_seen`: what nobody checked. The test of the Plan about it stays unchecked.
- `note`: the run, the review and the findings left, for the note of the delivery. It is already in the suggested command. With several runs, join their notes.

A test you added that proves something the Plan did not say becomes a new line in its Tests, with the evidence. Do not write anything else there: attempts, times and logs stay in Regenza, and a loose line stops the delivery of the card.

Mark the task as started before `run`, and leave the Plan alone while a run of the card is open: a change in it is a change in the main checkout, and accepting asks for `--ack`. So, in this order:

1. Deliver each run and keep its `evidence`, `not_seen` and `note`.
2. After the last one, with several runs, run the checks of the project on the main checkout: each run was tested alone.
3. Write the evidence in the Plan and move the card.

## Moving the card

Regenza never moves a card: you do, in the same turn as `deliver`, without asking. When every task of the card is finished, write the evidence in its Plan and run the command that `deliver` returned: `decizo move <card> review --ref checkout --file <path> --note "<what was delivered>"`. Add one `--file` for each file of the card that you changed outside Regenza. Waiting for the user to try it, or to allow the commit, push or deploy, is what review is for. What you could not prove stays unchecked, and you say so. If the card has other open runs, wait for them. If it still has tasks, mark what is done and go on. Only the user approves `done`.

When the user asks for changes in a delivered card, run `decizo move <card> building --adjust "<change>" --user-said "<their words>"`, plan with `follows` (it keeps the `task_key`), and after `deliver` move the card to review again, in the same turn.

Without `.decizo/`, nothing changes.
