# Local invitation state

Mail is disabled by default. To rehearse invitations without sending email, start the local devnet and opt in to disposable wallets from the product root:

```sh
just -f devnet/Justfile dev
# In a second terminal:
just -f frontend/Justfile dev-with-local-test-wallets
```

Open `http://127.0.0.1:3000`, generate a fixture, connect a disposable wallet, and save a pact. Preview and confirm an invitation, then open its local test link in a second tab and accept with the intended disposable wallet. The mock does not send email. A wallet proof, membership, review, and transaction signature are separate.

## Optional Graph delivery

The normal backend uses Graph only with `DAOPACT_MAIL_MODE=graph` and server-only `DAOPACT_MAIL_TENANT_ID`, `DAOPACT_MAIL_CLIENT_ID`, `DAOPACT_MAIL_CERT_FILE` and `DAOPACT_MAIL_KEY_FILE` set. Use absolute PEM file references in a restricted server credential store and set `DAOPACT_INVITATION_BASE_URL` to the intended HTTPS application URL. Do not place the private key or credential references in browser code or versioned configuration. Configure Exchange Online Application RBAC for the dedicated sender only; do not grant organization-wide Mail.Send or enable shared-mailbox sign-in. HTTP 202 means the provider accepted the submission, not that an inbox received it. There is no automatic resend after an ambiguous result.

## Back up or consolidate state

Use one app instance with durable storage. `DAOPACT_IDENTITY_DB` names the shared SQLite file. Preserve adjacent WAL/SHM files while the server is running; do not copy a live database with a plain file copy. Stop the app and make a SQLite backup of each original database, retain both originals, and verify the backup on a new path before switching configuration. Do not enable invitations against a separate legacy database; the backend rejects that layout instead of replacing the file.

If a legacy invitation database exists, work on backups only:

1. Copy the identity backup to a new candidate file. Initialize both repository schemas on the candidate using the installed product code. Inspect the invitation backup with SQLite and copy only matching schema records.
2. Within a single SQLite transaction, copy invitation rows by explicit column name, preserving IDs, token hashes, status and timestamps. Abort on any duplicate ID or token hash, missing pact, or accepted row lacking the corresponding wallet membership in the identity backup. Never infer membership from an email address or recreate an invitation token. Treat older records with no delivery evidence as unobserved; do not resend automatically.
3. Check `PRAGMA integrity_check`, `PRAGMA foreign_key_check`, per-status row counts and representative accepted memberships on the candidate. Reopen the candidate with credentials disabled and verify a known pact after signing a fresh test session. If any check fails, keep using the originals and review the conflicting records offline.
4. Only after the candidate is verified, point both `DAOPACT_IDENTITY_DB` and `DAOPACT_INVITATIONS_DB` at it. Keep the original backups for rollback. Transaction-progress files are separate; back them up together with the database while the server is stopped.

No migration is run on startup. A real environment must separately verify its volume, backups and SQLite locking assumptions.
