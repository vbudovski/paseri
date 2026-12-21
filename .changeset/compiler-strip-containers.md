---
"@paseri/compiler": patch
---

Compiled schemas now parse `.strip()` objects in arrays, tuples, records, sets, maps and unions faster. Input with unrecognised keys is about 10-80% faster, depending on the container; input without them is about 5-20% faster in arrays, tuples and unions.
