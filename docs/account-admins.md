# Invite account admins

An admin creates an account, then invites the people who run it. Each invite makes that person an account admin.

1. Sign in as an admin.
2. Create the account.
3. Open the account, choose People, and add the person by first name, last name, and email. If that email is new, send them the link. It is shown once. If they already have an account, they can sign in with that email.
4. A new person opens the link and chooses a password on the invitation page. The invited address is shown and cannot be edited. Their name is filled in from the invitation and they can change it. Choosing the password creates the account for the invited address, accepts the invitation, and signs them in. A person who already has an account signs in and accepts instead. See [Password rules](faq.md#what-are-the-password-rules) for what a password must meet.

Accounts are invitation-only. The public sign-up endpoint is closed, so nobody can register an address that was not invited, and an invitation link cannot be used to register a different address than the one it names. A link works once and expires after seven days. Anyone who holds it can set the password for that address, so send it only to the person it names.

From a shell:

```bash
flagstage account create "Parks"
flagstage member add --email parks@example.com --account parks
```

`admin add` prints a password once when it creates the person. If the email already exists, it grants admin and leaves the password alone. `member add` grants account admin on that account. `flagstage member add --role member` grants read access to that account's sites, people, and skills. Only org admins can view Usage.

<!-- copy-review: required before announce -->
