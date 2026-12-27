#include "ZeratulClient.hpp"

#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <sstream>
#include <unistd.h>

#include <curl/curl.h>

namespace psionic {

// ---------------------------------------------------------------------------
// Minimal, Solid JSON Extraction Helpers
// ---------------------------------------------------------------------------

std::string jsonEscape(const std::string &s) {
    std::string out;
    out.reserve(s.size() + 16);
    for (unsigned char c : s) {
        switch (c) {
            case '"':  out += "\\\""; break;
            case '\\': out += "\\\\"; break;
            case '\b': out += "\\b"; break;
            case '\f': out += "\\f"; break;
            case '\n': out += "\\n"; break;
            case '\r': out += "\\r"; break;
            case '\t': out += "\\t"; break;
            default:
                if (c < 0x20) {
                    char buf[8];
                    std::snprintf(buf, sizeof(buf), "\\u%04x", c);
                    out += buf;
                } else {
                    out.push_back(static_cast<char>(c));
                }
        }
    }
    return out;
}

static size_t skipWs(const std::string &s, size_t i) {
    while (i < s.size() && (s[i] == ' ' || s[i] == '\t' || s[i] == '\n' || s[i] == '\r')) ++i;
    return i;
}

// Find `"key"` at top-level of a JSON object (or shallow match), returning index of value start.
static size_t findJsonKeyValue(const std::string &json, const std::string &key) {
    std::string needle = "\"" + key + "\"";
    size_t i = skipWs(json, 0);
    if (i >= json.size() || json[i] != '{') return std::string::npos;
    ++i;
    int depth = 1;
    bool inStr = false;
    while (i < json.size() && depth > 0) {
        char c = json[i];
        if (inStr) {
            if (c == '\\') { i += 2; continue; }
            if (c == '"') inStr = false;
            ++i;
            continue;
        }
        if (c == '"') {
            if (depth == 1) {
                size_t start = i;
                ++i;
                while (i < json.size()) {
                    if (json[i] == '\\') { i += 2; continue; }
                    if (json[i] == '"') { ++i; break; }
                    ++i;
                }
                size_t afterKey = skipWs(json, i);
                if (afterKey < json.size() && json[afterKey] == ':') {
                    if (json.compare(start, i - start, needle) == 0) {
                        return skipWs(json, afterKey + 1);
                    }
                    i = afterKey + 1;
                    continue;
                }
                continue;
            } else {
                inStr = true;
                ++i;
                continue;
            }
        }
        if (c == '{' || c == '[') ++depth;
        else if (c == '}' || c == ']') --depth;
        ++i;
    }
    return std::string::npos;
}

static void appendUtf8(std::string &out, uint32_t cp) {
    if (cp < 0x80) {
        out.push_back(static_cast<char>(cp));
    } else if (cp < 0x800) {
        out.push_back(static_cast<char>(0xC0 | (cp >> 6)));
        out.push_back(static_cast<char>(0x80 | (cp & 0x3F)));
    } else if (cp < 0x10000) {
        out.push_back(static_cast<char>(0xE0 | (cp >> 12)));
        out.push_back(static_cast<char>(0x80 | ((cp >> 6) & 0x3F)));
        out.push_back(static_cast<char>(0x80 | (cp & 0x3F)));
    } else {
        out.push_back(static_cast<char>(0xF0 | (cp >> 18)));
        out.push_back(static_cast<char>(0x80 | ((cp >> 12) & 0x3F)));
        out.push_back(static_cast<char>(0x80 | ((cp >> 6) & 0x3F)));
        out.push_back(static_cast<char>(0x80 | (cp & 0x3F)));
    }
}

bool jsonGetString(const std::string &json, const std::string &key, std::string &out) {
    size_t pos = findJsonKeyValue(json, key);
    if (pos == std::string::npos || pos >= json.size() || json[pos] != '"') return false;
    ++pos;
    out.clear();
    while (pos < json.size()) {
        char c = json[pos++];
        if (c == '"') return true;
        if (c == '\\' && pos < json.size()) {
            char e = json[pos++];
            switch (e) {
                case '"': out.push_back('"'); break;
                case '\\': out.push_back('\\'); break;
                case '/': out.push_back('/'); break;
                case 'b': out.push_back('\b'); break;
                case 'f': out.push_back('\f'); break;
                case 'n': out.push_back('\n'); break;
                case 'r': out.push_back('\r'); break;
                case 't': out.push_back('\t'); break;
                case 'u':
                    if (pos + 4 <= json.size()) {
                        unsigned int val = 0;
                        if (std::sscanf(json.substr(pos, 4).c_str(), "%x", &val) == 1) {
                            appendUtf8(out, val);
                        }
                        pos += 4;
                    }
                    break;
                default: out.push_back(e); break;
            }
        } else {
            out.push_back(c);
        }
    }
    return false;
}

bool jsonGetDouble(const std::string &json, const std::string &key, double &out) {
    size_t pos = findJsonKeyValue(json, key);
    if (pos == std::string::npos || pos >= json.size()) return false;
    const char *start = json.c_str() + pos;
    char *end = nullptr;
    double v = std::strtod(start, &end);
    if (end == start) return false;
    out = v;
    return true;
}

bool jsonGetInt(const std::string &json, const std::string &key, int &out) {
    double d = 0.0;
    if (!jsonGetDouble(json, key, d)) return false;
    out = static_cast<int>(d);
    return true;
}

bool jsonGetBool(const std::string &json, const std::string &key, bool &out) {
    size_t pos = findJsonKeyValue(json, key);
    if (pos == std::string::npos) return false;
    if (json.compare(pos, 4, "true") == 0) { out = true; return true; }
    if (json.compare(pos, 5, "false") == 0) { out = false; return true; }
    return false;
}

bool jsonGetObject(const std::string &json, const std::string &key, std::string &out) {
    size_t pos = findJsonKeyValue(json, key);
    if (pos == std::string::npos || pos >= json.size() || json[pos] != '{') return false;
    size_t start = pos;
    int depth = 0;
    bool inStr = false;
    while (pos < json.size()) {
        char c = json[pos];
        if (inStr) {
            if (c == '\\') { pos += 2; continue; }
            if (c == '"') inStr = false;
            ++pos;
            continue;
        }
        if (c == '"') { inStr = true; ++pos; continue; }
        if (c == '{') ++depth;
        else if (c == '}') {
            --depth;
            if (depth == 0) {
                out = json.substr(start, pos - start + 1);
                return true;
            }
        }
        ++pos;
    }
    return false;
}

// ---------------------------------------------------------------------------
// libcurl HTTP + SSE Implementation
// ---------------------------------------------------------------------------

static size_t curlWriteToString(void *ptr, size_t size, size_t nmemb, void *userdata) {
    auto *out = static_cast<std::string *>(userdata);
    out->append(static_cast<const char *>(ptr), size * nmemb);
    return size * nmemb;
}

ZeratulClient::ZeratulClient() {
    static std::once_flag once;
    std::call_once(once, []() { curl_global_init(CURL_GLOBAL_DEFAULT); });
}

ZeratulClient::~ZeratulClient() {
    stopLogStream();
    stopDirectStream();
}

std::string ZeratulClient::resolveServiceJsonPath() const {
    if (const char *envDir = std::getenv("PSIONIC_DAEMON_DIR")) {
        if (*envDir) return std::string(envDir) + "/service.json";
    }
    const char *home = std::getenv("HOME");
    std::string h = home ? home : "/tmp";
    return h + "/.openagents/psionic-code/service.json";
}

bool ZeratulClient::readServiceRegFromDisk(ZeratulServiceReg &outReg) const {
    std::ifstream ifs(resolveServiceJsonPath());
    if (!ifs.is_open()) return false;
    std::stringstream ss;
    ss << ifs.rdbuf();
    std::string raw = ss.str();

    std::string url, token, ver;
    int pid = 0;
    if (!jsonGetString(raw, "url", url) || url.empty()) return false;
    if (!jsonGetString(raw, "token", token) || token.empty()) return false;
    jsonGetInt(raw, "pid", pid);
    jsonGetString(raw, "version", ver);
    while (!url.empty() && url.back() == '/') url.pop_back();

    outReg.url = url;
    outReg.token = token;
    outReg.pid = pid;
    outReg.version = ver;
    return true;
}

ZeratulClient::HttpResult ZeratulClient::httpRequest(
    const std::string &method,
    const std::string &url,
    const std::string &bearerToken,
    const std::string &jsonBody,
    long timeoutSec
) {
    HttpResult res;
    CURL *curl = curl_easy_init();
    if (!curl) {
        res.error = "curl_easy_init failed";
        return res;
    }

    struct curl_slist *headers = nullptr;
    if (!bearerToken.empty()) {
        std::string auth = "Authorization: Bearer " + bearerToken;
        headers = curl_slist_append(headers, auth.c_str());
    }
    if (!jsonBody.empty() || method == "POST") {
        headers = curl_slist_append(headers, "Content-Type: application/json");
    }

    curl_easy_setopt(curl, CURLOPT_URL, url.c_str());
    curl_easy_setopt(curl, CURLOPT_NOSIGNAL, 1L);
    curl_easy_setopt(curl, CURLOPT_CONNECTTIMEOUT, 2L);
    curl_easy_setopt(curl, CURLOPT_TIMEOUT, timeoutSec);
    curl_easy_setopt(curl, CURLOPT_WRITEFUNCTION, curlWriteToString);
    curl_easy_setopt(curl, CURLOPT_WRITEDATA, &res.body);
    if (headers) curl_easy_setopt(curl, CURLOPT_HTTPHEADER, headers);

    if (method == "POST") {
        curl_easy_setopt(curl, CURLOPT_POST, 1L);
        curl_easy_setopt(curl, CURLOPT_POSTFIELDS, jsonBody.c_str());
        curl_easy_setopt(curl, CURLOPT_POSTFIELDSIZE, static_cast<long>(jsonBody.size()));
    } else if (method == "DELETE") {
        curl_easy_setopt(curl, CURLOPT_CUSTOMREQUEST, "DELETE");
    }

    CURLcode code = curl_easy_perform(curl);
    if (code == CURLE_OK) {
        curl_easy_getinfo(curl, CURLINFO_RESPONSE_CODE, &res.status);
    } else {
        res.error = curl_easy_strerror(code);
    }

    if (headers) curl_slist_free_all(headers);
    curl_easy_cleanup(curl);
    return res;
}

bool ZeratulClient::checkDaemonHealth(const ZeratulServiceReg &reg) {
    if (reg.url.empty() || reg.token.empty()) return false;
    auto r = httpRequest("GET", reg.url + "/api/health", reg.token, "", 2);
    return r.status >= 200 && r.status < 300;
}

bool ZeratulClient::autostartDaemon() {
    namespace fs = std::filesystem;
    const char *home = std::getenv("HOME");
    std::string h = home ? home : "";

    std::vector<std::string> candidates = {
        h + "/.local/share/mise/shims/psionic-code",
        h + "/.openagents/bin/psionic-code",
        "/usr/local/bin/psionic-code",
        "/usr/bin/psionic-code",
    };

    std::string cmd;
    for (const auto &c : candidates) {
        std::error_code ec;
        if (!c.empty() && fs::exists(c, ec) && access(c.c_str(), X_OK) == 0) {
            cmd = "nohup \"" + c + "\" daemon start --json </dev/null >/dev/null 2>&1 &";
            break;
        }
    }
    if (cmd.empty()) {
        cmd = "nohup psionic-code daemon start --json </dev/null >/dev/null 2>&1 &";
    }
    int rc = std::system(cmd.c_str());
    return rc == 0;
}

bool ZeratulClient::ensureDaemonConnected(bool allowAutostart, ZeratulServiceReg &outReg, std::string &outError) {
    {
        std::lock_guard<std::mutex> lk(regMu_);
        if (hasCachedReg_ && checkDaemonHealth(cachedReg_)) {
            outReg = cachedReg_;
            return true;
        }
    }
    ZeratulServiceReg disk;
    if (readServiceRegFromDisk(disk) && checkDaemonHealth(disk)) {
        std::lock_guard<std::mutex> lk(regMu_);
        cachedReg_ = disk;
        hasCachedReg_ = true;
        outReg = disk;
        return true;
    }
    if (!allowAutostart) {
        outError = "Local Psionic Code daemon offline (~/.openagents/psionic-code/service.json)";
        return false;
    }
    autostartDaemon();
    for (int i = 0; i < 20; ++i) {
        if (readServiceRegFromDisk(disk) && checkDaemonHealth(disk)) {
            std::lock_guard<std::mutex> lk(regMu_);
            cachedReg_ = disk;
            hasCachedReg_ = true;
            outReg = disk;
            return true;
        }
        std::this_thread::sleep_for(std::chrono::milliseconds(200));
    }
    outError = "Timed out starting local Psionic Code daemon";
    return false;
}

ZeratulStackStatus ZeratulClient::probeStackStatus() {
    ZeratulStackStatus st{};
    ZeratulServiceReg reg;
    std::string err;
    if (ensureDaemonConnected(false, reg, err)) {
        st.daemonConnected = true;
        st.daemonUrl = reg.url;
        st.daemonPid = reg.pid;
        st.daemonVersion = reg.version;
    }

    // :8093 Qwen4 CUDA/Metal serve
    {
        auto r = httpRequest("GET", "http://127.0.0.1:8093/health", "", "", 1);
        std::string statusStr;
        if (r.status == 200 && jsonGetString(r.body, "status", statusStr) && statusStr == "ok") {
            st.qwen4WarmOn8093 = true;
            jsonGetString(r.body, "backend", st.qwen4Backend);
            bool busy = false, svMu = false, draining = false;
            int maxSlots = 1, activeSlots = 0, queued = 0;
            jsonGetBool(r.body, "engine_busy", busy);
            jsonGetBool(r.body, "sv_mu_held", svMu);
            jsonGetBool(r.body, "draining", draining);
            jsonGetInt(r.body, "max_slots", maxSlots);
            jsonGetInt(r.body, "active_slots", activeSlots);
            jsonGetInt(r.body, "queued_requests", queued);
            if (draining) { st.qwen4Contested = true; st.qwen4BusyDetail = "draining"; }
            else if (busy || svMu) { st.qwen4Contested = true; st.qwen4BusyDetail = "engine busy"; }
            else if (queued > 0) { st.qwen4Contested = true; st.qwen4BusyDetail = std::to_string(queued) + " queued"; }
            else if (activeSlots >= std::max(1, maxSlots)) { st.qwen4Contested = true; st.qwen4BusyDetail = "slots full"; }
        }
    }

    // :8094 Zealot Gate
    {
        auto r = httpRequest("GET", "http://127.0.0.1:8094/health", "", "", 1);
        std::string statusStr;
        if (r.status == 200 && jsonGetString(r.body, "status", statusStr) && statusStr == "ok") {
            st.zealotGateReadyOn8094 = true;
            int cnt = 0;
            if (jsonGetInt(r.body, "cartridge_count", cnt)) {
                st.zealotCartridgeCount = cnt;
            } else {
                st.zealotCartridgeCount = 8;
            }
        }
    }

    // :8095 Dragoon
    {
        auto r = httpRequest("GET", "http://127.0.0.1:8095/health", "", "", 1);
        std::string svc, statusStr;
        bool okBool = false;
        if (r.status == 200 &&
            jsonGetString(r.body, "service", svc) && svc == "psionic-dragoon-serve" &&
            ((jsonGetBool(r.body, "ok", okBool) && okBool) || (jsonGetString(r.body, "status", statusStr) && statusStr == "ok"))) {
            st.dragoonReadyOn8095 = true;
            std::string modelsObj;
            if (jsonGetObject(r.body, "models", modelsObj)) {
                std::string compactObj, applyObj;
                if (jsonGetObject(modelsObj, "compact", compactObj)) {
                    jsonGetBool(compactObj, "loaded", st.dragoonCompactLoaded);
                }
                if (jsonGetObject(modelsObj, "apply", applyObj)) {
                    jsonGetBool(applyObj, "loaded", st.dragoonApplyLoaded);
                }
            }
        }
    }

    return st;
}

bool ZeratulClient::createSession(
    const std::string &cwd,
    const std::string &permissionMode,
    ZeratulSessionSummary &outSession,
    std::string &outError
) {
    ZeratulServiceReg reg;
    if (!ensureDaemonConnected(true, reg, outError)) return false;

    std::string body =
        "{\"title\":\"Psionic Desktop · Zeratul\","
        "\"cwd\":\"" + jsonEscape(cwd) + "\","
        "\"model\":\"psionic/zeratul\","
        "\"executionStrategy\":\"zeratul-crafted\","
        "\"permissionMode\":\"" + jsonEscape(permissionMode) + "\","
        "\"reasoningEffort\":\"auto\"}";

    auto r = httpRequest("POST", reg.url + "/api/session", reg.token, body, 45);
    if (r.status < 200 || r.status >= 300) {
        // Fallback to local/pq4a if daemon doesn't know psionic/zeratul alias yet
        std::string body2 =
            "{\"title\":\"Psionic Desktop · Local PQ4A\","
            "\"cwd\":\"" + jsonEscape(cwd) + "\","
            "\"model\":\"local/pq4a\","
            "\"permissionMode\":\"" + jsonEscape(permissionMode) + "\"}";
        r = httpRequest("POST", reg.url + "/api/session", reg.token, body2, 45);
        if (r.status < 200 || r.status >= 300) {
            outError = "Create session HTTP " + std::to_string(r.status) + ": " + r.body.substr(0, 160);
            return false;
        }
    }

    std::string id;
    if (!jsonGetString(r.body, "id", id) && !jsonGetString(r.body, "sessionID", id)) {
        outError = "Session response missing id";
        return false;
    }
    outSession.id = id;
    if (!jsonGetString(r.body, "title", outSession.title)) outSession.title = "Zeratul Session";
    if (!jsonGetString(r.body, "status", outSession.status)) outSession.status = "idle";
    if (!jsonGetString(r.body, "model", outSession.model)) outSession.model = "psionic/zeratul";
    if (!jsonGetString(r.body, "provider", outSession.provider)) outSession.provider = "psionic-local";
    if (!jsonGetString(r.body, "cwd", outSession.cwd)) outSession.cwd = cwd;
    if (!jsonGetString(r.body, "permissionMode", outSession.permissionMode)) outSession.permissionMode = permissionMode;
    jsonGetInt(r.body, "latestSeq", outSession.latestSeq);
    return true;
}

std::vector<ZeratulSessionSummary> ZeratulClient::listSessions(int limit) {
    std::vector<ZeratulSessionSummary> out;
    ZeratulServiceReg reg;
    std::string err;
    if (!ensureDaemonConnected(false, reg, err)) return out;
    auto r = httpRequest("GET", reg.url + "/api/session", reg.token, "", 5);
    if (r.status < 200 || r.status >= 300) return out;

    size_t arrPos = r.body.find("\"sessions\"");
    if (arrPos == std::string::npos) return out;
    arrPos = r.body.find('[', arrPos);
    if (arrPos == std::string::npos) return out;

    size_t pos = arrPos + 1;
    while (pos < r.body.size() && static_cast<int>(out.size()) < limit) {
        pos = r.body.find('{', pos);
        if (pos == std::string::npos) break;
        size_t start = pos;
        int depth = 0;
        bool inStr = false;
        while (pos < r.body.size()) {
            char c = r.body[pos];
            if (inStr) {
                if (c == '\\') { pos += 2; continue; }
                if (c == '"') inStr = false;
                ++pos;
                continue;
            }
            if (c == '"') { inStr = true; ++pos; continue; }
            if (c == '{') ++depth;
            else if (c == '}') {
                --depth;
                if (depth == 0) {
                    std::string obj = r.body.substr(start, pos - start + 1);
                    ZeratulSessionSummary s{};
                    if (jsonGetString(obj, "id", s.id) || jsonGetString(obj, "sessionID", s.id)) {
                        if (!jsonGetString(obj, "title", s.title) || s.title.empty()) s.title = "Zeratul Session";
                        if (!jsonGetString(obj, "status", s.status)) s.status = "idle";
                        if (!jsonGetString(obj, "model", s.model)) s.model = "psionic/zeratul";
                        if (!jsonGetString(obj, "provider", s.provider)) s.provider = "psionic-local";
                        jsonGetString(obj, "cwd", s.cwd);
                        if (!jsonGetString(obj, "permissionMode", s.permissionMode)) s.permissionMode = "bypassPermissions";
                        jsonGetInt(obj, "turns", s.turns);
                        jsonGetInt(obj, "latestSeq", s.latestSeq);
                        out.push_back(std::move(s));
                    }
                    ++pos;
                    break;
                }
            }
            ++pos;
        }
    }
    return out;
}

bool ZeratulClient::sendPrompt(
    const std::string &sessionId,
    const std::string &prompt,
    const std::string &permissionMode,
    std::string &outError
) {
    ZeratulServiceReg reg;
    if (!ensureDaemonConnected(true, reg, outError)) return false;

    static std::atomic<uint64_t> counter{1};
    std::string msgId = "msg_linux_" + std::to_string(counter.fetch_add(1));
    std::string body =
        "{\"prompt\":\"" + jsonEscape(prompt) + "\","
        "\"clientMessageId\":\"" + msgId + "\","
        "\"metadata\":{\"clientMessageId\":\"" + msgId + "\","
        "\"source\":\"psionic-desktop\","
        "\"model\":\"psionic/zeratul\","
        "\"permissionMode\":\"" + jsonEscape(permissionMode) + "\"}}";

    auto r = httpRequest("POST", reg.url + "/api/session/" + sessionId + "/prompt", reg.token, body, 60);
    if (r.status >= 200 && r.status < 300) return true;
    outError = "Send prompt HTTP " + std::to_string(r.status) + ": " + r.body.substr(0, 160);
    return false;
}

bool ZeratulClient::abortTurn(const std::string &sessionId) {
    ZeratulServiceReg reg;
    std::string err;
    if (!ensureDaemonConnected(false, reg, err)) return false;
    auto r = httpRequest("POST", reg.url + "/api/session/" + sessionId + "/abort", reg.token, "{}", 5);
    return r.status >= 200 && r.status < 300;
}

bool ZeratulClient::settleApproval(const std::string &sessionId, const std::string &approvalId, const std::string &decision) {
    ZeratulServiceReg reg;
    std::string err;
    if (!ensureDaemonConnected(false, reg, err)) return false;
    std::string body = "{\"decision\":\"" + jsonEscape(decision) + "\",\"source\":\"psionic-desktop\"}";
    auto r = httpRequest("POST", reg.url + "/api/session/" + sessionId + "/approval/" + approvalId, reg.token, body, 10);
    return (r.status >= 200 && r.status < 300) || r.status == 409;
}

bool ZeratulClient::removeSession(const std::string &sessionId) {
    ZeratulServiceReg reg;
    std::string err;
    if (!ensureDaemonConnected(false, reg, err)) return false;
    auto r = httpRequest("DELETE", reg.url + "/api/session/" + sessionId, reg.token, "", 5);
    return r.status >= 200 && r.status < 300;
}

struct SseContext {
    std::string lineBuf;
    std::string dataBuf;
    std::function<void(const std::string &)> onEvent;
    std::atomic<bool> *stopFlag = nullptr;
};

static size_t sseWriteCb(void *ptr, size_t size, size_t nmemb, void *userdata) {
    auto *ctx = static_cast<SseContext *>(userdata);
    if (ctx->stopFlag && ctx->stopFlag->load()) return 0;
    size_t total = size * nmemb;
    ctx->lineBuf.append(static_cast<const char *>(ptr), total);

    size_t nl;
    while ((nl = ctx->lineBuf.find('\n')) != std::string::npos) {
        std::string line = ctx->lineBuf.substr(0, nl);
        ctx->lineBuf.erase(0, nl + 1);
        if (!line.empty() && line.back() == '\r') line.pop_back();

        if (line.empty()) {
            if (!ctx->dataBuf.empty()) {
                if (ctx->onEvent) ctx->onEvent(ctx->dataBuf);
                ctx->dataBuf.clear();
            }
        } else if (line.rfind("data:", 0) == 0) {
            std::string val = line.substr(5);
            if (!val.empty() && val[0] == ' ') val.erase(0, 1);
            if (!ctx->dataBuf.empty()) ctx->dataBuf.push_back('\n');
            ctx->dataBuf += val;
        }
    }
    return total;
}

static int curlProgressStopCb(void *clientp, curl_off_t, curl_off_t, curl_off_t, curl_off_t) {
    auto *flag = static_cast<std::atomic<bool> *>(clientp);
    return (flag && flag->load()) ? 1 : 0;
}

void ZeratulClient::stopLogStream() {
    stopSse_.store(true);
    if (sseThread_.joinable()) {
        sseThread_.join();
    }
    stopSse_.store(false);
}

void ZeratulClient::startLogStream(
    const std::string &sessionId,
    int afterSeq,
    std::function<void(const std::string &)> onEventJson,
    std::function<void(bool ok)> onDisconnect
) {
    stopLogStream();
    stopSse_.store(false);

    sseThread_ = std::thread([this, sessionId, afterSeq, onEventJson, onDisconnect]() {
        ZeratulServiceReg reg;
        std::string err;
        if (!ensureDaemonConnected(false, reg, err)) {
            if (onDisconnect) onDisconnect(false);
            return;
        }

        CURL *curl = curl_easy_init();
        if (!curl) {
            if (onDisconnect) onDisconnect(false);
            return;
        }

        std::string url = reg.url + "/api/session/" + sessionId + "/log?after=" + std::to_string(afterSeq) + "&follow=true";
        struct curl_slist *headers = nullptr;
        std::string auth = "Authorization: Bearer " + reg.token;
        headers = curl_slist_append(headers, auth.c_str());
        headers = curl_slist_append(headers, "Accept: text/event-stream");

        SseContext ctx{};
        ctx.onEvent = onEventJson;
        ctx.stopFlag = &stopSse_;

        curl_easy_setopt(curl, CURLOPT_URL, url.c_str());
        curl_easy_setopt(curl, CURLOPT_NOSIGNAL, 1L);
        curl_easy_setopt(curl, CURLOPT_HTTPHEADER, headers);
        curl_easy_setopt(curl, CURLOPT_WRITEFUNCTION, sseWriteCb);
        curl_easy_setopt(curl, CURLOPT_WRITEDATA, &ctx);
        curl_easy_setopt(curl, CURLOPT_NOPROGRESS, 0L);
        curl_easy_setopt(curl, CURLOPT_XFERINFOFUNCTION, curlProgressStopCb);
        curl_easy_setopt(curl, CURLOPT_XFERINFODATA, &stopSse_);

        CURLcode code = curl_easy_perform(curl);
        curl_slist_free_all(headers);
        curl_easy_cleanup(curl);

        if (onDisconnect && !stopSse_.load()) {
            onDisconnect(code == CURLE_OK);
        }
    });
}

void ZeratulClient::stopDirectStream() {
    stopDirect_.store(true);
    if (directThread_.joinable()) {
        directThread_.join();
    }
    stopDirect_.store(false);
}

void ZeratulClient::startDirectLocalChatStream(
    const std::string &prompt,
    std::function<void(const std::string &delta)> onDelta,
    std::function<void(const std::string &reasoningDelta)> onReasoning,
    std::function<void(bool ok, const std::string &err, double ttftMs, double elapsedMs, int outTokens)> onDone
) {
    stopDirectStream();
    stopDirect_.store(false);

    directThread_ = std::thread([this, prompt, onDelta, onReasoning, onDone]() {
        auto tStart = std::chrono::steady_clock::now();
        double ttftMs = 0.0;
        int chunks = 0;

        CURL *curl = curl_easy_init();
        if (!curl) {
            if (onDone) onDone(false, "curl_easy_init failed", 0, 0, 0);
            return;
        }

        std::string body =
            "{\"model\":\"qwen4-35b-a3b\",\"stream\":true,\"max_tokens\":512,"
            "\"messages\":["
            "{\"role\":\"system\",\"content\":\"You are Zeratul, the local Psionic Code coding assistant running on Linux CUDA. Be crisp and helpful.\"},"
            "{\"role\":\"user\",\"content\":\"" + jsonEscape(prompt) + "\"}"
            "]}";

        struct curl_slist *headers = nullptr;
        headers = curl_slist_append(headers, "Content-Type: application/json");
        headers = curl_slist_append(headers, "Accept: text/event-stream");

        SseContext ctx{};
        ctx.stopFlag = &stopDirect_;
        ctx.onEvent = [&](const std::string &payload) {
            if (payload == "[DONE]" || payload.empty()) return;
            std::string deltaObj;
            size_t dPos = payload.find("\"delta\"");
            if (dPos != std::string::npos) {
                size_t brace = payload.find('{', dPos);
                if (brace != std::string::npos) {
                    int depth = 0;
                    bool inStr = false;
                    size_t i = brace;
                    while (i < payload.size()) {
                        char c = payload[i];
                        if (inStr) {
                            if (c == '\\') { i += 2; continue; }
                            if (c == '"') inStr = false;
                            ++i;
                            continue;
                        }
                        if (c == '"') { inStr = true; ++i; continue; }
                        if (c == '{') ++depth;
                        else if (c == '}') {
                            --depth;
                            if (depth == 0) {
                                deltaObj = payload.substr(brace, i - brace + 1);
                                break;
                            }
                        }
                        ++i;
                    }
                }
            }
            if (!deltaObj.empty()) {
                std::string rTxt, cTxt;
                if ((jsonGetString(deltaObj, "reasoning_content", rTxt) || jsonGetString(deltaObj, "reasoning", rTxt)) && !rTxt.empty()) {
                    if (ttftMs == 0.0) {
                        ttftMs = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - tStart).count();
                    }
                    ++chunks;
                    if (onReasoning) onReasoning(rTxt);
                }
                if (jsonGetString(deltaObj, "content", cTxt) && !cTxt.empty()) {
                    if (ttftMs == 0.0) {
                        ttftMs = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - tStart).count();
                    }
                    ++chunks;
                    if (onDelta) onDelta(cTxt);
                }
            }
        };

        curl_easy_setopt(curl, CURLOPT_URL, "http://127.0.0.1:8093/v1/chat/completions");
        curl_easy_setopt(curl, CURLOPT_NOSIGNAL, 1L);
        curl_easy_setopt(curl, CURLOPT_CONNECTTIMEOUT, 3L);
        curl_easy_setopt(curl, CURLOPT_TIMEOUT, 60L);
        curl_easy_setopt(curl, CURLOPT_HTTPHEADER, headers);
        curl_easy_setopt(curl, CURLOPT_POST, 1L);
        curl_easy_setopt(curl, CURLOPT_POSTFIELDS, body.c_str());
        curl_easy_setopt(curl, CURLOPT_POSTFIELDSIZE, static_cast<long>(body.size()));
        curl_easy_setopt(curl, CURLOPT_WRITEFUNCTION, sseWriteCb);
        curl_easy_setopt(curl, CURLOPT_WRITEDATA, &ctx);
        curl_easy_setopt(curl, CURLOPT_NOPROGRESS, 0L);
        curl_easy_setopt(curl, CURLOPT_XFERINFOFUNCTION, curlProgressStopCb);
        curl_easy_setopt(curl, CURLOPT_XFERINFODATA, &stopDirect_);

        CURLcode code = curl_easy_perform(curl);
        long status = 0;
        curl_easy_getinfo(curl, CURLINFO_RESPONSE_CODE, &status);
        curl_slist_free_all(headers);
        curl_easy_cleanup(curl);

        double elapsedMs = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - tStart).count();
        bool ok = (code == CURLE_OK && status >= 200 && status < 300);
        std::string errMsg = ok ? "" : (code != CURLE_OK ? curl_easy_strerror(code) : ("HTTP " + std::to_string(status)));
        if (onDone) onDone(ok, errMsg, ttftMs, elapsedMs, chunks);
    });
}

} // namespace psionic
