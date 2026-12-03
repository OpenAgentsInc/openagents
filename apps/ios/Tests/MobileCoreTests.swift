// Firm reason: 6 (XCTest unit suite verifying OpenAgents iOS Cloud Mode: #authority Coax Cloud Chat v2, durable submit/stop, Tier 1 Cloud Tools allowlist, Auto placement, thought_signature preservation, Environments/Projects/Usage parsing, Full Auto, and Bi-Directional Voice Duplex).
import CoreGraphics
import ImageIO
import UniformTypeIdentifiers
import XCTest
@testable import OpenAgents

@MainActor
final class MobileCoreTests: XCTestCase {
    func testCloudChatV2ComputeProvenanceAndMetaCodecs() throws {
        // #authority cc_compute_valid: local compute MUST have 0 msat cost.
        XCTAssertTrue(CloudCore.isValidCompute("local", costMsat: 0))
        XCTAssertFalse(CloudCore.isValidCompute("local", costMsat: 1))
        XCTAssertTrue(CloudCore.isValidCompute("cloud", costMsat: 0))
        XCTAssertTrue(CloudCore.isValidCompute("cloud", costMsat: 250))
        XCTAssertTrue(CloudCore.isValidCompute("sandbox", costMsat: 5625))
        XCTAssertFalse(CloudCore.isValidCompute("bogus", costMsat: 0))

        // #authority cc_meta_write encodes closed pin/rename/archive mutations.
        let metaData = try XCTUnwrap(CloudCore.encodeMeta(
            operation: "ios:meta:1",
            title: "Cloud Thread",
            pinned: true,
            archived: false
        ))
        let metaJSON = try XCTUnwrap(JSONSerialization.jsonObject(with: metaData) as? [String: Any])
        XCTAssertEqual(metaJSON["schema"] as? String, ["openagents", "chat", "meta", "v2"].joined(separator: "."))
        XCTAssertEqual(metaJSON["operation_id"] as? String, "ios:meta:1")
        XCTAssertEqual(metaJSON["title"] as? String, "Cloud Thread")
        XCTAssertEqual(metaJSON["pinned"] as? Bool, true)
        XCTAssertEqual(metaJSON["archived"] as? Bool, false)
    }

    func testDurableSubmitAndStopCodecs() throws {
        // Fresh durable turn (no conversation ID => expected_revision must be 0).
        let fresh = try XCTUnwrap(CloudCore.encodeSubmit(
            operation: "ios:sub:1",
            conversation: "",
            revision: 0,
            project: "prj_0123456789abcdef0123456789abcdef",
            projectRevision: 3,
            prompt: "Run coax test on enrolled computer"
        ))
        let freshJSON = try XCTUnwrap(JSONSerialization.jsonObject(with: fresh) as? [String: Any])
        XCTAssertEqual(freshJSON["schema"] as? String, ["openagents", "chat", "submit", "v2alpha1"].joined(separator: "."))
        XCTAssertEqual(freshJSON["conversation_id"] as? String, "")
        XCTAssertEqual(freshJSON["expected_revision"] as? Int, 0)
        XCTAssertEqual(freshJSON["project_id"] as? String, "prj_0123456789abcdef0123456789abcdef")
        XCTAssertEqual(freshJSON["expected_project_revision"] as? Int, 3)

        // Existing conversation requires valid cnv_<32hex> and revision >= 1.
        XCTAssertNil(CloudCore.encodeSubmit(
            operation: "ios:sub:bad",
            conversation: "not_a_conv_id",
            revision: 1,
            prompt: "hi"
        ))
        let followUp = try XCTUnwrap(CloudCore.encodeSubmit(
            operation: "ios:sub:2",
            conversation: "cnv_0123456789abcdef0123456789abcdef",
            revision: 2,
            prompt: "Follow up"
        ))
        let followJSON = try XCTUnwrap(JSONSerialization.jsonObject(with: followUp) as? [String: Any])
        XCTAssertEqual(followJSON["conversation_id"] as? String, "cnv_0123456789abcdef0123456789abcdef")
        XCTAssertEqual(followJSON["expected_revision"] as? Int, 2)

        // Canonical lowercase UUIDs are generated and accepted alongside legacy prefixed IDs.
        let newConv = MobileCloudChat.newConversationID()
        let newTurn = MobileCloudChat.newTurnID()
        let detTurn1 = MobileCloudChat.turnID(conversationID: newConv, ordinal: 1)
        let detTurn2 = MobileCloudChat.turnID(conversationID: newConv, ordinal: 2)
        XCTAssertTrue(MobileCloudChat.isCanonicalUUID(newConv) && MobileCloudChat.isValidConversationID(newConv))
        XCTAssertTrue(MobileCloudChat.isCanonicalUUID(newTurn))
        XCTAssertTrue(MobileCloudChat.isCanonicalUUID(detTurn1) && detTurn1 == MobileCloudChat.turnID(conversationID: newConv, ordinal: 1) && detTurn1 != detTurn2)
        XCTAssertTrue(MobileCloudChat.isValidConversationID("cnv_0123456789abcdef0123456789abcdef"))
        XCTAssertFalse(MobileCloudChat.isValidConversationID("550E8400-e29b-41d4-a716-446655440000"))
        XCTAssertFalse(MobileCloudChat.isValidConversationID("trn_0123456789abcdef0123456789abcdef"))

        let uuidConv = "550e8400-e29b-41d4-a716-446655440000"
        let uuidProj = "660e8400-e29b-41d4-a716-446655440000"
        let uuidTurn = "770e8400-e29b-41d4-a716-446655440000"
        let uuidFollow = try XCTUnwrap(CloudCore.encodeSubmit(
            operation: "ios:sub:uuid",
            conversation: uuidConv,
            revision: 3,
            project: uuidProj,
            projectRevision: 1,
            prompt: "UUID follow up"
        ))
        let uuidFollowJSON = try XCTUnwrap(JSONSerialization.jsonObject(with: uuidFollow) as? [String: Any])
        XCTAssertEqual(uuidFollowJSON["conversation_id"] as? String, uuidConv)
        XCTAssertEqual(uuidFollowJSON["project_id"] as? String, uuidProj)

        let uuidStop = try XCTUnwrap(CloudCore.encodeStop(operation: "ios:stop:uuid", turn: uuidTurn))
        let uuidStopJSON = try XCTUnwrap(JSONSerialization.jsonObject(with: uuidStop) as? [String: Any])
        XCTAssertEqual(uuidStopJSON["turn_id"] as? String, uuidTurn)

        // Durable turn stop request validation (legacy trn_ remains supported).
        let stop = try XCTUnwrap(CloudCore.encodeStop(
            operation: "ios:stop:1",
            turn: "trn_0123456789abcdef0123456789abcdef"
        ))
        let stopJSON = try XCTUnwrap(JSONSerialization.jsonObject(with: stop) as? [String: Any])
        XCTAssertEqual(stopJSON["schema"] as? String, ["openagents", "chat", "stop", "v2alpha1"].joined(separator: "."))
        XCTAssertEqual(stopJSON["turn_id"] as? String, "trn_0123456789abcdef0123456789abcdef")
        XCTAssertNil(CloudCore.encodeStop(operation: "ios:stop:2", turn: "invalid_turn"))
    }

    func testTier1CloudToolsAllowlistSchemaAndPlacementClassifier() throws {
        // Tier 1 read-only allowlist enforced by Coax tool-wire.coax.
        for allowed in ["web_search", "web_fetch", "github_tree", "github_read_file", "github_search_code", "github_list_issues", "github_get_pr"] {
            XCTAssertTrue(CloudCore.isCloudToolAllowed(allowed), "Expected Tier 1 tool \(allowed) to be allowed")
        }
        for refused in ["bash", "shell", "write_file", "rm", ""] {
            XCTAssertFalse(CloudCore.isCloudToolAllowed(refused), "Expected non-Tier-1 tool \(refused) to be refused")
        }

        let tools = CloudCore.webToolsObjects()
        XCTAssertEqual(tools.count, 7)

        // Auto placement prompt classification via Coax placement-policy.coax.
        XCTAssertEqual(CloudCore.classifyPrompt("Explain how Bitcoin Taproot Assets work"), CloudCore.workReadOnly)
        XCTAssertEqual(CloudCore.classifyPrompt("Run coax test and fix the build error"), CloudCore.workCodeExec)
    }

    func testStreamingInferenceChunkAccumulatesToolCallsAndPreservesThoughtSignature() throws {
        var text = ""
        var thought = ""
        var callsByIndex: [Int: StreamedToolCallAccumulator] = [:]

        let chunk1: [String: Any] = [
            "choices": [[
                "delta": [
                    "reasoning_content": "Checking GitHub repo tree. ",
                    "tool_calls": [[
                        "index": 0,
                        "id": "call_gh_1",
                        "type": "function",
                        "function": ["name": "github_tree", "arguments": "{\"repo\":\"OpenAgentsInc/"],
                        "extra_content": ["google": ["thought_signature": "AY89sigPart1"]],
                    ]],
                ],
            ]],
        ]
        let chunk2: [String: Any] = [
            "choices": [[
                "delta": [
                    "content": "Inspecting repository...",
                    "tool_calls": [[
                        "index": 0,
                        "function": ["arguments": "openagents\"}"],
                        "extra_content": ["google": ["thought_signature": "+Part2=="]],
                    ]],
                ],
            ]],
        ]

        MobileCloudChat.applyInferenceChunk(chunk1, text: &text, thought: &thought, toolCallsByIndex: &callsByIndex)
        MobileCloudChat.applyInferenceChunk(chunk2, text: &text, thought: &thought, toolCallsByIndex: &callsByIndex)

        XCTAssertEqual(thought, "Checking GitHub repo tree. ")
        XCTAssertEqual(text, "Inspecting repository...")
        let call = try XCTUnwrap(callsByIndex[0])
        XCTAssertEqual(call.id, "call_gh_1")
        XCTAssertEqual(call.name, "github_tree")
        XCTAssertEqual(call.arguments, "{\"repo\":\"OpenAgentsInc/openagents\"}")
        XCTAssertEqual(call.thoughtSignature, "AY89sigPart1+Part2==")

        // Echoed assistant tool_calls message preserves extra_content.google.thought_signature verbatim!
        let msg = MobileCloudChat.encodeAssistantToolCallMessage(content: text, toolCalls: [call])
        XCTAssertEqual(msg["role"] as? String, "assistant")
        let encodedCalls = try XCTUnwrap(msg["tool_calls"] as? [[String: Any]])
        XCTAssertEqual(encodedCalls.count, 1)
        let extra = try XCTUnwrap(encodedCalls[0]["extra_content"] as? [String: Any])
        let google = try XCTUnwrap(extra["google"] as? [String: Any])
        XCTAssertEqual(google["thought_signature"] as? String, "AY89sigPart1+Part2==")
    }

    func testCloudEnvironmentsProjectsUsageAndExecutionTargetPersistence() throws {
        let host = String(repeating: "a", count: 64)
        let envList: [[String: Any]] = [[
            "host_pubkey": host,
            "display_name": "Studio Mac",
            "os": "macos",
            "online": true,
            "last_seen_ms": 1_790_000_000_000,
            "workspaces": [[
                "workspace_id": "default",
                "name": "openagents",
                "local_path": "/Users/dev/openagents",
                "repo_remote": "https://github.com/OpenAgentsInc/openagents",
                "repo_canonical": "github.com/openagentsinc/openagents",
                "branch": "main",
            ]],
        ]]
        let envs = MobileCloudChat.parseEnvironments(envList)
        XCTAssertEqual(envs.count, 1)
        XCTAssertEqual(envs[0].displayName, "Studio Mac")
        XCTAssertEqual(envs[0].osLabel, "macOS")
        XCTAssertTrue(envs[0].online)
        XCTAssertEqual(envs[0].workspaces.first?.branch, "main")

        let projList: [[String: Any]] = [[
            "id": "prj_0123456789abcdef0123456789abcdef",
            "revision": 4,
            "name": "OpenAgents Core",
            "description": "Coax cloud engine",
            "repo_canonical": "github.com/openagentsinc/openagents",
            "updated_at_ms": 1_790_000_000_000,
        ]]
        let projs = MobileCloudChat.parseProjects(projList)
        XCTAssertEqual(projs.count, 1)
        XCTAssertEqual(projs[0].name, "OpenAgents Core")
        XCTAssertEqual(projs[0].revision, 4)

        let usageRoot: [String: Any] = [
            "today": ["usd_micros": 420_000, "requests": 12],
            "total": ["calls": 28, "in_tokens": 35_000, "out_tokens": 15_000, "usd_micros": 12_800_000],
            "credit_msat": 5_000_000,
            "promo_micros": 15_000_000,
            "promo_expires_at": "2027-02-25T00:00:00Z",
            "sandbox": ["turns": 2, "seconds": 180, "msat": 1125],
            "local": ["turns": 9, "msat": 0],
        ]
        let usage = MobileCloudChat.parseUsageSnapshot(usageRoot)
        XCTAssertEqual(usage.todayUsdMicros, 420_000)
        XCTAssertEqual(usage.totalUsdMicros, 12_800_000)
        XCTAssertEqual(usage.totalTokens, 50_000)
        XCTAssertEqual(usage.totalCalls, 28)
        XCTAssertEqual(usage.creditMsat, 5_000_000)
        XCTAssertEqual(usage.promoMicros, 15_000_000)
        XCTAssertEqual(usage.promoExpiresAt, "2027-02-25T00:00:00Z")
        XCTAssertEqual(usage.localTurns, 9)
        XCTAssertEqual(CloudUsageSnapshot.formatUsd(micros: 420_000), "$0.42")
        XCTAssertEqual(CloudUsageSnapshot.formatTokens(50_000), "50.0k")

        // Paid + Promo credit parsing from /api/auth/life.
        let credits = MobileAccountController.parseCreditFields([
            "credit_msat": 25_000_000,
            "promo_micros": 5_000_000,
            "promo_expires_at": "2027-02-25T00:00:00Z",
        ])
        XCTAssertEqual(credits.creditMsat, 25_000_000)
        XCTAssertEqual(credits.promoMicros, 5_000_000)
        XCTAssertEqual(credits.promoExpiresAt, "2027-02-25T00:00:00Z")

        // Canonical Cloud model catalog includes OpenAgents Auto first and routes cleanly.
        XCTAssertEqual(CloudModelOption.catalog.first?.id, "openagents/auto")
        XCTAssertEqual(CloudModelOption.catalog.first?.label, "OpenAgents Auto")
        XCTAssertEqual(CloudModelOption.catalog.first?.wireModel, "google/gemini-4-neon")
        XCTAssertEqual(CloudModelOption.catalog.count, 5)

        // Execution target round-trip persistence.
        let targets: [CloudExecutionTarget] = [
            .auto,
            .cloud,
            .sandbox(size: "small"),
            .computer(hostPubkey: host, name: "Studio Mac"),
        ]
        for target in targets {
            XCTAssertEqual(CloudExecutionTarget.fromPersisted(target.persistedString), target)
        }
    }

    func testFullAutoAndBiDirectionalVoiceDuplexPolicies() {
        XCTAssertEqual(CloudCore.fullAutoDecidePrompt(fullAuto: true, autoAnswerQuestions: true, kind: 0), 1)
        XCTAssertEqual(CloudCore.fullAutoDecidePrompt(fullAuto: true, autoAnswerQuestions: true, kind: 1), 1)
        XCTAssertEqual(CloudCore.fullAutoDecidePrompt(fullAuto: true, autoAnswerQuestions: false, kind: 1), 0)
        XCTAssertEqual(CloudCore.fullAutoDecidePrompt(fullAuto: false, autoAnswerQuestions: true, kind: 0), 0)
        XCTAssertFalse(CloudCore.fullAutoShouldGate(fullAuto: true, approvalMode: true))
        XCTAssertTrue(CloudCore.fullAutoShouldGate(fullAuto: false, approvalMode: true))

        // VAD silence auto-send & 3-frame barge-in via #authority voice-duplex.coax.
        var vd: [Int64] = [1, 0, 0, 0, 1200, 800, 2200]
        XCTAssertEqual(CloudCore.voiceDuplexVadStep(state: &vd, rmsBp: 1500, dtMs: 100), 0)
        XCTAssertEqual(CloudCore.voiceDuplexVadStep(state: &vd, rmsBp: 100, dtMs: 600), 0)
        XCTAssertEqual(CloudCore.voiceDuplexVadStep(state: &vd, rmsBp: 100, dtMs: 700), 1)

        var vdSpeak: [Int64] = [3, 0, 0, 0, 1200, 800, 2200]
        XCTAssertEqual(CloudCore.voiceDuplexVadStep(state: &vdSpeak, rmsBp: 3000, dtMs: 50), 0)
        XCTAssertEqual(CloudCore.voiceDuplexVadStep(state: &vdSpeak, rmsBp: 3000, dtMs: 50), 0)
        XCTAssertEqual(CloudCore.voiceDuplexVadStep(state: &vdSpeak, rmsBp: 3000, dtMs: 50), 2)

        let sanitized = VoiceDictationController.sanitizeForSpeech("**Done!** Check https://openagents.com/docs and:\n```swift\nlet x = 1\n```")
        XCTAssertFalse(sanitized.contains("*"))
        XCTAssertFalse(sanitized.contains("```"))
        XCTAssertFalse(sanitized.contains("https://"))
        XCTAssertTrue(sanitized.contains("Code block omitted"))

        var streamBuf = "First sentence is ready. Second sentence is still streaming"
        let firstBatch = VoiceDictationController.extractCompleteSentences(from: &streamBuf, flushAll: false)
        XCTAssertEqual(firstBatch, ["First sentence is ready."])
        XCTAssertEqual(streamBuf, "Second sentence is still streaming")
        let finalBatch = VoiceDictationController.extractCompleteSentences(from: &streamBuf, flushAll: true)
        XCTAssertEqual(finalBatch, ["Second sentence is still streaming"])
    }

    @MainActor
    func testIncomingOpenAgentsAskDeepLinkAndAttachmentHelpers() throws {
        let chat = MobileCloudChat(auth: AppAuth(origin: "https://openagents.com"))
        chat.draftText = ""
        let url = try XCTUnwrap(URL(string: "openagents://ask?prompt=Check%20Cloud%20status"))
        chat.handleIncomingURL(url)
        XCTAssertEqual(chat.draftText, "Check Cloud status")

        // UTF-8 byte-safe truncation preserves multi-byte emoji boundaries.
        let emoji = String(repeating: "🚀", count: 10)
        let cut = emoji.truncatedToUTF8Bytes(10)
        XCTAssertLessThanOrEqual(cut.utf8.count, 10)
        XCTAssertEqual(cut, "🚀🚀")

        // Image preparation produces valid JPEG data.
        let cs = CGColorSpaceCreateDeviceRGB()
        let ctx = try XCTUnwrap(CGContext(
            data: nil, width: 64, height: 64, bitsPerComponent: 8, bytesPerRow: 0,
            space: cs, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        ))
        ctx.setFillColor(CGColor(red: 0.2, green: 0.7, blue: 0.4, alpha: 1.0))
        ctx.fill(CGRect(x: 0, y: 0, width: 64, height: 64))
        let cg = try XCTUnwrap(ctx.makeImage())
        let out = NSMutableData()
        let dest = try XCTUnwrap(CGImageDestinationCreateWithData(out, UTType.png.identifier as CFString, 1, nil))
        CGImageDestinationAddImage(dest, cg, nil)
        XCTAssertTrue(CGImageDestinationFinalize(dest))
        let att = CloudAttachment.prepareImage(data: out as Data, name: "test shot.png")
        XCTAssertTrue(att.isImage)
        XCTAssertEqual(att.name, "test_shot.png")
        XCTAssertEqual(att.mimeType, "image/jpeg")

        // Multimodal user message preserves text + base64 JPEG image_url part.
        let plainMsg = MobileCloudChat.encodeUserMessage(prompt: "Hello", imageAttachments: [])
        XCTAssertEqual(plainMsg["content"] as? String, "Hello")
        let mmMsg = MobileCloudChat.encodeUserMessage(prompt: "Describe this", imageAttachments: [att])
        let parts = try XCTUnwrap(mmMsg["content"] as? [[String: Any]])
        XCTAssertEqual(parts.count, 2)
        XCTAssertEqual(parts[0]["type"] as? String, "text")
        XCTAssertEqual(parts[1]["type"] as? String, "image_url")
        let imgObj = try XCTUnwrap(parts[1]["image_url"] as? [String: Any])
        XCTAssertTrue((imgObj["url"] as? String)?.hasPrefix("data:image/jpeg;base64,") == true)
    }

    @MainActor
    func testGitHubStatusProjectsFallbackAndTranscriptInvariants() throws {
        // GitHub Pipes status parsing supports both login and username keys.
        let gh1 = MobileAccountController.parseGitHubStatus(["connected": true, "login": "AtlantisPleb"])
        XCTAssertTrue(gh1.connected)
        XCTAssertEqual(gh1.login, "AtlantisPleb")
        let gh2 = MobileAccountController.parseGitHubStatus(["connected": true, "username": "ada"])
        XCTAssertTrue(gh2.connected)
        XCTAssertEqual(gh2.login, "ada")
        let gh3 = MobileAccountController.parseGitHubStatus(["connected": false])
        XCTAssertFalse(gh3.connected)
        XCTAssertEqual(gh3.login, "")

        // /api/projects/v1 parser accepts both "data" and "projects" keys (matching oa-api & Desktop).
        let projRow: [String: Any] = ["id": "660e8400-e29b-41d4-a716-446655440000", "name": "OpenAgents"]
        XCTAssertEqual(MobileCloudChat.extractProjectRows(["data": [projRow]])?.count, 1)
        XCTAssertEqual(MobileCloudChat.extractProjectRows(["projects": [projRow]])?.count, 1)
        XCTAssertNil(MobileCloudChat.extractProjectRows(["empty": []]))

        // Incomplete turn with empty output does NOT inject a fake "Thinking…" assistant bubble.
        let pendingTurn = MobileCloudTurn(id: "t1", userText: "Check status", output: "", complete: false)
        let built = MobileCloudChat.itemsFromTurns([pendingTurn], updatedAtMs: 1000)
        XCTAssertEqual(built.count, 1)
        XCTAssertEqual(built[0].role, .user)
        XCTAssertEqual(built[0].text, "Check status")

        // Queued follow-up state clears cleanly and formats full chat transcript for Copy Chat.
        let chat = MobileCloudChat(auth: AppAuth(origin: "https://openagents.com"))
        chat.queuedFollowUp = "Next check tests"
        chat.clearQueuedFollowUp()
        XCTAssertNil(chat.queuedFollowUp)
        chat.activeItems = [
            CloudTranscriptItem(id: "u1", role: .user, text: "Hello", complete: true),
            CloudTranscriptItem(id: "t1", role: .thought, text: "Reasoning", complete: true),
            CloudTranscriptItem(id: "a1", role: .assistant, text: "Hi there!", complete: true),
        ]
        XCTAssertEqual(chat.formattedActiveTranscript(), "User:\nHello\n\nOpenAgents:\nHi there!")
    }

    func testLocalSyncCacheSaveLoadAccountIsolationAndWipe() throws {
        let rootDir = FileManager.default.temporaryDirectory
            .appendingPathComponent("oa-sync-cache-tests-\(UUID().uuidString)", isDirectory: true)
        let cacheDir = rootDir.appendingPathComponent("OpenAgentsSyncCache", isDirectory: true)
        let siblingWalletDir = rootDir.appendingPathComponent("openagents/wallet/spark-mainnet", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: rootDir) }

        try FileManager.default.createDirectory(at: siblingWalletDir, withIntermediateDirectories: true)
        let walletSentinel = siblingWalletDir.appendingPathComponent("sentinel.txt")
        try Data("isolated-spark-storage".utf8).write(to: walletSentinel)

        let cache = LocalSyncCache(baseDirectory: cacheDir)
        let convA = MobileCloudConversation(
            id: "550e8400-e29b-41d4-a716-446655440001",
            title: "Account A Thread",
            model: "openagents/auto",
            workspace: "OpenAgents",
            revision: 3,
            updatedAtMs: 1_795_875_000_000,
            pinned: true,
            archived: false,
            activeTurnID: "",
            compute: "cloud",
            sourceDevice: "ios-mobile",
            turns: [MobileCloudTurn(id: "t1", userText: "Hi A", output: "Hello A", complete: true)],
            items: [
                CloudTranscriptItem(id: "t1-u", role: .user, text: "Hi A", complete: true, startedAtMs: 1_795_875_000_000),
                CloudTranscriptItem(id: "t1-a", role: .assistant, text: "Hello A", complete: true, startedAtMs: 1_795_875_000_100),
            ]
        )
        var usageA = CloudUsageSnapshot()
        usageA.creditMsat = 12_500_000
        usageA.promoMicros = 5_000_000
        usageA.promoExpiresAt = "2027-02-25T00:00:00Z"

        let snapA = LocalSyncSnapshot(
            accountId: "acct_alpha_01",
            savedAtMs: 1_795_875_000_500,
            activeConversationID: convA.id,
            conversations: [convA],
            activeItems: convA.items,
            projects: [
                CloudProject(
                    id: "prj_alpha",
                    revision: 2,
                    name: "Alpha Core",
                    description: "Core repo",
                    repoCanonical: "OpenAgentsInc/openagents",
                    updatedAtMs: 1_795_875_000_000
                ),
            ],
            environments: [
                CloudEnvironment(
                    hostPubkey: "mac-studio-01",
                    displayName: "Studio Mac",
                    os: "macos",
                    online: true,
                    lastSeenMs: 1_795_875_000_000,
                    workspaces: [
                        CloudWorkspace(
                            workspaceID: "root-0",
                            name: "openagents",
                            localPath: "/Users/dev/openagents",
                            repoRemote: "",
                            repoCanonical: "",
                            branch: "main"
                        ),
                    ]
                ),
            ],
            sandboxEnvironments: [
                CloudSandboxEnvironment(
                    id: "env_default_1",
                    name: "Coax Sandbox",
                    description: "Debian 13 sandbox",
                    image: "oa-sandbox:trixie-coax",
                    repos: [CloudSandboxRepo(slug: "OpenAgentsInc/openagents", ref: "main", dir: "openagents")],
                    setupCommand: "",
                    isDefault: true,
                    updatedAtMs: 1_795_875_000_000
                ),
            ],
            usageSnapshot: usageA,
            referralStats: CloudReferralStats(
                code: "ALPHA42",
                vanityHandle: "alpha",
                pendingCount: 2,
                activatedCount: 5,
                earnedMicros: 1_500_000,
                kickbackMicros: 250_000,
                updatedAtMs: 1_795_875_000_000
            )
        )
        let snapB = LocalSyncSnapshot(
            accountId: "acct_beta_02",
            savedAtMs: 1_795_875_001_000,
            conversations: [
                MobileCloudConversation(
                    id: "550e8400-e29b-41d4-a716-446655440002",
                    title: "Account B Thread",
                    model: "openagents/auto",
                    workspace: "",
                    revision: 1,
                    updatedAtMs: 1_795_875_001_000,
                    pinned: false,
                    archived: false,
                    activeTurnID: "",
                    compute: "cloud",
                    sourceDevice: "web",
                    turns: [],
                    items: []
                ),
            ]
        )

        XCTAssertTrue(cache.save(snapA))
        XCTAssertTrue(cache.save(snapB))

        // Account A and Account B remain strictly isolated.
        let loadedA = try XCTUnwrap(cache.load(accountId: "acct_alpha_01"))
        let loadedB = try XCTUnwrap(cache.load(accountId: "acct_beta_02"))
        XCTAssertEqual(loadedA, snapA)
        XCTAssertEqual(loadedB.conversations.map(\.title), ["Account B Thread"])
        XCTAssertNil(cache.load(accountId: "acct_unknown_03"))

        // Path-traversal account IDs stay safely confined inside cacheDir.
        let traversalDir = cache.accountDirectory(for: "../../openagents/wallet")
        XCTAssertTrue(traversalDir.standardizedFileURL.path.hasPrefix(cacheDir.standardizedFileURL.path + "/"))
        XCTAssertFalse(traversalDir.lastPathComponent.contains(".."))

        // Synchronous cold-start hydrate into MobileCloudChat renders immediately with zero spinner.
        let memStore = InMemoryTokenStore(tokens: AppAuth.Tokens(
            access: "oa_at_test",
            refresh: "oa_rt_test",
            accessUntil: Date().addingTimeInterval(3600),
            account: "acct_alpha_01"
        ))
        let testAuth = AppAuth(origin: "https://openagents.com", store: memStore, device: nil)
        let coldChat = MobileCloudChat(auth: testAuth, cache: cache)
        XCTAssertFalse(coldChat.isLoadingConversation)
        XCTAssertEqual(coldChat.conversations.count, 1)
        XCTAssertEqual(coldChat.activeConversationID, convA.id)
        XCTAssertEqual(coldChat.activeItems.count, 2)
        XCTAssertEqual(coldChat.projects.first?.name, "Alpha Core")
        XCTAssertEqual(coldChat.environments.first?.displayName, "Studio Mac")
        XCTAssertEqual(coldChat.sandboxEnvironments.first?.name, "Coax Sandbox")
        XCTAssertEqual(coldChat.usageSnapshot.creditMsat, 12_500_000)

        // Single-account wipe removes only acct_alpha_01 while leaving acct_beta_02 intact.
        cache.wipe(accountId: "acct_alpha_01")
        XCTAssertNil(cache.load(accountId: "acct_alpha_01"))
        XCTAssertNotNil(cache.load(accountId: "acct_beta_02"))

        // Sign-out wipes all synced cache entries while strictly leaving sibling wallet storage untouched.
        coldChat.clearOnSignOut()
        XCTAssertTrue(coldChat.conversations.isEmpty)
        XCTAssertTrue(coldChat.activeItems.isEmpty)
        XCTAssertNil(cache.load(accountId: "acct_beta_02"))
        XCTAssertTrue(FileManager.default.fileExists(atPath: walletSentinel.path))
    }

    func testSyncTokenResponseDecodingFreshnessAndAuthProvider() async throws {
        // 1. Canonical camelCase JSON with float64 expiresAtMs and explicit convexUrl.
        let json1 = """
        {
          "token": "eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJhY2N0XzAxIn0.sig1",
          "expiresAtMs": 1795875600000.0,
          "issuer": "https://openagents.com",
          "audience": "openagents-sync",
          "accountId": "acct_01",
          "sid": "ses_01",
          "convexUrl": "https://convex-staging.openagents.com/"
        }
        """
        let decoded1 = try JSONDecoder().decode(SyncTokenResponse.self, from: Data(json1.utf8))
        XCTAssertEqual(decoded1.token, "eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJhY2N0XzAxIn0.sig1")
        XCTAssertEqual(decoded1.expiresAtMs, 1_795_875_600_000)
        XCTAssertEqual(decoded1.accountId, "acct_01")
        XCTAssertEqual(decoded1.sid, "ses_01")
        XCTAssertEqual(decoded1.resolvedConvexUrl, "https://convex-staging.openagents.com")
        XCTAssertTrue(decoded1.isFresh(nowMs: 1_795_875_000_000, leewayMs: 60_000))
        XCTAssertFalse(decoded1.isFresh(nowMs: 1_795_875_550_000, leewayMs: 60_000))
        XCTAssertEqual(decoded1.proactiveRefreshDelaySeconds(nowMs: 1_795_875_000_000), 540.0, accuracy: 0.1)

        // 2. Null convexUrl defaults cleanly to https://convex.openagents.com (unless OA_CONVEX_URL overrides).
        let json2 = """
        {
          "token": "eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJhY2N0XzAyIn0.sig2",
          "expires_at_ms": 1795875600000,
          "account_id": "acct_02",
          "sid": "ses_02",
          "convexUrl": null
        }
        """
        let decoded2 = try JSONDecoder().decode(SyncTokenResponse.self, from: Data(json2.utf8))
        XCTAssertEqual(decoded2.accountId, "acct_02")
        XCTAssertNil(decoded2.convexUrl)
        XCTAssertEqual(decoded2.resolvedConvexUrl, CloudAPIBase.convexOriginOverride ?? CloudAPIBase.defaultConvexOrigin)

        // 3. OpenAgentsConvexAuthProvider caches fresh tokens and clears on logout.
        let counter = FetchCounter()
        var currentNowMs: Int64 = 1_795_875_000_000
        let provider = OpenAgentsConvexAuthProvider(
            fetcher: {
                let n = await counter.next()
                return SyncTokenResponse(
                    token: "jwt-token-\(n)",
                    expiresAtMs: 1_795_875_600_000,
                    accountId: "acct_01",
                    sid: "ses_01",
                    convexUrl: "https://convex.openagents.com"
                )
            },
            freshnessLeewayMs: 60_000,
            nowMsProvider: { currentNowMs }
        )

        let initial = try await provider.fetchInitialToken()
        XCTAssertEqual(provider.extractIdToken(from: initial), "jwt-token-1")
        let fromCache = try await provider.loginFromCache(onIdToken: { _ in })
        XCTAssertEqual(fromCache.token, "jwt-token-1")
        let fetchesWhileFresh = await counter.count()
        XCTAssertEqual(fetchesWhileFresh, 1)

        // Advance clock inside expiry leeway -> triggers fresh mint.
        currentNowMs = 1_795_875_560_000
        let refreshed = try await provider.loginFromCache(onIdToken: { _ in })
        XCTAssertEqual(refreshed.token, "jwt-token-2")
        let fetchesAfterExpiry = await counter.count()
        XCTAssertEqual(fetchesAfterExpiry, 2)

        try await provider.logout()
        let cachedAfterLogout = await provider.cachedToken()
        XCTAssertNil(cachedAfterLogout)
    }

    func testConvexWireDecodingAndTranscriptProjection() throws {
        // 1. ConvexInt64 handles JSON int, JSON float64, $integer, and $float.
        let rawInt64: Int64 = 1_795_875_123_456
        let intB64 = withUnsafeBytes(of: rawInt64.littleEndian) { Data($0).base64EncodedString() }
        let floatVal: Double = 42000.0
        let floatB64 = withUnsafeBytes(of: floatVal.bitPattern.littleEndian) { Data($0).base64EncodedString() }
        let numsJSON = """
        [123, 1795875000000.0, {"$integer":"\(intB64)"}, {"$float":"\(floatB64)"}]
        """
        let nums = try JSONDecoder().decode([ConvexInt64].self, from: Data(numsJSON.utf8))
        XCTAssertEqual(nums.map(\.value), [123, 1_795_875_000_000, rawInt64, 42_000])

        // 2. Confect accounts:getBalance + accounts:getReferralStats + desktop:listHosts + environments:list + projects:list.
        let balanceJSON = """
        {
          "accountId": "acct_01",
          "paidMsat": 25000000.0,
          "promoMicros": 5000000.0,
          "promoNearestExpiryMs": 1803513600000.0,
          "updatedMs": 1795875000000.0
        }
        """
        let balanceDoc = try JSONDecoder().decode(ConvexAccountBalanceDoc.self, from: Data(balanceJSON.utf8))
        let balFields = balanceDoc.toBalanceFields()
        XCTAssertEqual(balFields.creditMsat, 25_000_000)
        XCTAssertEqual(balFields.promoMicros, 5_000_000)
        XCTAssertTrue(balFields.promoExpiresAt.hasPrefix("2027-02-25"))

        let refJSON = """
        {
          "accountId": "acct_01",
          "code": "NEON99",
          "vanityHandle": "chris",
          "pendingCount": 1.0,
          "activatedCount": 4.0,
          "earnedMicros": 2000000.0,
          "kickbackMicros": 500000.0,
          "updatedMs": 1795875000000.0
        }
        """
        let refDoc = try JSONDecoder().decode(ConvexReferralStatsDoc.self, from: Data(refJSON.utf8))
        let refStats = refDoc.toCloudReferralStats()
        XCTAssertEqual(refStats.code, "NEON99")
        XCTAssertEqual(refStats.activatedCount, 4)
        XCTAssertEqual(refStats.kickbackMicros, 500_000)

        let hostJSON = """
        [{
          "host": {
            "accountId": "acct_01",
            "hostId": "macbook-pro-m4",
            "label": "MacBook Pro M4",
            "hostname": "mbp.local",
            "platform": "darwin",
            "arch": "arm64",
            "generation": 2.0,
            "epoch": 1.0,
            "workspaceRoots": ["/Users/dev/work/openagents"],
            "capabilities": ["terminal"],
            "lastSeenMs": 1795875000000.0,
            "updatedMs": 1795875000000.0
          },
          "online": true,
          "activeGrants": []
        }]
        """
        let hosts = try JSONDecoder().decode([ConvexDesktopHostSummaryDoc].self, from: Data(hostJSON.utf8))
        let cloudEnv = try XCTUnwrap(hosts.first?.toCloudEnvironment())
        XCTAssertEqual(cloudEnv.hostPubkey, "macbook-pro-m4")
        XCTAssertEqual(cloudEnv.displayName, "MacBook Pro M4")
        XCTAssertEqual(cloudEnv.osLabel, "macOS")
        XCTAssertTrue(cloudEnv.online)
        XCTAssertEqual(cloudEnv.workspaces.first?.name, "openagents")
        XCTAssertEqual(
            CloudExecutionTarget.fromPersisted(
                CloudExecutionTarget.computer(hostPubkey: cloudEnv.hostPubkey, name: cloudEnv.displayName).persistedString
            ),
            .computer(hostPubkey: "macbook-pro-m4", name: "MacBook Pro M4")
        )

        // 3. Convex events:listEvents + events:listStreamDeltas projection (including MWW_PERMIT approvals).
        let eventsJSON = """
        [
          {
            "conversationId": "conv_1",
            "turnId": "turn_1",
            "sequence": 1.0,
            "kind": "user_message",
            "text": "Run tests in repo",
            "toolId": "",
            "toolName": "",
            "toolArgs": "",
            "diff": "",
            "failed": false,
            "approvalStatus": "",
            "compute": "sandbox",
            "model": "google/gemini-4-neon",
            "costMsat": 0.0,
            "sourceDevice": "web",
            "workspace": "openagents",
            "usage": null,
            "stopReason": "",
            "createdMs": 1795875000000.0
          },
          {
            "conversationId": "conv_1",
            "turnId": "turn_1",
            "sequence": 2.0,
            "kind": "tool_call",
            "text": "",
            "toolId": "tc_1",
            "toolName": "bash",
            "toolArgs": "{\\"cmd\\":\\"swift test\\"}",
            "diff": "",
            "failed": false,
            "approvalStatus": "",
            "compute": "sandbox",
            "model": "google/gemini-4-neon",
            "costMsat": 0.0,
            "sourceDevice": "web",
            "workspace": "openagents",
            "usage": null,
            "stopReason": "",
            "createdMs": 1795875000100.0
          },
          {
            "conversationId": "conv_1",
            "turnId": "turn_1",
            "sequence": 3.0,
            "kind": "approval",
            "text": "Allow running swift test?",
            "toolId": "tc_1",
            "toolName": "bash",
            "toolArgs": "",
            "diff": "",
            "failed": false,
            "approvalStatus": "requested",
            "ticket": 7.0,
            "question": false,
            "options": ["allow_once", "allow_session"],
            "compute": "sandbox",
            "model": "google/gemini-4-neon",
            "costMsat": 0.0,
            "sourceDevice": "web",
            "workspace": "openagents",
            "usage": null,
            "stopReason": "",
            "createdMs": 1795875000200.0
          }
        ]
        """
        let deltasJSON = """
        [
          {
            "conversationId": "conv_1",
            "turnId": "turn_1",
            "deltaSeq": 1.0,
            "kind": "thinking_delta",
            "text": "Planning test command.",
            "createdMs": 1795875000250.0
          },
          {
            "conversationId": "conv_1",
            "turnId": "turn_1",
            "deltaSeq": 2.0,
            "kind": "text_delta",
            "text": "Running tests ",
            "createdMs": 1795875000300.0
          },
          {
            "conversationId": "conv_1",
            "turnId": "turn_1",
            "deltaSeq": 3.0,
            "kind": "text_delta",
            "text": "now...",
            "createdMs": 1795875000350.0
          }
        ]
        """
        let events = try JSONDecoder().decode([ConvexTurnEventDoc].self, from: Data(eventsJSON.utf8))
        let deltas = try JSONDecoder().decode([ConvexStreamDeltaDoc].self, from: Data(deltasJSON.utf8))
        let proj = ConvexTranscriptBuilder.build(events: events, streamDeltas: deltas)

        XCTAssertEqual(proj.activeTurnID, "turn_1")
        XCTAssertEqual(proj.pendingApproval?.ticket, 7)
        XCTAssertEqual(proj.pendingApproval?.options, ["allow_once", "allow_session"])
        XCTAssertEqual(proj.items.map(\.role), [.user, .tool, .notice, .thought, .assistant])
        XCTAssertEqual(proj.items[0].text, "Run tests in repo")
        XCTAssertEqual(proj.items[1].toolName, "bash")
        XCTAssertEqual(proj.items[2].complete, false)
        XCTAssertEqual(proj.items[3].text, "Planning test command.")
        XCTAssertEqual(proj.items[4].text, "Running tests now...")
        XCTAssertEqual(proj.items[4].complete, false)

        // When approval resolves and turn completes, pendingApproval clears and stale deltas are ignored.
        let completionJSON = """
        [
          {
            "conversationId": "conv_1",
            "turnId": "turn_1",
            "sequence": 4.0,
            "kind": "approval",
            "text": "Allowed once",
            "toolId": "tc_1",
            "toolName": "bash",
            "toolArgs": "",
            "diff": "",
            "failed": false,
            "approvalStatus": "approved",
            "ticket": 7.0,
            "compute": "sandbox",
            "model": "google/gemini-4-neon",
            "costMsat": 0.0,
            "sourceDevice": "web",
            "workspace": "openagents",
            "usage": null,
            "stopReason": "",
            "createdMs": 1795875000400.0
          },
          {
            "conversationId": "conv_1",
            "turnId": "turn_1",
            "sequence": 5.0,
            "kind": "tool_result",
            "text": "All 12 tests passed",
            "toolId": "tc_1",
            "toolName": "bash",
            "toolArgs": "",
            "diff": "+pass",
            "failed": false,
            "approvalStatus": "",
            "compute": "sandbox",
            "model": "google/gemini-4-neon",
            "costMsat": 0.0,
            "sourceDevice": "web",
            "workspace": "openagents",
            "usage": null,
            "stopReason": "",
            "createdMs": 1795875000500.0
          },
          {
            "conversationId": "conv_1",
            "turnId": "turn_1",
            "sequence": 6.0,
            "kind": "completed",
            "text": "All tests passed!",
            "toolId": "",
            "toolName": "",
            "toolArgs": "",
            "diff": "",
            "failed": false,
            "approvalStatus": "",
            "compute": "sandbox",
            "model": "google/gemini-4-neon",
            "costMsat": 150.0,
            "sourceDevice": "web",
            "workspace": "openagents",
            "usage": null,
            "stopReason": "end_turn",
            "createdMs": 1795875000600.0
          }
        ]
        """
        let moreEvents = try JSONDecoder().decode([ConvexTurnEventDoc].self, from: Data(completionJSON.utf8))
        let doneProj = ConvexTranscriptBuilder.build(events: events + moreEvents, streamDeltas: deltas)
        XCTAssertNil(doneProj.pendingApproval)
        XCTAssertNil(doneProj.activeTurnID)
        XCTAssertEqual(doneProj.lastTerminalKind, "completed")
        let toolItem = try XCTUnwrap(doneProj.items.first(where: { $0.role == .tool }))
        XCTAssertTrue(toolItem.complete)
        XCTAssertEqual(toolItem.text, "All 12 tests passed")
        XCTAssertEqual(toolItem.diff, "+pass")
        let assistantItem = try XCTUnwrap(doneProj.items.last(where: { $0.role == .assistant }))
        XCTAssertEqual(assistantItem.text, "All tests passed!")
        XCTAssertTrue(assistantItem.complete)

        // 4. End-to-end MobileCloudChat + MobileAccountController live Convex state hydration & notification hooks.
        let tmpDir = FileManager.default.temporaryDirectory
            .appendingPathComponent("oa-convex-live-test-\(UUID().uuidString)", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: tmpDir) }
        let testCache = LocalSyncCache(baseDirectory: tmpDir)
        let memStore = InMemoryTokenStore(tokens: AppAuth.Tokens(
            access: "oa_at_live",
            refresh: "oa_rt_live",
            accessUntil: Date().addingTimeInterval(3600),
            account: "acct_01"
        ))
        let testAuth = AppAuth(origin: "https://openagents.com", store: memStore, device: nil)
        let acctCtrl = MobileAccountController(auth: testAuth, syncCache: testCache)
        let chat = MobileCloudChat(auth: testAuth, accountController: acctCtrl, syncClient: acctCtrl.syncClient, cache: testCache)
        var notifEvents: [(String, String)] = []
        chat.onTurnNotificationEvent = { kind, title in notifEvents.append((kind, title)) }

        acctCtrl.applyConvexBalance(balanceDoc)
        acctCtrl.applyConvexReferralStats(refDoc)
        XCTAssertEqual(acctCtrl.creditMsat, 25_000_000)
        XCTAssertEqual(acctCtrl.promoMicros, 5_000_000)
        XCTAssertEqual(acctCtrl.referralStats?.code, "NEON99")

        let convDocsJSON = """
        [{
          "accountId": "acct_01",
          "externalId": "conv_1",
          "title": "Build Verification",
          "pinned": true,
          "archived": false,
          "revision": 2.0,
          "sourceDevice": "web",
          "workspace": "openagents",
          "lastEventSeq": 3.0,
          "activeTurnId": "turn_1",
          "createdMs": 1795875000000.0,
          "updatedMs": 1795875000200.0
        }]
        """
        let convDocs = try JSONDecoder().decode([ConvexConversationDoc].self, from: Data(convDocsJSON.utf8))
        chat.applyConvexConversations(convDocs)
        chat.applyConvexDesktopHosts(hosts)
        chat.activeConversationID = "conv_1"
        chat.applyConvexEvents(conversationID: "conv_1", events: events)
        chat.applyConvexStreamDeltas(turnID: "turn_1", deltas: deltas)
        XCTAssertEqual(chat.conversations.first?.title, "Build Verification")
        XCTAssertEqual(chat.environments.first?.displayName, "MacBook Pro M4")
        XCTAssertEqual(chat.pendingApproval?.ticket, 7)
        XCTAssertTrue(chat.isSending)
        XCTAssertEqual(notifEvents.first?.0, "approval")

        chat.applyConvexEvents(conversationID: "conv_1", events: events + moreEvents)
        XCTAssertNil(chat.pendingApproval)
        XCTAssertFalse(chat.isSending)
        XCTAssertEqual(notifEvents.last?.0, "done")
        XCTAssertTrue(SyncTokenError.unavailable(statusCode: 404).isEndpointUnavailable)
        XCTAssertTrue(SyncTokenError.unavailable(statusCode: 503).isEndpointUnavailable)
        XCTAssertFalse(SyncTokenError.unauthorized.isEndpointUnavailable)
    }

    func testEffectUIMobileWebViewHostAndBridgeInvariants() throws {
        // Shared effect/ui WKWebView is the sole iOS surface (legacy Coax GPU fallback retired in #14260).

        // Scheme handler resolves UTF-8 MIME types cleanly for bundled SPA assets.
        XCTAssertEqual(MobileWebSchemeHandler.mimeType(for: "html"), "text/html; charset=utf-8")
        XCTAssertEqual(MobileWebSchemeHandler.mimeType(for: "js"), "application/javascript; charset=utf-8")
        XCTAssertEqual(MobileWebSchemeHandler.mimeType(for: "css"), "text/css; charset=utf-8")
        XCTAssertEqual(MobileWebSchemeHandler.mimeType(for: "json"), "application/json; charset=utf-8")
        XCTAssertEqual(MobileWebSchemeHandler.mimeType(for: "svg"), "image/svg+xml")

        // MobileBridgeHost strictly allows relative /api/ paths and blocks arbitrary origins or traversal.
        let okUrl = try MobileBridgeHost.validatedApiURL(from: "/api/v1/conversations?limit=50")
        XCTAssertTrue(okUrl.absoluteString.hasSuffix("/api/v1/conversations?limit=50"))
        XCTAssertThrowsError(try MobileBridgeHost.validatedApiURL(from: "https://evil.example/api/auth/me"))
        XCTAssertThrowsError(try MobileBridgeHost.validatedApiURL(from: "//evil.example/api/auth/me"))
        XCTAssertThrowsError(try MobileBridgeHost.validatedApiURL(from: "/etc/passwd"))
        XCTAssertThrowsError(try MobileBridgeHost.validatedApiURL(from: "/api/auth/me\r\nX-Inject: 1"))

        // Bundled WebUI static SPA exists inside the main iOS app bundle.
        let webUIRoot = try XCTUnwrap(Bundle.main.resourceURL?.appendingPathComponent("WebUI", isDirectory: true))
        let indexHtmlURL = webUIRoot.appendingPathComponent("index.html")
        XCTAssertTrue(FileManager.default.fileExists(atPath: indexHtmlURL.path))
        XCTAssertTrue(FileManager.default.fileExists(atPath: webUIRoot.appendingPathComponent("manifest.json").path))
        let indexHtml = try String(contentsOf: indexHtmlURL, encoding: .utf8)
        XCTAssertTrue(indexHtml.contains("http-equiv=\"Content-Security-Policy\""))
        XCTAssertFalse(indexHtml.contains("data-mobile-os=\"ios\""))

        // Strict main-frame + openagents://app securityOrigin verification on WKScriptMessage bridge (#14315).
        XCTAssertTrue(
            MobileBridgeHost.isTrustedScriptMessageOrigin(
                isMainFrame: true,
                securityProtocol: "openagents",
                securityHost: "app"
            )
        )
        XCTAssertTrue(
            MobileBridgeHost.isTrustedScriptMessageOrigin(
                isMainFrame: true,
                securityProtocol: "OPENAGENTS",
                securityHost: "APP"
            )
        )
        XCTAssertFalse(
            MobileBridgeHost.isTrustedScriptMessageOrigin(
                isMainFrame: false,
                securityProtocol: "openagents",
                securityHost: "app"
            )
        )
        XCTAssertFalse(
            MobileBridgeHost.isTrustedScriptMessageOrigin(
                isMainFrame: true,
                securityProtocol: "https",
                securityHost: "app"
            )
        )
        XCTAssertFalse(
            MobileBridgeHost.isTrustedScriptMessageOrigin(
                isMainFrame: true,
                securityProtocol: "openagents",
                securityHost: "evil"
            )
        )
        XCTAssertFalse(
            MobileBridgeHost.isTrustedScriptMessageOrigin(
                isMainFrame: true,
                securityProtocol: "",
                securityHost: ""
            )
        )

        // Default-deny navigation policy for subframes and non-openagents/about/blob schemes (#14315).
        XCTAssertEqual(
            MobileWebViewController.evaluateNavigationDecision(
                url: URL(string: "openagents://app/index.html"),
                isTargetMainFrame: true,
                isSourceMainFrame: true
            ),
            .allow
        )
        XCTAssertEqual(
            MobileWebViewController.evaluateNavigationDecision(
                url: URL(string: "about:srcdoc"),
                isTargetMainFrame: false,
                isSourceMainFrame: true
            ),
            .allow
        )
        XCTAssertEqual(
            MobileWebViewController.evaluateNavigationDecision(
                url: URL(string: "blob:openagents://app/1234"),
                isTargetMainFrame: false,
                isSourceMainFrame: true
            ),
            .allow
        )
        XCTAssertEqual(
            MobileWebViewController.evaluateNavigationDecision(
                url: nil,
                isTargetMainFrame: true,
                isSourceMainFrame: true
            ),
            .cancel
        )
        XCTAssertEqual(
            MobileWebViewController.evaluateNavigationDecision(
                url: URL(string: "openagents://evil/index.html"),
                isTargetMainFrame: true,
                isSourceMainFrame: true
            ),
            .cancel
        )
        XCTAssertEqual(
            MobileWebViewController.evaluateNavigationDecision(
                url: URL(string: "openagents://app/index.html"),
                isTargetMainFrame: false,
                isSourceMainFrame: true
            ),
            .cancel
        )
        XCTAssertEqual(
            MobileWebViewController.evaluateNavigationDecision(
                url: URL(string: "data:text/html,<h1>x</h1>"),
                isTargetMainFrame: false,
                isSourceMainFrame: true
            ),
            .cancel
        )
        XCTAssertEqual(
            MobileWebViewController.evaluateNavigationDecision(
                url: URL(string: "javascript:alert(1)"),
                isTargetMainFrame: true,
                isSourceMainFrame: true
            ),
            .cancel
        )
        XCTAssertEqual(
            MobileWebViewController.evaluateNavigationDecision(
                url: URL(string: "https://evil.example/subframe"),
                isTargetMainFrame: false,
                isSourceMainFrame: true
            ),
            .cancel
        )
        XCTAssertEqual(
            MobileWebViewController.evaluateNavigationDecision(
                url: URL(string: "https://evil.example/popup"),
                isTargetMainFrame: true,
                isSourceMainFrame: false
            ),
            .cancel
        )
        let extURL = try XCTUnwrap(URL(string: "https://openagents.com/docs"))
        XCTAssertEqual(
            MobileWebViewController.evaluateNavigationDecision(
                url: extURL,
                isTargetMainFrame: true,
                isSourceMainFrame: true
            ),
            .openExternalAndCancel(extURL)
        )

        // Bare Desktop-parity WKWebView bridge handler name and Tier 1 Cloud tool command mapping.
        XCTAssertEqual(MobileBridgeHost.bareHandlerName, "oaDesktop")
        XCTAssertEqual(
            MobileCloudChat.bareCommandForTool(name: "web_search", argumentsJSON: "{\"query\":\"Effect v4\"}"),
            "WebSearch Effect v4"
        )
        XCTAssertEqual(
            MobileCloudChat.bareCommandForTool(name: "web_fetch", argumentsJSON: "{\"url\":\"https://openagents.com\"}"),
            "WebFetch https://openagents.com"
        )
        XCTAssertEqual(
            MobileCloudChat.bareCommandForTool(name: "github_read_file", argumentsJSON: "{\"repo\":\"OpenAgentsInc/openagents\",\"path\":\"README.md\"}"),
            "Read OpenAgentsInc/openagents/README.md"
        )
        XCTAssertEqual(
            MobileCloudChat.bareCommandForTool(name: "github_search_code", argumentsJSON: "{\"query\":\"BareApp\",\"repo\":\"OpenAgentsInc/openagents\"}"),
            "Grep BareApp (OpenAgentsInc/openagents)"
        )
        XCTAssertEqual(
            MobileCloudChat.bareCommandForTool(name: "github_tree", argumentsJSON: "{\"repo\":\"OpenAgentsInc/openagents\",\"path\":\"web\"}"),
            "Glob OpenAgentsInc/openagents/web"
        )
        XCTAssertEqual(
            MobileCloudChat.bareCommandForTool(name: "github_get_pr", argumentsJSON: "{\"repo\":\"OpenAgentsInc/openagents\",\"number\":42}"),
            "github_get_pr OpenAgentsInc/openagents#42"
        )

        // Bare chat prompt validation rejects empty/whitespace prompts and emits interrupted on interruptBareTurn.
        let bareChat = MobileCloudChat(auth: AppAuth(origin: "https://openagents.com", store: InMemoryTokenStore(tokens: nil), device: nil))
        bareChat.prepareFreshBareSession()
        XCTAssertFalse(bareChat.submitBarePrompt("   \n\t  "))
        var bareEvents: [[String: Any]] = []
        bareChat.onBareEvent = { ev in bareEvents.append(ev) }
        bareChat.interruptBareTurn()
        XCTAssertEqual(bareEvents.last?["kind"] as? String, "ended")
        XCTAssertEqual(bareEvents.last?["ending"] as? String, "interrupted")
    }

    func testBareSSEFrameParserAndSessionSnapshotDiffer() throws {
        // 1. Byte-safe SSE parser preserves frame boundaries, ignores pings, and handles split UTF-8.
        var sse = BareSSEFrameParser()
        let rawSSE = ": ping\r\n\r\nevent: snapshot\r\nid: 1\r\ndata: {\"ok\":true,\r\ndata: \"emoji\":\"🚀\"}\r\n\r\n"
        var frames: [BareSSEFrame] = []
        for byte in Data(rawSSE.utf8) {
            if let f = sse.append(byte: byte) { frames.append(f) }
        }
        XCTAssertEqual(frames.count, 1)
        XCTAssertEqual(frames[0].event, "snapshot")
        XCTAssertEqual(frames[0].data, "{\"ok\":true,\n\"emoji\":\"🚀\"}")

        // 2. Streaming thought deltas -> incremental reply deltas -> finished with zero duplication.
        let startSnap = try XCTUnwrap(BareSessionSnapshot.parse([
            "sessionId": "conv-1",
            "seq": 1,
            "status": "running",
            "activeTurn": 1,
            "messages": [
                ["id": "m1", "role": "user", "turn": 1, "thinking": "", "text": "Who are you", "tools": [], "ending": NSNull(), "streaming": false],
            ],
        ]))
        var differ = BareSessionSnapshotDiffer.fromTurnStartSnapshot(startSnap)

        let snap1 = try XCTUnwrap(BareSessionSnapshot.parse([
            "sessionId": "conv-1",
            "seq": 2,
            "status": "running",
            "activeTurn": 1,
            "messages": [
                ["id": "m1", "role": "user", "turn": 1, "thinking": "", "text": "Who are you", "tools": [], "ending": NSNull(), "streaming": false],
                [
                    "id": "m2", "role": "assistant", "turn": 1, "thinking": "Thinking...", "text": "",
                    "tools": [],
                    "activity": [
                        ["id": "a1", "kind": "thought", "text": "Thinking", "running": true],
                    ],
                    "ending": NSNull(), "streaming": true,
                ],
            ],
        ]))
        let ev1 = differ.apply(snap1)
        XCTAssertEqual(ev1.count, 1)
        XCTAssertEqual(ev1[0]["kind"] as? String, "thought")
        XCTAssertEqual(ev1[0]["text"] as? String, "Thinking")

        let snap2 = try XCTUnwrap(BareSessionSnapshot.parse([
            "sessionId": "conv-1",
            "seq": 3,
            "status": "running",
            "activeTurn": 1,
            "messages": [
                ["id": "m1", "role": "user", "turn": 1, "thinking": "", "text": "Who are you", "tools": [], "ending": NSNull(), "streaming": false],
                [
                    "id": "m2", "role": "assistant", "turn": 1, "thinking": "Thinking more.", "text": "I'm OpenAgents",
                    "tools": [],
                    "activity": [
                        ["id": "a1", "kind": "thought", "text": "Thinking more.", "running": false],
                    ],
                    "ending": NSNull(), "streaming": true,
                ],
            ],
        ]))
        let ev2 = differ.apply(snap2)
        XCTAssertEqual(ev2.map { $0["kind"] as? String }, ["thought", "reply"])
        XCTAssertEqual(ev2[0]["text"] as? String, " more.")
        XCTAssertEqual(ev2[1]["text"] as? String, "I'm OpenAgents")

        // Re-applying identical snapshot emits zero duplicate events (idempotent on reconnect).
        XCTAssertTrue(differ.apply(snap2).isEmpty)

        let snap3 = try XCTUnwrap(BareSessionSnapshot.parse([
            "sessionId": "conv-1",
            "seq": 4,
            "status": "ready",
            "activeTurn": 1,
            "messages": [
                ["id": "m1", "role": "user", "turn": 1, "thinking": "", "text": "Who are you", "tools": [], "ending": NSNull(), "streaming": false],
                [
                    "id": "m2", "role": "assistant", "turn": 1, "thinking": "Thinking more.", "text": "I'm OpenAgents!",
                    "tools": [],
                    "activity": [
                        ["id": "a1", "kind": "thought", "text": "Thinking more.", "running": false],
                    ],
                    "ending": "finished", "streaming": false,
                ],
            ],
        ]))
        let ev3 = differ.apply(snap3)
        XCTAssertEqual(ev3.map { $0["kind"] as? String }, ["reply", "ended"])
        XCTAssertEqual(ev3[0]["text"] as? String, "!")
        XCTAssertEqual(ev3[1]["ending"] as? String, "finished")
        XCTAssertTrue(differ.isFinished)

        // 3. Follow-up turn #2 ignores turn #1 assistant message and diffs multi-step tools cleanly.
        let turn2Start = try XCTUnwrap(BareSessionSnapshot.parse([
            "sessionId": "conv-1",
            "seq": 5,
            "status": "running",
            "activeTurn": 2,
            "messages": [
                ["id": "m1", "role": "user", "turn": 1, "thinking": "", "text": "Who are you", "tools": [], "ending": NSNull(), "streaming": false],
                ["id": "m2", "role": "assistant", "turn": 1, "thinking": "", "text": "I'm OpenAgents!", "tools": [], "ending": "finished", "streaming": false],
                ["id": "m3", "role": "user", "turn": 2, "thinking": "", "text": "List files", "tools": [], "ending": NSNull(), "streaming": false],
            ],
        ]))
        var differ2 = BareSessionSnapshotDiffer.fromTurnStartSnapshot(turn2Start)
        XCTAssertTrue(differ2.apply(turn2Start).isEmpty)

        let turn2Running = try XCTUnwrap(BareSessionSnapshot.parse([
            "sessionId": "conv-1",
            "seq": 6,
            "status": "running",
            "activeTurn": 2,
            "messages": [
                ["id": "m1", "role": "user", "turn": 1, "thinking": "", "text": "Who are you", "tools": [], "ending": NSNull(), "streaming": false],
                ["id": "m2", "role": "assistant", "turn": 1, "thinking": "", "text": "I'm OpenAgents!", "tools": [], "ending": "finished", "streaming": false],
                ["id": "m3", "role": "user", "turn": 2, "thinking": "", "text": "List files", "tools": [], "ending": NSNull(), "streaming": false],
                [
                    "id": "m4", "role": "assistant", "turn": 2, "thinking": "", "text": "",
                    "tools": [],
                    "activity": [
                        ["id": "s1", "kind": "said", "text": "Checking files.", "running": false],
                        ["id": "c1", "kind": "command", "command": "ls -la", "running": true],
                    ],
                    "ending": NSNull(), "streaming": true,
                ],
            ],
        ]))
        let t2Ev1 = differ2.apply(turn2Running)
        XCTAssertEqual(t2Ev1.map { $0["kind"] as? String }, ["reply", "ask"])
        XCTAssertEqual(t2Ev1[0]["text"] as? String, "Checking files.")
        XCTAssertEqual(t2Ev1[1]["command"] as? String, "ls -la")

        let turn2Done = try XCTUnwrap(BareSessionSnapshot.parse([
            "sessionId": "conv-1",
            "seq": 7,
            "status": "ready",
            "activeTurn": 2,
            "messages": [
                ["id": "m1", "role": "user", "turn": 1, "thinking": "", "text": "Who are you", "tools": [], "ending": NSNull(), "streaming": false],
                ["id": "m2", "role": "assistant", "turn": 1, "thinking": "", "text": "I'm OpenAgents!", "tools": [], "ending": "finished", "streaming": false],
                ["id": "m3", "role": "user", "turn": 2, "thinking": "", "text": "List files", "tools": [], "ending": NSNull(), "streaming": false],
                [
                    "id": "m4", "role": "assistant", "turn": 2, "thinking": "", "text": "Found README.md.",
                    "tools": [],
                    "activity": [
                        ["id": "s1", "kind": "said", "text": "Checking files.", "running": false],
                        ["id": "c1", "kind": "command", "command": "ls -la", "exit": 0, "timedOut": false, "output": "README.md", "running": false],
                        ["id": "v1", "kind": "view", "path": "README.md", "found": true, "running": false],
                    ],
                    "ending": "finished", "streaming": false,
                ],
            ],
        ]))
        let t2Ev2 = differ2.apply(turn2Done)
        XCTAssertEqual(t2Ev2.map { $0["kind"] as? String }, ["command", "view", "reply", "ended"])
        XCTAssertEqual(t2Ev2[0]["output"] as? String, "README.md")
        XCTAssertEqual(t2Ev2[1]["path"] as? String, "README.md")
        XCTAssertEqual(t2Ev2[2]["text"] as? String, "Found README.md.")
        XCTAssertEqual(t2Ev2[3]["ending"] as? String, "finished")

        // 4. Fallback synthesis from thinking + tools when `activity` is absent.
        let legacySnap = try XCTUnwrap(BareSessionSnapshot.parse([
            "sessionId": "conv-legacy",
            "seq": 2,
            "status": "ready",
            "activeTurn": 1,
            "messages": [
                [
                    "id": "m-legacy", "role": "assistant", "turn": 1,
                    "thinking": "Reasoning text", "text": "Final answer",
                    "tools": [
                        ["id": "t1", "kind": "command", "command": "pwd", "path": "", "found": true, "exit": 0, "timedOut": false, "output": "/workspace"],
                    ],
                    "ending": "finished", "streaming": false,
                ],
            ],
        ]))
        var legacyDiffer = BareSessionSnapshotDiffer(targetTurn: 1, baselineAssistantCount: 0)
        let legacyEvs = legacyDiffer.apply(legacySnap)
        XCTAssertEqual(legacyEvs.map { $0["kind"] as? String }, ["thought", "command", "reply", "ended"])

        // 5. Error turn does not duplicate lastError into reply prose.
        let errSnap = try XCTUnwrap(BareSessionSnapshot.parse([
            "sessionId": "conv-err",
            "seq": 2,
            "status": "error",
            "activeTurn": 1,
            "lastError": "Sandbox unavailable",
            "messages": [
                [
                    "id": "m-err", "role": "assistant", "turn": 1,
                    "thinking": "", "text": "Sandbox unavailable", "tools": [],
                    "ending": "failed", "streaming": false,
                ],
            ],
        ]))
        var errDiffer = BareSessionSnapshotDiffer(targetTurn: 1, baselineAssistantCount: 0)
        let errEvs = errDiffer.apply(errSnap)
        XCTAssertEqual(errEvs.map { $0["kind"] as? String }, ["ended"])
        XCTAssertEqual(errEvs[0]["ending"] as? String, "error")
        XCTAssertEqual(errEvs[0]["text"] as? String, "Sandbox unavailable")
    }

    func testMobileCloudSessionBridgeBlocksUnauthedInference() {
        let unauthedAuth = AppAuth(
            origin: "https://openagents.com",
            store: InMemoryTokenStore(tokens: nil),
            device: nil
        )
        let acct = MobileAccountController(auth: unauthedAuth)
        let bridge = MobileCloudSessionBridge(account: acct)
        var events: [[String: Any]] = []
        bridge.onBareEvent = { events.append($0) }

        // Strict zero-unauthed-inference: submitPrompt MUST refuse and emit signed_out.
        XCTAssertFalse(bridge.submitPrompt("Who are you"))
        XCTAssertEqual(events.last?["kind"] as? String, "auth")
        XCTAssertEqual(events.last?["state"] as? String, "signed_out")

        // Safe session ID validation rejects traversal/whitespace.
        XCTAssertTrue(MobileCloudSessionBridge.isSafeSessionId("550e8400-e29b-41d4-a716-446655440000"))
        XCTAssertFalse(MobileCloudSessionBridge.isSafeSessionId("../etc/passwd"))
        XCTAssertFalse(MobileCloudSessionBridge.isSafeSessionId(""))
    }

    func testMobileIdeModelStatsAndApprovalBridge() throws {
        let snap = try XCTUnwrap(BareSessionSnapshot.parse([
            "sessionId": "550e8400-e29b-41d4-a716-446655440000",
            "seq": 4,
            "status": "ready",
            "activeTurn": 2,
            "cwd": "/workspace/openagents",
            "model": "google/gemini-4-carbon",
            "stats": [
                "inputTokens": 4200,
                "outputTokens": 1100,
                "reasoningTokens": 300,
                "cacheReadTokens": 800,
                "costUsd": 0.0125,
            ],
            "messages": [],
        ]))
        XCTAssertEqual(snap.cwd, "/workspace/openagents")
        XCTAssertEqual(snap.model, "google/gemini-4-carbon")
        XCTAssertEqual(snap.stats?.inputTokens, 4200)
        XCTAssertEqual(snap.stats?.outputTokens, 1100)
        XCTAssertEqual(snap.stats?.reasoningTokens, 300)
        XCTAssertEqual(snap.stats?.cacheReadTokens, 800)
        XCTAssertEqual(snap.stats?.costUsd ?? 0, 0.0125, accuracy: 0.0001)

        let unauthedAuth = AppAuth(
            origin: "https://openagents.com",
            store: InMemoryTokenStore(tokens: nil),
            device: nil
        )
        let acct = MobileAccountController(auth: unauthedAuth)
        let bridge = MobileCloudSessionBridge(account: acct)
        var ideEvents: [[String: Any]] = []
        bridge.onIdeEvent = { ideEvents.append($0) }

        let origModel = bridge.selectedModel
        let origApprovals = bridge.interactiveApprovals
        defer {
            bridge.setSelectedModel(origModel)
            bridge.setInteractiveApprovals(origApprovals)
        }

        bridge.setSelectedModel("google/gemini-4-hydrogen")
        XCTAssertEqual(bridge.selectedModel, "google/gemini-4-hydrogen")
        // Unknown model IDs are ignored safely.
        bridge.setSelectedModel("invalid/model")
        XCTAssertEqual(bridge.selectedModel, "google/gemini-4-hydrogen")

        bridge.setInteractiveApprovals(true)
        XCTAssertTrue(bridge.interactiveApprovals)

        bridge.setConversation("550e8400-e29b-41d4-a716-446655440000")
        XCTAssertEqual(bridge.activeConversationID, "550e8400-e29b-41d4-a716-446655440000")
        bridge.setConversation("")
        XCTAssertNil(bridge.activeConversationID)
        XCTAssertEqual(ideEvents.last?["kind"] as? String, "session")
        XCTAssertEqual(ideEvents.last?["sessionId"] as? String, "")
    }
}

private final class InMemoryTokenStore: TokenStore, @unchecked Sendable {
    private let lock = NSLock()
    private var stored: AppAuth.Tokens?
    init(tokens: AppAuth.Tokens?) { self.stored = tokens }
    func load() -> AppAuth.Tokens? { lock.lock(); defer { lock.unlock() }; return stored }
    func save(_ tokens: AppAuth.Tokens) { lock.lock(); defer { lock.unlock() }; stored = tokens }
    func clear() { lock.lock(); defer { lock.unlock() }; stored = nil }
}

private actor FetchCounter {
    private var n = 0
    func next() -> Int { n += 1; return n }
    func count() -> Int { n }
}
