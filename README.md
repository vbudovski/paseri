[![Release](https://github.com/vbudovski/paseri/actions/workflows/release.yml/badge.svg)](https://github.com/vbudovski/paseri/actions/workflows/release.yml)

---

# Paseri workspace

Deno workspace for [Paseri](https://paseri.dev), a TypeScript parsing and validation library.

## Workspace

- [`paseri-lib`](https://github.com/vbudovski/paseri/tree/main/paseri-lib) &mdash; the validation library, published as `@paseri/paseri`
  to [JSR](https://jsr.io/@paseri/paseri) and [npm](https://www.npmjs.com/package/@paseri/paseri).
- [`paseri-compiler`](https://github.com/vbudovski/paseri/tree/main/paseri-compiler) &mdash; ahead-of-time compiler that
  turns a Paseri schema into a TypeScript module containing the parser, published as
  `@paseri/compiler` to [JSR](https://jsr.io/@paseri/compiler) and [npm](https://www.npmjs.com/package/@paseri/compiler).
- [`paseri-vite-plugin`](https://github.com/vbudovski/paseri/tree/main/paseri-vite-plugin) &mdash; Vite plugin that
  AOT-compiles Paseri schemas at build time, published as
  `@paseri/vite-plugin` to [JSR](https://jsr.io/@paseri/vite-plugin) and
  [npm](https://www.npmjs.com/package/@paseri/vite-plugin).
- [`paseri-docs`](https://github.com/vbudovski/paseri/tree/main/paseri-docs) &mdash; the
  [paseri.dev](https://paseri.dev) documentation site, built with [Astro](https://astro.build/) and
  [Starlight](https://starlight.astro.build/).

## Developer guide

Paseri uses the [Deno](https://deno.com/) runtime rather than Node, and requires Deno 2.7 or later. Packages are
published to [JSR](https://jsr.io/) and [npm](https://www.npmjs.com/), and publishing is performed automatically by CI.

### Setup

After cloning the repository, be sure you set up the git hooks using the following command:

```shell
deno task init
```

### Running tests

```shell
deno test -P --unstable-unsafe-proto --parallel
```

### Running benchmarks

```shell
deno bench -P
```
