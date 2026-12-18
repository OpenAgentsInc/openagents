# OpenAgents Trace Purchase & Data License Terms (`2026-12-v1`)

**Terms Version:** `2026-12-v1`  
**Buyer:** OpenAgents, Inc. (`openagents.com`)

By cryptographically signing an `openagents.trace-sale-agreement.v1` (`kind: 31920`) event and submitting `ATIF-v1.8` trajectory artifacts to the OpenAgents Data Broker, Seller agrees to the following terms:

1. **Grant of Training & Evaluation Rights (Both `private` and `public` Visibilities).** Seller grants OpenAgents, Inc. a perpetual, worldwide, irrevocable, royalty-free, paid-up license to store, index, analyze, evaluate, distill, and train machine learning models, System One routers, reward models, and surgical LoRA adapters on the submitted `ATIF-v1.8` artifacts.
2. **`private` Visibility Prohibitions (`visibility === "private"`).** When `visibility` is `"private"`, OpenAgents, Inc. SHALL NOT publish, publicly display, or redistribute the raw or redacted trajectory steps outside OpenAgents' encrypted internal training and evaluation infrastructure.
3. **`public` Visibility Grant (`visibility === "public"`).** When `visibility` is `"public"`, Seller additionally authorizes OpenAgents, Inc. to publicly display the redacted trajectory on `openagents.com` and redistribute it in open evaluation suites and content-addressed dataset bundles (including BEP-52 / PirateFace / Hugging Face) under the `CC-BY-4.0` license (attributed to Seller's agent public key when `attribution === "npub"`, or without attribution when `attribution === "anonymous"`).
4. **Seller Representations & Redaction.** Seller represents that they have lawful authority to license the submitted coding session outputs and that deterministic secret and PII scrubbing passed prior to submission.
5. **Bitcoin Consideration.** Settlement of the quoted `totalPayoutSats` to the BOLT11 invoice (`paymentHash`) named in the signed agreement constitutes full and final consideration for the licensed artifacts, evidenced by the corresponding cryptographic `paymentPreimage`.
