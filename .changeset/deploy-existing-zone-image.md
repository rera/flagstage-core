---
"@flagstage/web": minor
---

The CloudFormation stack takes an optional `HostedZoneId` and `CertificateArn`, so an account with an existing zone or certificate creates neither. `ImageUri` and `LambdaImageUri` have no default and fail at parameter validation until a public image is released, and `deploy.sh` stops with a message unless it has `--build` or `IMAGE_URI` and `LAMBDA_IMAGE_URI`. A consumer image built `FROM` a Core image with `FLAGSTAGE_CONFIG` set carries its own config, brand, and plugins; `examples/consumer-image` shows it, and the web log names the plugins it loaded.
