# Flagstage Core image. The default target is the web container.
# docker build --target lambda builds the chat Lambda image.
# Build: docker build -f docker/Dockerfile -t flagstage-core .
# Nothing in this file pushes the image.

FROM node:22-bookworm-slim AS build
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
RUN corepack enable
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml .npmrc tsconfig.base.json ./
COPY apps ./apps
COPY packages ./packages
COPY docs ./docs
COPY docker/bundle.mjs ./docker/bundle.mjs
COPY docker/lambda.mjs ./docker/lambda.mjs
RUN pnpm install --frozen-lockfile
RUN pnpm --filter @flagstage/web build
RUN node docker/bundle.mjs

FROM node:22-bookworm-slim AS runtime
ARG OPENCODE_VERSION=2.2.7
ARG OPENCODE_SHA256=89a6cee227b54bc011179c528a5e63176032462b1a5e21723b616801cddc2ca7
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates tini wget \
  && rm -rf /var/lib/apt/lists/* \
  && useradd --create-home --uid 10001 flagstage \
  && wget -q -O /tmp/opencode.tar.gz "https://github.com/anomalyco/opencode/releases/download/v${OPENCODE_VERSION}/opencode-linux-x64.tar.gz" \
  && echo "${OPENCODE_SHA256}  /tmp/opencode.tar.gz" | sha256sum -c - \
  && mkdir -p /home/flagstage/.local/bin \
  && tar -xzf /tmp/opencode.tar.gz -C /home/flagstage/.local/bin \
  && chmod 755 /home/flagstage/.local/bin/opencode \
  && chown -R flagstage:flagstage /home/flagstage \
  && rm /tmp/opencode.tar.gz
# The worker and CLI are bundled JavaScript. Next standalone keeps its own
# traced dependencies under /srv. Migrations and agent skills stay as files.
COPY --from=build --chown=flagstage:flagstage /app/dist/import.mjs /app/dist/microvm.mjs /app/dist/publish.mjs /app/dist/
COPY --from=build --chown=flagstage:flagstage /app/dist/lambda.js /app/dist/lambda.js
COPY --from=build --chown=flagstage:flagstage /app/dist/cli.mjs /app/dist/cli.mjs
COPY --from=build --chown=flagstage:flagstage /app/packages/db/drizzle /app/drizzle
COPY --from=build --chown=flagstage:flagstage /app/packages/agent/skills /app/skills
COPY --from=build --chown=flagstage:flagstage /app/apps/web/.next/standalone /srv
COPY --from=build --chown=flagstage:flagstage /app/apps/web/.next/static /srv/apps/web/.next/static
COPY --from=build --chown=flagstage:flagstage /app/apps/web/public /srv/apps/web/public
COPY --from=build --chown=flagstage:flagstage /app/packages/db/drizzle /srv/packages/db/drizzle
# Amazon RDS requires TLS. The database URL the template builds names this file
# as its root certificate, so every container that reads it (web, import, and the
# chat Lambda) verifies the server against the same bundle.
COPY docker/certs/rds-global-bundle.pem /app/certs/rds-global-bundle.pem
COPY docker/entrypoint.sh /entrypoint.sh
COPY flagstage.config.json /app/flagstage.config.json
COPY flagstage.config.json /srv/flagstage.config.json
COPY brand /app/brand
COPY brand /srv/brand
RUN chmod +x /entrypoint.sh
# Publish makes the sized copies of images with Sharp. It is native, so the
# bundled worker and CLI load it from /app/node_modules. Keep the version in
# step with packages/publish/package.json. Import renders pages with Playwright,
# which the bundles also load from there. Keep PLAYWRIGHT_VERSION in step with
# packages/importer/package.json, because it decides which Chromium the last
# stage downloads. One npm command installs both, so neither is pruned.
ARG SHARP_VERSION=0.35.6
ARG PLAYWRIGHT_VERSION=1.65.0
RUN cd /app && npm install --no-save --no-package-lock --omit=dev --no-audit --no-fund "sharp@${SHARP_VERSION}" "playwright-core@${PLAYWRIGHT_VERSION}" \
  && chown -R flagstage:flagstage /app/node_modules
WORKDIR /app
USER flagstage
ENV HOME=/home/flagstage
ENV PATH="/home/flagstage/.local/bin:${PATH}"
ENV OPENCODE_VERSION=2.2.7
ENV OPENCODE_DISABLE_AUTOUPDATE=1
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV PORT=3000
EXPOSE 3000
EXPOSE 3001
HEALTHCHECK --interval=15s --timeout=3s --start-period=30s --retries=5 \
  CMD wget -qO- http://127.0.0.1:3000/api/health || exit 1
LABEL org.opencontainers.image.source="https://github.com/rera/flagstage-core" \
      org.opencontainers.image.licenses="Apache-2.0" \
      org.opencontainers.image.title="flagstage-core"
ENTRYPOINT ["/usr/bin/tini", "--", "/entrypoint.sh"]
CMD ["web"]

# aws-lambda-ric builds curl, aws-lambda-cpp, and a node-gyp addon when it is
# installed, so it needs a toolchain. That toolchain stays in this stage and the
# lambda stage copies only the installed package. The addon links curl
# statically, so at run time it needs only libraries the node image has. The
# package's build-only files (node-gyp and its dependencies, the C++ sources,
# the curl and aws-lambda-cpp archives) are removed before the copy.
FROM node:22-bookworm-slim AS lambda-ric
ARG AWS_LAMBDA_RIC_VERSION=4.0.2
RUN apt-get update \
  && apt-get install -y --no-install-recommends \
    autoconf automake ca-certificates cmake curl g++ libtool make python3 unzip xz-utils \
  && rm -rf /var/lib/apt/lists/*
# The node image ships its headers, so node-gyp need not download them.
ENV npm_config_nodedir=/usr/local
RUN npm install -g --no-audit --no-fund "aws-lambda-ric@${AWS_LAMBDA_RIC_VERSION}" \
  && cd /usr/local/lib/node_modules/aws-lambda-ric \
  && test -f rapid-client.node \
  && find node_modules -mindepth 1 -maxdepth 1 ! -name '@aws' -exec rm -rf {} + \
  && rm -rf deps src scripts

FROM runtime AS lambda
USER root
COPY --from=lambda-ric /usr/local/lib/node_modules/aws-lambda-ric /usr/local/lib/node_modules/aws-lambda-ric
RUN ln -s ../lib/node_modules/aws-lambda-ric/index.mjs /usr/local/bin/aws-lambda-ric
USER flagstage
WORKDIR /app
# aws-lambda-ric 4 takes its handler and code directory from the environment
# and ignores the command argument. CMD stays for runtimes that pass it on.
ENV LAMBDA_TASK_ROOT=/app/dist
ENV _HANDLER=lambda.handler
ENTRYPOINT ["/usr/local/bin/aws-lambda-ric"]
CMD ["lambda.handler"]

# The default target: the web container and the import task. Imports render
# pages in headless Chromium, so this image carries it. The chat Lambda does not
# need it and stays on the stage above. Only the headless shell is installed,
# not full Chromium or the font packs Playwright's --with-deps adds, and only
# the en-US locale pack is kept. The libraries are what the headless shell links
# against.
FROM runtime
USER root
ENV PLAYWRIGHT_BROWSERS_PATH=/opt/ms-playwright
RUN apt-get update \
  && apt-get install -y --no-install-recommends \
    fonts-liberation libasound2 libatk-bridge2.0-0 libatk1.0-0 libatspi2.0-0 libdbus-1-3 \
    libdrm2 libgbm1 libglib2.0-0 libnspr4 libnss3 libx11-6 libxcb1 libxcomposite1 \
    libxdamage1 libxext6 libxfixes3 libxkbcommon0 libxrandr2 \
  && node /app/node_modules/playwright-core/cli.js install chromium-headless-shell \
  && find "${PLAYWRIGHT_BROWSERS_PATH}" -path '*/locales/*' -type f ! -name 'en-US.pak' -delete \
  && chmod -R a+rX "${PLAYWRIGHT_BROWSERS_PATH}" \
  && rm -rf /var/lib/apt/lists/* /root/.npm /tmp/*
# Some containers cannot create the user namespaces Chromium's own sandbox needs, so the
# task container is the isolation around the browser.
ENV IMPORT_RENDER_NO_SANDBOX=1
USER flagstage
