---
"@paseri/compiler": patch
---

Compiled `.strip()` objects with a union of `.strip()` and strict objects as a field are about 4 to 8 times faster on input with unrecognised keys.
