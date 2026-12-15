---
"@paseri/compiler": minor
---

Compiled schemas have an `is` method that returns `true` or `false` for a value. It returns the same answer as `safeParse(value).ok`. It does not narrow the type.

This release also fixes compiled schemas on more inputs. These include absent optional fields with refine, absent nested strict or strip objects, strip defaults, and values changed before a refinement. Compiled modules now pass strict type checking for more nested and recursive schemas.
