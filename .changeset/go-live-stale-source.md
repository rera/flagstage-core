---
"@flagstage/publish": patch
---

Go live keeps the build made at import only when it was made from the source the snapshot has now. A snapshot whose source changed after the build is built again, so the publish checks see the edited pages. The build index's `source` fingerprint was recorded but not compared.
