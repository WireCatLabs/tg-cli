# Testing

```sh
pnpm lint && pnpm typecheck && pnpm test:coverage   # the full suite, with the coverage floor
pnpm test:matrix                                    # every command and option has a test or a reason
pnpm docs:check                                     # links, anchors, user pages, the changelog's shape
pnpm test:slow                                      # the 20 slowest tests and the 10 slowest files
pnpm build && pnpm smoke:node                       # the built command: the bundle a user installs
pnpm build && pnpm smoke:bun                        # the same, executed under Bun
pnpm release:check                                  # all of the above and the release's own checks
pnpm generate                                       # rewrites docs/commands.md from the command tree
bin/tg session start                                # everything under .tg/ in this checkout, never the real profile
```

A pull request runs the fast checks ([standards.yml](../../.github/workflows/standards.yml)): the managed configs,
lint, Markdown lint, `pnpm ci:quick` (typecheck, build, command lint) and a secret scan of the new commits. It also
runs full validation ([pr.yml](../../.github/workflows/pr.yml) calls [ci.yml](../../.github/workflows/ci.yml)):
everything above, with the coverage floor, the contracts, the parity check and a secret scan of the whole history,
on Linux. The same runs on each merge to `main`, on the first day of each month and before a release
([WC-CI-3, WC-CI-4, WC-CI-5, WC-CI-7](https://github.com/WireCatLabs/cli-base/blob/main/docs/standards/ci.md)). Run what your change
touches before you push. Windows and macOS run the unit suite in full validation for a release and each month,
not on `main`; to run them on a branch: Actions → Full validation → Run workflow.
What only the real Telegram can check, and how, is [live-scenarios.md](live-scenarios.md); the
`release`, `test-live` and `add-command` skills in [`skills/`](skills/) walk an agent through it.
The reasons behind each rule below are in
[max-cli's TESTING.md](https://github.com/WireCatLabs/max-cli/blob/main/docs/dev/TESTING.md), where they
were learnt.

## No test touches the owner's account or files

`src/testing/sandbox.ts`, a vitest `setupFiles` entry, points config, state, cache and the shared
message store at a temporary directory, and clears `WCTG_API_ID`, `WCTG_API_HASH`, `WCTG_PROFILE`,
`WCTG_PROFILE_LOCK` and `WCTG_TIMEOUT` for every test file. The moved directories also move the keyring
entry. **A new variable that can point at something real goes there.**

## Tests run in random order

That directory is one per test file, so the tests of a file share profiles, config, recorded runs and
the store. Vitest shuffles files and tests on every run (`sequence.shuffle`), so a test that only
passes after another one fails sooner or later. The run prints its seed on stderr, even under CI's
blob reporter; `TEST_SEED=<seed> pnpm test` repeats that order. A test that needs an empty home takes
one from `src/testing/fresh-home.ts`: `freshHome()` for one test's `env`, `freshHomeEachTest()` for a
whole file that reads `process.env`.

Telegram is never contacted: command tests hand `run()` a scripted adapter, and the adapter's own
test replaces mtcute's `TelegramClient` with a stand-in. A test that could open a browser
(`session start --app browser`) or reach my.telegram.org (`--app auto`) mocks that module.

## The live smoke, before a release

```sh
node --experimental-strip-types scripts/seed-worktree.ts <main checkout> "$PWD"   # a worktree, once
WCTG_PROFILE=<profile> pnpm smoke:live
WCTG_PROFILE=<a Premium profile> pnpm smoke:live --only premium   # when the first run printed skip
```

`scripts/smoke-live.ts` does every write once against the real Telegram, **in Saved Messages only**:
send, Markdown, reply, edit, react and unreact, forward, pin and unpin, a photo, a file, a poll and
its close, a scheduled send. Then it deletes everything it made. It runs `bin/tg`, the checkout's own
build with its own `.tg/`, and prints one `ok` or `FAIL` line per step, never a message, a name or
an id. React and unreact need Telegram Premium: it reads the account's Premium flag from
`contacts show me`, and on an account without it prints `skip` for them, which is not a failure.
`--only premium` runs just those, with the account check, the message they react to and the cleanup. CI never runs it, and nobody runs it without the owner's yes, each time. Run it from a
terminal: an agent inside this repository's sandbox gets no network for a `bin/tg` that a script
starts ([agents.md](agents.md#what-an-agent-may-do-and-what-stops-it)).

## No test waits for real

The whole suite runs in about a second. A test that takes a round second is sleeping in the code
under test; inject the wait instead — `watch` and `serve` take `signal` in the environment, and a
scripted adapter answers at once. `pnpm test:slow` shows where time goes.

## Coverage has a floor

`vitest.config.ts` holds it: lines 93 %, statements 92 %, functions 90 %, branches 80 % over `src/`,
and **every file at least 50 % of its lines**. The numbers sit just under what the suite reaches. Raise them when coverage rises; never lower them to let a change through —
write the test instead ([WC-TEST-11](https://github.com/WireCatLabs/cli-base/blob/main/docs/standards/testing.md)); a pull request that drops below fails. Only the entry point `src/bin/` is left out, with its reason in the config.

**A new adapter method comes with its test** in `src/telegram/adapter.test.ts`, or `adapter.ts` can
fall under the per-file floor.

## The second runtime

`scripts/smoke.ts` runs the built `dist/bin/tg.js`, the bundle, with directories of its own: the version,
help and an unknown option, `doctor`, cli-core's skills and tg's scenarios found from the bundle, a failure kept as
a run, and tg's session storage. CI runs it under Node (`smoke:node`) and Bun (`smoke:bun`); the vitest suite runs
against `src/`, so this is the proof the bundle works, and under Bun the only proof the Bun path works.

## Every command and option has a test, or a reason

```sh
pnpm test:matrix       # the suite, a fresh build, then docs/dev/test-matrix.md; fails on any ❌
```

[`test-matrix.md`](test-matrix.md) lists every command and option of `tg` and marks each ✅ (a test
drove it through `run()`), ⛔ (not testable offline — the reason and where it is checked instead) or
❌ (nothing). `pnpm test:matrix`, full validation and `pnpm release:check` fail on a ❌, on a ⛔ entry that names
nothing any more, and on a stale page.

It is **measured, not searched for**: under vitest (`WCTG_TEST_ARGV_LOG`, set by the sandbox) cli-core's `run()`
appends each parsed command path and the option names given to `coverage/argv.jsonl` — names, never a value. It reads
the variable from the environment a test hands `run()`, or from the process's when the test hands none; tg's own `run()`
adds only `--version`, which ends before any command is parsed. A flag a test only
mentions does not count, and neither does a test that calls a function directly: the matrix is
about what a person types.

The ⛔ list is `scripts/test-matrix-untested.ts`. A new command or option comes with the test that
passes it through `run()` — `src/testing/scripted.ts` has a scripted Telegram and a `tg()` helper —
or, when it truly cannot run offline, an entry there naming where it is checked instead.

## How agents' statistics answers were evaluated

The [public agent evaluation report](https://github.com/WireCatLabs/cli-core/blob/73a57e1d229441d27f8325677808c3ae09175803/docs/dev/evaluations/2026-10-08-independent-stats-agent-evaluation.md)
records synthetic CLI and MCP tasks covering selected responders, response latency, observed
retention, counter freshness, exact previews, permission refusal and evidence recovery after source
changes. Six fresh contexts produced 38 assessed outcomes. This small, correlated sample is not a
reliability percentage or a guarantee about anyone's agent. MCP used a shell proxy; no real
messenger or native network adapter participated. The original runs did not record the exact model
identity.

To reproduce, use the [fixture and reproduction instructions](https://github.com/WireCatLabs/cli-core/tree/main/scripts/evals).
Record model/SDK versions, clock/seed, prompts and first failures. Model answers can differ on a
rerun; deterministic fixture checks and independent model evaluations are reported separately. What
a user should check in an agent's statistics answer stays in
[the user page on scripts](../cli-contract.md#checking-an-agents-answer-about-statistics).

## Offline external contracts

`pnpm contracts:check` drives the built binary and MCP stdio server with isolated synthetic
profiles. It checks help, clean JSON discovery, structured error exit codes, and reviewed
tool schemas. Plans and snapshots live in `contracts/`; changes require explicit review with
`pnpm exec cli-contract contracts/plan.json --update`. It runs in full validation: on every pull request, on each
merge to `main`, monthly, before a release and by hand. See the
[shared guide](https://github.com/WireCatLabs/cli-testing/blob/main/docs/ci/CONTRACTS.md).

The development dependency pins `@wirecat/cli-testing` 0.5.2 from npm, with its
package integrity recorded in the lockfile.

### Stateful and upgrade checks

`pnpm contracts:upgrade` runs the pinned previous published package and this build against the
same fresh synthetic state. Baseline packages have a separate frozen lockfile under
`contracts/previous/`; they install only in full validation and do not add old CLI bins to the
normal developer executable path. Plans assert retained data, migration/import repeatability and
file preservation. `pnpm security:no-leak` scans the reviewed contract fixtures and testing guide;
process diagnostics and recorded run logs are checked within the contract runner as well.
These commands run in full validation: on every pull request, on each merge to `main`, monthly, before a release
and by hand. See the
[upgrade guide](https://github.com/WireCatLabs/cli-testing/blob/main/docs/ci/UPGRADES.md).

## A version pull request skips the full validation

A pull request that changes only `CHANGELOG.md`, the `changes/` fragments and the version in `package.json` and
`src/version.ts`, against a `main` whose pull request passed every required check on the same tree (bin/release's
version pull requests), runs
`pnpm version:check` and `pnpm docs:check` instead, and reports the other required `validation / …` checks as
passed, saying why ([`scripts/ci-unchanged.sh`](../../scripts/ci-unchanged.sh),
[`scripts/ci-fingerprint.sh`](../../scripts/ci-fingerprint.sh)). The push to `main` that follows runs the full
validation.
