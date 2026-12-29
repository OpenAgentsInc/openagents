// Wave TD-3 (#15152): Thin Linux libcurl HTTP & SSE Raw Byte Pipe.
// Forwards raw UTF-8 bytes directly into single-source Coax `cui3d_app_push_daemon_bytes`.
// Zero JSON parsing, zero plugin catalogs, zero slash-command tables, zero product state.

#include "coalesce-ui3d-app-bridge.h"

#include <curl/curl.h>

#include <atomic>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <mutex>
#include <sstream>
#include <string>
#include <thread>
#include <vector>

namespace psionic {

struct QueuedDaemonPayload {
    uint32_t kind = 0;
    std::vector<uint8_t> bytes;
};

static std::string extractJsonStrField(const std::string &json, const char *key) {
    std::string needle = std::string("\"") + key + "\"";
    size_t k = json.find(needle);
    if (k == std::string::npos) return {};
    size_t colon = json.find(':', k + needle.size());
    if (colon == std::string::npos) return {};
    size_t q1 = json.find('"', colon + 1);
    if (q1 == std::string::npos) return {};
    size_t q2 = json.find('"', q1 + 1);
    return (q2 == std::string::npos) ? std::string{} : json.substr(q1 + 1, q2 - q1 - 1);
}

struct CurlBytePipe {
    std::string baseUrl;
    std::string bearerToken;
    std::string activeSessionId;
    cui3d_app_state_t *state = nullptr;
    std::atomic<bool> stopFlag{false};
    std::mutex mu;
    std::vector<QueuedDaemonPayload> inbox;
    std::thread sseThread;
    std::thread sessionSseThread;
    std::string sessionSseSid;

    void loadServiceJson() {
        const char *envDir = std::getenv("PSIONIC_DAEMON_DIR");
        const char *home = std::getenv("HOME");
        std::vector<std::string> cands;
        if (envDir && *envDir) cands.push_back(std::string(envDir) + "/service.json");
        if (home && *home) {
            cands.push_back(std::string(home) + "/.openagents/psionic-code/service.json");
            cands.push_back(std::string(home) + "/.openagents/service.json");
            cands.push_back(std::string(home) + "/.openagents/daemon/service.json");
        }
        for (const auto &p : cands) {
            std::ifstream ifs(p);
            if (!ifs) continue;
            std::stringstream ss; ss << ifs.rdbuf();
            std::string raw = ss.str();
            std::string url = extractJsonStrField(raw, "url");
            std::string tok = extractJsonStrField(raw, "token");
            if (!url.empty() && !tok.empty()) {
                if (url.back() == '/') url.pop_back();
                baseUrl = url;
                bearerToken = tok;
                return;
            }
        }
    }

    void enqueue(uint32_t kind, const uint8_t *data, size_t len) {
        if (!data || len == 0) return;
        std::lock_guard<std::mutex> lock(mu);
        QueuedDaemonPayload p;
        p.kind = kind;
        p.bytes.assign(data, data + len);
        inbox.push_back(std::move(p));
    }

    static size_t writeBufCb(char *ptr, size_t size, size_t nmemb, void *userdata) {
        auto *out = static_cast<std::vector<uint8_t> *>(userdata);
        size_t total = size * nmemb;
        out->insert(out->end(), reinterpret_cast<uint8_t *>(ptr), reinterpret_cast<uint8_t *>(ptr) + total);
        return total;
    }

    struct SseCtx {
        CurlBytePipe *pipe = nullptr;
        std::string buf;
    };

    static size_t writeSseCb(char *ptr, size_t size, size_t nmemb, void *userdata) {
        auto *ctx = static_cast<SseCtx *>(userdata);
        if (ctx->pipe->stopFlag.load()) return 0;
        size_t total = size * nmemb;
        ctx->buf.append(ptr, total);
        for (;;) {
            size_t nl = ctx->buf.find('\n');
            if (nl == std::string::npos) break;
            std::string line = ctx->buf.substr(0, nl);
            ctx->buf.erase(0, nl + 1);
            if (!line.empty() && line.back() == '\r') line.pop_back();
            if (line.rfind("data:", 0) == 0) {
                std::string payload = line.substr(5);
                while (!payload.empty() && payload.front() == ' ') payload.erase(payload.begin());
                if (!payload.empty()) {
                    ctx->pipe->enqueue(
                        CUI3D_DAEMON_KIND_SSE_EVENT,
                        reinterpret_cast<const uint8_t *>(payload.data()),
                        payload.size()
                    );
                }
            }
        }
        return total;
    }

    bool performSync(const std::string &method, const std::string &path, const std::string &body, std::vector<uint8_t> &resp) {
        CURL *curl = curl_easy_init();
        if (!curl) return false;
        struct curl_slist *hdrs = curl_slist_append(nullptr, "Content-Type: application/json");
        if (!bearerToken.empty()) hdrs = curl_slist_append(hdrs, ("Authorization: Bearer " + bearerToken).c_str());
        std::string url = baseUrl + path;
        curl_easy_setopt(curl, CURLOPT_URL, url.c_str());
        curl_easy_setopt(curl, CURLOPT_HTTPHEADER, hdrs);
        curl_easy_setopt(curl, CURLOPT_TIMEOUT, 15L);
        curl_easy_setopt(curl, CURLOPT_CONNECTTIMEOUT, 3L);
        curl_easy_setopt(curl, CURLOPT_WRITEFUNCTION, writeBufCb);
        curl_easy_setopt(curl, CURLOPT_WRITEDATA, &resp);
        if (method == "POST") {
            curl_easy_setopt(curl, CURLOPT_POST, 1L);
            curl_easy_setopt(curl, CURLOPT_POSTFIELDS, body.c_str());
            curl_easy_setopt(curl, CURLOPT_POSTFIELDSIZE, static_cast<long>(body.size()));
        }
        CURLcode rc = curl_easy_perform(curl);
        curl_slist_free_all(hdrs);
        curl_easy_cleanup(curl);
        return rc == CURLE_OK && !resp.empty();
    }

    void requestAsync(const std::string &method, const std::string &path, const std::string &body, uint32_t kind) {
        std::thread([this, method, path, body, kind]() {
            std::vector<uint8_t> resp;
            if (!stopFlag.load() && performSync(method, path, body, resp) && !stopFlag.load()) {
                enqueue(kind, resp.data(), resp.size());
            }
        }).detach();
    }

    void spawnSseLoop(std::thread &slot, const std::string &path, bool reconnect) {
        if (slot.joinable()) slot.join();
        std::string url = baseUrl + path;
        slot = std::thread([this, url, reconnect]() {
            do {
                CURL *curl = curl_easy_init();
                if (!curl) break;
                SseCtx ctx{this, {}};
                struct curl_slist *hdrs = curl_slist_append(nullptr, "Accept: text/event-stream");
                std::string authHdr = bearerToken.empty() ? std::string{} : ("Authorization: Bearer " + bearerToken);
                if (!authHdr.empty()) hdrs = curl_slist_append(hdrs, authHdr.c_str());
                curl_easy_setopt(curl, CURLOPT_URL, url.c_str());
                curl_easy_setopt(curl, CURLOPT_HTTPHEADER, hdrs);
                curl_easy_setopt(curl, CURLOPT_CONNECTTIMEOUT, 3L);
                curl_easy_setopt(curl, CURLOPT_WRITEFUNCTION, writeSseCb);
                curl_easy_setopt(curl, CURLOPT_WRITEDATA, &ctx);
                curl_easy_perform(curl);
                curl_slist_free_all(hdrs);
                curl_easy_cleanup(curl);
                for (int i = 0; reconnect && i < 20 && !stopFlag.load(); ++i) {
                    std::this_thread::sleep_for(std::chrono::milliseconds(100));
                }
            } while (reconnect && !stopFlag.load());
        });
    }

    void startSse(const std::string &path) {
        if (sseThread.joinable()) return;
        spawnSseLoop(sseThread, path, true);
    }

    void startSessionSse(const std::string &sid) {
        if (sessionSseSid == sid && sessionSseThread.joinable()) return;
        sessionSseSid = sid;
        spawnSseLoop(sessionSseThread, "/api/session/" + sid + "/log?after=0&follow=true", false);
    }
};

void *curl_pipe_create(const char *baseUrl, cui3d_app_state_t *state) {
    curl_global_init(CURL_GLOBAL_DEFAULT);
    auto *p = new CurlBytePipe();
    p->baseUrl = baseUrl ? baseUrl : "http://127.0.0.1:8099";
    p->state = state;
    p->loadServiceJson();
    return p;
}

void curl_pipe_send_prompt(void *raw, const char *promptJson, const char *permMode) {
    auto *p = static_cast<CurlBytePipe *>(raw);
    if (!p || !promptJson) return;
    std::string body = promptJson;
    std::string pm = permMode ? permMode : "bypassPermissions";
    std::thread([p, body, pm]() {
        if (p->stopFlag.load()) return;
        std::string sid = p->activeSessionId;
        if (sid.empty()) {
            std::vector<uint8_t> resp;
            std::string createBody = std::string("{\"title\":\"Psionic Code Desktop\",\"permissionMode\":\"") + pm + "\",\"executionStrategy\":\"zeratul-crafted\"}";
            if (p->performSync("POST", "/api/session", createBody, resp)) {
                std::string s(resp.begin(), resp.end());
                sid = extractJsonStrField(s, "sessionID");
                if (sid.empty()) sid = extractJsonStrField(s, "sessionId");
                if (sid.empty()) sid = extractJsonStrField(s, "id");
                if (!sid.empty()) {
                    p->activeSessionId = sid;
                    p->startSessionSse(sid);
                }
            }
        }
        if (!sid.empty()) {
            std::vector<uint8_t> presp;
            if (!p->performSync("POST", "/api/session/" + sid + "/prompt", body, presp)) {
                const char *err = "{\"type\":\"turn_error\",\"daemonConnected\":false,\"error\":\"Failed to send prompt to Psionic Code daemon.\"}";
                p->enqueue(CUI3D_DAEMON_KIND_SSE_EVENT, reinterpret_cast<const uint8_t *>(err), std::strlen(err));
            }
        } else {
            const char *err = "{\"type\":\"turn_error\",\"daemonConnected\":false,\"error\":\"Psionic Code daemon unreachable. Run `psionic-code daemon start`.\"}";
            p->enqueue(CUI3D_DAEMON_KIND_SSE_EVENT, reinterpret_cast<const uint8_t *>(err), std::strlen(err));
        }
    }).detach();
}

void curl_pipe_destroy(void *raw) {
    auto *p = static_cast<CurlBytePipe *>(raw);
    if (!p) return;
    p->stopFlag.store(true);
    if (p->sseThread.joinable()) p->sseThread.join();
    if (p->sessionSseThread.joinable()) p->sessionSseThread.join();
    delete p;
}

void curl_pipe_session_post(void *raw, const char *suffix, const char *bodyJson) {
    auto *p = static_cast<CurlBytePipe *>(raw);
    if (!p || !suffix || p->activeSessionId.empty()) return;
    p->requestAsync("POST", "/api/session/" + p->activeSessionId + suffix, bodyJson ? bodyJson : "{}", CUI3D_DAEMON_KIND_SSE_EVENT);
}

void curl_pipe_reset_session(void *raw) {
    auto *p = static_cast<CurlBytePipe *>(raw);
    if (p) p->activeSessionId.clear();
}

void curl_pipe_attach_session(void *raw, const char *sid) {
    auto *p = static_cast<CurlBytePipe *>(raw);
    if (!p || !sid || !*sid) return;
    p->activeSessionId = sid;
    p->startSessionSse(sid);
}

void curl_pipe_get(void *raw, const char *path, uint32_t kind) {
    auto *p = static_cast<CurlBytePipe *>(raw);
    if (!p || !path) return;
    p->requestAsync("GET", path, "", kind);
}

void curl_pipe_post(void *raw, const char *path, const char *bodyJson, uint32_t kind) {
    auto *p = static_cast<CurlBytePipe *>(raw);
    if (!p || !path) return;
    p->requestAsync("POST", path, bodyJson ? bodyJson : "{}", kind);
}

void curl_pipe_start_sse(void *raw, const char *path) {
    auto *p = static_cast<CurlBytePipe *>(raw);
    if (!p || !path) return;
    p->startSse(path);
}

bool curl_pipe_drain_to_coax(void *raw) {
    auto *p = static_cast<CurlBytePipe *>(raw);
    if (!p || !p->state) return false;
    std::vector<QueuedDaemonPayload> batch;
    {
        std::lock_guard<std::mutex> lock(p->mu);
        batch.swap(p->inbox);
    }
    for (const auto &item : batch) {
        cui3d_app_push_daemon_bytes(p->state, item.kind, item.bytes.data(), item.bytes.size());
    }
    return !batch.empty();
}

} // namespace psionic
