#pragma once

#include <atomic>
#include <functional>
#include <memory>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

namespace psionic {

struct ZeratulServiceReg {
    std::string url;
    std::string token;
    int pid = 0;
    std::string version;
};

struct ZeratulStackStatus {
    bool daemonConnected = false;
    std::string daemonUrl;
    int daemonPid = 0;
    std::string daemonVersion;
    bool qwen4WarmOn8093 = false;
    bool qwen4Contested = false;
    std::string qwen4Backend;
    std::string qwen4BusyDetail;
    bool zealotGateReadyOn8094 = false;
    int zealotCartridgeCount = 0;
    bool dragoonReadyOn8095 = false;
    bool dragoonCompactLoaded = false;
    bool dragoonApplyLoaded = false;
    std::string lastSystemOneSummary;
};

struct ZeratulSessionSummary {
    std::string id;
    std::string title;
    std::string status;
    std::string model;
    std::string provider;
    std::string cwd;
    std::string permissionMode;
    std::string updatedAt;
    int turns = 0;
    int latestSeq = 0;
};

// Lightweight JSON helpers (no external dependency)
std::string jsonEscape(const std::string &s);
bool jsonGetString(const std::string &json, const std::string &key, std::string &out);
bool jsonGetInt(const std::string &json, const std::string &key, int &out);
bool jsonGetDouble(const std::string &json, const std::string &key, double &out);
bool jsonGetBool(const std::string &json, const std::string &key, bool &out);
bool jsonGetObject(const std::string &json, const std::string &key, std::string &out);

class ZeratulClient {
public:
    ZeratulClient();
    ~ZeratulClient();

    ZeratulStackStatus probeStackStatus();
    bool ensureDaemonConnected(bool allowAutostart, ZeratulServiceReg &outReg, std::string &outError);
    bool createSession(
        const std::string &cwd,
        const std::string &permissionMode,
        ZeratulSessionSummary &outSession,
        std::string &outError
    );
    std::vector<ZeratulSessionSummary> listSessions(int limit = 8);
    bool sendPrompt(
        const std::string &sessionId,
        const std::string &prompt,
        const std::string &permissionMode,
        std::string &outError
    );
    bool abortTurn(const std::string &sessionId);
    bool settleApproval(const std::string &sessionId, const std::string &approvalId, const std::string &decision);
    bool removeSession(const std::string &sessionId);

    // Start background SSE stream for daemon session log
    void startLogStream(
        const std::string &sessionId,
        int afterSeq,
        std::function<void(const std::string &)> onEventJson,
        std::function<void(bool ok)> onDisconnect
    );
    void stopLogStream();

    // Direct local CUDA fallback streaming against http://127.0.0.1:8093/v1/chat/completions
    void startDirectLocalChatStream(
        const std::string &prompt,
        std::function<void(const std::string &delta)> onDelta,
        std::function<void(const std::string &reasoningDelta)> onReasoning,
        std::function<void(bool ok, const std::string &err, double ttftMs, double elapsedMs, int outTokens)> onDone
    );
    void stopDirectStream();

private:
    struct HttpResult {
        long status = 0;
        std::string body;
        std::string error;
    };

    std::string resolveServiceJsonPath() const;
    bool readServiceRegFromDisk(ZeratulServiceReg &outReg) const;
    bool checkDaemonHealth(const ZeratulServiceReg &reg);
    bool autostartDaemon();
    HttpResult httpRequest(
        const std::string &method,
        const std::string &url,
        const std::string &bearerToken,
        const std::string &jsonBody,
        long timeoutSec
    );

    mutable std::mutex regMu_;
    ZeratulServiceReg cachedReg_{};
    bool hasCachedReg_ = false;

    std::atomic<bool> stopSse_{false};
    std::thread sseThread_;

    std::atomic<bool> stopDirect_{false};
    std::thread directThread_;
};

} // namespace psionic
