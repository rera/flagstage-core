---
"@flagstage/db": patch
"@flagstage/config": patch
"@flagstage/cli": patch
"@flagstage/web": patch
---

Every database client reads TLS settings from `DATABASE_URL`: `sslmode=require`, `verify-ca`, or `verify-full` verifies the server certificate and host name, with `sslrootcert` naming the certificate authorities to trust. A URL without `sslmode` stays unencrypted, so local Postgres is unchanged. `prefer`, `allow`, and `no-verify` are rejected rather than skipping verification. The images bundle the Amazon RDS global CA, and the CloudFormation stack builds a verified `DatabaseUrl`, so the web task, import task, chat Lambda, and migrations connect to an RDS instance that forces SSL. The ECS service enables the deployment circuit breaker with rollback, so a task that crashes at start fails the deploy in minutes instead of hours.
