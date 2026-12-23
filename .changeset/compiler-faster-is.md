---
"@paseri/compiler": patch
---

In compiled schemas, `is` is faster on schemas that can change the value, for example a schema with a default or a `.strip()` object. On valid input, it is:

- up to about 2 times faster under `refine` or `chain`
- about 19 times faster for a set whose elements have a default
- about 5 times faster for a map whose keys have a default

Under `refine` or `chain`, a large collection is slower if a default changes an item and only the last items are invalid. An array or a map takes about 4.5 times as long, and a set 12 times.
