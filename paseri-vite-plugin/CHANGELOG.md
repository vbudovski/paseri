# @paseri/vite-plugin

## 0.4.0

### Minor Changes

- 5b93f22: The Vite plugin supports `.is(x)` on a `.schema.ts` import.

## 0.3.0

### Minor Changes

- 0f4e317: Now requires Vite 8; Vite 7 is no longer supported. On npm, `vite` is a peer dependency (`^8.0.0`), so the plugin uses your project's Vite.

### Patch Changes

- dff26b9: Now also published to npm. Outside Deno, install with `npm install`, `bun add`, `pnpm add` or `yarn add` instead of going through JSR.
- c95bf13: Builds no longer fail with `Cannot read source file` or `Cannot resolve free identifier` when a `refine` or `chain` callback uses a helper or an import. Update `@paseri/paseri` and `@paseri/compiler` too.
- 0f4e317: Builds no longer fail with `[paseri] Expression expected` when a CSS file mentions `.schema` (e.g. a `.schema-viewer` class).

## 0.2.3

### Patch Changes

- c854627: The generated API documentation no longer shows Vite's `Plugin` as an unresolved type on the `paseri` plugin.

## 0.2.2

### Patch Changes

- 3963cbb: A `.schema.ts` file that exports a schema under a string name (e.g. `export { schema as "my-schema" }`) no longer breaks the build with a `SyntaxError`.
- e32d00a: A `.schema.ts` that exports its schema as the module default (`export default p.object(…)`) now compiles, instead of failing the build with "no Paseri schema exports".

## 0.2.1

### Patch Changes

- bec6f8e: The plugin's usage guard now recognises schema imports written without the `.ts` extension (e.g. `import { User } from './user.schema'`), not just `./user.schema.ts`. A derivation call on such an import (e.g. `User.optional()`) is now flagged at build time instead of slipping through to a runtime failure.

## 0.2.0

### Minor Changes

- 611a407: `@paseri/compiler` now emits a single exported object named after the schema (e.g. `Greeting`) that mirrors the runtime schema's surface: `Greeting.safeParse(...)`, `Greeting.parse(...)`, and a [Standard Schema](https://standardschema.dev) `Greeting['~standard']`. The compiled module is a drop-in replacement for the runtime schema and can be handed directly to any Standard Schema consumer (tRPC, TanStack Form, Drizzle, …).

  **Breaking:** the free-function exports `safeParse<Name>` / `parse<Name>` are removed. Migrate `safeParseGreeting(x)` → `Greeting.safeParse(x)` and `parseGreeting(x)` → `Greeting.parse(x)`.

  `@paseri/paseri` adds the types/helpers the generated module imports from its `/internal` subpath, so the new compiler output requires this version.

  `@paseri/vite-plugin` now produces this same object for `*.schema.ts` exports (so AOT-compiled schemas are usable as Standard Schemas), and its dev/build guard allows `['~standard']` access alongside `.safeParse` / `.parse`.

## 0.1.0

### Minor Changes

- ab571fa: Initial release. Vite plugin that AOT-compiles Paseri schemas at build time.
