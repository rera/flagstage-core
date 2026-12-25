"""Bootstrap a new deployment bucket without replacing a shared bucket policy."""
import json
import subprocess
import sys

bucket, region, account = sys.argv[1:]
statement = {
    "Sid": "FlagstageWebRevisions",
    "Effect": "Allow",
    "Principal": {"Service": "lambda.amazonaws.com"},
    "Action": ["s3:GetObject", "s3:GetObjectVersion"],
    "Resource": f"arn:aws:s3:::{bucket}/flagstage-core/web/*",
    "Condition": {
        "ArnLike": {
            "aws:SourceArn": f"arn:aws:lambda:{region}:{account}:web-function/flagstage-web/revision/*"
        }
    },
}
args = ["--region", region, "--bucket", bucket, "--expected-bucket-owner", account]
result = subprocess.run(
    ["aws", "s3api", "get-bucket-policy", *args, "--query", "Policy", "--output", "text"],
    capture_output=True, text=True
)
if result.returncode == 0:
    statements = json.loads(result.stdout)["Statement"]
    if isinstance(statements, dict):
        statements = [statements]
    # S3 may return actions in a different order.
    for existing in statements:
        if isinstance(existing.get("Action"), list):
            existing["Action"].sort()
    if statement not in statements:
        sys.exit("Merge this statement into the deployment bucket policy and retry:\n"
                 + json.dumps(statement, indent=2))
elif "(NoSuchBucketPolicy)" in result.stderr:
    policy = {"Version": "2012-10-17", "Statement": [statement]}
    subprocess.run(["aws", "s3api", "put-bucket-policy", *args,
                    "--policy", json.dumps(policy)], check=True)
else:
    sys.exit(result.stderr or "Cannot read deployment bucket policy")
