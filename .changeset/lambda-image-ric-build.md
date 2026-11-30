---
"@flagstage/web": patch
"@flagstage/worker": patch
---

The `lambda` target of `docker/Dockerfile` builds again. `aws-lambda-ric` compiles native code, so it is installed in a separate stage that has the build tools, and only the installed package is copied into the Lambda image. The image also starts: the handler bundle no longer fails at load, and the image sets `_HANDLER` and `LAMBDA_TASK_ROOT`, which this version of the runtime interface client reads instead of the command argument. CI builds the target and starts it against a mock Lambda Runtime API.
