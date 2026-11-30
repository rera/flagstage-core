<!-- copy-review: required before announce -->

# FAQ

## Does Flagstage Core phone home?

No. There is no telemetry and no update check.

## Where do visitors' requests go?

To CloudFront, then to the site's live files in S3. Shared includes are stitched before that, so visitors do not see include directives. The app serves auth-gated previews of those same published files. It does not serve the live site.

## How do people sign in?

With an email and a password. An admin invites someone to an account, or `flagstage admin add` creates another admin. The first admin comes from `flagstage.config.json` or the CLI.

## Can someone sign up on their own?

No. Sign-up is closed, and `/api/auth/sign-up/email` refuses every request. A new person gets an account in one of three ways: they open an invitation link and choose a password there, the first admin is created from `adminEmail`, or an operator runs `flagstage admin add`. The account is always for the address the invitation or command names. See [Invite account admins](account-admins.md).

## Do we have to bring a model key?

No. OpenCode calls Amazon Bedrock with the task role. `flagstage doctor` checks that call. There is no model API key and no mock editor.

## What is the difference between hosted Flagstage and this repository?

Hosted Flagstage is the operated service at https://flagstage.com. This repository is the software you run yourself. It does not include billing.

## Can we run Compose in production?

Compose is an evaluation install. The supported production layout is the CloudFormation stack. See [Deploy on AWS](self-hosting/aws.md).

## Where does data live?

Accounts, sites, and form submissions are in Postgres. Snapshot files are in `FS_STORAGE_DIR` or the S3 bucket. Backups are `pg_dump` plus a copy of that store. See [backup and restore](backup-restore.md).

## Does analytics use cookies?

No. A visitor is an HMAC of the day, the address, and the user agent. The analytics page says that visitors are counted per page per day.

## What are the password rules?

The same rules apply wherever a person chooses a password: the invitation page, the reset page, and Profile. The page ticks each one as the person types, and the server checks them again before it stores anything.

- 12 to 128 characters, counted as characters rather than bytes. Spaces and any Unicode character are allowed, and pasting works.
- No required character types. A long phrase of unrelated words is accepted and a short string with a digit and a symbol is not, because length and unpredictability protect a password and mandatory character classes mostly produce predictable passwords.
- It must not contain the person's email address, or their name. The whole name, the whole address, and any word of five or more letters from either is checked, ignoring case and punctuation. Shorter words are ordinary parts of ordinary words, so they are allowed.
- It must not be a commonly used password. A list of about 7,000 common passwords and words ships with the product, so no password is ever sent to another service.
- It must rate Good or better on the strength meter. The meter estimates how much guessing a password would take and charges little for repeats, runs such as `abcd` and `1234`, keyboard rows, and common words, even with digits swapped for letters.
- The two fields must match.

The page also offers a button that shows the password while it is typed, and works with password managers: the address is a read-only email field named `email`, and the new password fields are marked `new-password`.

## How do we reset a password?

"Forgot password?" on the sign-in page emails a reset link through SES. The link works once and expires after an hour, and the page answers the same whether or not the address belongs to anyone. The link opens a page where the person chooses a new password, and every other session of theirs is signed out. A signed-in person can also change their password, name, and photo from the menu on their name at the bottom left (Profile, Security, and Sign out), or send themselves a reset link.

Without `sesFrom` set, no email goes out. In development the link is written to the web log instead. `flagstage user reset-password --email you@example.com` sets a password directly and prints it. It never sends it. In production that command runs only with `FLAGSTAGE_BREAK_GLASS=1`.

## Is the container image published?

Not yet. The name `public.ecr.aws/rera/flagstage-core` is reserved in the examples. Build `docker/Dockerfile` and push it to a registry you control. The release steps are written in [docs/ci/release.md](ci/release.md) and are not wired.
