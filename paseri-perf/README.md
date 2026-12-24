# paseri-perf

Measures Paseri's performance on a branch against its branch point, using the built npm packages.

`bench:compare` builds the committed `HEAD` and its merge-base with a base ref, installs each as npm packages, and
times benchmark cases in paired fresh Node processes on two Node versions. It writes a Markdown report that says, case
by case, whether the branch is faster, slower or level. `bench:publish` puts that report on the pull request's
Artifacts tab.

The suite runs by hand on a developer's machine. CI runs only its unit tests.

## Before you start

- macOS or Linux, on x64 or arm64.
- Node 24 or later on `PATH`, which both commands check first. The runner is TypeScript that Node runs with type
  stripping, and it uses `RegExp.escape`, new in Node 24.
- Deno, for `deno task`, the npm build and the list of published files.
- npm, which installs each side's packages.
- An `origin` remote with an `https://`, `http://`, `ssh://`, `git://` or `<user>@<host>:<path>` address. The report
  links to the repository's web page. A bare SSH host alias (`<alias>:<path>`) stops the run: use the host name.
- A quiet machine. Close other heavy work first (see [Machine load](#machine-load)).
- On a Mac, the charger connected. The runner keeps the Mac awake with `caffeinate -is`, and `-s` blocks system sleep
  only on mains power. Closing the lid still sleeps the Mac.
- A base at or after the npm build (`b2a80df`, 2026-12-10). The command stops on an older one.

## Running a comparison

Always run it through `deno task`. The task runs `deno cache` first, which links `semver` into `node_modules`; plain
`node paseri-perf/bin/compare.ts` fails until that has happened.

```shell
# Groups chosen from what the branch changed
deno task bench:compare main

# Named groups, in full
deno task bench:compare main string number

# Only the email validator's cases in the string group
deno task bench:compare main string --only email

# Every case, before a release
deno task bench:compare main --all
```

- `<base-ref>`: any git ref. The base is the merge-base of that ref and `HEAD`, so only the branch's own commits are
  measured.
- `[group...]`: run these groups in full instead of choosing groups from the changes.
- `--all`: run every case. It can't be combined with groups.
- `--only <text>`: keep only the chosen cases whose id contains `<text>`. An id names the group, definition, target,
  entry point and input, for example `string/email/compiled/safeParse/invalid`, so `--only compiled` and
  `--only email/compiled` work too. An id copied from a report table works as is: the table's invisible line-break
  marks are removed before matching.
- `--force`: start even when the machine is busy.

What it measures:

- Only the committed `HEAD`. If published files have uncommitted edits, the command warns that they aren't measured.
- If the base ref changed published files after the merge-base, the command warns that those changes aren't measured.
  Rebase or merge first to include them.
- The cases come from the head's `cases/` folder, on both sides.
- If nothing it would measure changed, it prints `Nothing to measure` and exits successfully. When every changed file
  is one the suite doesn't measure (see `not-measured` below), the message lists those files. A run that finds nothing
  to measure after building removes the run folder it made and says so.

### Groups

There are 686 cases. A target is `runtime` (the schema's own methods) or `compiled` (the module `@paseri/compiler`
generates). Entry points are `safeParse`, `parse`, `is` and `standard` (`~standard.validate`). The scenario of the
retired `standard-schema.bench.ts` runs as the `standard` entry point on `object/strict-flat`, with that case's
`{ id, name, active }` schema.

| Group          | Cases | Definitions                                                                                                         |
| -------------- | ----- | ------------------------------------------------------------------------------------------------------------------- |
| `object`       | 40    | strict, strip and passthrough flat objects; a strict object derived with `pick`                                     |
| `array`        | 36    | 10,000 numbers; six objects; strings in a refined strip object                                                      |
| `tuple`        | 12    | a six-member row                                                                                                    |
| `record`       | 12    | a record of numbers                                                                                                 |
| `set`          | 66    | strings, bare or in a refined strip object; objects with a default and a refine; defaulted numbers, bare or refined |
| `map`          | 52    | strings to numbers, bare or in a refined strip object; defaulted keys, bare or refined                              |
| `union`        | 74    | discriminated, regular and all-literal unions; five unions with strip members                                       |
| `lazy`         | 18    | a tree nested 200 deep; a category tree                                                                             |
| `strip`        | 136   | strip objects inside arrays, tuples, records, sets, maps, unions and a lazy tree                                    |
| `string`       | 74    | one per string validator (17)                                                                                       |
| `number`       | 34    | `finite`, `gt`, `gte`, `int`, `lt`, `lte`, `safe`                                                                   |
| `bigint`       | 22    | `gt`, `gte`, `lt`, `lte`                                                                                            |
| `refine-chain` | 62    | `chain`, `refine`, `refine` over a strip or a defaulted object; refines in an object, array, union                  |
| `primitives`   | 16    | literal, enum, boolean, null, undefined, unknown, symbol and never in one object                                    |
| `temporal`     | 16    | `Date` and the eight Temporal types in one object                                                                   |
| `real-world`   | 16    | an order, which also holds the control case                                                                         |

Each group marks 2 or 3 cases as its representative set, 35 in all.

### How groups are chosen

With no groups and no `--all`:

1. The changed files are `git diff --name-only <merge-base>...HEAD`, filtered to the files the packages publish with
   `bin/published-changes.ts`, the changeset check's logic.
2. Files whose built JavaScript is the same on both sides, ignoring comments, are dropped. A type-only change selects
   nothing.
3. Each remaining file is matched against the patterns in `groups.json`. A file can match several, and all apply:
   - a list of groups: those groups run in full;
   - `shared`: every other group runs its representative set;
   - `not-measured`: the file is listed under "Changed, not measured" in the report;
   - no pattern: the command lists the file and stops. Name the groups to run, or add a pattern.

Named groups and `--all` replace this choice, and an unmapped file doesn't stop them.

On every run, a chosen case is skipped and reported as "unchanged (identical code)" when its code is the same on both
sides:

- a runtime case, when Paseri's built JavaScript is identical, ignoring comments and `src/introspect/` (runtime code
  imports introspect only as types);
- a compiled case, when its generated module is byte for byte the same and so is the library code it imports.

A case the base can't run, because its schema fails to build there (or, for a compiled case, to compile), is reported
as "new on head". That happens when the branch adds an API the case uses.

## While it runs

- **Progress:** about every two minutes, a line naming the column and its place, then runs done, failures and time
  elapsed over the whole run, and an estimate of the whole run's time left, for example
  `newest line (column 1 of 2): 120/2640 runs, 0 failed, 6m 10s elapsed, about 2h 10m left in total`.
- **Time:** each process takes about 1.48 s. With both columns and 20 pairs:

  | Run             | Time             |
  | --------------- | ---------------- |
  | one case        | about 2 minutes  |
  | a 20-case group | about 40 minutes |

  Any run takes about 2 minutes per case, plus the control, which runs as many pairs as a case. It prints how many cases
  it measures as it starts each column (`Measuring <n> cases on <column> (Node <version>)`), and the progress line gives
  the time left from there. The builds and the installs add a few minutes.
- **Load:** the command prints the 1-minute load average and the five busiest processes (CPU, process id, short name,
  then the command cut to the width of the terminal showing the output: stdout's, else stderr's, else 160 characters),
  and refuses to start above a load of 4 unless given `--force`. On Linux the CPU figure is each process's average over
  its whole life, so the list can miss a process that has only just become busy. Before each pair it waits while the
  load is above 4, checking every 10 s, with or without `--force`. The report gives each column's paused time.
- **One run at a time:** the command takes a lock, `paseri-perf-compare.lock` in the repository's shared git folder
  (`.git/` of the main checkout), holding its process id. Every worktree of the repository uses that one lock, so a run
  in one worktree blocks a run in another; a separate clone has its own. A second run exits straight away, naming that
  process and the lock's path. A lock left by a process that is no longer running is taken over. To queue runs, chain
  them: `deno task bench:compare main string && deno task bench:compare main number`. Known limitation: taking over a
  stale lock takes a few steps, and a third run starting at that same moment could take it too.
- **Sleep:** on macOS the runner holds `caffeinate -is -w <runner pid>` while it measures. Other systems skip this.
- **Ctrl-C and other signals:** Ctrl-C (SIGINT), closing the terminal (SIGHUP), `Ctrl-\` (SIGQUIT) and SIGTERM
  stop the measuring process, remove the worktrees and the install folders, release the lock and exit with 128 plus
  the signal's number: 130, 129, 131 and 143. This holds from taking the lock until the end of the cleanup, so also
  while it tidies up after a finished or failed run. Any further signal while it cleans up is ignored, because closing
  a terminal sends several; `kill -9` still forces it out (see the next line). The results so far stay in
  `results.jsonl`, and `report.md` holds every column that finished. The install folders stay if the run already had
  a failure.
- **`kill -9` of the runner** skips all of that. The measuring process finishes its current run (about 1.5 s) and
  exits, or for a hung case runs until killed: find it with `pgrep -fl paseri-perf/.work/runs` and stop it with
  `kill <pid>`. The next run takes the lock over as stale. The worktrees and installs stay until removed:
  `git worktree list` shows the worktrees in temporary `paseri-perf-*` folders, `git worktree remove --force <path>`
  removes each, and `rm -r paseri-perf/.work/runs/<run>/install` removes the installs.
- **Run folder:** `paseri-perf/.work/runs/<YYYY-MM-DD-HHmm>-<base>-<head>/`, with the local start time and the first
  seven characters of the merge-base and head commits. A second run starting in the same minute gets `-2`, a third
  `-3`. The folder holds:
  - `run.json`: the refs, the start time, and each column's Node version, binary and V8 version;
  - `results.jsonl`: one line per process;
  - `report.md`, rewritten after each column;
  - `install/`, only when the run had a failure: one install each for base, control and head, tens of megabytes each.

## Reading the report

The report's sections, in order:

1. **Header:** the base ref with its tip and the merge-base measured, the head commit, the date and the machine. Then
   one line per column: its Node and V8 versions, the control's difference and pair split, `unreliable` when the
   control comes out faster or slower, and the time paused while the machine was busy. A control that failed keeps its
   numbers so far and adds `failed after <n> of <planned> pairs, reliability unknown`, or just
   `failed after <n> of <planned> pairs` before `unreliable` when the pairs so far already come out faster or slower.
   Warnings follow.
2. **Summary:** faster, level, slower and failed counts per column.
3. **Slower:** every case and column with a slower verdict, largest difference first, with base and head nanoseconds
   per call, the difference, the difference of the means, the pair split, and each side's coefficient of variation
   (CV) across its runs.
4. **Failures:** only when a process failed (see below).
5. **One table per group:** for each column, the difference (with `faster` or `slower` after it when the verdict isn't
   level), the difference of the means, and `head faster in n/20`. A case without a verdict shows why:
   - `unchanged (identical code)`: skipped, see above;
   - `new on head`: the base can't build its schema, or can't compile it for a compiled case;
   - `failed (see Failures)`;
   - `pending`: not measured yet, for example while the second column runs or after Ctrl-C.
6. **Compiled module size:** each generated module's bytes on base and head.
7. **Changed, not measured:** changed files that `groups.json` maps to `not-measured`, such as error messages and the
   Vite plugin.
8. **Method:** one paragraph, linking here.
9. **Details:** every measured case and column, in the group tables' order, with base and head nanoseconds per call,
   the difference of the means, and each side's CV across its runs.

In the tables, case ids break only after a slash and the verdict and column names stay on one line. The ids carry
invisible characters for that (a zero-width space after each slash and a word joiner after each hyphen). A search for
the plain id still finds them, and `--only` removes them. The headings and the commands in Failures are plain text.

The difference is the verdict's median (see [Verdicts](#verdicts)). A column marked `unreliable` had its control, base
against base, come out faster or slower: don't trust that column's verdicts, and re-run on a quieter machine.

## When a case fails

A failed process isn't retried. After a case's first failure, its remaining pairs in that column are skipped, and the
next column tries it again. The Failures section shows, for each case and column, the side and iteration that failed,
the error text and two commands: one that re-runs the failed process from the kept install, and one that re-runs the
definition after a fix. A failure of the control shows as a warning in the header instead, with the command that
re-runs its failed process.

The error text is the reason (an exit code, `killed by <signal>` such as `killed by SIGABRT`, `timed out after 30 s`,
or a missing or malformed measurement) followed by the first 20 lines of the process's error output. An uncaught error
prints its stack there. The section shows the first failed process only; `results.jsonl` has every process's outcome,
so check there whether the other side of the pair failed too.

What a failure points at:

- **Head only:** the branch broke the case, for example with an error the branch adds or a generated module that no
  longer loads.
- **Base only:** the case meets something the branch changed, for example a bug the branch fixes.
- **Both sides:** the case definition, the harness or that column's Node, not the branch. If only one column fails,
  look at that Node version.
- **The control:** the base's build, install or generated modules, or the machine. Treat that column's verdicts with
  care.
- **A timeout:** the call hangs or became far slower, or the machine slept or stalled. A normal process takes about
  1.5 s.

To follow it up:

1. For the whole error output, run the printed command that re-runs the failed process, from the repository root. It
   runs that column's Node on the side's entry file in the kept install.
2. After a fix, commit and run the printed `deno task bench:compare <base-ref> <group> --only <group>/<definition>/`.
   It measures that definition's cases only: the trailing `/` keeps out a definition whose name starts with the same
   letters, such as `number/gte/` for `number/gt/`.
3. Delete the kept installs: `rm -r paseri-perf/.work/runs/<run>/install`.

## Publishing to a pull request

Install the GitHub CLI extension once (its repository is `github/gh-pr-artifact`, at v0.5.1 on 2026-12-19):

```shell
gh extension install github/gh-pr-artifact
```

Then publish a run's report, giving the pull request as a number or a URL:

```shell
deno task bench:publish paseri-perf/.work/runs/<run> <number>
deno task bench:publish paseri-perf/.work/runs/<run> https://github.com/<owner>/<repo>/pull/<number>
```

A bare number is resolved against the repository the extension picks: `GH_REPO` if set, otherwise the remote chosen with
`gh repo set-default`, otherwise the first remote found in the order `upstream`, `github`, `origin`. It never prompts.
Before publishing, the command checks that `gh` is on PATH and the extension is installed, and says how to install
either if not.

It runs `gh pr-artifact publish` with `report.md` as the body, the name `performance-regression` and `--commit` set to
the measured head commit. Every publish uses that name, so it replaces the pull request's previous report. Reviewers
see the Artifacts tab only after turning on "Pull Request Artifacts" under GitHub's Feature Preview.

Before publishing, read the Failures section. The report writes paths inside the repository relative to it and paths
inside your home folder from `~/`, but a failed process's error text can still name other local paths.

## Method

### Columns

- Two columns: Node's newest release line, alpha included, and its newest stable release. Each run picks them from
  nodejs.org's release index, among releases with a build for this platform. When the newest line is the stable
  release, there is one column.
- The binary is nvm's copy when nvm has that exact version. Otherwise it is downloaded into `paseri-perf/.work/node`
  and checked against the release's `SHASUMS256.txt`.
- `paseri-perf/.work/node` is a download cache, a few hundred megabytes per Node version. Each run keeps only its own
  columns' versions and removes the others, along with the extraction folders a killed download left more than an hour
  ago. A run that skips the version check removes nothing. The tests download into it but never remove a download.
  `rm -r paseri-perf/.work/node` is always safe: the next run downloads what it needs.
- Offline, when nodejs.org doesn't answer within 30 s, or when its release index can't be fetched or read, the newest
  installed nvm versions are used, and the report says the version check was skipped and why.
- Each side's compiled modules are generated on the newest stable Node, then again on the other column's Node and
  compared byte for byte. If they differ, the run stops, since the columns would time different code.

### Pairs

- Each process runs one case on one side and one column, as `<node binary> <entry file>`, and reports nanoseconds per
  call (see [Harness](#harness)). Processes never run in parallel.
- Each column runs 20 iterations. An iteration runs the control pair, then one pair per case. A pair runs base and
  head one after the other, alternating which goes first.
- The columns run one after the other, newest line first, and the report is written after each.

### Verdicts

- The difference is the median of the per-pair differences, head over base minus one.
- **Faster:** a difference of −2% or less, with head faster in at least 15 of 20 pairs.
- **Slower:** +2% or more, with base faster in at least 15 of 20 pairs.
- **Level:** anything else.

The median, not the means' difference, decides: one slow process moves a mean of 20 by a twentieth of its excess,
which can hide a real change of that size, but moves the median by at most one position.

### Control

Each column runs a control: `real-world/order/compiled/safeParse/valid`, the base against a second install of the
base. The second install has its own worktree, build, npm install and generated modules, and the control case loads
the library and a generated module from each install, so it checks the whole chain, not only the noise between runs.
It adjusts no numbers.

A column is marked unreliable only when its control gets a faster or slower verdict, reaching both thresholds. With
identical code, one side wins 15 or more of 20 pairs by chance 2 × 21,700 / 2^20 = 4.1% of the time, so the pair
threshold alone would flag about 8% of two-column runs with nothing wrong.

## Harness

`harness/measure.ts` times one call inside a measuring process with a plain loop: 500 ms of warm-up, a batch that
doubles from 1,000 calls until one batch takes at least 15 ms, then 30 timed batches. It reports nanoseconds per call:
the mean, minimum, maximum and 75th percentile of the 30, and the sample count. The input is read through a changing
index over a two-item array and each result is stored in a module-level variable, so V8 can neither hoist the input
nor drop the call.

mitata 1.0.34 was tried and lost the control check twice on 2026-12-19 (Node 26.13.1). The check runs identical code
on both sides, 20 pairs of fresh processes per harness and call, on a compiled strip object's `safeParse` and a
compiled `number().gt(0)` given `-1`. A harness passes if it gives no verdict on identical code and its spread
between processes is no wider than the loop's. Neither gave a verdict, but mitata's spread was wider both times:

| Run                            | Time per process, mitata / loop | Strip CV, mitata / loop | `gt` CV, mitata / loop |
| ------------------------------ | ------------------------------- | ----------------------- | ---------------------- |
| mitata's default 642 ms budget | 0.8 s / 1.4 s                   | 5.06% / 1.04%           | 1.38% / 1.30%          |
| Equal time per process         | 1.45 s / 1.48 to 1.49 s         | 2.89% / 0.70%           | 0.88% / 0.41%          |

CV is the coefficient of variation of the 40 process means.

So the loop is the harness, and the suite has no mitata dependency. Measuring processes run without `--expose-gc`,
since nothing calls `gc()`: the loop with the flag against without it, over 20 pairs, gave −0.03% on the strip call
and −0.12% on `gt`, with no verdict.

## Machine load

The load threshold of 4 comes from samples of the 1-minute load average taken on 2026-12-19, every 10 s for 5
minutes:

- idle: 3.70, falling to a settled 1.20 to 1.70;
- with measuring processes running back to back: a steady 1.96 to 2.54, with one spike to 3.42.

The threshold is that steady maximum plus 1, rounded up. The rule first planned, the idle maximum plus 1, assumed an
idle machine, but the check runs while the runner's own measuring process adds about 1 to the load. In the harness
check, the spread between processes was 0.4% to 0.7% at a load of 3.0 to 3.9.

## Adding a case

Cases are data in `cases/<group>.ts`. A definition has:

- `group` and `name` (lowercase words joined by hyphens). The compiled module's name is built from both.
- `schema`: a function that builds the schema.
- `matrix`: `standard`, `extra-keys` (schemas holding a strip or passthrough object) or `validator` (string, number
  and bigint validators).
- `inputs`: `valid`; `invalid`, failing at its last field or member; `extraKeys` for `extra-keys`; and optionally
  `invalidEarly`, failing at its start, to measure `is`'s early exit.
- Optionally `representative`, a list of keys such as `runtime/safeParse/valid`, and `includeIsAndStandard: true`.

Each definition expands into cases on both targets:

| Matrix       | Cases per target                                                             |
| ------------ | ---------------------------------------------------------------------------- |
| `validator`  | `safeParse` on valid and invalid input                                       |
| `standard`   | as `validator`, plus `parse` on valid input                                  |
| `extra-keys` | as `standard`, plus `safeParse` and `parse` on valid input with an extra key |

`includeIsAndStandard` adds `is` on valid and invalid input, and `~standard.validate` on valid input. `invalidEarly`
adds `is` on the early-rejection input.
`parse` isn't timed on invalid input, and error messages aren't measured.

Write workloads the way the existing cases do: schemas and inputs as literals or from `JSON.parse`, except large arrays,
which may use `Array.from`, and sets and maps, built with their constructors. Case files build no object key by key,
since such an object gets a different hidden class from a literal, or becomes a dictionary: the tests flag loops,
spread, assignments to a property or element (`a.b = x`, `a[k] += x`), `++` or `--` on one, destructuring into one
(`[a.b, a.c] = list`), `delete`, `Object.assign`, `Object.defineProperty`, `Object.defineProperties`,
`Object.fromEntries` and any `Reflect` call. Aim for objects of about six fields and worst-case inputs; no test checks
those. One definition breaks the shape rule on purpose: `object/strict-derived` builds its shape with `pick`, because
the lookup for derived shapes is what it measures.

`cases/cases.test.ts` checks every definition: the valid input passes, the invalid one fails, the extra-key input
passes, `is` rejects the early input, and the schema compiles. For an object, array, set or map input, every issue from
the invalid input lies on its last key or member at each level, and an issue from the early input on its first. Names
are lowercase words joined by hyphens, and the matrix fits the schema: `validator` for string, number and bigint
schemas, `extra-keys` for schemas holding a strip or passthrough object at any depth. Case files import only
`@paseri/paseri` and `./_definition.ts`, and build no object key by key. It also checks that:

- each group has 2 or 3 representative cases
- each group has one or two definitions with `includeIsAndStandard`, but the map group can have four and the set group
  can have five
- only the object, array, refine-chain and set groups have early-rejection input, in one or two definitions each
- the control case exists
- `object/strict-derived` stays strict after `pick`
- the union group has exactly one union whose members are all literals

A new group needs its name in `GroupName` and `ALL_GROUPS` in `cases/_definition.ts`, its file in `cases/index.ts`,
and patterns for its source files in `groups.json`. A new published source file needs a pattern in `groups.json`, or
the command stops on it. A pattern selects its own kind plus every kind whose code imports the file, followed through
imports, and `shared` when shared code imports it. Files that only re-export, or hand each schema to its own kind's
code, don't count, and neither do imports of a file mapped `not-measured`, since no case times it; `src/groups.test.ts`
lists each with its reason. The tests check this against the imports in `paseri-lib/src` and `paseri-compiler/src`.

## Tests

```shell
deno test -P --parallel paseri-perf/
```

CI runs these. The tests that build, install or start Node run only with `PASERI_PERF_INTEGRATION=1`, and need Node,
npm, Python 3, zsh and network access:

```shell
PASERI_PERF_INTEGRATION=1 deno test -P --parallel paseri-perf/
```

Each test that changes anything (a comparison, a lock, a worktree) works on its own `git clone --local` of the
checkout, or on a new repository of its own when it needs one without an origin. The few that only read the checkout,
such as listing its files or resolving a ref, read it directly. The checkout's lock, worktrees and run folders stay
untouched. The one thing they share with your real runs is the Node download cache, which they download into but never
prune. One test also adds an empty folder of its own there for the length of its run, to check that comparing a clone
leaves the cache alone.
