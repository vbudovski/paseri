---
"@paseri/paseri": patch
---

The first `is` call no longer doubles in time with each nesting level. This applied when a schema reused the same child at every level. The schema also had to be in the elements of a set, the keys of a map, or under `refine` or `chain`. At 22 levels, the first call took about 125 ms. Now it takes well under a millisecond.
