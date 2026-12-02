# Contents

- [Introduction](README.md)
- [Plan and prerequisites](PLAN.md)
- [Completion route](COMPLETION.md)

Chapter labels describe the stated teaching profiles. They do not assert full
implementation of every cited NIP or a production deployment; the completion
route records those remaining exits.

The cryptography Nostr uses is Bitcoin's. Chapters 1–13, 15 and 18 (bytes,
big integers, constant-time rules, SHA-256, HMAC, HKDF, ChaCha20, secp256k1,
BIP-340 Schnorr signatures and Bech32) moved to
[Bitcoin From Scratch](../../books/bitcoin/README.md); read its Parts I–V
first. Their numbers here are kept and marked moved.

**0. Cryptography prerequisites (in Bitcoin From Scratch)**

- [Bitcoin 1. Bytes, hex and base64](../../books/bitcoin/ch001-bytes-hex-and-base64.md)
- [Bitcoin 2. Big integers in fixed limbs](../../books/bitcoin/ch002-big-integers-in-fixed-limbs.md)
- [Bitcoin 3. Constant-time rules and secrets](../../books/bitcoin/ch003-constant-time-rules.md)
- [Bitcoin 4. SHA-256](../../books/bitcoin/ch004-sha-256.md)
- [Bitcoin 8. HMAC-SHA256](../../books/bitcoin/ch008-hmac-sha256.md)
- [Bitcoin 9. HKDF](../../books/bitcoin/ch009-hkdf.md)
- [Bitcoin 11. ChaCha20](../../books/bitcoin/ch011-chacha20.md)
- [Bitcoin 13–16. secp256k1 field, scalars, group law and multiplication](../../books/bitcoin/ch013-field-arithmetic-mod-p.md)
- [Bitcoin 18. Keys and randomness](../../books/bitcoin/ch018-keys-and-randomness.md)
- [Bitcoin 23–24. Verify and sign with BIP-340 Schnorr](../../books/bitcoin/ch023-verify-a-schnorr-signature.md)
- [Bitcoin 27. Bech32](../../books/bitcoin/ch027-bech32.md)

**I. Shared secrets, encodings and encryption**

- [14. Shared secrets with ECDH](ch014-shared-secrets-with-ecdh.md) — implemented
- [16. NIP-19 entities and nostr: URIs](ch016-nip-19-entities-and-nostr-uris.md) — implemented
- [17. JSON you can sign](ch017-json-you-can-sign.md) — implemented
- [19. NIP-04 and why it is retired](ch019-nip-04-and-why-it-is-retired.md) — implemented
- [20. NIP-44 encrypted payloads](ch020-nip-44-encrypted-payloads.md) — implemented

**II. The event model**

- [21. Events, IDs and signatures](ch021-events-ids-and-signatures.md) — implemented
- [22. Kinds and tags](ch022-kinds-and-tags.md) — implemented
- [23. Filters](ch023-filters.md) — implemented
- [24. Relay messages](ch024-relay-messages.md) — implemented
- [25. Gift wrap](ch025-gift-wrap.md) — implemented

**III. Transport**

- [26. WebSocket frames](ch026-websocket-frames.md) — implemented
- [27. A WebSocket server](ch027-a-websocket-server.md) — implemented
- [28. Sockets, TLS and relay URLs](ch028-sockets-tls-and-relay-urls.md) — implemented

**IV. A client**

- [29. A relay connection](ch029-a-relay-connection.md) — implemented
- [30. Subscriptions and EOSE](ch030-subscriptions-and-eose.md) — implemented
- [31. Publish and wait for OK](ch031-publish-and-wait-for-ok.md) — implemented
- [32. Many relays and the outbox model](ch032-many-relays-and-the-outbox-model.md) — implemented
- [33. A client that survives restarts](ch033-a-client-that-survives-restarts.md) — implemented

**V. A relay**

- [34. Admit an event](ch034-admit-an-event.md) — implemented
- [35. Store events](ch035-store-events.md) — implemented
- [36. Match filters with indexes](ch036-match-filters-with-indexes.md) — implemented
- [37. NIP-11 relay information](ch037-nip-11-relay-information.md) — implemented
- [38. NIP-42 authentication](ch038-nip-42-authentication.md) — implemented
- [39. Delete, expire and vanish](ch039-delete-expire-and-vanish.md) — implemented
- [40. Count events](ch040-count-events.md) — implemented
- [41. Search](ch041-search.md) — implemented
- [42. Protected events](ch042-protected-events.md) — implemented
- [43. Negentropy sync](ch043-negentropy-sync.md) — implemented
- [44. Limits, policy and floods](ch044-limits-policy-and-floods.md) — implemented

**VI. Every NIP**

- [45. Profiles, follows and names](ch045-profiles-follows-and-names.md) — implemented
- [46. Keys from a seed phrase](ch046-keys-from-a-seed-phrase.md) — implemented
- [47. Encrypted key backup](ch047-encrypted-key-backup.md) — implemented
- [48. Signers outside the app](ch048-signers-outside-the-app.md) — implemented
- [49. HTTP auth](ch049-http-auth.md) — implemented
- [50. Notes, threads and subjects](ch050-notes-threads-and-subjects.md) — implemented
- [51. References inside content](ch051-references-inside-content.md) — implemented
- [52. Reposts, reactions and comments](ch052-reposts-reactions-and-comments.md) — implemented
- [53. Long-form, drafts and wiki](ch053-long-form-drafts-and-wiki.md) — implemented
- [54. Lists, sets and bookmarks](ch054-lists-sets-and-bookmarks.md) — implemented
- [55. Labels, reports and trusted assertions](ch055-labels-reports-and-trusted-assertions.md) — implemented
- [56. Proof of work](ch056-proof-of-work.md) — implemented
- [57. Media and files](ch057-media-and-files.md) — implemented
- [58. Calendars, polls and highlights](ch058-calendars-polls-and-highlights.md) — implemented
- [59. Groups and communities](ch059-groups-and-communities.md) — implemented
- [60. Private messages](ch060-private-messages.md) — implemented
- [61. Live activities](ch061-live-activities.md) — implemented
- [62. Badges and statuses](ch062-badges-and-statuses.md) — implemented
- [63. Git on Nostr](ch063-git-on-nostr.md) — implemented
- [64. App data and handlers](ch064-app-data-and-handlers.md) — implemented
- [65. Data vending machines](ch065-data-vending-machines.md) — implemented
- [66. Markets and orders](ch066-markets-and-orders.md) — implemented
- [67. Relay discovery, access and management](ch067-relay-discovery-access-and-management.md) — implemented
- [68. Bridges, external IDs and timestamps](ch068-bridges-external-ids-and-timestamps.md) — implemented
- [69. Small content kinds](ch069-small-content-kinds.md) — implemented
- [70. Retired and experimental NIPs](ch070-retired-and-experimental-nips.md) — implemented
- [71. Lightning zaps and goals](ch071-lightning-zaps-and-goals.md) — implemented
- [72. Wallet Connect](ch072-wallet-connect.md) — implemented
- [73. Payment targets](ch073-payment-targets.md) — implemented
- [74. Cashu and Fedimint are excluded](ch074-cashu-and-fedimint-are-excluded.md) — implemented
- [75. Hosts and reachability](ch075-hosts-and-reachability.md) — implemented
- [76. Work, coordination and control](ch076-work-coordination-and-control.md) — implemented
- [77. Capabilities, policy and extensions](ch077-capabilities-policy-and-extensions.md) — implemented
- [78. Runs, sessions, terminals and trajectories](ch078-runs-sessions-terminals-and-trajectories.md) — implemented
- [79. Agents, skills and automation](ch079-agents-skills-and-automation.md) — implemented
- [80. Jobs, labor and markets](ch080-jobs-labor-and-markets.md) — implemented
- [81. Decisions, evaluations, optimization and programs](ch081-decisions-evaluations-optimization-and-programs.md) — implemented
- [82. Pylons, environments and deploys](ch082-pylons-environments-and-deploys.md) — implemented
- [83. Attested work and sealed data](ch083-attested-work-and-sealed-data.md) — implemented
- [84. Knowledge and workspaces](ch084-knowledge-and-workspaces.md) — implemented
- [85. Live media, worlds and experience](ch085-live-media-worlds-and-experience.md) — implemented
- [86. Lightning payments for requests](ch086-lightning-payments-for-requests.md) — implemented
- [87. Owner attestation and agent authentication](ch087-owner-attestation-and-agent-authentication.md) — implemented
- [88. Federated identity](ch088-federated-identity.md) — implemented
- [89. Channels](ch089-channels.md) — implemented
- [90. Artifacts, archives and reminders](ch090-artifacts-archives-and-reminders.md) — implemented
- [91. Git signing, projects, leases and read state](ch091-git-signing-projects-leases-and-read-state.md) — implemented
- [92. Private agent state](ch092-private-agent-state.md) — implemented

**VII. Interop and verification**

- [93. Test vectors and their provenance](ch093-test-vectors-and-their-provenance.md) — implemented
- [94. Differential tests](ch094-differential-tests.md) — implemented
- [95. Fuzzing](ch095-fuzzing.md) — implemented
- [96. Formal properties](ch096-formal-properties.md) — implemented
- [97. A conformance report](ch097-a-conformance-report.md) — implemented

**VIII. Nostr in OpenAgents**

- [98. Projects on Nostr](ch098-projects-on-nostr.md) — implemented
- [99. The website and sign-in](ch099-the-website-and-sign-in.md) — implemented
- [100. Pylons and the mesh](ch100-pylons-and-the-mesh.md) — implemented
- [101. The Metaverse and the wallet](ch101-the-verse-and-the-wallet.md) — implemented
- [102. Agents on Nostr](ch102-agents-on-nostr.md) — implemented
- [103. Replace relay.openagents.com](ch103-replace-relay-openagents-com.md) — implemented
- [104. Agent treasuries and a network of keys](ch104-agent-treasuries-and-a-network-of-keys.md) — partly implemented
