---
"@paseri/compiler": patch
---

In compiled schemas, `parse` and `safeParse` are up to about 20% faster for strict objects with valid input. The generated code for strict and passthrough objects is 7-15% smaller. Both apply when the schema itself is a strict or passthrough object.

On Node 26, two cases are slower: `safeParse` by about 5% for a strict object with 20 fields and invalid input, and `~standard` by up to about 10% for a small strict object.
