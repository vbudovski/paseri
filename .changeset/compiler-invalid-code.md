---
"@paseri/compiler": patch
---

These schemas now compile to valid code that passes type checking:

- a number with a negative bound inside an object, array or other container, for example `p.number().gte(-90)`. Before, the compiler threw `Debug Failure`.
- `p.enum()` and `p.literal()` with `Infinity` or `-Infinity`
- a union with `p.unknown()`, for example `p.union(p.object({ a: p.string() }), p.unknown())`
- a union inside `.optional()` inside another union, if a member can change the value
- an object or tuple with a required `p.never()`, inside a union or beside a `.default()`
- a union whose members differ by a field named `constructor`, `toString` or `valueOf`
