[![Coverage](https://gist.githubusercontent.com/vbudovski/80548a1b87f9f00fe1ae426ca6a2a517/raw/vbudovski_paseri-compiler_main-coverage.svg)](https://github.com/vbudovski/paseri/actions/workflows/release.yml)
[![JSR](https://img.shields.io/jsr/v/@paseri/compiler?logo=jsr)](https://jsr.io/@paseri/compiler)
[![JSR Score](https://jsr.io/badges/@paseri/compiler/score)](https://jsr.io/@paseri/compiler)
[![npm](https://img.shields.io/npm/v/@paseri/compiler?logo=npm)](https://www.npmjs.com/package/@paseri/compiler)

---

# Paseri compiler

Ahead-of-time compiler for [Paseri](https://github.com/vbudovski/paseri/blob/main/paseri-lib/README.md). Given a
Paseri schema, it emits a TypeScript source file containing the parser, for faster validation.

## Installation

```shell
deno add jsr:@paseri/paseri jsr:@paseri/compiler
```

```shell
bun add @paseri/paseri @paseri/compiler
```

```shell
pnpm add @paseri/paseri @paseri/compiler
```

```shell
yarn add @paseri/paseri @paseri/compiler
```

```shell
npm install @paseri/paseri @paseri/compiler
```

`@paseri/compiler` is also on [JSR](https://jsr.io/@paseri/compiler).

## Usage

Compile a schema to a TypeScript module:

```typescript
import * as p from '@paseri/paseri';
import '@paseri/paseri/introspect';
import { toSource } from '@paseri/compiler';

const schema = p.object({
    hello: p.string(),
});

const source = toSource(schema.toIR(), { name: 'Greeting' });
// Write `source` to a file (e.g. `greeting.ts`) as part of your build.
```

If a `refine` or `chain` callback is passed by name, such as one imported from another file, load
`@paseri/compiler/register` before your build script so the compiler knows which file defines it:
`node --import @paseri/compiler/register build.ts` on Node 22.18+, or `--preload` on Deno 2.8.3+ or Bun 1.2.22+.
Inline callbacks need no setup.

The generated module exports a single object named after the schema (here `Greeting`) that mirrors the runtime
schema's surface, so it is a drop-in replacement: swap the import and nothing else changes.

`Greeting.safeParse` returns the same `ParseResult` as the runtime schema, compiled ahead of time for faster parsing:

```typescript ignore
import { en } from '@paseri/paseri/locales';
import { Greeting } from './greeting.ts';

const data = { hello: 'world' };
const result = Greeting.safeParse(data);
if (result.ok) {
    console.log(`Hello ${result.value.hello}!`);
} else {
    const messages = result.messages(en);
    throw new Error(`Parsing failed: ${messages}`);
}
```

`Greeting.parse` is the throwing counterpart, returning the validated value directly or throwing a `PaseriError`:

```typescript ignore
import { Greeting } from './greeting.ts';

const greeting = Greeting.parse({ hello: 'world' });
console.log(`Hello ${greeting.hello}!`);
```

`Greeting.is` returns `true` or `false`, the same answer as `Greeting.safeParse(data).ok`, without building a result:

```typescript ignore
import { Greeting } from './greeting.ts';

const isValid = Greeting.is({ hello: 'world' });
```

`Greeting` is also a [Standard Schema](https://standardschema.dev), so it can be handed directly to any compatible
library (tRPC, TanStack Form, Drizzle, &hellip;):

```typescript ignore
import { Greeting } from './greeting.ts';

someStandardSchemaConsumer(Greeting);
```

---

Part of the [Paseri workspace](https://github.com/vbudovski/paseri).
