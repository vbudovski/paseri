---
"@paseri/paseri": minor
---

Schemas have an `is` method that returns `true` or `false` for a value. It returns the same answer as `safeParse(value).ok`. It does not narrow the type.
