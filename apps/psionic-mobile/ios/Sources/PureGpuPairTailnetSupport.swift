import Foundation
import UIKit

// MARK: - Tailnet Zero-Code Auto-Discovery & Fallback Support (`PureGpuPairViewController`)

extension PureGpuPairViewController {
    func finishAutoPairedHost(_ host: [String: Any]) {
        UINotificationFeedbackGenerator().notificationOccurred(.success)
        isBusy = false
        statusMessage = nil
        statusIsError = false
        isTransitioningOut = true
        activeWaveStart = CACurrentMediaTime()
        exitStartTime = CACurrentMediaTime()
        wakeRenderLoop()
        let delay: TimeInterval = reducedMotion ? 0.08 : 0.25
        DispatchQueue.main.asyncAfter(deadline: .now() + delay) { [weak self] in
            self?.onPairCompleted?(host)
        }
    }

    func attemptTailnetAutoConnect() {
        Task { @MainActor [weak self] in
            guard let self,
                  self.pairState.mode == CUI3D_PAIR_MODE_HOME,
                  !self.isBusy,
                  !self.isTransitioningOut
            else { return }
            self.statusMessage = "Checking tailnet..."
            self.statusIsError = false
            self.stepCoaxSlabAndSyncAirlocks(dt: 1.0 / 240.0)
            self.wakeRenderLoop()

            let found = await self.serverLink.autoDiscoverTailnetAndLanHosts(timeoutMs: 1800)
            guard self.pairState.mode == CUI3D_PAIR_MODE_HOME,
                  !self.isBusy,
                  !self.isTransitioningOut
            else { return }

            for item in found {
                self.discoveredTailnetUrlsById[item.record.serverId] = item.tailnetUrls
                guard item.tailnetAdmitted else { continue }
                let urls = item.tailnetUrls.isEmpty ? [item.record.url] : item.tailnetUrls
                for u in urls {
                    let res = await self.serverLink.tryTailnetPair(baseUrl: u, deviceName: nil)
                    if let pairedHost = res.host {
                        self.finishAutoPairedHost(pairedHost)
                        return
                    }
                }
            }
            if self.statusMessage == "Checking tailnet..." {
                self.statusMessage = nil
                self.stepCoaxSlabAndSyncAirlocks(dt: 1.0 / 240.0)
                self.wakeRenderLoop()
            }
        }
    }

    func connectDiscoveredHost(_ host: DiscoveredLanHostRecord) {
        let tsUrls = discoveredTailnetUrlsById[host.serverId] ?? []
        let candidates = tsUrls + [host.url]
        tryTailnetThenFallbackToCode(candidateUrls: candidates, hostUrl: host.url, hostName: host.hostName)
    }

    func tryTailnetThenFallbackToCode(candidateUrls: [String], hostUrl: String, hostName: String) {
        isBusy = true
        statusMessage = "Connecting over tailnet..."
        statusIsError = false
        stepCoaxSlabAndSyncAirlocks(dt: 1.0 / 240.0)
        wakeRenderLoop()

        Task { @MainActor [weak self] in
            guard let self else { return }
            var seen = Set<String>()
            for rawUrl in candidateUrls {
                let clean = rawUrl.trimmingCharacters(in: .whitespacesAndNewlines)
                    .replacingOccurrences(of: "/+$", with: "", options: .regularExpression)
                guard !clean.isEmpty, seen.insert(clean).inserted else { continue }
                let res = await self.serverLink.tryTailnetPair(baseUrl: clean, deviceName: nil)
                if let pairedHost = res.host {
                    self.finishAutoPairedHost(pairedHost)
                    return
                }
            }
            self.isBusy = false
            self.statusMessage = nil
            self.statusIsError = false
            self.enterPairingCodeMode(hostUrl: hostUrl, hostName: hostName)
        }
    }

    func runLanDiscovery() {
        isBusy = true
        statusMessage = "Scanning tailnet & local..."
        statusIsError = false
        pairState.mode = CUI3D_PAIR_MODE_LAN_RESULTS
        hiddenInputField.isHidden = true
        stepCoaxSlabAndSyncAirlocks(dt: 1.0 / 240.0)
        wakeRenderLoop()

        Task { @MainActor [weak self] in
            guard let self else { return }
            let found = await self.serverLink.autoDiscoverTailnetAndLanHosts(timeoutMs: 2500)
            self.discoveredHosts = found.map { $0.record }
            self.discoveredTailnetUrlsById = Dictionary(
                uniqueKeysWithValues: found.map { ($0.record.serverId, $0.tailnetUrls) }
            )
            if let singleAdmitted = found.filter({ $0.tailnetAdmitted }).first,
               found.filter({ $0.tailnetAdmitted }).count == 1
            {
                let urls = singleAdmitted.tailnetUrls.isEmpty ? [singleAdmitted.record.url] : singleAdmitted.tailnetUrls
                for u in urls {
                    let res = await self.serverLink.tryTailnetPair(baseUrl: u, deviceName: nil)
                    if let pairedHost = res.host {
                        self.finishAutoPairedHost(pairedHost)
                        return
                    }
                }
            }
            self.isBusy = false
            self.statusMessage = found.isEmpty ? "No Macs found on tailnet or LAN" : nil
            self.statusIsError = false
            self.stepCoaxSlabAndSyncAirlocks(dt: 1.0 / 240.0)
            self.wakeRenderLoop()
        }
    }
}
