---
"@paseri/compiler": patch
---

Compiled recursive schemas with many fields or union members use much less stack for each level of nested data. Before, some deeply nested data threw `Maximum call stack size exceeded` before it reached `maxDepth`.
