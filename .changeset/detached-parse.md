---
"@paseri/paseri": patch
---

`parse` and `safeParse` no longer throw a `TypeError` when called on their own, as in `const { parse } = schema` or `promise.then(schema.parse)`. Overriding either as a method in a subclass is now a type error.
