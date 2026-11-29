# A consumer image: your config, brand, and plugins on top of a Flagstage Core image.
# Build it once for each image you deploy, with the matching base:
#   docker build --build-arg CORE_IMAGE=<repo>:<tag> -t <repo>:<tag>-acme .
#   docker build --build-arg CORE_IMAGE=<repo>:<tag>-lambda -t <repo>:<tag>-acme-lambda .
# CORE_IMAGE has no default, so a build without it stops at once.
ARG CORE_IMAGE
FROM ${CORE_IMAGE}

# Core reads the config from FLAGSTAGE_CONFIG. The brand logo and the plugin
# modules the config lists are paths relative to that file.
COPY --chown=flagstage:flagstage flagstage.config.json /consumer/flagstage.config.json
COPY --chown=flagstage:flagstage brand /consumer/brand
COPY --chown=flagstage:flagstage plugins /consumer/plugins
ENV FLAGSTAGE_CONFIG=/consumer/flagstage.config.json
