<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/mark-dark.svg">
    <img src="assets/mark-light.svg" alt="Regenza: one eye that follows two dots" width="112">
  </picture>
</p>

<h1 align="center">Regenza</h1>

<p align="center"><strong>Your agent conducts. Others write the code.</strong><br>
You approve the plan, and only work that passed the checks comes back to you, ready to review.</p>

<p align="center">
  <a href="https://regenza.fabz.at">Website</a> ·
  <a href="#install">Install</a> ·
  <a href="#an-example">Example</a> ·
  <a href="#what-it-does-not-protect-against">Limits</a> ·
  <a href="CHANGELOG.md">Changelog</a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/score-dark.gif">
    <img src="assets/score-light.gif" alt="Two tasks as a score: Claude Code writes the plan, you approve it, Codex and Cursor write, one test fails and Codex tries again, Antigravity reads the changes and the result is delivered for your review" width="900">
  </picture>
</p>

<p align="center"><a href="https://github.com/z-fab/regenza/actions/workflows/ci.yml"><img src="https://github.com/z-fab/regenza/actions/workflows/ci.yml/badge.svg" alt="CI"></a></p>

Regenza is a free plugin that lets the agent you already use delegate work to Claude Code, Codex, Cursor or Antigravity. Each task runs in a separate copy of your repository, has to pass the checks you agreed on, and lands in your checkout as a change that is not committed.

## Install

### What you need

- Node.js 22 or later, and Git.
- At least one of the four agents, signed in. One is enough: reviews and questions can use another model of the same agent.
- macOS or Linux. The checks run in a sandbox, `sandbox-exec` (part of macOS) or `bwrap` (install `bubblewrap` on Linux).
- **On Windows, use WSL 2**, with Regenza, your agents, Git, Node.js and `bubblewrap` installed inside it. Windows has no sandbox that Regenza can use, and without one it accepts nothing. The tests run on Linux, but nobody has checked WSL itself.

Models and costs depend on your accounts. **Your code is sent to the providers you choose.**

**Claude Code**

```bash
claude plugin marketplace add z-fab/regenza
claude plugin install regenza@regenza --scope user
```

**Codex**

```bash
codex plugin marketplace add z-fab/regenza
codex plugin add regenza@regenza
```

**Cursor:** run `agent plugin marketplace add https://github.com/z-fab/regenza`, then install it from the plugins screen.

**Antigravity:** clone the repository and run `agy plugin install <clone-folder>`.

The first time, the agent asks which harnesses you want to use, what must never be called and your defaults, and saves the answers in `~/.config/regenza/config.json`.

Then ask your agent, in your language:

> *"Delegate the pagination fix to Codex and check the tests."*
>
> *"Have another model review that change before you deliver it."*
>
> *"Ask two models which of these designs they would pick."*

## Why use it

- **"Done" means the checks passed.** Regenza runs the agreed commands itself. An executor that only says it finished does not count.
- **Your checkout stays yours.** Agents work in separate worktrees. Regenza never commits, merges, pushes or deploys.
- **A second pair of eyes.** Another model reviews the diff, and has to when the change has logic or risk. Your agent checks each finding, and a confirmed defect becomes a failing test before it is fixed.
- **You choose who does what.** Regenza never picks a model or provider on its own.
- **Closing the session does not lose the work.** Runs continue in the background, and a retry starts from what failed.

## How it works

```mermaid
flowchart LR
  A[Plan] -->|you approve| B[Run in a worktree]
  B --> C[Verify]
  C -->|failed| B
  C -->|passed| D[Review]
  D -->|rejected| B
  D -->|accepted| E[Deliver]
  E --> F[Uncommitted patch in your checkout]
  F -->|you review| G[Commit]
```

1. **Plan.** A contract sets the goal, the executor, the paths it may change and the commands that must pass. Nothing is chosen for you: the executor comes from the contract or your config. You approve this exact plan.
2. **Run.** The executor works in its own worktree, in a process that keeps going if your session ends. A retry sends it what failed.
3. **Verify.** The approved commands run in a sandbox with no network and restricted writes. If the sandbox is not available, nothing passes.
4. **Review.** Another model reviews the diff. This is mandatory for logic and risky changes, and Regenza records how independent the reviewer was.
5. **Accept and deliver.** Regenza tests the accepted patch on your current HEAD and then applies it to your checkout, with no commit and no staging. It never merges, pushes or deploys.

If something changes in your main checkout inside the task's scope, Regenza blocks verification, review, acceptance and delivery. Other changes only need an acknowledgement.

## What you can do

| Ask for | What happens |
| --- | --- |
| A delegated task | One executor does it in a worktree, and it is verified and delivered as above. |
| An adjustment | You ask for a change in what was delivered, committed or not. A new run starts from your checkout as it is, with your own edits, and delivers only the adjustment. |
| Parallel tasks | Independent tasks run at the same time. You are warned if two touch the same paths. |
| A review of a delegated change | Another model reads the diff and reports findings, which your agent checks in the code. |
| A second opinion | One model or a panel of up to three answers a question without editing code. It can also look at screenshots. |
| Tests the executor does not write | Your agent writes them first, visible or hidden, for every task with logic, and the delivery leaves them in your project. How well hidden tests stay hidden depends on each executor's sandbox: see the [limits](skills/regenza/references/contract.md#limits). |
| Learning from mistakes | Notes about the repository: a mistake found once becomes a scenario that later plans, executors and reviewers check. Your agent decides what to keep, and you can turn it off. |
| Best-of-n | Two or three models do the same task and you pick one. It costs two to three times the usage. |

## An example

Your agent runs these commands for you. `regenza` stands for `node <plugin>/scripts/dispatch.mjs`.

```bash
regenza plan --repo . --task - <<'JSON'
{"id": "fix-pagination",
 "brief": "The last page repeats the first item. Fix it and add a test.",
 "executor": "codex",
 "allowed_paths": ["src/pagination/", "tests/pagination.test.js"],
 "acceptance": [["node", "--test", "tests/pagination.test.js"], ["node", "--test", "tests/last-page.test.js"]],
 "proof": {"kind": "hidden", "why": "the last page is an edge case", "bug": true},
 "tests": {"hidden": [{"source": "/tmp/last-page.test.js", "target": "tests/last-page.test.js"}]}}
JSON

# You approve the plan. The run works in its own worktree and is verified at the end.
regenza run --repo . --approved <plan_id>
regenza wait --repo . --run fix-pagination

# Another model reads the diff. Your agent reads it too, and accepts or rejects it.
regenza review --repo . --run fix-pagination --executor cursor --model <model>
regenza finish --repo . --run fix-pagination --accepted yes --used "Opened the last page: no repeated item." --not-seen "Mobile layout."

# Your agent delivers it. The patch lands in your checkout, not committed, for you to review.
regenza deliver --repo . --run fix-pagination --yes
```

## Harnesses

| | Claude Code | Codex | Cursor | Antigravity |
| --- | --- | --- | --- | --- |
| Can coordinate | Yes | Yes | Yes | Yes |
| Can execute, review and answer | Yes | Yes | Yes | Yes |
| Sandbox while it writes | Its own, tested by Regenza first | Its own | Its own | Its own, tested by Regenza first |
| Resumes its session on a retry | Yes | Yes | Yes | Yes |
| Models that `doctor` lists | Aliases (`opus`, `sonnet`, ...) | From the account catalog on disk | From the CLI | From the CLI |

When Claude Code coordinates and also executes, Regenza hands the task to a subagent instead of starting another process.

## What it does not protect against

- The sandbox does not block every read of your disk. Use it only with projects and commands you trust.
- `setup.command` runs outside the sandbox. The agent must show it to you first.
- The plan's hash shows that the plan did not change. It does not prove who approved it.

The full list is in [SECURITY.md](SECURITY.md).

## Where things are kept

State and logs are in `~/.local/share/regenza/state`, and worktrees in `~/.local/share/regenza/worktrees`. Regenza was called Regente until 2.0: state in `~/.local/share/regente/state` or in the older `~/.claude/orchestrator-state` is still used when the new directory does not exist, and older runs can be read, delivered and cleaned.

## Documentation

The agent reads the [skill](skills/regenza/SKILL.md). Details are in the references: [contract](skills/regenza/references/contract.md), [review and ask](skills/regenza/references/review.md), [config](skills/regenza/references/config.md), [notes](skills/regenza/references/notes.md), [best-of-n](skills/regenza/references/best-of-n.md), [property testing](skills/regenza/references/property-testing.md) and [error codes](skills/regenza/references/errors.md).

## Development

Run `npm test`. There is nothing to install: Regenza has no dependencies. The tests use fake CLIs and temporary repositories, and run on Linux in CI. Run them on macOS before a release: CI does not.

## License

[MIT](LICENSE)
