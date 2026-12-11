---
"@paseri/paseri": minor
---

`toIR()` now reports the right `callSiteFile` for `refine` and `chain` callbacks under Vite and Vitest, and where each is defined, as `definitionSite`: its file, and the line and column of its first name.
