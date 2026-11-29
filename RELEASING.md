# Releasing

Flagstage Core uses one version for the whole repository (Changesets fixed group). Images are not published by the build in this tree. Push to a registry is a manual step until CI is approved for it.

Twelve workspace packages are also published as `@flagstage/*`, plus the unscoped `flagstage` umbrella package that depends on them, for code that depends on Core. The registry is public npm. [docs/packages.md](docs/packages.md) lists them and describes the registry choice. They go out through `.github/workflows/publish-packages.yml`, which runs only on a `v*` tag or a manual dispatch. A dispatch is a dry run unless it starts on a tag. Nothing has been published.

The unwired image automation is [docs/ci/release.md](docs/ci/release.md): a Changesets version pull request, then a `linux/amd64` and `linux/arm64` image on ECR Public (`public.ecr.aws/rera/flagstage-core`). `@changesets/cli` is installed, so `pnpm version-packages` works today.

## Cut a release

1. Land changesets on `main`.
2. Run `pnpm exec changeset version`. That bumps `package.json` files and updates `CHANGELOG.md`.
3. Open a pull request titled `Version packages`.
4. After it merges, tag the commit:

   ```bash
   git tag -a vX.Y.Z -m "vX.Y.Z"
   git push origin vX.Y.Z
   ```

5. Build the image locally and push it by hand:

   ```bash
   docker build -f docker/Dockerfile -t public.ecr.aws/rera/flagstage-core:X.Y.Z -t public.ecr.aws/rera/flagstage-core:latest .
   docker push public.ecr.aws/rera/flagstage-core:X.Y.Z
   docker push public.ecr.aws/rera/flagstage-core:latest
   ```

6. The tag also starts `publish-packages`. It waits for approval on the `release` environment, then publishes the thirteen packages with npm trusted publishing (OIDC) and provenance. The first publish needs a short-lived token. The release security checklist in [docs/packages.md](docs/packages.md#release-security-checklist) covers it. To rehearse it first, dispatch the workflow with `dry-run` on, which is the default.
7. Publish GitHub release notes from the changelog section. Call out a `Breaking` heading when operators must do something besides pull and restart.

## Breaking changes

List them in `docs/upgrading.md` under the version, and in the changelog under `### Breaking`.

Migrations are forward-only and run at container start behind an advisory lock.
