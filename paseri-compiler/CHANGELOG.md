# @paseri/compiler

## 0.9.1

### Patch Changes

- 8d62450: Compiled `.strip()` objects with a union of `.strip()` and strict objects as a field are about 4 to 8 times faster on input with unrecognised keys.
- f1e9f99: Compiled schemas no longer run a `refine` or `chain` callback twice for one value. It happened mostly on invalid input, and in `is` on a union. For schemas with callbacks, invalid input is about 10-50% faster, and valid input runs from about 6% faster to 7% slower.
- 6812051: In compiled schemas, `is` is faster on schemas that can change the value, for example a schema with a default or a `.strip()` object. On valid input, it is:
  - up to about 2 times faster under `refine` or `chain`
  - about 19 times faster for a set whose elements have a default
  - about 5 times faster for a map whose keys have a default

  Under `refine` or `chain`, a large collection is slower if a default changes an item and only the last items are invalid. An array or a map takes about 4.5 times as long, and a set 12 times.
- 8d62450: These schemas now compile to valid code that passes type checking:
  - a number with a negative bound inside an object, array or other container, for example `p.number().gte(-90)`. Before, the compiler threw `Debug Failure`.
  - `p.enum()` and `p.literal()` with `Infinity` or `-Infinity`
  - a union with `p.unknown()`, for example `p.union(p.object({ a: p.string() }), p.unknown())`
  - a union inside `.optional()` inside another union, if a member can change the value
  - an object or tuple with a required `p.never()`, inside a union or beside a `.default()`
  - a union whose members differ by a field named `constructor`, `toString` or `valueOf`
- 9471949: Compiled schemas now parse `.strip()` objects in arrays, tuples, records, sets, maps and unions faster. Input with unrecognised keys is about 10-80% faster, depending on the container; input without them is about 5-20% faster in arrays, tuples and unions.
- 8d62450: Compiled schemas now give the right result in these cases:
  - Sets and maps no longer keep the unrecognised keys of a `.strip()` object when a default fills one of its fields.
  - Sets and maps no longer report an extra `duplicate_key` issue after an element or entry fails.
  - Sets and maps no longer reject valid items of a union of tagged objects, if an object has a `.refine()` and either `.strip()` or a default.
  - Unions no longer skip a matching `.strip()` object if the input has unrecognised keys.
  - A `p.duration()` default keeps its units. Before, 1000 milliseconds became 1 second.

## 0.9.0

### Minor Changes

- 5b93f22: Compiled schemas have an `is` method that returns `true` or `false` for a value. It returns the same answer as `safeParse(value).ok`. It does not narrow the type.

  This release also fixes compiled schemas on more inputs. These include absent optional fields with refine, absent nested strict or strip objects, strip defaults, and values changed before a refinement. Compiled modules now pass strict type checking for more nested and recursive schemas.

## 0.8.1

### Patch Changes

- 0b0bc22: Requires TypeScript 6 or later, with `exactOptionalPropertyTypes` enabled. In a project on TypeScript 5 or older, `npm install` now fails with `ERESOLVE`.

## 0.8.0

### Minor Changes

- c95bf13: `toSource` can compile a `refine` or `chain` callback passed by name from another file when your build script preloads the new `@paseri/compiler/register` (`node --import @paseri/compiler/register build.ts`, or `--preload` on Deno and Bun). Callbacks can use imports from `@paseri/paseri` without `trustedBareSpecifiers`, and a callback the compiler can't resolve for certain fails with `Cannot compile refine/chain callback` instead of being compiled against the wrong function or constant.

### Patch Changes

- 62f1bf5: Compiled object schemas with array, set, map, or record fields now validate faster (~8% for a large object).
- dff26b9: On npm, `@paseri/paseri` is a peer dependency, so the compiler uses your project's copy and npm refuses a mismatched version.
- dff26b9: Now also published to npm. Outside Deno, install with `npm install`, `bun add`, `pnpm add` or `yarn add` instead of going through JSR.

## 0.7.7

### Patch Changes

- acbf288: Compiled modules validate invalid inputs ~7-10% faster through the Standard Schema interface.

## 0.7.6

### Patch Changes

- c854627: The generated API documentation no longer shows `IRGraph` as an unresolved type on `toSource`.

## 0.7.5

### Patch Changes

- 4fd9e0f: A compiled object that combines a `.default()` field with a nested `.strict()` or `.strip()` object now compiles to a faster validator.
- 20ee684: A compiled object schema with a `.default()` field now rejects a plain-looking object whose own `constructor` is `undefined`. Previously it was accepted.
- c6f42d5: Compiling a schema whose refine/chain callback imports from a path containing an apostrophe (e.g. `/Users/o'brien/schema.ts`) no longer emits a module with a `SyntaxError`.
- 73e1388: A compiled object schema with both a `-0` default and a `0` default now keeps them distinct, instead of emitting `-0` for both.
- 42fc1ad: A compiled object schema with a field named `__proto__` (or `constructor`, etc.) carrying a wrapped default now fires that default when the field is absent, instead of failing with `invalid_type` in browsers/Node.js.
- 37cd88c: Compiling a schema with a sparse-array default (e.g. `[1, , 3]`) no longer crashes the compiler with an opaque `TypeError`.
- f522046: A compiled `.strip()` object with a `.default()` field now handles unknown keys inside a nested `.strict()` or `.strip()` object correctly, matching the runtime: rejected for `.strict()`, dropped for `.strip()`. Previously the generated validator let them through.
- 1b3e5a0: `.default()` now throws `A default value cannot be a <type>.` at construction when given a value it can't faithfully store — a RegExp, typed array, Error, or other class instance (at any depth). Previously such a value was silently corrupted.
- 8ca9780: When a member of a discriminated union is wrapped in `.refine()`, an unknown discriminator value now reports a single `invalid_discriminator_value` — matching a union with no refined members — instead of aggregated per-member issues. The refined member's own checks still run once its tag is matched.

## 0.7.4

### Patch Changes

- c98af4b: `.default()` now handles more value kinds correctly. A Temporal instance nested inside a mutable default (e.g. `p.object({ when: p.plainDate() }).optional().default({ when })`) previously threw `DataCloneError` at construction; it now works. Top-level Temporal defaults are frozen, so a property added to one parsed result can't leak into later parses. Function and symbol defaults are now rejected at construction: a default must be a value Paseri can clone and reproduce, which a function or symbol isn't.
- 3a7e0a9: `Map` and `Set` `.default()` values are now truly immutable. Previously `Object.freeze` left their `set`/`add`/`delete`/`clear` methods working, so the shared default could be mutated and the change leaked into every later parse. Those mutators now throw, matching frozen plain objects.
- 9ece7bd: `p.record()` now infers `Record<string, Element>` instead of `Record<PropertyKey, Element>`. The old type claimed symbol-keyed values were `Element`, but the runtime never validates symbol keys — they pass through untouched, the same way object schemas treat them. The narrowed type matches that string-keyed behaviour; numeric-literal access (`result[1]`) still works and `keyof` is still `string | number`.
- 1087972: A refine/chain callback that references a `const` with a non-fixed value (e.g. `Date.now()`) is no longer compiled into a validator holding a one-off snapshot of it — the compiler can't reproduce such a value, so it leaves the schema uncompiled rather than bake in one that differs from the runtime. Separately, a source file is re-read after it changes on disk, so a watch/dev rebuild reflects edits to a referenced helper instead of reusing a stale parse.

## 0.7.3

### Patch Changes

- 0751fbe: `.default()` now accepts Temporal values. Passing one previously threw `DataCloneError: ... could not be cloned.` at schema construction, before any parse. All Temporal types are supported: `Instant`, `PlainDate`, `PlainDateTime`, `PlainMonthDay`, `PlainTime`, `PlainYearMonth`, `ZonedDateTime`, and `Duration`.

## 0.7.2

### Patch Changes

- c91b419: Fix the compiled result type of a `default` whose inner schema still admits `undefined` (e.g. `p.union(p.string(), p.undefined()).optional().default('x')`): `safeParse`/`parse` now report `string | undefined` instead of `string`, matching the runtime's `Infer`.

## 0.7.1

### Patch Changes

- be87b16: Fix the compiled date validator reporting a bound leaf (`too_dated` / `too_recent`) alongside `invalid_date` for a `min`/`max`-constrained date nested in a container. The invalid-date guard now short-circuits the bound checks, matching the runtime.
- 0593d48: `safeParse` / `parse` on a compiled schema now reject an invalid `maxDepth` (e.g. `0` or `NaN`) by throwing `maxDepth must be a positive integer.`, matching the runtime. Some generated validators previously accepted it silently.

## 0.7.0

### Minor Changes

- 611a407: `@paseri/compiler` now emits a single exported object named after the schema (e.g. `Greeting`) that mirrors the runtime schema's surface: `Greeting.safeParse(...)`, `Greeting.parse(...)`, and a [Standard Schema](https://standardschema.dev) `Greeting['~standard']`. The compiled module is a drop-in replacement for the runtime schema and can be handed directly to any Standard Schema consumer (tRPC, TanStack Form, Drizzle, …).

  **Breaking:** the free-function exports `safeParse<Name>` / `parse<Name>` are removed. Migrate `safeParseGreeting(x)` → `Greeting.safeParse(x)` and `parseGreeting(x)` → `Greeting.parse(x)`.

  `@paseri/paseri` adds the types/helpers the generated module imports from its `/internal` subpath, so the new compiler output requires this version.

  `@paseri/vite-plugin` now produces this same object for `*.schema.ts` exports (so AOT-compiled schemas are usable as Standard Schemas), and its dev/build guard allows `['~standard']` access alongside `.safeParse` / `.parse`.

## 0.6.0

### Minor Changes

- d8476d9: Add `string().url()`, validating URLs with `URL.canParse` (the WHATWG parser), so it accepts any valid URL of any scheme.

## 0.5.1

### Patch Changes

- 2ac1c44: Speed up strip-mode objects in generated validators: nested strip objects, and strip objects with defaults, are rebuilt as a static-key literal that drops unknown keys by construction instead of scanning and bailing to the slow path. Output is unchanged; inputs carrying extra keys are markedly faster.

## 0.5.0

### Minor Changes

- a6a9545: Optimise all-literal unions (`p.union(p.literal(…), …)`) with an O(1) `Set` membership check, matching `p.enum`. Invalid values now report a single `invalid_enum_value` issue instead of a per-member error tree.

### Patch Changes

- 9f6052c: Emit `unknown` instead of `any` as the element type in generated record casts.
- 4d02d3e: Emit `Record<PropertyKey, V>` for compiled record schemas, matching the runtime's `Infer`.

## 0.4.1

### Patch Changes

- e66483a: Strip-mode object validators build their output inline from the validated fields (required keys as a static-key literal, optionals when present) instead of scanning for extra keys and rebuilding on the slow path. ~54% faster on clean input, ~84% when extra keys are present. The returned object is now always a fresh copy.

## 0.4.0

### Minor Changes

- 47b2a15: `isPlainObject` accepts `constructor === Object` before the reflective prototype check: ~10% faster object and record validation at runtime, ~28% for compiled validators. Objects whose `constructor` resolves to `Object` through a longer prototype chain (e.g. `Object.create({ ... })`) are now treated as plain; such values only arise from in-process prototype manipulation, never from serialised input.

### Patch Changes

- d4da16f: Discriminated union members are outlined into hoisted helpers, keeping wide unions below V8's optimise-size limit: ~36% faster invalid-input validation on a 24-variant union.

## 0.3.0

### Minor Changes

- 58ecc55: Compiled validators inline acyclic `lazy()` targets (forward references and shared subtrees) at their use sites with statically-tracked depth boundaries, instead of emitting named functions and threading depth parameters through the module: ~3.5% faster on valid input for the forward-reference pattern, at some emitted-size cost for multiply-referenced targets.

### Patch Changes

- 4109c4d: Compiled validators stay below V8's optimise-size limit (nested object validation outlines into hoisted, deduplicated helpers) and read each entry field once instead of re-loading it per check: ~30% faster invalid-input validation on wide nested schemas, ~34-77% faster valid-input validation on wide objects, and up to ~66% smaller emitted modules.
- 213829d: Compiled validators keep the shape fast path for schemas with lazy (recursive) fields and for containers of strict-mode objects: ~12-18% faster on valid input for the affected schemas, with allocation-free success paths.
- ab87d72: Union IR nodes record the discriminator key the runtime selected at construction; the compiler dispatches on the recorded key instead of re-deriving the selection rule. Generated output is unchanged.
- ecb54d3: JSR documentation fixes: the landing-page examples now pass a locale to `messages()`, and `toSource` documents the `parse<Name>` export alongside `safeParse<Name>`.
- 5d28a82: Generated modules with a refine inside an array, set, map, or record element now pass strict `deno check`: the refine before-snapshot const is explicitly annotated, breaking a loop back-edge inference cycle (TS7022).
- 9b42484: Compiled validators no longer let a later union member accept input that the runtime resolves by applying an earlier member's default.
- 9b42484: Unions on the accumulate path skip their issue machinery when a member shape-matches cleanly. Generated modules no longer carry dead shape helpers or duplicate trailing success returns.

## 0.2.0

### Minor Changes

- e62eab8: `Infer` now derives object key optionality from the schema kind, not the value type. An `.optional()` field infers as `key?: T | undefined` — an explicit `undefined` passes through, so the key can be present holding it; the old `key?: T` permitted compile-clean crashes under `exactOptionalPropertyTypes`. Optional and nullable compose in either order. A field that merely accepts the value `undefined` (e.g. `p.union(p.string(), p.undefined())`) is a required key, and `.refine()`/`.chain()`-wrapped fields infer as required keys (stricter than the runtime, never unsound). Compiled validators' type annotations follow the same rules (and stay faithful even through `.refine()`).

### Patch Changes

- 82853be: Compiled validators no longer accept objects missing a required key whose schema accepts `undefined` (`unknown()`, `undefined()`, or a `.default()` of such), matching the runtime's `missing_value` behaviour.
- 0ece07d: Union discriminator detection now tries every shared literal key instead of only the first, so a union no longer throws at construction when a later key discriminates. The error remains when no candidate key has distinct values; compiled validators select the same key as the runtime.
- 1f8c07a: Object schemas now validate own non-enumerable fields, which were previously passed through unvalidated by the runtime and treated as missing by compiled validators. A hidden field is still readable at its declared key, so it is validated like any other; defaults are no longer substituted over a present hidden value.
- 7646ba2: Own `__proto__` keys now behave correctly in Annex B environments (browsers, Node.js): default fills and modified values are no longer lost to the inherited prototype setter, strip mode sanitises children under a `__proto__` key, and schemas declaring a `__proto__` field compile. Deno, which removes the accessor, was unaffected.
- 82853be: `.strip()` no longer drops default-filled fields when the input contains an unrecognised key, in both the runtime parser and compiled validators.
- 4825be3: A missing object key whose default is wrapped (e.g. `.default(...).nullable()` or `.default(...).refine(...)`) now substitutes the default instead of reporting `missing_value`, behaving exactly like an explicit `undefined`: the whole wrapper chain runs, so refinements judge the substituted value.

## 0.1.0

### Minor Changes

- Initial release. Ahead-of-time compiler that turns a Paseri schema into a TypeScript module containing the parser, eliminating runtime schema traversal.
