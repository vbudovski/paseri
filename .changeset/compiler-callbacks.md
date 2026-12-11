---
"@paseri/compiler": minor
---

`toSource` can compile a `refine` or `chain` callback passed by name from another file when your build script preloads the new `@paseri/compiler/register` (`node --import @paseri/compiler/register build.ts`, or `--preload` on Deno and Bun). Callbacks can use imports from `@paseri/paseri` without `trustedBareSpecifiers`, and a callback the compiler can't resolve for certain fails with `Cannot compile refine/chain callback` instead of being compiled against the wrong function or constant.
