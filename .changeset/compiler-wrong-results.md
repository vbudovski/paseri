---
"@paseri/compiler": patch
---

Compiled schemas now give the right result in these cases:

- Sets and maps no longer keep the unrecognised keys of a `.strip()` object when a default fills one of its fields.
- Sets and maps no longer report an extra `duplicate_key` issue after an element or entry fails.
- Sets and maps no longer reject valid items of a union of tagged objects, if an object has a `.refine()` and either `.strip()` or a default.
- Unions no longer skip a matching `.strip()` object if the input has unrecognised keys.
- A `p.duration()` default keeps its units. Before, 1000 milliseconds became 1 second.
