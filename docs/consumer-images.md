<!-- copy-review: required before announce -->

# Consumer images

A downstream project can ship its own `flagstage.config.json`, `brand/`, and plugin modules on a thin image built `FROM` a Core image. It does not fork Core and does not rebuild it.

The core Dockerfile copies the repository's own `flagstage.config.json` and `brand/` into the image, but nothing in the runtime requires those copies. Every process reads its config from the file named by `FLAGSTAGE_CONFIG`, and falls back to `flagstage.config.json` in the working directory or a parent of it when that variable is unset. The paths inside the config are relative to the config file:

| What                       | Where Core looks                                                    |
| -------------------------- | ------------------------------------------------------------------- |
| Config                     | `FLAGSTAGE_CONFIG`, an absolute path to the file                    |
| Brand logo (`brand.logo`)  | Relative to the config file. It cannot point outside that directory |
| Favicon (`brand.favicon`)  | Same rule as the logo                                               |
| Plugin modules (`plugins`) | Relative to the config file, or a package name installed beside it  |

The web container, the import task, the chat Lambda, and the `flagstage` CLI all read the same variable, so one `ENV` line covers them. A missing or invalid file stops the process at start with the file named in the message.

A platform admin can override the name, logo, and favicon in the app. See [Branding](branding.md) for the order.

## The overlay

[`examples/consumer-image`](../examples/consumer-image) is a complete consumer. Its Dockerfile is the whole recipe:

```dockerfile
ARG CORE_IMAGE
FROM ${CORE_IMAGE}

COPY --chown=flagstage:flagstage flagstage.config.json /consumer/flagstage.config.json
COPY --chown=flagstage:flagstage brand /consumer/brand
COPY --chown=flagstage:flagstage plugins /consumer/plugins
ENV FLAGSTAGE_CONFIG=/consumer/flagstage.config.json
```

`CORE_IMAGE` has no default, so a build without it stops at once. Build the overlay once for each Core image you deploy. The web image also runs the import task. The chat Lambda is a different image, so it gets its own overlay:

```bash
docker build --build-arg CORE_IMAGE=registry.example.com/flagstage-core:vX.Y.Z \
  -t registry.example.com/flagstage-acme:vX.Y.Z examples/consumer-image
docker build --build-arg CORE_IMAGE=registry.example.com/flagstage-core:vX.Y.Z-lambda \
  -t registry.example.com/flagstage-acme:vX.Y.Z-lambda examples/consumer-image
```

Push both and pass them to the stack as `ImageUri` and `LambdaImageUri`. See [Deploy on AWS](self-hosting/aws.md).

A plugin module that takes `z` and `definePlugin` from the host, like `plugins/banner.mjs` in the example, needs nothing installed. A plugin that imports packages needs its `node_modules` copied too. See [Write a plugin](plugins.md#site-private-plugins-in-a-consuming-site-repo).

Keep `bedrockModelId`, `region`, and `sesFrom` in step with the stack parameters of the same names, as for any config.

## How the overlay is tested

`script/consumer-image.test.ts` runs in `pnpm test`. It points `FLAGSTAGE_CONFIG` at the example, then loads the config, resolves the brand logo, and registers the plugin with the same loaders the image uses. It also checks the example Dockerfile copies files that exist and sets `FLAGSTAGE_CONFIG` to where it copies the config.

`script/check-consumer-image.sh` runs in CI as the `overlay` job and needs Docker. It builds the Core image, builds the example on it, boots the result against Postgres, and checks that `/brand/logo` returns the overlay's logo and that the boot log names the overlay config and the `acme-banner` plugin. Pass `CORE_IMAGE` to skip the Core build.
