// Wave TD-3 (#15152): Thin Linux Declarative Host Effect Executor (SDL3 IME, Clipboard, Cursor, Folder Picker, HTTP).
// Executes `cui3d_host_effect_t` emitted by Coax `cui3d_app_push_input` with zero UI/product state.

#include "coalesce-ui3d-app-bridge.h"

#include <SDL3/SDL.h>

#include <cstdint>
#include <cstdio>
#include <cstring>
#include <string>

namespace psionic {

extern void curl_pipe_get(void *pipe, const char *path, uint32_t kind);
extern void curl_pipe_post(void *pipe, const char *path, const char *bodyJson, uint32_t kind);
extern void curl_pipe_send_prompt(void *pipe, const char *promptJson, const char *permMode);

static std::string escapeJson(const std::string &in) {
    std::string out;
    out.reserve(in.size() + 8);
    for (unsigned char c : in) {
        if (c == '"' || c == '\\') { out.push_back('\\'); out.push_back(static_cast<char>(c)); }
        else if (c == '\n') out += "\\n";
        else if (c == '\r') out += "\\r";
        else if (c == '\t') out += "\\t";
        else if (c >= 0x20) out.push_back(static_cast<char>(c));
    }
    return out;
}

static std::string readArenaStr(const cui3d_app_state_t *state, uint32_t off, uint32_t len) {
    if (!state || len == 0) return {};
    std::string buf(len, '\0');
    size_t n = cui3d_app_copy_arena(state, off, len, reinterpret_cast<uint8_t *>(buf.data()), buf.size());
    buf.resize(n);
    return buf;
}

static std::string readPluginId(const cui3d_app_state_t *state, uint32_t idx) {
    char tmp[128]{};
    size_t n = cui3d_app_plugin_id_at(state, idx, reinterpret_cast<uint8_t *>(tmp), sizeof(tmp) - 1);
    return std::string(tmp, n);
}

static void applyCursor(uint32_t cursorKind) {
    static SDL_Cursor *cDefault = nullptr;
    static SDL_Cursor *cPointer = nullptr;
    static SDL_Cursor *cIBeam = nullptr;
    static SDL_Cursor *cResizeEW = nullptr;
    if (!cDefault) {
        cDefault = SDL_CreateSystemCursor(SDL_SYSTEM_CURSOR_DEFAULT);
        cPointer = SDL_CreateSystemCursor(SDL_SYSTEM_CURSOR_POINTER);
        cIBeam = SDL_CreateSystemCursor(SDL_SYSTEM_CURSOR_TEXT);
        cResizeEW = SDL_CreateSystemCursor(SDL_SYSTEM_CURSOR_EW_RESIZE);
    }
    SDL_Cursor *target = cDefault;
    if (cursorKind == 1u) target = cPointer;
    else if (cursorKind == 2u) target = cIBeam;
    else if (cursorKind == 3u) target = cResizeEW;
    if (target) SDL_SetCursor(target);
}

static void folderPickedCb(void *userdata, const char *const *filelist, int /*filter*/) {
    auto *pipe = userdata;
    if (!pipe || !filelist || !filelist[0]) return;
    std::string body = std::string("{\"cwd\":\"") + escapeJson(filelist[0]) + "\"}";
    curl_pipe_post(pipe, "/api/sessions/new", body.c_str(), CUI3D_DAEMON_KIND_SESSIONS_JSON);
}

static void dispatchHttpEffect(const cui3d_app_state_t *state, void *curlPipe, const cui3d_host_effect_t &fx) {
    if (!curlPipe) return;
    switch (fx.arg0) {
        case CUI3D_HTTP_PLUGINS_LIST:
            curl_pipe_get(curlPipe, "/api/plugins", CUI3D_DAEMON_KIND_PLUGINS_JSON);
            break;
        case CUI3D_HTTP_PLUGINS_TOGGLE: {
            std::string pid = readPluginId(state, fx.arg1);
            if (!pid.empty()) {
                std::string body = std::string("{\"pluginId\":\"") + escapeJson(pid) + "\"}";
                curl_pipe_post(curlPipe, "/api/plugins/toggle", body.c_str(), CUI3D_DAEMON_KIND_PLUGINS_JSON);
            }
            break;
        }
        case CUI3D_HTTP_PLUGINS_DISABLE: curl_pipe_post(curlPipe, "/api/plugins/disable-all", "{}", CUI3D_DAEMON_KIND_PLUGINS_JSON); break;
        case CUI3D_HTTP_PLUGINS_RESET: curl_pipe_post(curlPipe, "/api/plugins/reset-defaults", "{}", CUI3D_DAEMON_KIND_PLUGINS_JSON); break;
        case CUI3D_HTTP_COMMANDS_LIST: curl_pipe_get(curlPipe, "/api/commands", CUI3D_DAEMON_KIND_COMMANDS_JSON); break;
        case CUI3D_HTTP_TBENCH_LIST: curl_pipe_get(curlPipe, "/api/tbench/catalog", CUI3D_DAEMON_KIND_TBENCH_JSON); break;
        case CUI3D_HTTP_FENIX_STATUS: curl_pipe_get(curlPipe, "/api/fenix/status", CUI3D_DAEMON_KIND_FENIX_JSON); break;
        case CUI3D_HTTP_FENIX_COMMAND: curl_pipe_post(curlPipe, "/api/fenix/command", "{\"command\":\"status\"}", CUI3D_DAEMON_KIND_FENIX_JSON); break;
        case CUI3D_HTTP_DAYTODAY_GET: curl_pipe_get(curlPipe, "/api/plugins/daytoday", CUI3D_DAEMON_KIND_DAYTODAY_JSON); break;
        case CUI3D_HTTP_DAYTODAY_SET: {
            const char *p = fx.arg1 == CUI3D_PROFILE_FRUGAL ? "frugal" : (fx.arg1 == CUI3D_PROFILE_MAX_SPEED ? "max-speed" : "balanced");
            std::string body = std::string("{\"profile\":\"") + p + (fx.rect.y > 0.5f ? "\",\"enabled\":true,\"enableCompanions\":true}" : "\"}");
            curl_pipe_post(curlPipe, "/api/plugins/daytoday", body.c_str(), CUI3D_DAEMON_KIND_DAYTODAY_JSON);
            if (fx.rect.y > 0.5f) { curl_pipe_get(curlPipe, "/api/plugins", CUI3D_DAEMON_KIND_PLUGINS_JSON); curl_pipe_get(curlPipe, "/api/commands", CUI3D_DAEMON_KIND_COMMANDS_JSON); }
            break;
        }
        case CUI3D_HTTP_SEND_PROMPT: {
            std::string prompt = readArenaStr(state, fx.arg1, fx.arg2);
            if (!prompt.empty()) {
                std::string body = std::string("{\"prompt\":\"") + escapeJson(prompt) + "\"}";
                curl_pipe_send_prompt(curlPipe, body.c_str(), "bypassPermissions");
            }
            break;
        }
        case CUI3D_HTTP_ABORT_TURN:
            curl_pipe_post(curlPipe, "/api/session/active/abort", "{\"stopSession\":false}", CUI3D_DAEMON_KIND_SSE_EVENT);
            break;
        case CUI3D_HTTP_NEW_SESSION:
            curl_pipe_post(curlPipe, "/api/session", "{\"permissionMode\":\"bypassPermissions\"}", CUI3D_DAEMON_KIND_SESSIONS_JSON);
            break;
        case CUI3D_HTTP_SET_PERMISSION: {
            const char *mode = "bypassPermissions";
            if (fx.arg1 == CUI3D_PERM_AUTO_EDIT) mode = "autoEdit";
            else if (fx.arg1 == CUI3D_PERM_PLAN) mode = "plan";
            else if (fx.arg1 == CUI3D_PERM_ASK) mode = "ask";
            std::string body = std::string("{\"permissionMode\":\"") + mode + "\"}";
            curl_pipe_post(curlPipe, "/api/settings/permission", body.c_str(), CUI3D_DAEMON_KIND_SETUP_JSON);
            break;
        }
        case CUI3D_HTTP_SETTLE_APPROVAL: {
            std::string body = fx.arg1 == 1u ? "{\"decision\":\"allow\"}" : "{\"decision\":\"deny\"}";
            curl_pipe_post(curlPipe, "/api/approvals/settle", body.c_str(), CUI3D_DAEMON_KIND_SSE_EVENT);
            break;
        }
        default:
            break;
    }
}

void linux_effects_apply(
    SDL_Window *win,
    cui3d_app_state_t *state,
    void *curlPipe,
    const cui3d_host_effect_t *effects,
    uint32_t count,
    const cui3d_core_airlock_rect_t *airlock,
    bool *outRequestFrame,
    bool *outQuit
) {
    if (win && airlock && airlock->w_pt > 20.0f && airlock->h_pt > 10.0f) {
        SDL_Rect r{
            static_cast<int>(airlock->x_pt),
            static_cast<int>(airlock->y_pt),
            static_cast<int>(airlock->w_pt),
            static_cast<int>(airlock->h_pt)
        };
        SDL_SetTextInputArea(win, &r, 0);
    }
    if (!effects) return;
    for (uint32_t i = 0; i < count; ++i) {
        const auto &fx = effects[i];
        switch (fx.kind) {
            case CUI3D_EFFECT_REQUEST_FRAME:
                if (outRequestFrame) *outRequestFrame = true;
                break;
            case CUI3D_EFFECT_SET_CURSOR:
                applyCursor(fx.arg0);
                break;
            case CUI3D_EFFECT_FOCUS_AIRLOCK:
                if (win) SDL_StartTextInput(win);
                if (outRequestFrame) *outRequestFrame = true;
                break;
            case CUI3D_EFFECT_COPY_CLIPBOARD: {
                std::string txt = readArenaStr(state, fx.arg1, fx.arg2);
                if (!txt.empty()) SDL_SetClipboardText(txt.c_str());
                break;
            }
            case CUI3D_EFFECT_OPEN_FOLDER_PICKER:
                if (win) SDL_ShowOpenFolderDialog(folderPickedCb, curlPipe, win, nullptr, false);
                break;
            case CUI3D_EFFECT_HTTP_GET:
            case CUI3D_EFFECT_HTTP_POST:
                dispatchHttpEffect(state, curlPipe, fx);
                break;
            case CUI3D_EFFECT_QUIT_APP:
                if (outQuit) *outQuit = true;
                break;
            default:
                break;
        }
    }
}

} // namespace psionic
