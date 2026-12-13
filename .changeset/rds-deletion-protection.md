---
"@flagstage/web": patch
---

The CloudFormation Postgres instance has deletion protection on by default. Set `DbDeletionProtection` to `false` only for a stack you intend to delete. Deleting the stack or replacing the instance takes a final snapshot. The sites bucket is retained.
