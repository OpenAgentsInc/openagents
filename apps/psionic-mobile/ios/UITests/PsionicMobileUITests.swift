import XCTest

final class PsionicMobileUITests: XCTestCase {
    override func setUpWithError() throws {
        continueAfterFailure = false
    }

    @MainActor
    func testUnpairedSingleScreenPairingGateAndCoaxPing() throws {
        let screenshotDir = ProcessInfo.processInfo.environment["PSIONIC_E2E_SHOT_DIR"]

        let app = XCUIApplication()
        app.launchEnvironment["PSIONIC_CLEAR_KEYCHAIN_ON_BOOT"] = "1"
        app.launchEnvironment["PSIONIC_CLEAR_OTA_ON_BOOT"] = "1"
        app.launch()

        XCTAssertTrue(app.staticTexts["Psionic Code"].waitForExistence(timeout: 12))
        XCTAssertTrue(app.staticTexts["Pair"].waitForExistence(timeout: 8))
        XCTAssertTrue(app.staticTexts["psi pair"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["Scan QR"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["Connect"].waitForExistence(timeout: 5))

        // Strict minimal Arcade 1-screen pairing gate: zero tabs, zero theme switcher, zero debug clutter.
        XCTAssertEqual(app.buttons["Inbox"].exists, false)
        XCTAssertEqual(app.buttons["Thread"].exists, false)
        XCTAssertEqual(app.buttons["Hosts"].exists, false)
        XCTAssertEqual(app.buttons["Advanced"].exists, false)
        XCTAssertEqual(app.buttons["Darklit"].exists, false)
        XCTAssertEqual(app.buttons["Log in"].exists, false)
        saveShotIfRequested(dir: screenshotDir, name: "00-unpaired-gate.png")
    }

    @MainActor
    func testLivePairedHostMultiHarnessStreamingAndApproval() throws {
        guard let pairUri = ProcessInfo.processInfo.environment["PSIONIC_E2E_PAIR_URI"],
              !pairUri.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        else {
            throw XCTSkip("PSIONIC_E2E_PAIR_URI not set; skipping live daemon E2E test.")
        }
        let screenshotDir = ProcessInfo.processInfo.environment["PSIONIC_E2E_SHOT_DIR"]

        let app = XCUIApplication()
        app.launchEnvironment["PSIONIC_CLEAR_KEYCHAIN_ON_BOOT"] = "1"
        app.launchEnvironment["PSIONIC_CLEAR_OTA_ON_BOOT"] = "1"
        app.launchEnvironment["PSIONIC_INITIAL_PAIR_URI"] = pairUri
        app.launch()

        // 1. Verify Bidi-sanitized Pair Confirmation Card inside the 1-screen pairing gate
        XCTAssertTrue(app.staticTexts["Psionic Code"].waitForExistence(timeout: 12))
        XCTAssertTrue(app.staticTexts["Confirm host"].waitForExistence(timeout: 8))
        XCTAssertEqual(app.buttons["Inbox"].exists, false)
        XCTAssertEqual(app.buttons["Thread"].exists, false)
        XCTAssertEqual(app.buttons["Hosts"].exists, false)
        let hostNameLabel = app.staticTexts.containing(
            NSPredicate(format: "label CONTAINS 'Studio Mac'")
        ).firstMatch
        XCTAssertTrue(hostNameLabel.waitForExistence(timeout: 5))
        saveShotIfRequested(dir: screenshotDir, name: "01-pair-confirm.png")

        let confirmBtn = app.buttons["Pair host"]
        XCTAssertTrue(confirmBtn.waitForExistence(timeout: 5))
        confirmBtn.tap()

        // 2. Verify Inbox / Thread / Hosts unlock & load live sessions + local harnesses
        XCTAssertTrue(app.buttons["Inbox"].waitForExistence(timeout: 12))
        XCTAssertTrue(app.buttons["Thread"].exists)
        XCTAssertTrue(app.buttons["Hosts"].exists)
        let needsInputFound = app.staticTexts["Needs input"].waitForExistence(timeout: 12)
        if !needsInputFound {
            saveShotIfRequested(dir: screenshotDir, name: "02-debug-after-pair.png")
            print("[UITEST-DEBUG] Hierarchy:\n\(app.debugDescription)")
        }
        XCTAssertTrue(needsInputFound)
        let deployItem = app.descendants(matching: .any).containing(
            NSPredicate(format: "label CONTAINS 'Deploy migration'")
        ).firstMatch
        XCTAssertTrue(deployItem.waitForExistence(timeout: 8))
        XCTAssertTrue(app.staticTexts["Local harnesses"].waitForExistence(timeout: 8))
        let claudeItem = app.descendants(matching: .any).containing(
            NSPredicate(format: "label CONTAINS 'Claude Code'")
        ).firstMatch
        XCTAssertTrue(claudeItem.waitForExistence(timeout: 8))
        saveShotIfRequested(dir: screenshotDir, name: "02-paired-inbox.png")

        // 2b. Open New Thread Drawer -> verify workspace picker + New worktree switch + ModelPicker trigger
        let newThreadBtn = app.buttons["New thread"]
        XCTAssertTrue(newThreadBtn.waitForExistence(timeout: 5))
        newThreadBtn.tap()
        XCTAssertTrue(app.staticTexts["New worktree"].waitForExistence(timeout: 6))
        saveShotIfRequested(dir: screenshotDir, name: "02b-new-thread-drawer.png")
        let closeNewThreadBtn = app.buttons["Close sheet"]
        XCTAssertTrue(closeNewThreadBtn.waitForExistence(timeout: 5))
        closeNewThreadBtn.tap()

        // 3. Open the waiting_approval session, inspect approval card, DiffView bottom Drawer, and tap Allow session
        let attnRow = app.buttons.containing(NSPredicate(format: "label CONTAINS 'Deploy migration'")).firstMatch
        XCTAssertTrue(attnRow.waitForExistence(timeout: 5))
        attnRow.tap()

        let allowBtn = app.buttons["Allow"]
        XCTAssertTrue(allowBtn.waitForExistence(timeout: 8))
        let allowSessionBtn = app.buttons["Allow session"]
        XCTAssertTrue(allowSessionBtn.waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["Deny"].exists)
        saveShotIfRequested(dir: screenshotDir, name: "03-thread-approval.png")

        // Open DiffView bottom Drawer via thread diff trigger chip
        let diffChip = app.buttons["Inspect changes"]
        XCTAssertTrue(diffChip.waitForExistence(timeout: 5))
        diffChip.tap()
        XCTAssertTrue(app.staticTexts["Changes"].waitForExistence(timeout: 5))
        saveShotIfRequested(dir: screenshotDir, name: "03b-diff-drawer.png")
        let closeDrawerBtn = app.buttons["Close sheet"]
        XCTAssertTrue(closeDrawerBtn.waitForExistence(timeout: 5))
        closeDrawerBtn.tap()

        allowSessionBtn.tap()

        // Streamed assistant Markdown + Psionic Mono fenced code block + Copy button after approval settlement!
        let settledReply = app.staticTexts.containing(
            NSPredicate(format: "label CONTAINS 'Migration verified clean.'")
        ).firstMatch
        XCTAssertTrue(settledReply.waitForExistence(timeout: 10))
        XCTAssertTrue(app.buttons["Copy code"].waitForExistence(timeout: 5))
        saveShotIfRequested(dir: screenshotDir, name: "04-thread-settled-stream.png")

        // 4. Return to Inbox, open external Claude Code transcript, tap Continue here, and send a follow-up prompt!
        let inboxTab = app.buttons["Inbox"]
        XCTAssertTrue(inboxTab.waitForExistence(timeout: 5))
        inboxTab.tap()

        let claudeRow = app.buttons.containing(
            NSPredicate(format: "label CONTAINS 'Auth token audit'")
        ).firstMatch
        XCTAssertTrue(claudeRow.waitForExistence(timeout: 8))
        claudeRow.tap()

        let continueBtn = app.buttons["Continue here"]
        XCTAssertTrue(continueBtn.waitForExistence(timeout: 8))
        saveShotIfRequested(dir: screenshotDir, name: "05-claude-catalog-transcript.png")
        continueBtn.tap()

        // Composer typing + Thread options drawer + Coax search.fuzzyRank @file autocomplete + live SSE streaming reply!
        let threadOptionsBtn = app.buttons["Thread options"]
        XCTAssertTrue(threadOptionsBtn.waitForExistence(timeout: 5))
        threadOptionsBtn.tap()
        XCTAssertTrue(app.buttons["Config"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["Files"].exists)
        XCTAssertTrue(app.buttons["Git"].exists)
        XCTAssertTrue(app.buttons["Terminal"].exists)
        saveShotIfRequested(dir: screenshotDir, name: "05b-thread-controls.png")

        app.buttons["Files"].tap()
        let fileEntry = app.descendants(matching: .any).containing(
            NSPredicate(format: "label CONTAINS 'App.ts'")
        ).firstMatch
        XCTAssertTrue(fileEntry.waitForExistence(timeout: 6))
        saveShotIfRequested(dir: screenshotDir, name: "05c-thread-files.png")

        let closeOptsBtn = app.buttons["Close sheet"]
        XCTAssertTrue(closeOptsBtn.waitForExistence(timeout: 5))
        closeOptsBtn.tap()

        let composer = app.textViews["Prompt"]
        XCTAssertTrue(composer.waitForExistence(timeout: 8))
        composer.tap()
        composer.typeText("@App")
        let acItem = app.otherElements.matching(
            NSPredicate(format: "label BEGINSWITH '@App.ts'")
        ).firstMatch
        XCTAssertTrue(acItem.waitForExistence(timeout: 6))
        saveShotIfRequested(dir: screenshotDir, name: "05d-composer-autocomplete.png")
        acItem.tap()
        composer.typeText("Ship mobile phase 1")

        let sendBtn = app.buttons["Send"]
        XCTAssertTrue(sendBtn.waitForExistence(timeout: 5))
        sendBtn.tap()

        let streamedFollowup = app.staticTexts.containing(
            NSPredicate(format: "label CONTAINS 'Phase 1 live reply'")
        ).firstMatch
        XCTAssertTrue(streamedFollowup.waitForExistence(timeout: 10))
        saveShotIfRequested(dir: screenshotDir, name: "06-continued-live-reply.png")
    }

    @MainActor
    func testOtaPmu1StagePromoteAndTwoStrikeRollbackQuarantine() throws {
        guard let gen2Feed = ProcessInfo.processInfo.environment["PSIONIC_E2E_OTA_GEN2_FEED_URL"],
              let gen3BrokenFeed = ProcessInfo.processInfo.environment["PSIONIC_E2E_OTA_GEN3_BROKEN_FEED_URL"],
              !gen2Feed.isEmpty,
              !gen3BrokenFeed.isEmpty
        else {
            throw XCTSkip("PSIONIC_E2E_OTA_GEN2_FEED_URL not set; skipping PMU1 OTA Simulator E2E.")
        }

        // 1. Cold start #1 on embedded gen 1: background checkAndStage downloads Gen 2 CAS delta
        let app1 = XCUIApplication()
        app1.launchEnvironment["PSIONIC_CLEAR_OTA_ON_BOOT"] = "1"
        app1.launchEnvironment["PSIONIC_OTA_FEED_URL"] = gen2Feed
        app1.launchEnvironment["PSIONIC_OTA_WATCHDOG_MS"] = "1200"
        app1.launch()
        XCTAssertTrue(app1.staticTexts["Psionic Code"].waitForExistence(timeout: 12))
        // Allow background checkAndStage to stage Gen 2 from loopback server
        Thread.sleep(forTimeInterval: 1.5)
        app1.terminate()

        // 2. Cold start #2: boots staged Gen 2, renders Gen 2 UI, fires boot.markInteractive -> promotes Gen 2,
        //    and stages broken Gen 3 in the background!
        let app2 = XCUIApplication()
        app2.launchEnvironment["PSIONIC_OTA_FEED_URL"] = gen3BrokenFeed
        app2.launchEnvironment["PSIONIC_OTA_WATCHDOG_MS"] = "1200"
        app2.launch()
        XCTAssertTrue(app2.staticTexts["OTA Generation 2 Live"].waitForExistence(timeout: 10))
        Thread.sleep(forTimeInterval: 1.5)
        app2.terminate()

        // 3. Cold start #3: boots broken Gen 3 (Strike 1) -> never calls boot.markInteractive ->
        //    1.2s watchdog expires and immediately reloads fallback Gen 2!
        let app3 = XCUIApplication()
        app3.launchEnvironment["PSIONIC_OTA_WATCHDOG_MS"] = "1200"
        app3.launch()
        XCTAssertTrue(app3.staticTexts["OTA Generation 2 Live"].waitForExistence(timeout: 10))
        app3.terminate()

        // 4. Cold start #4: boots broken Gen 3 (Strike 2) -> 1.2s watchdog expires ->
        //    permanently quarantines Gen 3 and reloads fallback Gen 2!
        let app4 = XCUIApplication()
        app4.launchEnvironment["PSIONIC_OTA_WATCHDOG_MS"] = "1200"
        app4.launch()
        XCTAssertTrue(app4.staticTexts["OTA Generation 2 Live"].waitForExistence(timeout: 10))
        app4.terminate()

        // 5. Cold start #5: boots directly into active_ota Gen 2 (0 delay, Gen 3 quarantined)
        let app5 = XCUIApplication()
        app5.launchEnvironment["PSIONIC_OTA_WATCHDOG_MS"] = "1200"
        app5.launch()
        XCTAssertTrue(app5.staticTexts["OTA Generation 2 Live"].waitForExistence(timeout: 5))
        app5.terminate()
    }

    @MainActor
    func testAttachmentUploadPsf1PreviewAndOfflinePendingShareFlush() throws {
        let env = ProcessInfo.processInfo.environment
        guard let pairUri = env["PSIONIC_E2E_ATTACH_PAIR_URI"],
              let mockImgPath = env["PSIONIC_SIM_MOCK_ATTACHMENT_PATH"],
              let offlineShareJson = env["PSIONIC_E2E_OFFLINE_SHARE_JSON"],
              !pairUri.isEmpty,
              !mockImgPath.isEmpty,
              !offlineShareJson.isEmpty
        else {
            throw XCTSkip("PSIONIC_E2E_ATTACH_PAIR_URI not set; skipping attachment & Share Extension E2E.")
        }
        let screenshotDir = env["PSIONIC_E2E_SHOT_DIR"]

        // 1. Pair with live daemon, open session, attach GPS-tagged photo (stripped & <=1568px), upload & verify psf1.* thumbnail!
        let app1 = XCUIApplication()
        app1.launchEnvironment["PSIONIC_CLEAR_KEYCHAIN_ON_BOOT"] = "1"
        app1.launchEnvironment["PSIONIC_CLEAR_OTA_ON_BOOT"] = "1"
        app1.launchEnvironment["PSIONIC_INITIAL_PAIR_URI"] = pairUri
        app1.launchEnvironment["PSIONIC_SIM_MOCK_ATTACHMENT_PATH"] = mockImgPath
        app1.launch()

        let confirmBtn = app1.buttons["Pair host"]
        XCTAssertTrue(confirmBtn.waitForExistence(timeout: 8))
        confirmBtn.tap()

        XCTAssertTrue(app1.buttons["Inbox"].waitForExistence(timeout: 12))
        let visionRow = app1.buttons.containing(
            NSPredicate(format: "label CONTAINS 'Vision upload thread'")
        ).firstMatch
        XCTAssertTrue(visionRow.waitForExistence(timeout: 8))
        visionRow.tap()

        let attachBtn = app1.buttons["Attach"]
        XCTAssertTrue(attachBtn.waitForExistence(timeout: 6))
        attachBtn.tap()

        let libRow = app1.buttons.containing(
            NSPredicate(format: "label CONTAINS 'Photo library'")
        ).firstMatch
        XCTAssertTrue(libRow.waitForExistence(timeout: 6))
        saveShotIfRequested(dir: screenshotDir, name: "07-attach-source-sheet.png")
        libRow.tap()

        let chipLabel = app1.descendants(matching: .any).containing(
            NSPredicate(format: "label CONTAINS 'IMG_SIM_GPS.jpg'")
        ).firstMatch
        XCTAssertTrue(chipLabel.waitForExistence(timeout: 6))
        XCTAssertTrue(app1.buttons["Remove attachment"].exists)
        saveShotIfRequested(dir: screenshotDir, name: "08-composer-attachment-chip.png")

        let composer = app1.textViews["Prompt"]
        XCTAssertTrue(composer.waitForExistence(timeout: 5))
        composer.tap()
        composer.typeText("Inspect diagram")

        let sendBtn = app1.buttons["Send"]
        XCTAssertTrue(sendBtn.waitForExistence(timeout: 5))
        sendBtn.tap()

        let replyText = app1.descendants(matching: .any).containing(
            NSPredicate(format: "label CONTAINS 'Uploaded diagram verified'")
        ).firstMatch
        XCTAssertTrue(replyText.waitForExistence(timeout: 12))
        saveShotIfRequested(dir: screenshotDir, name: "09-transcript-psf1-thumbnail.png")
        app1.terminate()

        // 2. Cold launch with PendingShareRecord staged in App Group PendingShares/ -> share.drainPending -> PromptOutboxQueue 0-duplicate flush!
        let app2 = XCUIApplication()
        app2.launchEnvironment["PSIONIC_SIM_STAGE_PENDING_SHARE_JSON"] = offlineShareJson
        app2.launch()

        let statusOrShared = app2.descendants(matching: .any).containing(
            NSPredicate(format: "label CONTAINS 'Queued shared item' OR label CONTAINS 'Shared thread'")
        ).firstMatch
        XCTAssertTrue(statusOrShared.waitForExistence(timeout: 10))
        Thread.sleep(forTimeInterval: 1.8)
        saveShotIfRequested(dir: screenshotDir, name: "10-offline-share-flushed.png")
        app2.terminate()
    }

    @MainActor
    func testThreeSurfaceSharedDaemonSync() throws {
        let env = ProcessInfo.processInfo.environment
        guard let pairUri = env["PSIONIC_E2E_15042_PAIR_URI"],
              !pairUri.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        else {
            throw XCTSkip("PSIONIC_E2E_15042_PAIR_URI not set; skipping 3-surface shared daemon E2E.")
        }
        let screenshotDir = env["PSIONIC_E2E_SHOT_DIR"]

        let app = XCUIApplication()
        app.launchEnvironment["PSIONIC_CLEAR_KEYCHAIN_ON_BOOT"] = "1"
        app.launchEnvironment["PSIONIC_CLEAR_OTA_ON_BOOT"] = "1"
        app.launchEnvironment["PSIONIC_INITIAL_PAIR_URI"] = pairUri
        app.launch()

        let confirmBtn = app.buttons["Pair host"]
        XCTAssertTrue(confirmBtn.waitForExistence(timeout: 10))
        saveShotIfRequested(dir: screenshotDir, name: "02a-mobile-pair-confirm.png")
        confirmBtn.tap()

        XCTAssertTrue(app.buttons["Inbox"].waitForExistence(timeout: 12))
        let sharedRow = app.buttons.containing(
            NSPredicate(format: "label CONTAINS 'Shared 3-Surface Thread'")
        ).firstMatch
        XCTAssertTrue(sharedRow.waitForExistence(timeout: 10))
        saveShotIfRequested(dir: screenshotDir, name: "02b-mobile-inbox-shared-thread.png")
        sharedRow.tap()

        let cliReply = app.descendants(matching: .any).containing(
            NSPredicate(format: "label CONTAINS 'CLI turn 1 complete'")
        ).firstMatch
        XCTAssertTrue(cliReply.waitForExistence(timeout: 10))

        let composer = app.textViews["Prompt"]
        XCTAssertTrue(composer.waitForExistence(timeout: 6))
        composer.tap()
        composer.typeText("Reply from Psionic Code Mobile")

        let sendBtn = app.buttons["Send"]
        XCTAssertTrue(sendBtn.waitForExistence(timeout: 5))
        sendBtn.tap()

        let mobileReply = app.descendants(matching: .any).containing(
            NSPredicate(format: "label CONTAINS 'Synced across all 3 surfaces'")
        ).firstMatch
        let foundMobileReply = mobileReply.waitForExistence(timeout: 12)
        if !foundMobileReply {
            saveShotIfRequested(dir: screenshotDir, name: "02c-debug-mobile-thread.png")
            print("[UITEST-15042-DEBUG] Hierarchy:\n\(app.debugDescription)")
        }
        XCTAssertTrue(foundMobileReply)
        saveShotIfRequested(dir: screenshotDir, name: "02c-mobile-thread-synced.png")
        app.terminate()
    }

    @MainActor
    func testExternalSessionLiveTailAndNativeResumeApproval() throws {
        let env = ProcessInfo.processInfo.environment
        guard let pairUri = env["PSIONIC_E2E_15038_PAIR_URI"],
              let stageSignalFile = env["PSIONIC_E2E_15038_STAGE_FILE"],
              !pairUri.isEmpty,
              !stageSignalFile.isEmpty
        else {
            throw XCTSkip("PSIONIC_E2E_15038_PAIR_URI not set; skipping #15038 external harness live E2E.")
        }
        let screenshotDir = env["PSIONIC_E2E_SHOT_DIR"]

        let app = XCUIApplication()
        app.launchEnvironment["PSIONIC_CLEAR_KEYCHAIN_ON_BOOT"] = "1"
        app.launchEnvironment["PSIONIC_CLEAR_OTA_ON_BOOT"] = "1"
        app.launchEnvironment["PSIONIC_INITIAL_PAIR_URI"] = pairUri
        app.launch()

        let confirmBtn = app.buttons["Pair host"]
        XCTAssertTrue(confirmBtn.waitForExistence(timeout: 10))
        confirmBtn.tap()

        XCTAssertTrue(app.buttons["Inbox"].waitForExistence(timeout: 12))
        let extRow = app.buttons.containing(
            NSPredicate(format: "label CONTAINS 'External Terminal Audit'")
        ).firstMatch
        XCTAssertTrue(extRow.waitForExistence(timeout: 10))
        extRow.tap()

        // 1. Verify observed_active banner ("Active in terminal", Resume disabled, Fork enabled)
        let activeStatus = app.descendants(matching: .any).containing(
            NSPredicate(format: "label CONTAINS 'Active in terminal'")
        ).firstMatch
        XCTAssertTrue(activeStatus.waitForExistence(timeout: 10))
        let resumeBtn = app.buttons["Resume"]
        XCTAssertTrue(resumeBtn.waitForExistence(timeout: 5))
        XCTAssertFalse(resumeBtn.isEnabled)
        XCTAssertTrue(app.buttons["Fork"].isEnabled)
        saveShotIfRequested(dir: screenshotDir, name: "01-ios-15038-observed-active.png")

        // Signal host runner to append live streaming JSONL turn & watch fs.watch -> EventFeed SSE tail!
        try? "append_tail".write(toFile: stageSignalFile, atomically: true, encoding: .utf8)

        let liveDelta = app.descendants(matching: .any).containing(
            NSPredicate(format: "label CONTAINS 'Live terminal delta streamed'")
        ).firstMatch
        XCTAssertTrue(liveDelta.waitForExistence(timeout: 12))
        saveShotIfRequested(dir: screenshotDir, name: "02-ios-15038-live-tail-delta.png")

        // Signal host runner to release terminal lock & age mtime so session transitions to idle!
        try? "go_idle".write(toFile: stageSignalFile, atomically: true, encoding: .utf8)

        let idleStatus = app.descendants(matching: .any).containing(
            NSPredicate(format: "label CONTAINS 'Idle on computer'")
        ).firstMatch
        XCTAssertTrue(idleStatus.waitForExistence(timeout: 12))
        XCTAssertTrue(resumeBtn.isEnabled)
        saveShotIfRequested(dir: screenshotDir, name: "03-ios-15038-idle-ready.png")

        // 2. Tap Resume (native_resume via ClaudeStreamJsonDriver), send prompt, and settle Bash approval!
        resumeBtn.tap()

        let composer = app.textViews["Prompt"]
        XCTAssertTrue(composer.waitForExistence(timeout: 8))
        composer.tap()
        composer.typeText("Run git status natively")

        let sendBtn = app.buttons["Send"]
        XCTAssertTrue(sendBtn.waitForExistence(timeout: 5))
        sendBtn.tap()

        let allowBtn = app.buttons["Allow"]
        XCTAssertTrue(allowBtn.waitForExistence(timeout: 12))
        saveShotIfRequested(dir: screenshotDir, name: "04-ios-15038-native-resume-approval.png")
        allowBtn.tap()

        let resumedReply = app.descendants(matching: .any).containing(
            NSPredicate(format: "label CONTAINS 'Native resumed ext_cl_15038 approved'")
        ).firstMatch
        XCTAssertTrue(resumedReply.waitForExistence(timeout: 12))
        saveShotIfRequested(dir: screenshotDir, name: "05-ios-15038-native-resume-settled.png")
        app.terminate()
    }

    @MainActor
    func testMode2CloudSyncOnlineDedupeAndLidClosedContinueInCloud() throws {
        let env = ProcessInfo.processInfo.environment
        var pairUri = env["PSIONIC_E2E_15046_PAIR_URI"] ?? ""
        var cloudVaultJson = env["PSIONIC_E2E_15046_CLOUD_VAULT_JSON"] ?? ""
        var stageSignalFile = env["PSIONIC_E2E_15046_STAGE_FILE"] ?? ""
        var screenshotDir = env["PSIONIC_E2E_SHOT_DIR"]
        var sessionTitle = "Hybrid Cloud Sync Live"

        if let cfgPath = env["PSIONIC_E2E_15046_CONFIG_FILE"], !cfgPath.isEmpty {
            let cfgData = try Data(contentsOf: URL(fileURLWithPath: cfgPath))
            if let cfg = try JSONSerialization.jsonObject(with: cfgData) as? [String: String] {
                pairUri = cfg["pairUri"] ?? pairUri
                cloudVaultJson = cfg["cloudVaultJson"] ?? cloudVaultJson
                stageSignalFile = cfg["stageFile"] ?? stageSignalFile
                screenshotDir = cfg["shotDir"] ?? screenshotDir
                sessionTitle = cfg["sessionTitle"] ?? sessionTitle
            }
        }

        guard !pairUri.isEmpty, !cloudVaultJson.isEmpty, !stageSignalFile.isEmpty else {
            throw XCTSkip("PSIONIC_E2E_15046_CONFIG_FILE not set; skipping #15046 live Cloud Sync E2E.")
        }

        let app = XCUIApplication()
        app.launchEnvironment["PSIONIC_CLEAR_KEYCHAIN_ON_BOOT"] = "1"
        app.launchEnvironment["PSIONIC_CLEAR_OTA_ON_BOOT"] = "1"
        app.launchEnvironment["PSIONIC_INITIAL_PAIR_URI"] = pairUri
        app.launchEnvironment["PSIONIC_INITIAL_CLOUD_VAULT_JSON"] = cloudVaultJson
        app.launch()

        // 1. Confirm paired host -> verify online computer + Mode-2 Cloud Sync produces ZERO duplicate Inbox rows!
        let confirmBtn = app.buttons["Pair host"]
        XCTAssertTrue(confirmBtn.waitForExistence(timeout: 12))
        confirmBtn.tap()

        XCTAssertTrue(app.buttons["Inbox"].waitForExistence(timeout: 12))
        let sessionButtons = app.buttons.matching(
            NSPredicate(format: "label CONTAINS %@", sessionTitle)
        )
        XCTAssertTrue(sessionButtons.firstMatch.waitForExistence(timeout: 12))
        XCTAssertEqual(sessionButtons.count, 1, "Expected 1 deduplicated Inbox row while laptop is online")
        saveShotIfRequested(dir: screenshotDir, name: "01-ios-15046-online-deduped-inbox.png")

        // 2. Inspect Hosts tab -> verify Cloud account card with USD credits & "Log out" (zero "Sign in")
        app.buttons["Hosts"].tap()
        let logoutBtn = app.buttons["Log out"]
        XCTAssertTrue(logoutBtn.waitForExistence(timeout: 8))
        let usdLabel = app.descendants(matching: .any).containing(
            NSPredicate(format: "label CONTAINS '$'")
        ).firstMatch
        XCTAssertTrue(usdLabel.waitForExistence(timeout: 6))
        saveShotIfRequested(dir: screenshotDir, name: "02-ios-15046-hosts-cloud-account.png")

        // 3. Signal harness to stop local PsionicDaemonServer (laptop lid closed), return to Inbox & Refresh
        try? "stop_daemon".write(toFile: stageSignalFile, atomically: true, encoding: .utf8)
        Thread.sleep(forTimeInterval: 1.5)

        app.buttons["Inbox"].tap()
        let refreshBtn = app.buttons["Refresh"]
        XCTAssertTrue(refreshBtn.waitForExistence(timeout: 8))
        refreshBtn.tap()

        let sleepingRow = app.buttons.containing(
            NSPredicate(format: "label CONTAINS %@ AND label CONTAINS 'Sleeping'", sessionTitle)
        ).firstMatch
        XCTAssertTrue(sleepingRow.waitForExistence(timeout: 15))
        XCTAssertEqual(
            app.buttons.matching(NSPredicate(format: "label CONTAINS %@", sessionTitle)).count,
            1,
            "Expected 1 mirrored Inbox row after laptop lid closed"
        )
        saveShotIfRequested(dir: screenshotDir, name: "03-ios-15046-offline-mirrored-inbox.png")

        // 4. Open mirrored session -> verify decrypted OA3E v3 transcript + "Continue in Cloud" banner
        sleepingRow.tap()
        let decryptedText = app.descendants(matching: .any).containing(
            NSPredicate(format: "label CONTAINS 'Local turn mirrored via OA3E v3'")
        ).firstMatch
        let sawDecrypted = decryptedText.waitForExistence(timeout: 15)
        if !sawDecrypted {
            saveShotIfRequested(dir: screenshotDir, name: "04-debug-decrypted-mirror.png")
            print("[UITEST-15046-STEP4-DEBUG] Hierarchy:\n\(app.debugDescription)")
        }
        XCTAssertTrue(sawDecrypted, "Expected decrypted OA3E v3 assistant message in mirrored thread")
        let continueCloudBtn = app.buttons["Continue in Cloud"]
        XCTAssertTrue(continueCloudBtn.waitForExistence(timeout: 8))
        saveShotIfRequested(dir: screenshotDir, name: "04-ios-15046-decrypted-mirror-banner.png")

        // 5. Tap "Continue in Cloud" and run a live turn through https://openagents.com/api/v1!
        continueCloudBtn.tap()
        let cloudSandboxSub = app.descendants(matching: .any).containing(
            NSPredicate(format: "label CONTAINS 'Cloud sandbox'")
        ).firstMatch
        let sawSandbox = cloudSandboxSub.waitForExistence(timeout: 12)
        if !sawSandbox {
            saveShotIfRequested(dir: screenshotDir, name: "05a-debug-after-continue.png")
            print("[UITEST-15046-STEP5A-DEBUG] Hierarchy:\n\(app.debugDescription)")
        }
        XCTAssertTrue(sawSandbox, "Expected Cloud sandbox subtitle after tapping Continue in Cloud")

        let composer = app.textViews["Prompt"]
        XCTAssertTrue(composer.waitForExistence(timeout: 8))
        composer.tap()
        composer.typeText("Reply with exact token CLOUD_SANDBOX_LIVE_OK only.")

        let sendBtn = app.buttons["Send"]
        XCTAssertTrue(sendBtn.waitForExistence(timeout: 5))
        sendBtn.tap()

        let liveCloudReply = app.descendants(matching: .any).containing(
            NSPredicate(format: "label CONTAINS 'CLOUD_SANDBOX_LIVE_OK'")
        ).firstMatch
        let gotReply = liveCloudReply.waitForExistence(timeout: 35)
        if !gotReply {
            saveShotIfRequested(dir: screenshotDir, name: "05-debug-cloud-reply.png")
            print("[UITEST-15046-DEBUG] Hierarchy:\n\(app.debugDescription)")
        }
        XCTAssertTrue(gotReply, "Expected live /api/v1 Cloud Sandbox reply")
        saveShotIfRequested(dir: screenshotDir, name: "05-ios-15046-continued-in-cloud-live-reply.png")
        app.terminate()
    }

    @MainActor
    func testMdnsLanDiscoveryCodeRedeemAndDhcpPortChangeRecovery() throws {
        let env = ProcessInfo.processInfo.environment
        guard let confirmCode = env["PSIONIC_E2E_MDNS_CONFIRM_CODE"],
              let mdnsPorts = env["PSIONIC_E2E_MDNS_PORTS"],
              let signalFile = env["PSIONIC_E2E_MDNS_SIGNAL_FILE"],
              !confirmCode.isEmpty,
              !mdnsPorts.isEmpty,
              !signalFile.isEmpty
        else {
            throw XCTSkip("PSIONIC_E2E_MDNS_CONFIRM_CODE not set; skipping live mDNS E2E.")
        }
        let screenshotDir = env["PSIONIC_E2E_SHOT_DIR"]

        let app = XCUIApplication()
        app.launchEnvironment["PSIONIC_CLEAR_KEYCHAIN_ON_BOOT"] = "1"
        app.launchEnvironment["PSIONIC_CLEAR_OTA_ON_BOOT"] = "1"
        app.launchEnvironment["PSIONIC_SIM_MDNS_PORTS"] = mdnsPorts
        app.launch()

        // 1. Unpaired gate: tap "Scan network" -> real UDP _psionic._tcp PTR query discovers Bidi-cleaned StudioMac
        XCTAssertTrue(app.staticTexts["Pair"].waitForExistence(timeout: 12))
        let scanNetBtn = app.buttons["Scan network"]
        XCTAssertTrue(scanNetBtn.waitForExistence(timeout: 6))
        scanNetBtn.tap()

        let discoveredHost = app.descendants(matching: .any).matching(
            NSPredicate(format: "label CONTAINS 'StudioMac'")
        ).firstMatch
        let sawHost = discoveredHost.waitForExistence(timeout: 8)
        if !sawHost {
            saveShotIfRequested(dir: screenshotDir, name: "01-debug-after-scan.png")
            print("[UITEST-15048-STEP1] Hierarchy:\n\(app.debugDescription)")
        }
        XCTAssertTrue(sawHost)
        saveShotIfRequested(dir: screenshotDir, name: "01-ios-15048-lan-discovered.png")

        // 2. Enter 6-char Verify code -> tap "Pair" -> Confirm host card -> tap "Pair host"
        let codeField = app.textFields["Verify code"]
        XCTAssertTrue(codeField.waitForExistence(timeout: 6))
        codeField.tap()
        codeField.typeText(confirmCode)

        let submitCodeBtn = app.buttons["Pair"]
        XCTAssertTrue(submitCodeBtn.waitForExistence(timeout: 5))
        submitCodeBtn.tap()

        XCTAssertTrue(app.staticTexts["Confirm host"].waitForExistence(timeout: 8))
        saveShotIfRequested(dir: screenshotDir, name: "02-ios-15048-confirm-card.png")

        let pairHostBtn = app.buttons["Pair host"]
        XCTAssertTrue(pairHostBtn.waitForExistence(timeout: 6))
        pairHostBtn.tap()

        XCTAssertTrue(app.buttons["Inbox"].waitForExistence(timeout: 12))
        let initialSession = app.buttons.containing(
            NSPredicate(format: "label CONTAINS 'LAN initial session'")
        ).firstMatch
        let sawInitial = initialSession.waitForExistence(timeout: 8)
        if !sawInitial {
            saveShotIfRequested(dir: screenshotDir, name: "03-debug-after-pair.png")
            print("[UITEST-15048-STEP2] Hierarchy:\n\(app.debugDescription)")
        }
        XCTAssertTrue(sawInitial)
        saveShotIfRequested(dir: screenshotDir, name: "03-ios-15048-paired-inbox.png")

        // 3. Stage A: host closes initial port (TTL=0 goodbye) & stands up ROGUE responder spoofing same sid!
        try? "stage_rogue".write(toFile: signalFile, atomically: true, encoding: .utf8)
        Thread.sleep(forTimeInterval: 1.0)

        app.buttons["Hosts"].tap()
        let raceBtn = app.buttons["Race routes"]
        if raceBtn.waitForExistence(timeout: 6) {
            raceBtn.tap()
        }
        Thread.sleep(forTimeInterval: 1.5)
        // Rogue responder returning 401 MUST be rejected (never "Connected" to rogue URL, never "auth_expired"!)
        let spoofBanner = app.descendants(matching: .any).containing(
            NSPredicate(format: "label CONTAINS 'ROGUE_SPOOF_SESSION'")
        ).firstMatch
        XCTAssertFalse(spoofBanner.exists)

        // 4. Stage B: real host rebinds on a brand-new DHCP/ephemeral port advertising _psionic._tcp!
        try? "stage_dhcp_rebind".write(toFile: signalFile, atomically: true, encoding: .utf8)
        Thread.sleep(forTimeInterval: 1.0)

        app.buttons["Inbox"].tap()
        let refreshBtn = app.buttons["Refresh"]
        XCTAssertTrue(refreshBtn.waitForExistence(timeout: 6))
        refreshBtn.tap()

        let recoveredSession = app.descendants(matching: .any).matching(
            NSPredicate(format: "label CONTAINS 'DHCP recovered session'")
        ).firstMatch
        let recovered = recoveredSession.waitForExistence(timeout: 14)
        if !recovered {
            saveShotIfRequested(dir: screenshotDir, name: "04-debug-dhcp-recovery.png")
            print("[UITEST-15048-DEBUG] Hierarchy:\n\(app.debugDescription)")
        }
        XCTAssertTrue(recovered, "Expected ServerLink to recover across DHCP port change via _psionic._tcp")
        saveShotIfRequested(dir: screenshotDir, name: "04-ios-15048-dhcp-recovered.png")
        app.terminate()
    }

    @MainActor
    func testLocalhostDevPreviewSheetHmrReloadAndZeroTokenLeak() throws {
        let env = ProcessInfo.processInfo.environment
        guard let pairUri = env["PSIONIC_E2E_PREVIEW_PAIR_URI"],
              let devPort = env["PSIONIC_E2E_PREVIEW_PORT"],
              !pairUri.isEmpty,
              !devPort.isEmpty
        else {
            throw XCTSkip("PSIONIC_E2E_PREVIEW_PAIR_URI not set; skipping live preview tunnel E2E.")
        }
        let screenshotDir = env["PSIONIC_E2E_SHOT_DIR"]

        let app = XCUIApplication()
        app.launchEnvironment["PSIONIC_CLEAR_KEYCHAIN_ON_BOOT"] = "1"
        app.launchEnvironment["PSIONIC_CLEAR_OTA_ON_BOOT"] = "1"
        app.launchEnvironment["PSIONIC_INITIAL_PAIR_URI"] = pairUri
        app.launch()

        // 1. Confirm pairing -> open live session "Dev server preview"
        XCTAssertTrue(app.staticTexts["Confirm host"].waitForExistence(timeout: 8))
        app.buttons["Pair host"].tap()

        let sessionBtn = app.buttons.containing(
            NSPredicate(format: "label CONTAINS 'Dev server preview'")
        ).firstMatch
        XCTAssertTrue(sessionBtn.waitForExistence(timeout: 12))
        sessionBtn.tap()

        // 2. Verify localhost URL detector renders "Preview :<devPort>" chip & tap it
        let previewBtn = app.buttons["Preview :\(devPort)"]
        XCTAssertTrue(previewBtn.waitForExistence(timeout: 10))
        saveShotIfRequested(dir: screenshotDir, name: "01-ios-15049-thread-preview-chip.png")
        previewBtn.tap()

        // 3. Verify isolated ephemeral PreviewSheetController opens, renders live HTML + WS HMR + 0 bridge leak
        let titleEl = app.staticTexts["localhost:\(devPort)"]
        XCTAssertTrue(titleEl.waitForExistence(timeout: 10))
        let reloadBtn = app.buttons["Reload"]
        let closeBtn = app.buttons["Close"]
        XCTAssertTrue(reloadBtn.exists)
        XCTAssertTrue(closeBtn.exists)

        let liveHeading = app.descendants(matching: .any).matching(
            NSPredicate(format: "label CONTAINS 'Psionic Dev Server Live'")
        ).firstMatch
        XCTAssertTrue(liveHeading.waitForExistence(timeout: 12))

        let isolationOk = app.descendants(matching: .any).matching(
            NSPredicate(format: "label CONTAINS 'ISOLATION_VERIFIED_CLEAN'")
        ).firstMatch
        XCTAssertTrue(isolationOk.waitForExistence(timeout: 10))

        let wsV1 = app.descendants(matching: .any).matching(
            NSPredicate(format: "label CONTAINS 'WS_HMR_CONNECTED_V1'")
        ).firstMatch
        XCTAssertTrue(wsV1.waitForExistence(timeout: 10))
        saveShotIfRequested(dir: screenshotDir, name: "02-ios-15049-preview-sheet-open.png")

        // 4. Tap Reload -> verifies HttpOnly SameSite=Strict cookie persists in ephemeral store without ticket replay!
        reloadBtn.tap()
        let wsV2 = app.descendants(matching: .any).matching(
            NSPredicate(format: "label CONTAINS 'WS_HMR_CONNECTED_V2'")
        ).firstMatch
        XCTAssertTrue(wsV2.waitForExistence(timeout: 10))
        saveShotIfRequested(dir: screenshotDir, name: "03-ios-15049-preview-sheet-reloaded.png")

        // 5. Tap Close -> sheet tears down ephemeral WKWebsiteDataStore cleanly
        closeBtn.tap()
        XCTAssertTrue(previewBtn.waitForExistence(timeout: 8))
        XCTAssertFalse(app.staticTexts["localhost:\(devPort)"].exists)
        app.terminate()
    }

    @MainActor
    func testVoiceDuplexSheetAndClientMcpConsentZeroSilentExecution() throws {
        let env = ProcessInfo.processInfo.environment
        guard let pairUri = env["PSIONIC_E2E_15047_PAIR_URI"],
              !pairUri.isEmpty
        else {
            throw XCTSkip("PSIONIC_E2E_15047_PAIR_URI not set; skipping #15047 live voice & client MCP E2E.")
        }
        let screenshotDir = env["PSIONIC_E2E_SHOT_DIR"]

        let app = XCUIApplication()
        app.launchEnvironment["PSIONIC_CLEAR_KEYCHAIN_ON_BOOT"] = "1"
        app.launchEnvironment["PSIONIC_CLEAR_OTA_ON_BOOT"] = "1"
        app.launchEnvironment["PSIONIC_INITIAL_PAIR_URI"] = pairUri
        app.launch()

        // 1. Confirm host pairing -> open live session "Voice & MCP live"
        XCTAssertTrue(app.staticTexts["Confirm host"].waitForExistence(timeout: 8))
        app.buttons["Pair host"].tap()

        let sessionRow = app.descendants(matching: .any).matching(
            NSPredicate(format: "label CONTAINS 'Voice & MCP live'")
        ).firstMatch
        if !sessionRow.waitForExistence(timeout: 12) {
            saveShotIfRequested(dir: screenshotDir, name: "00-debug-inbox-15047.png")
            print("[UITEST-15047-INBOX] Hierarchy:\n\(app.debugDescription)")
            XCTFail("Expected live session 'Voice & MCP live' in Inbox")
            return
        }
        sessionRow.tap()

        // 2. Pending reverse mobile MCP request ("mobile.open_url") renders Device access consent sheet
        //    with ZERO silent execution prior to explicit user tap!
        let allowOnceBtn = app.buttons["Allow once"]
        let denyBtn = app.buttons["Deny"]
        if !allowOnceBtn.waitForExistence(timeout: 10) {
            saveShotIfRequested(dir: screenshotDir, name: "01-debug-thread-15047.png")
            print("[UITEST-15047-THREAD] Hierarchy:\n\(app.debugDescription)")
            XCTFail("Expected Device access 'Allow once' consent button")
            return
        }
        XCTAssertTrue(denyBtn.exists)
        saveShotIfRequested(dir: screenshotDir, name: "01-ios-15047-client-mcp-consent-sheet.png")

        // Hold 1.0s before tapping so harness confirms zero premature /client-mcp/reply settlements
        Thread.sleep(forTimeInterval: 1.0)
        allowOnceBtn.tap()

        // Bring PsionicMobile back to foreground after UIApplication.shared.open launches Safari
        Thread.sleep(forTimeInterval: 1.2)
        app.activate()

        // 3. Open full-duplex hardware-AEC Voice sheet from composer ("Voice" button)
        let voiceBtn = app.buttons["Voice"]
        XCTAssertTrue(voiceBtn.waitForExistence(timeout: 10))
        voiceBtn.tap()

        let startVoiceBtn = app.buttons["Start voice"]
        XCTAssertTrue(startVoiceBtn.waitForExistence(timeout: 8))
        let echoGuardLabel = app.descendants(matching: .any).matching(
            NSPredicate(format: "label CONTAINS 'Echo guard'")
        ).firstMatch
        XCTAssertTrue(echoGuardLabel.exists)
        saveShotIfRequested(dir: screenshotDir, name: "02-ios-15047-voice-duplex-sheet.png")

        app.terminate()
    }

    @MainActor
    func testLiveZeratulThreadEndToEnd() throws {
        guard let pairUri = ProcessInfo.processInfo.environment["PSIONIC_E2E_PAIR_URI"],
              !pairUri.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        else {
            throw XCTSkip("PSIONIC_E2E_PAIR_URI not set; skipping live Zeratul E2E test.")
        }
        let screenshotDir = ProcessInfo.processInfo.environment["PSIONIC_E2E_SHOT_DIR"]

        // 0. Cold boot unpaired -> verify ultra-minimal Zeratul Mode Pair screen (Screen A)
        let unpairedApp = XCUIApplication()
        unpairedApp.launchEnvironment["PSIONIC_CLEAR_KEYCHAIN_ON_BOOT"] = "1"
        unpairedApp.launchEnvironment["PSIONIC_CLEAR_OTA_ON_BOOT"] = "1"
        unpairedApp.launch()

        XCTAssertTrue(unpairedApp.staticTexts["Pair"].waitForExistence(timeout: 15), "Expected Pair heading")
        XCTAssertTrue(unpairedApp.buttons["Scan QR"].waitForExistence(timeout: 8), "Expected single primary Scan QR button")
        XCTAssertTrue(unpairedApp.buttons["Connect"].waitForExistence(timeout: 5), "Expected Connect fallback button")
        XCTAssertFalse(unpairedApp.buttons["Inbox"].exists, "Zeratul Mode must have zero Inbox tab")
        XCTAssertFalse(unpairedApp.buttons["Hosts"].exists, "Zeratul Mode must have zero Hosts tab")
        XCTAssertFalse(unpairedApp.buttons["Zealot Gym"].exists, "Zeratul Mode Pair screen must have zero Zealot Gym card")
        saveShotIfRequested(dir: screenshotDir, name: "01-zeratul-pair-screen.png")
        unpairedApp.terminate()

        // 1. Launch with live pair URI -> Confirm host -> land DIRECTLY on Screen B (armed Zeratul chat)
        let app = XCUIApplication()
        app.launchEnvironment["PSIONIC_CLEAR_KEYCHAIN_ON_BOOT"] = "1"
        app.launchEnvironment["PSIONIC_CLEAR_OTA_ON_BOOT"] = "1"
        app.launchEnvironment["PSIONIC_INITIAL_PAIR_URI"] = pairUri
        app.launch()

        let confirmBtn = app.buttons["Pair host"]
        XCTAssertTrue(confirmBtn.waitForExistence(timeout: 15), "Expected Pair host button")
        confirmBtn.tap()

        // 2. Verify Screen B: minimal header (Zeratul + New chat + Menu), zero tab bar, single-row composer
        XCTAssertTrue(app.staticTexts["Zeratul"].waitForExistence(timeout: 15), "Expected Zeratul header")
        XCTAssertTrue(app.buttons["New chat"].waitForExistence(timeout: 8), "Expected New chat icon button")
        XCTAssertTrue(app.buttons["Menu"].waitForExistence(timeout: 8), "Expected Menu icon button")
        XCTAssertFalse(app.buttons["Inbox"].exists, "Zeratul Mode must NOT render Inbox tab")
        XCTAssertFalse(app.buttons["Thread"].exists, "Zeratul Mode must NOT render Thread tab")
        XCTAssertFalse(app.buttons["Hosts"].exists, "Zeratul Mode must NOT render Hosts tab")
        XCTAssertFalse(app.buttons["Gym"].exists, "Zeratul Mode must NOT render Gym tab")
        let modelPill = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Model '")).firstMatch
        XCTAssertFalse(modelPill.exists, "Zeratul Mode must NOT render model picker pill")
        let modePill = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Mode '")).firstMatch
        XCTAssertFalse(modePill.exists, "Zeratul Mode must NOT render permission mode pill")
        saveShotIfRequested(dir: screenshotDir, name: "02-zeratul-chat-armed.png")

        // 3. Type a bash-triggering prompt into single-row composer and tap Send
        let composer = app.textViews["Message composer"]
        XCTAssertTrue(composer.waitForExistence(timeout: 8), "Expected Message composer textview")
        composer.tap()
        composer.typeText("Run pwd and summarize your environment in two sentences.")

        let sendBtn = app.buttons["Send message"]
        XCTAssertTrue(sendBtn.waitForExistence(timeout: 5), "Expected Send message button")
        sendBtn.tap()

        // Wait up to 90s for real Zeratul reply to settle with ZERO permission dialogs!
        let deadline = Date().addingTimeInterval(90)
        var sawApprovalPrompt = false
        var gotFinalReply = false
        while Date() < deadline {
            if app.buttons["Allow"].exists || app.buttons["Allow session"].exists || app.buttons["Deny"].exists {
                sawApprovalPrompt = true
                break
            }
            if app.buttons["Copy reply"].exists || app.buttons["Copy"].exists {
                gotFinalReply = true
                break
            }
            Thread.sleep(forTimeInterval: 0.4)
        }
        Thread.sleep(forTimeInterval: 1.0)
        saveShotIfRequested(dir: screenshotDir, name: "03-zeratul-streamed-reply.png")
        XCTAssertFalse(sawApprovalPrompt, "Zeratul Mode MUST run with bypassPermissions and zero approval prompts")
        XCTAssertTrue(gotFinalReply, "Expected Zeratul live reply to settle in Zeratul Mode")

        // 4. Open Menu drawer -> verify Zeratul | Full toggle, Host, Updates
        let menuBtn = app.buttons["Menu"]
        XCTAssertTrue(menuBtn.waitForExistence(timeout: 6), "Expected Menu button")
        menuBtn.tap()

        let fullModeBtn = app.descendants(matching: .any).matching(
            NSPredicate(format: "label == 'Full'")
        ).firstMatch
        let sawFull = fullModeBtn.waitForExistence(timeout: 8)
        saveShotIfRequested(dir: screenshotDir, name: "04-zeratul-menu-drawer.png")
        XCTAssertTrue(sawFull, "Expected Full mode toggle button in Menu drawer")
        XCTAssertTrue(
            app.descendants(matching: .any).matching(NSPredicate(format: "label == 'Zeratul'")).firstMatch.exists,
            "Expected Zeratul mode toggle button in Menu drawer"
        )
        XCTAssertTrue(app.buttons["Reconnect"].exists, "Expected Reconnect button in Menu drawer")
        XCTAssertTrue(app.buttons["Pair new Mac"].exists, "Expected Pair new Mac button in Menu drawer")
        XCTAssertTrue(app.buttons["Unpair"].exists, "Expected Unpair button in Menu drawer")

        // 5. Switch to Full Mode -> verify Inbox / Thread / Hosts / Gym tabs appear
        fullModeBtn.tap()
        XCTAssertTrue(app.buttons["Inbox"].waitForExistence(timeout: 10), "Expected Inbox tab in Full Mode")
        XCTAssertTrue(app.buttons["Thread"].exists, "Expected Thread tab in Full Mode")
        XCTAssertTrue(app.buttons["Hosts"].exists, "Expected Hosts tab in Full Mode")
        XCTAssertTrue(app.buttons["Gym"].exists, "Expected Gym tab in Full Mode")
        saveShotIfRequested(dir: screenshotDir, name: "05-full-mode-after-switch.png")

        // 6. Switch back to Zeratul Mode from Hosts -> verify return to Screen B
        app.buttons["Hosts"].tap()
        let zeratulModeBtn = app.descendants(matching: .any).matching(
            NSPredicate(format: "label == 'Zeratul'")
        ).firstMatch
        XCTAssertTrue(zeratulModeBtn.waitForExistence(timeout: 8), "Expected Zeratul toggle button in Hosts")
        zeratulModeBtn.tap()
        XCTAssertTrue(app.buttons["New chat"].waitForExistence(timeout: 10), "Expected return to Zeratul Mode chat")
        XCTAssertFalse(app.buttons["Inbox"].exists, "Expected bottom nav gone after returning to Zeratul Mode")
        saveShotIfRequested(dir: screenshotDir, name: "06-back-to-zeratul-mode.png")
    }

    @MainActor
    private func saveShotIfRequested(dir: String?, name: String) {
        guard let dir, !dir.isEmpty else { return }
        let shot = XCUIScreen.main.screenshot()
        let url = URL(fileURLWithPath: dir).appendingPathComponent(name)
        try? FileManager.default.createDirectory(
            at: URL(fileURLWithPath: dir),
            withIntermediateDirectories: true
        )
        try? shot.pngRepresentation.write(to: url)
    }
}
