#!/usr/bin/env bash
# Set CFN_TEMPLATE_BUCKET to a private S3 bucket in the stack region.
# No public image is released yet, so the template has no default image.
#   ./deploy.sh --build   builds both images and pushes them to your own ECR.
#   IMAGE_URI=... LAMBDA_IMAGE_URI=... ./deploy.sh   deploys images you already pushed.
# HOSTED_ZONE_ID and CERTIFICATE_ARN are optional. They point the stack at an existing
# Route 53 hosted zone and an existing ACM certificate. Set them on every deploy, as
# with ORIGIN_ROUTE_PATHS below.
# DB_DELETION_PROTECTION=false opts an ephemeral stack out of RDS deletion protection.
# Leave it unset to keep the template default, which is true. Set it on every deploy
# of that stack. A value left out later keeps the previous one. Stack deletion still
# snapshots the database.
# Does not print secrets. The auth secret is created by the stack.
set -euo pipefail

root="$(cd "$(dirname "$0")" && pwd)"
config="$root/flagstage.config.json"
if [[ ! -f "$config" ]]; then
  echo "Missing $config" >&2
  exit 1
fi

build=0
if [[ "${1:-}" == "--build" ]]; then
  build=1
elif [[ -n "${1:-}" ]]; then
  echo "Usage: ./deploy.sh [--build]" >&2
  exit 1
fi

if [[ "$build" == "0" ]]; then
  if [[ -z "${IMAGE_URI:-}" || -z "${LAMBDA_IMAGE_URI:-}" ]]; then
    cat >&2 <<'MSG'
No container image to deploy. There is no published Flagstage Core image yet.
Either build and push your own:
  ./deploy.sh --build
Or deploy images you already pushed to ECR in this account and region:
  IMAGE_URI=<account>.dkr.ecr.<region>.amazonaws.com/flagstage:<tag> \
  LAMBDA_IMAGE_URI=<account>.dkr.ecr.<region>.amazonaws.com/flagstage:<tag>-lambda \
  ./deploy.sh
MSG
    exit 1
  fi
fi

# The template exceeds the CloudFormation inline limit. Check before building.
if [[ -z "${CFN_TEMPLATE_BUCKET:-}" ]]; then
  echo "Set CFN_TEMPLATE_BUCKET to a private S3 bucket in the stack region for the template upload." >&2
  exit 1
fi

eval "$(
  python3 - "$config" <<'PY'
import json, shlex, sys
data = json.load(open(sys.argv[1]))
for name, key in (
    ("DOMAIN", "domain"),
    ("MODEL", "bedrockModelId"),
    ("REGION", "region"),
    ("SES_FROM", "sesFrom"),
):
    print(f"{name}={shlex.quote(str(data[key]))}")
PY
)"

overrides=(
  "Domain=${DOMAIN}"
  "BedrockModelId=${MODEL}"
  "SesFrom=${SES_FROM}"
)

if [[ -n "${HOSTED_ZONE_ID:-}" ]]; then
  overrides+=("HostedZoneId=${HOSTED_ZONE_ID}")
fi
if [[ -n "${CERTIFICATE_ARN:-}" ]]; then
  overrides+=("CertificateArn=${CERTIFICATE_ARN}")
fi
if [[ -n "${DB_DELETION_PROTECTION:-}" ]]; then
  overrides+=("DbDeletionProtection=${DB_DELETION_PROTECTION}")
fi

# ORIGIN_ROUTE_PATHS="/app/*,/api/*" gives CloudFront up to four path patterns that
# sites can keep on an existing app origin. Set it on every deploy: a parameter left
# out goes back to empty.
if [[ -n "${ORIGIN_ROUTE_PATHS:-}" ]]; then
  IFS=',' read -r -a origin_paths <<<"$ORIGIN_ROUTE_PATHS"
  if ((${#origin_paths[@]} > 4)); then
    echo "ORIGIN_ROUTE_PATHS takes at most four patterns." >&2
    exit 1
  fi
  slot=1
  for pattern in "${origin_paths[@]}"; do
    overrides+=("OriginRoutePath${slot}=${pattern}")
    slot=$((slot + 1))
  done
fi

# The template bucket exists before the stack, including on first deploy.
bucket_args=(--region "$REGION" --bucket "$CFN_TEMPLATE_BUCKET")
if [[ "$(aws s3api get-bucket-versioning "${bucket_args[@]}" --query Status --output text)" != Enabled ]]; then
  echo "Enable versioning on CFN_TEMPLATE_BUCKET before deployment." >&2
  exit 1
fi
if [[ "$(aws s3api get-public-access-block "${bucket_args[@]}" \
  --query 'PublicAccessBlockConfiguration.[BlockPublicAcls,IgnorePublicAcls,BlockPublicPolicy,RestrictPublicBuckets]' \
  --output text)" != $'True\tTrue\tTrue\tTrue' ]]; then
  echo "Enable all S3 Block Public Access settings on CFN_TEMPLATE_BUCKET." >&2
  exit 1
fi

account="$(aws sts get-caller-identity --query Account --output text --region "$REGION")"
python3 "$root/script/web-bucket.py" "$CFN_TEMPLATE_BUCKET" "$REGION" "$account"

if [[ -n "${WEB_KEY:-}" || -n "${WEB_VERSION:-}" ]]; then
  if [[ ! "${WEB_KEY:-}" =~ ^flagstage-core/web/[a-f0-9]{64}\.zip$ || -z "${WEB_VERSION:-}" ]]; then
    echo "Supply both WEB_KEY and WEB_VERSION from a successful deployment." >&2
    exit 1
  fi
  aws s3api head-object "${bucket_args[@]}" --key "$WEB_KEY" --version-id "$WEB_VERSION" >/dev/null
else
  "$root/script/package-web.sh"
  archive="$root/dist/web.zip"
  digest=$(sha256sum "$archive")
  WEB_KEY="flagstage-core/web/${digest%% *}.zip"
  WEB_VERSION=$(aws s3api put-object "${bucket_args[@]}" --key "$WEB_KEY" --body "$archive" \
    --server-side-encryption AES256 --checksum-algorithm SHA256 --query VersionId --output text)
fi
if [[ -z "$WEB_VERSION" || "$WEB_VERSION" == None || "$WEB_VERSION" == null ]]; then
  echo "Deployment requires a versioned web package." >&2
  exit 1
fi
overrides+=("WebBucket=$CFN_TEMPLATE_BUCKET" "WebKey=$WEB_KEY" "WebVersion=$WEB_VERSION")

if [[ "$build" == "1" ]]; then
  repo="flagstage"
  registry="${account}.dkr.ecr.${REGION}.amazonaws.com"
  tag="$(git -C "$root" rev-parse --short HEAD)"
  image="${registry}/${repo}:${tag}"
  aws ecr describe-repositories --repository-name "$repo" --region "$REGION" >/dev/null 2>&1 \
    || aws ecr create-repository --repository-name "$repo" --region "$REGION" >/dev/null
  aws ecr get-login-password --region "$REGION" \
    | docker login --username AWS --password-stdin "$registry"
  docker build --platform linux/amd64 -f "$root/docker/Dockerfile" -t "$image" "$root"
  docker push "$image"
  docker build --platform linux/amd64 -f "$root/docker/Dockerfile" --target lambda -t "${image}-lambda" "$root"
  docker push "${image}-lambda"
  overrides+=("ImageUri=${image}" "LambdaImageUri=${image}-lambda")
else
  overrides+=("ImageUri=${IMAGE_URI}" "LambdaImageUri=${LAMBDA_IMAGE_URI}")
fi

aws cloudformation deploy \
  --region "$REGION" \
  --stack-name flagstage-core \
  --s3-bucket "$CFN_TEMPLATE_BUCKET" \
  --s3-prefix flagstage-core/templates \
  --template-file "$root/infra/cloudformation/template.yaml" \
  --capabilities CAPABILITY_NAMED_IAM \
  --parameter-overrides "${overrides[@]}"

aws cloudformation describe-stacks \
  --region "$REGION" \
  --stack-name flagstage-core \
  --query "Stacks[0].Outputs" \
  --output table
