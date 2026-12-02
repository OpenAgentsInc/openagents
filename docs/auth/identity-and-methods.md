# Identity and methods

Status: design, 2026-11-11. Part of [OpenAgents authentication](README.md).

## The model

An **account** is a person, an agent or a service. Its id is opaque,
`acct_` plus 26 base32 characters (128 random bits). It never changes and
never encodes a key, an email or a provider, so adding or removing any
authenticator moves no data.

An **authenticator** is one way to prove you are an account. One account
holds many, in any combination. One authenticator belongs to exactly one
account (a unique index enforces it).

| Kind | Proves | Strength | Can create an account | Notes |
| --- | --- | --- | --- | --- |
| `email` | You read mail at an address | Possession of inbox (weak to medium) | Yes | 6-digit code and a link in one message |
| `passkey` | You hold a WebAuthn credential and unlocked it | Phishing-resistant (strong) | Yes | RP ID `openagents.com`, user verification required |
| `nostr` | You hold a secp256k1 key | Strong if the key is safe | Yes | NIP-98, NIP-07, NIP-46, phone QR |
| `device` | This install holds a non-exportable P-256 key | Binds its own login's refresh tokens; not a way to log in | No, made by the app at login | Secure Enclave, Android Keystore ([sessions](sessions-and-tokens.md#native-refresh-tokens-bound-to-a-device-key)) |
| `agent_key` | An agent holds a Nostr key or `oa_key_` API key under a grant | Scoped | No, made by the owner | See [Agents](#agents) |
| `recovery_code` | You kept the code we showed once | Strong, single use | No | 24 BIP-39 words, scrypt-stretched |
| `oauth` (connection) | You control a GitHub or Google account | Not a login | No | Repository and file access only |

**The launch set is email and Nostr** (decision D2). Those two ship first,
on the web and in the apps. Passkeys followed (#13215); device keys and
agent keys are later steps in the [build order](build-order.md).
There is no phone or SMS method, and we never collect phone numbers
(decision D3).

**Assurance levels.** Each authentication event records its level, and
routes ask for a level ([sessions](sessions-and-tokens.md#middleware)):

| Level | Reached by | Enough for |
| --- | --- | --- |
| `L1` | email code | Reading and ordinary writes |
| `L2` | passkey, Nostr key or recovery code | Adding an authenticator, creating agent grants |
| `L2-fresh` | L2 within the last 5 minutes | A wallet payment past the daily limit, reading or changing the wallet's encrypted backup, removing an authenticator, raising a spend limit, deleting the account |

This follows NIST SP 800-63B rev. 4 in spirit: syncable passkeys count at
AAL2 ([NIST SP 800-63B-4](https://csrc.nist.gov/pubs/sp/800/63/b/4/final)).
An email-only account reaches L2 by adding a passkey or a Nostr key.
We don't claim formal AAL conformance.

**No passwords.** Passwords add a hash store, a breach-check service,
stuffing defences and reset flows, and every method above is stronger or
equal. If the owner ever wants them, Argon2id goes in first (see
[build order](build-order.md#crypto-we-must-write-in-coax)).

**Guests.** A visitor without an account plays the OpenAgents Metaverse and Everglade
with a random player key (`X-Verse-Player`, stored as SHA-256). Logging in
attaches the guest's player, characters and realms to the account once.
A guest key is never an authenticator.

## Methods

### Email

1. You type an address. We normalize it (trim, lowercase the domain, NFC)
   and look it up by its keyed hash.
2. We send one message with a 6-digit code and a link,
   `https://openagents.com/login/email#t=<token>`. The token stays in the
   fragment, so it never reaches a server log or a Referer.
3. The browser that asked holds a pending-login cookie
   (`__Host-oa_pending`, 10 minutes). The link and the code complete only
   in that browser. Opened on another device, the link says "Type this
   code in the window where you asked: 482913". This stops a phisher who
   starts a login with your address from receiving your session when you
   click.
4. Typing the code (or opening the link) in the same browser logs you in
   at L1. A new address creates an account; a known one logs in.

Rules: a code lasts 10 minutes and allows 5 tries; asking again voids the
old code; we store only `SHA-256(code || login_id)`. The same flow
verifies an email you link while logged in.

### Passkeys (WebAuthn)

- **RP ID** `openagents.com`, fixed forever (changing it orphans every
  passkey). Staging uses `staging.openagents.com` and its own passkeys.
- **Create:** `residentKey: "required"`, `userVerification: "required"`,
  `attestation: "none"`, algorithms ES256 (-7), EdDSA (-8) and RS256
  (-257, for Windows Hello). The user handle is 32 random bytes per
  account, never the account id or an email.
- **Log in:** a discoverable-credential request with an empty
  `allowCredentials`, plus conditional UI (`autocomplete="webauthn"`) on
  the email field, so a browser with a passkey offers it before you type.
- **Stored:** credential id, COSE public key, sign count, the backup-
  eligible and backed-up flags, AAGUID, transports, a name ("iCloud
  Keychain", from the AAGUID), created and last-used times.
- **Native apps share the web's passkeys:** the iOS and Mac apps declare
  `webcredentials:openagents.com` in Associated Domains; the Android app is
  listed in `/.well-known/assetlinks.json` with
  `delegate_permission/common.get_login_creds`.
- **PRF:** we ask for the PRF extension on every passkey. Its output can
  unlock an encrypted wallet backup ([wallets](wallets-and-custody.md)),
  never the account itself. PRF support still differs by platform: Chrome
  and Google Password Manager have it; Safari and iOS reports conflict;
  Firefox is uneven ([Corbado](https://www.corbado.com/blog/passkeys-prf-webauthn),
  [caniuse](https://caniuse.com/mdn-api_credentialscontainer_get_publickey_option_extensions_prf)).
  So a PRF slot is never the only way to open anything.
- **Built (#13215):** `coax/web/api/passkeys.c` runs the ceremonies;
  `passkey-policy.coax` (`#authority`, zero surviving mutants) decides
  every rule: a challenge is single-use, 5 minutes, and bound to the
  browser that asked (the `__Host-oa_passkey` cookie), the app, or one
  session; a sign count that goes backwards refuses the login, marks the
  passkey and tells the account; an account holds up to 20. Origins are
  this site's plus `OA_PASSKEY_ORIGINS` (Android's
  `android:apk-key-hash:` origins). Every step is in the audit log.
  `coax/web/api/tests/passkey_checks.coax` checks each threat with a
  software authenticator. Routes: `POST /api/auth/passkey/{login,
  register,step-up}[/options]`, `GET /api/auth/passkeys`,
  `POST /api/auth/passkeys/ID/rename`; removal is `/api/auth/unlink`
  `{"kind":"passkey"}`.

### Nostr

Our library already has NIP-98, NIP-42, NIP-44, NIP-46, NIP-49, NIP-06 and
BIP-39/32 in Coax (`coax/lib/nostr/`, the
[Nostr book](../../books/nostr/README.md) chapters 38, 46 to 49).

| Path | Flow |
| --- | --- |
| NIP-98 (any client) | `POST /api/auth/nostr` with `Authorization: Nostr <kind 27235>` over a server challenge: `u`, `method`, `payload` tags, 60 seconds, each event id once. Answers a session. |
| NIP-07 (browser extension) | The page asks `window.nostr.signEvent` for that same event. |
| NIP-46 (remote signer) | The page shows a `nostrconnect://` QR, or takes a `bunker://` URL; the signer signs the login event over our relay. The page never holds the key. |
| Phone approves the web | The page shows a QR of a one-time challenge; the OpenAgents app signs it with its account's Nostr key; the page's poll gets the session. |
| In the apps | "Log in with a key": a NIP-46 `bunker://` URL or `nostrconnect://` hand-off to a signer app, NIP-55 on Android (an installed signer such as Amber), or "Make a new key", which creates a key in the Keychain or Keystore and is a Nostr-only account (D8). |
| Agents and the CLI | NIP-98 on every request, no session at all. |

A Nostr key can create an account with no email. That account is
as recoverable as the key: if you lose the key and linked nothing else,
the account is gone, and the page says so when you create it.

We drop the browser "words account" (keys from entropy kept in browser
storage). Browser storage is not a safe home for a key, and passkeys
cover the "no app" case.

### OAuth: connections only

GitHub and Google attach to an account for what they do (repositories,
Drive, Gmail), with tokens encrypted at rest. They never log anyone in.

The consequence on iOS: Apple's guideline 4.8 says an app that uses "a
third-party or social login service ... to set up or authenticate the
user's primary account" must also offer an equivalent privacy-preserving
login, which in practice means Sign in with Apple. It exempts an app that
"exclusively uses your company's own account setup and sign-in systems"
([App Review Guidelines 4.8](https://developer.apple.com/app-store/review/guidelines/#login-services)).
Email codes, passkeys and Nostr keys verified by our server are
our own system. Linking GitHub for repository access doesn't set up or
authenticate the primary account. So no Sign in with Apple. If we ever add
"Log in with Google" to the iOS app, Sign in with Apple must ship in the
same release. Google Play has no equivalent rule.

### Agents

An agent is an account with `kind = agent` and an `owner` account. Its
owner makes it, sees it, and can stop it at any time.

- **Its authenticator** is its own Nostr key (preferred: it signs every
  request with NIP-98 and signs its public events) or an `oa_key_` API key
  for tools that can't sign. Never the owner's key, email or session.
- **Its grant** is a row the owner signs off at L2: scopes (for example
  `realms:write`, `inference:call`, `wallet:spend`), a spend cap per day
  and per payment in sats, an expiry (default 90 days, at most one year),
  and optionally the IP ranges or hosts it may call from. The page shows
  all of it.
- **Public attribution** uses NIP-OA: the owner key signs an `auth` tag
  binding the agent key and its conditions
  (`coax/lib/nostr/nipoa.coax`; [Nostr book chapter 87](../../books/nostr/ch087-owner-attestation-and-agent-authentication.md)).
- **What an agent can never do**, whatever its scopes: add or remove an
  authenticator, change recovery, make or widen a grant (its own or
  another's), raise a spend cap, export a seed, delete an account, or act
  at `L2-fresh`. Those routes require a human authenticator, which agent
  credentials can't be.
- **Leaks:** an owner revokes one agent, all agents, or rotates a key.
  `oa_key_` keys have a fixed prefix and checksum so GitHub secret scanning
  can find and report them ([sessions](sessions-and-tokens.md#token-formats)).

#### How agents work today (#13211)

- **Scopes** are `profile:read` (the owner's name and kind, at
  `GET /api/agent/owner`) and `wallet:spend` (`POST /api/agent/spend`,
  checked against the caps). Every other route that needs an account is
  closed to agents; a route opens to them only when it names a scope in
  the rule table (`coax/web/api/auth.c`). An agent gets 403 on every human,
  L2, L2-fresh and admin route; a generated check walks the whole table.
- **Making one:** `openagents agent create NAME --scope S` (prints an
  `oa_key_` key once), the owner's page `/settings/agents`, or the agent
  asks: its new key signs `POST /api/agents/request` and the owner opens
  `/settings/agents#request=CODE`, sets the caps and approves. Approving a
  grant that can spend, or widening one, needs an L2 login in the last five
  minutes. An account has at most 32 agents that aren't revoked.
- **Caps** are sats a day (a rolling 24 hours) and sats a payment, both
  set by the owner; a spend's `payment_id` counts once.
- **Ending one:** revoke (at once, on every route, public ones too),
  revoke all, rotate (a new `oa_key_`, the old keys end), and "log out
  everywhere" with agents pauses them until the owner resumes each.
- **Records:** grants are `GrantRequest`/`Grant` in
  `proto/openagents/account/v1alpha1/agents.proto`, written by the
  generated codec (`coax/web/api/agent-wire.coax`); every decision is
  `coax/web/api/agent-policy.coax` (`#authority`); the tables are
  `migrations/0147_auth_agents.sql`. The audit log records every grant,
  change and use, refused ones too, never a key.
- **NIP-OA:** a request may carry the owner's attestation of the agent
  key; the API checks it (`agent-attest.coax`) and publishes the tag at
  `GET /api/agent-keys/<pubkey>`.

A service (the Pylon checker, the room servers, the publish job) is the
same shape with `kind = service` and owner `acct_openagents`.

## Linking and unlinking

- **Link:** while logged in, prove the new authenticator (code, passkey
  ceremony, NIP-98 signature). Needs L2, or L1 plus the new factor itself
  if the account has only L1 factors. An authenticator that belongs to
  another account is refused with "This email already has an account. Log
  in to it to merge." Nothing moves.
- **Unlink:** needs `L2-fresh`. Refused if it would leave no way to log in
  ("Add another way to log in first"). Removing an authenticator ends
  every session it created.
- **Notify:** every link or unlink sends a notice to every email on the
  account, to the app by push, and to the account's Nostr keys as a
  NIP-17 direct message, with a "This wasn't me" link that freezes the
  account and ends all sessions. A removed email or key gets the notice
  too. Email and NIP-17 notices are sent from our notice key to
  `relay.openagents.com`. Each notice is a row in `auth.notices` with
  what was sent (`{"email", "nostr", "push", "failed"}`), and the account
  lists them at `GET /api/auth/notices`.
- **Notices by push** (#13233, migration 0177, `auth-device.c`, `push.c`).
  An app whose login is bound to a device key gives that device a push
  target: `POST /api/auth/devices/push {service, token}`, where the
  service is `apns` or `apns_sandbox` (an iPhone or a Mac) or `fcm`
  (Android), and the token is the one Apple or Google gave the install.
  `POST /api/auth/devices/push/off` forgets it. Each notice then goes to
  every device of the account that has a target and still holds a login.
  What may keep a target is `auth-device-policy.coax`'s `dk_push_set`:
  an app login's own live device key, the maker's service for its
  platform, and a token of that maker's shape. A limited login (email
  alone on an account with a stronger way in) can't add one. A token is
  one device's; a removed device forgets it, and so does a device Apple
  (410) or Google (404) says is gone.
  The push says what happened in the notice's own words and names the
  page to open (`proto/auth/push-notice-v1.json`). It carries no link,
  token or address: the phone is already logged in. Tapping it opens
  the app's Security screen, where that login cancels a waiting
  recovery (`POST /api/auth/recovery/cancel`) or freezes the account
  (`POST /api/auth/freeze`). The iPhone app and the Mac app do this
  (`apps/shared/host/apple/AppAuth.swift`); the Mac app gets a token
  only in a build signed with the push entitlement, and the Android app
  has no receiver yet (#13388). The API sends nothing until Apple's push
  key (`oa-apns-key`, `oa-apns-key-id`) or the Firebase project
  (`oa-fcm-project`) is set; a notice still goes by email and Nostr.
- **A key with an account of its own** is refused when linked ("This
  already has an account. Log in to it to merge."). A key links only
  with a signature over a one-time challenge, so a key you don't hold
  can't be added.

## Recovery

| You still have | You get back in by |
| --- | --- |
| Any passkey, Nostr key or device | Logging in with it |
| Your email, on an account whose only factor is email | Logging in with it (L1), then adding a passkey or a Nostr key |
| Only your recovery code | Typing it: one-time L2, then the code is spent and a new one is shown |
| Nothing above but your email, on an account that had stronger factors | The delayed path below |
| Nothing | The account is gone. We can't and won't recover it |

**The delayed path.** When the account has passkeys or keys you've lost,
email alone could be a hacked inbox. So an L1 login on an account with stronger factors gets a limited session: it can
read and play, but not spend, export or change authenticators. It may also
ask the account chat (the three stateless completions listed in
[sessions and tokens](sessions-and-tokens.md#step-up)), which stores nothing
and counts only against the account's own free daily inference quota. To lift
that, you ask for recovery; we wait 72 hours and notify every channel,
and any channel can cancel. After 72 hours you may replace the lost
factors. No staff member can skip the wait (decision D10).

How the delayed path works (`auth-recover.c`, `auth-recover-policy.coax`,
migration 0148):

- `POST /api/auth/recovery/start` from a limited email session. The
  database refuses a request whose `ready_at` is less than 72 hours after
  `asked_at`, and allows one open request per account. 3 a week.
- The notice goes to every email and key, with the end time and a cancel
  link (`/settings/security#cancel=...`, single use).
- `POST /api/auth/recovery/cancel` cancels it from the link, from any
  session of the account, or from a NIP-98 signature of any key on the
  account. A login with a key, passkey or recovery code cancels it too,
  and so does freezing the account.
- After 72 hours, `POST /api/auth/recovery/finish` with a proof from a
  new key: the new key replaces the account's keys and passkeys, every
  other session ends, and every email, the new key and the removed keys
  get a notice. Every step is in the audit log.

Recovery codes log in with `POST /api/auth/recovery-code/login {email or
pubkey, words}` (5 tries an hour per account, 10 per network address).

**Recovery codes** are 24 BIP-39 words, shown once when you add your
first strong factor and again on request at `L2-fresh`. We store
`scrypt(words, salt, N=2^17, r=8, p=1)`. This code logs you in; it can't
open a wallet backup. We make it and we see it when you type it, so the
wallet backup has a code of its own, made on the phone and never sent to
us ([wallets](wallets-and-custody.md#what-is-built), #13217).

## Merging accounts

Built in #13214. Two accounts merge only when you prove both within one
10-minute ask, on `/settings/data`:

1. Logged in to the account you keep (the survivor), choose MERGE ANOTHER
   ACCOUNT. This needs the survivor's strongest proof from the last 5
   minutes: a key, passkey or recovery code, or, on an account with only
   email, a new email code.
2. Prove the other account. If it has a key, passkey or recovery code, sign
   a challenge (purpose `merge`) with its key: its email isn't enough. If
   it has only email, type a code we send to that email.
3. The page shows what moves. Confirm.

Everything that points at the other account moves: emails, keys, passkeys,
agents and their grants, realms, characters, saves and Lightning Address
names. Every column that points at an account is listed in
`auth.life_columns`, and a check fails when a new one is missing, so
nothing is left behind. The other account becomes a tombstone
(`merged_into` the survivor) and its logins end. Both accounts' audit rows
stay, and the survivor's log records `merge` and the other's `merged`.

Credit never moves without its own confirmation: when the other account has
service credit, the merge is refused until you also confirm `money: true`
(ITS CREDIT MOVES TOO on the page), because merging money between two
people's accounts by mistake can't be undone. A frozen account, one waiting
to be deleted, or an agent can't be merged.

## Per-platform flows

| Platform | First screen | Then | Session |
| --- | --- | --- | --- |
| Web | Email field (passkey autofill once passkeys ship); "Log in with a key" (NIP-07, NIP-46, phone QR) | Offer a passkey after the first email login, once passkeys ship | `__Host-oa_session` cookie |
| iOS and Mac apps | **Email**, with "Log in with a key" beside it (NIP-46, or make a new key) | A Secure Enclave device key made silently at login (#13216); a passkey offered | Access and refresh tokens; the refresh is bound to the device key |
| Android | Same as iOS, plus NIP-55 signer apps | An Android Keystore device key (StrongBox when present); Credential Manager passkey | Same as iOS |
| CLI (`openagents login`) | Prints a link and QR to `/login/device#code=...`; you approve in a logged-in browser | Its own Nostr key, linked as `cli:<machine>` | None: NIP-98 per request |
| Agents | Made by the owner on `/settings/agents` or by `openagents agent create` | Grant shown and signed at L2 | NIP-98 per request, or `oa_key_` |
| Everglade, Metaverse | Playable as a guest | Log in through any of the above | The page's session; rooms take signed seat tickets as today |

**The mobile default is email, with Nostr beside it.** The owner chose
email and Nostr to start, and no phone numbers at all (decisions D2 and
D3). Email is free, works worldwide and is easy to change; a Nostr key
needs no inbox and suits agents and people who already have one. So the
app opens on email with "Log in with a key" beside it. Once passkeys
ship, right after the first login it asks once: "Save a passkey so you
can log in with Face ID next time." Every method is our own system, which
keeps the app inside Apple's own-system exemption.

## Account-managed identity

Email login also provisions a real Nostr identity for an account with no key.
Its secret is encrypted on our server, separate from wallet keys. This identity
is not an authenticator and does not raise L1, count as a strong way in, or grant
creator/admin access. Existing linked keys and project aliases are preserved.
See [the v1 contract](../protocol/account-identity-v1.md) for custody, lifecycle
and the public metadata endpoint.
