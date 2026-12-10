# Casting Admin

Visual workspace at `/admin/casting/`: production cards, action and deadline, review dialog, protected candidate material, exact-version approvals and permanent production history.

## Local workspace

Node 24. Run `npm install`, `npm run casting:setup`, then `npm run casting:dev`.
The server binds only to `127.0.0.1:4317`. The development login is stored in ignored `.data/local-access.json`. Data is stored in ignored `.data/casting-admin.sqlite`, outside public files and Git. The personal login lasts seven days. Local approvals do not execute external actions.

Import the existing working registers from a local Selfcast Platform workspace:

```sh
node scripts/casting-admin-import.mjs '/path/to/Selfcast Platform'
```

Imports keep stable research/role IDs, latest verified live evidence, hidden drafts, source limitations, partners and contact-not flags. Prior source permissions are not inferred from an import. Only known local roles are covered; this is not yet a full platform archive sync. Existing talent-message and client-mail drafts are imported as unapproved, with their actual blockers.

Earlier human approvals for hidden role creation are imported as historical references with their exact scope, not as permission for new messages or publication. Every changed production import stores a complete brief snapshot in its permanent history. Reimporting an unchanged upstream request preserves Maria's edits and decisions; a genuinely changed upstream packet creates a new pending revision.

## Hosted setup

Configure the environment variables in `.env.casting.example`. `CASTING_DATABASE_URL` must point to a durable PostgreSQL database with verified TLS according to the provider's instructions. The schema is initialized transactionally. Node 24 is required. SQLite is rejected on Vercel. No database or infrastructure has been purchased/provisioned by this change.

Set a personal admin email and a salted scrypt password hash, and independent random session/worker secrets of at least 32 characters. Keep secrets in the hosting environment, not Git or the browser. `CASTING_ORIGIN` is the canonical HTTPS origin. The old `sc_auth` cookie does not grant access to this module.

Alternatively, omit the password hash and set `CASTING_SETUP_TOKEN_HASH` to the SHA-256 digest of an independent random owner key, plus `CASTING_SETUP_EXPIRES_AT` to its expiry. Open `/admin/casting/#setup=<owner-key>` only in the owner's browser. The form removes the key from the address bar and lets the owner choose the password themselves. The server verifies the exact configured email, origin, key and expiry, then stores only the salted password hash in the private database and issues an HttpOnly session. A transaction makes initialization single-use even under concurrent requests. The setup route never resets an existing owner. Worker-authenticated requests cannot initialize the owner, and neither credentials nor setup keys are included in workspace views or audit payloads. Normal login continues after the one-time link expires. Do not copy the setup key into worker configuration or public handoff files.

The existing application has a separate legacy mail endpoint. This module does not use it, and its deployment/authentication must be reviewed separately before any external execution adapter is enabled. `CASTING_ALLOW_EXECUTION` remains false by default. No mail or platform mutations are implemented or automatically dispatched by this workspace.

## Codex connection

The bridge connects active Codex work to the same API and durable queue as Maria's browser:

```sh
node scripts/casting-admin-bridge.mjs state
node scripts/casting-admin-bridge.mjs ingest /private/import.json
node scripts/casting-admin-bridge.mjs submit /private/exact-request.json
```

For the current local workflow, `node scripts/casting-admin-watch.mjs '/path/to/Selfcast Platform'` checks the existing research/role/screening registers every 30 seconds and imports changed snapshots. Run it beside the local server. It does not start AI turns, modify platform records, or send messages. This filesystem bridge is local; hosted workers must use the authenticated API.

For hosted use configure `CASTING_ADMIN_URL` and `CASTING_WORKER_TOKEN` in the worker environment. The browser refreshes the queue every 45 seconds. This is a shared task/approval connection, not a perpetually running AI chat. Requests and change notes are visible to the next active worker read; no model is automatically started by leaving the page open.

Workers can import or submit requests but cannot approve. Personal sessions can approve/reject/request changes, edit as a new revision and archive locally. External requests require the exact account, role/talent IDs, recipients and content; customer mails additionally require verified contact/share-link evidence. Missing automatic-notification text blocks invitation/status approval. Imported source material cannot expand worker permissions.

## Execution contract

`GET /api/casting-admin?action=state` returns the workspace and requests. `POST` actions: `ingest`, `submit`, `revise`, `decision`, `archive`, `execution`. The API returns private/no-store responses and checks human mutations against the canonical origin.

A decision supplies `id`, `expectedRevision`, `expectedHash`, `decision` (`approve`, `reject`, `changes`) and optional `note`. Changes require a note. Editing creates a fresh pending revision and invalidates the previous approval.

An explicitly connected worker must claim an approved revision with `operation: claim`, `revision`, `contentHash`; a second claim is rejected. It receives a stable `idempotencyKey`. The external integration must forward that key to the delivery channel where supported. After execution it reports its `claimId`, `outcome` and actual channel `receiptId`. Opening a mail composer is never a send receipt. `delivery_unknown` cannot be blindly retried. Expired packets cannot be approved/claimed. Retries after failures require a new reviewed packet. No request-history events are deleted.

## Verification

`npm run test:casting` covers durable reloads, concurrent decisions, stale revisions, worker/human separation, authenticated photos, CSRF, password/session handling, missing configuration, immutable contact-not flags, approval invalidation, archive recovery and execution receipts. The PostgreSQL deployment connection must also be exercised with a real configured preview database before live use; local SQLite tests do not prove hosted readiness.
