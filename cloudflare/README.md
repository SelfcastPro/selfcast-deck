# Casting Admin storage

This Worker is exclusively for the SelfcastPro Casting Admin. The only binding is
CASTING_DB, database selfcast-casting-admin / 8e6247ba-96eb-4ca7-b5d8-4ac5fa50675f,
in account 5a6c6942121881ef001a0cd044b19a78. No custom domain, DNS, other application,
shared database, account limit or subscription changes are part of this rollout.

Vercel retains the existing frontend, Node password verification, admin-only
approval and limited Codex worker access. CASTING_STORE_SECRET on this Worker
matches the Vercel backend store key. For this rollout the server derives a
domain-separated HMAC key from its existing private session secret with
CASTING_STORE_KEY_MODE=session-hmac-v1. No hosting permission is delegated to a
new client. An explicit CASTING_STORE_TOKEN remains supported. Never give either value to the
frontend or put a Cloudflare account-wide token in Vercel. CASTING_STORE_URL is
https://selfcast-casting-admin-store.odd-bird-f25a.workers.dev.
Missing configuration fails closed. Portrait reads retrieve only one portrait,
not the entire case queue. State changes and audit events commit atomically.

## Approved restart, 12 December 2026

The owner chose to restart rather than wait for a Neon support export. The private
rebuild package is kept outside Git. Its reviewed SHA-256 is
180d570bd8f8093fb65ba687f3c9179f993598b66814b4dfe7f615d5bff809a4.
The deployment file was regenerated from the same saved version 54 into stable
private local storage when the earlier file became offloaded. It contains 90 cases, eight candidate cards and ten protected images from a saved
10 December copy. Eleven earlier tasks and nine earlier notes are historical only.
Later decisions and the personal password are not recovered. The old Neon database
must remain untouched for possible later reconciliation.

POST /v1/rebuild is disabled by default. It requires the server secret and the
exact reviewed raw file hash set as CASTING_REBUILD_SHA256. It can import only into
an entirely empty workspace, in one transaction. It cannot reset or overwrite an
existing workspace. Remove CASTING_REBUILD_SHA256 immediately after verification.
The ordinary state endpoint never silently initialises an empty queue.

The owner must establish her personal login herself, using the existing one-time
setup flow. Keep CASTING_ALLOW_EXECUTION=false. Do not send customer or talent
messages as part of this technical recovery.

## Validation

npm run test:casting
npm run test:casting-storage

The Node storage tests use SQLite with D1's batch API emulated. Hosted verification
is still required before switching production: count cases, media and recovery
history; verify a single image read; reject unauthorised calls; confirm that the
Codex worker cannot approve; confirm that the owner can sign in and review a case.

Keep private packages, local databases, secrets and deployment env files out of Git.

## Publishing through the existing Git connection

The broad Vercel CLI device request was rejected and cancelled. It has not been
authorised. Deploy through the existing GitHub-to-Vercel connection for selfcast-deck.
Public configuration and a one-time setup-token verifier are gated in
server/casting/deployment.mjs by the exact selfcast-deck project ID and production
environment. Other apps sharing this repository, and preview builds, receive no
Casting Admin overrides. vercel.json remains unchanged.
The plaintext setup link and the existing session secret remain outside Git. The
verifier expires after 24 hours and cannot reset an established personal login.
The existing admin email, session key and limited worker token are preserved.
