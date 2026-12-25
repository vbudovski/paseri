---
"@paseri/compiler": patch
---

A compiled schema with fields such as `address` and `address1` now always loads. Before, some of these schemas failed with `Identifier '_seen_address15' has already been declared`.
