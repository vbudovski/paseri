---
"@paseri/compiler": patch
---

Compiled schemas no longer run a `refine` or `chain` callback twice for one value. It happened mostly on invalid input, and in `is` on a union. For schemas with callbacks, invalid input is about 10-50% faster, and valid input runs from about 6% faster to 7% slower.
