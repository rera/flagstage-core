---
"@flagstage/importer": patch
---

Make the shared-block report of a large import faster. A page is decoded once for it, instead of once for each slot it has, which took minutes on pages of 150 KB with dozens of slots.
