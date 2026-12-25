---
"@paseri/paseri": patch
---

`.partial()` and `.required()` now keep an object field named `__proto__`. Before, the new schema reported the field as `unrecognized_key`, and `@paseri/compiler` could not compile the schema.
