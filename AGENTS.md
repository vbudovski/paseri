## Tooling

- Deno workspace; members listed in `deno.json`.
- Use Deno, not npm. Run `deno task check` to validate lint + formatting (read-only; exits non-zero on findings).
- Lint + formatting uses biome (configured via `deno task check`). Never run `deno fmt`: its default style differs from the project's biome config.
- `deno task npm:build` builds the npm packages into `dist/npm/` from the files and `deno.json` fields `deno publish` uses; `deno task npm:check` installs and checks them the way a consumer would (needs Node 26 on `PATH`).
- Commits are enforced via commitlint; read `commitlint.config.ts` for the rules before writing a commit message.

## TypeScript

- `isolatedDeclarations` is enabled: exported functions/values in `paseri-lib` need explicit return types.
- `exactOptionalPropertyTypes` is enabled: `prop?: T` and `prop: T | undefined` are not interchangeable.
- Relative imports must include the `.ts` extension (Deno style).
- Avoid `as any` / bare `any`: they mask real type errors. Use a precise cast to the actual type, or restructure; reserve `any` for cases genuinely inexpressible in the latest TS and justify it inline. Applies to generated code too.

## Tests

- Use `@std/testing/bdd` (`describe` / `it`) with `@std/expect`.
- Prefer black-box tests: assert what callers of the module can observe, not internal state. For schemas this means the value/messages from `safeParse` / `parse`; don't reach into private fields or the internal `TreeNode` shape of `result.issue`. Justify any internal peek inline.
- To assert that a callback was (or wasn't) invoked, use `spy` + `assertSpyCalls` from `@std/testing/mock` rather than ad-hoc counters or boolean flags.
- Prefer property-based tests with `fast-check` over hand-rolled example tables when the input space is non-trivial, generative by default. For bound/comparison checks, draw both the bound and the value and derive the expected outcome from the same operator the schema uses; one such property subsumes fixed and negative cases, so delete the narrow blocks it covers. Reserve fixed examples for cases a property can't reach (extremely-unlikely boundaries, valid-regex generation) and for builder-level checks (e.g. throws on a NaN bound).
- Run with `deno test -P --unstable-unsafe-proto --parallel`. The `-P` flag applies the permissions configured in `deno.json`; without it the suite fails on permission prompts. `--unstable-unsafe-proto` restores `Object.prototype.__proto__` (Deno deletes it by default), so tests exercise the Annex B semantics that browsers and default Node.js give Paseri's users; `__proto__`-key handling bugs are invisible without it. `--parallel` runs the test files across workers; it only affects speed, not results, and the suite is CPU-bound so it dominates wall-time.
- The `verdicts`, `composition` and `derivation` tests draw random schemas from `paseri-lib/testing/`. The files in
  `paseri-compiler/src/parity/` run the same tests through the compiler. Each generator builds the expected result
  together with the input. Do not calculate an expected result with Paseri.
  The `derivation` tests also compare a derived schema with the same schema written out. This is only for two
  schemas that must be equivalent, and only beside a generated result.
  - For a new schema kind, add a module to `paseri-lib/testing/kinds/`. Then register it in `index.ts`, and give it
    a weight there.
  - If a test fails because a verdict is missing, decide the verdict from the documentation. Do not copy what Paseri
    does today.
  - To replay a failure, pass the printed `seed` and `path` to `fc.assert`. If the failure is a bug, keep the case as a
    fixed example.
  - After you add a kind or make a large compiler change, run these tests with `PASERI_PROPERTY_RUNS=20000`.
  - For the compiler tests, do several runs of 2000 instead. V8 keeps the source of every `new Function`, so one long
    run uses all the memory.
- `paseri-compiler`'s generated modules must pass strict `deno check`. The AOT parity harness (`aot-shadow`) transpiles types away, so generated-output type-validity is NOT covered by parity: verify it separately (generate a representative schema and `deno check` the emitted source).

## Style

- Capitalise "Paseri" in prose (comments, docs); lowercase only for literal package names like `paseri-lib`, `paseri-compiler`, `paseri-docs`.

## Benchmarks

- Regressions are checked with `paseri-perf/`: `deno task bench:compare <base-ref> [group...]` compares the
  committed `HEAD` with its branch point on Node; `--all` runs every case before a release. See
  `paseri-perf/README.md`.
- A change to a hot validation path gets a case in `paseri-perf/cases/` if none covers it.
- The remaining `*.bench.ts` files are for public comparison with Zod and Valita (`runtime-type-benchmarks`, and
  `paseri-compiler/bench/real-world.bench.ts` behind the docs chart) and for tracking a V8 bug
  (`paseri-lib/bench/object/frozen.bench.ts`). Run them with `deno bench -P`.
