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
extern void curl_pipe_session_post(void *pipe, const char *suffix, const char *bodyJson);
extern void curl_pipe_session_get(void *pipe, const char *suffix, uint32_t kind);
extern void curl_pipe_session_post_kind(void *pipe, const char *suffix, const char *bodyJson, uint32_t kind);
extern void curl_pipe_reset_session(void *pipe);
extern void curl_pipe_attach_session(void *pipe, const char *sid);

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
    if (!userdata || !filelist || !filelist[0]) return;
    std::string body = std::string("{\"cwd\":\"") + escapeJson(filelist[0]) + "\"}";
    curl_pipe_post(userdata, "/api/sessions/new", body.c_str(), CUI3D_DAEMON_KIND_SESSIONS_JSON);
}

static void sideloadPickedCb(void *userdata, const char *const *filelist, int /*filter*/) {
    if (!userdata || !filelist || !filelist[0]) return;
    std::string body = std::string("{\"filePath\":\"") + escapeJson(filelist[0]) + "\"}";
    curl_pipe_post(userdata, "/api/local-models/sideload", body.c_str(), CUI3D_DAEMON_KIND_SETUP_JSON);
}

static void dispatchHttpEffect(cui3d_app_state_t *state, void *curlPipe, const cui3d_host_effect_t &fx) {
    if (!curlPipe) return;
    cui3d_http_meta_t m{};
    char path[128]{}, body[1536]{};
    if (!cui3d_app_resolve_http_effect(state, fx, &m, reinterpret_cast<uint8_t *>(path), sizeof(path), reinterpret_cast<uint8_t *>(body), sizeof(body))) return;
    if (m.method == CUI3D_HTTP_METHOD_SESSION_ATTACH) curl_pipe_attach_session(curlPipe, path);
    else if (m.method == CUI3D_HTTP_METHOD_GET) curl_pipe_get(curlPipe, path, m.daemon_kind);
    else if (m.method == CUI3D_HTTP_METHOD_POST) {
        curl_pipe_post(curlPipe, path, body, m.daemon_kind);
        if (fx.arg0 == CUI3D_HTTP_DAYTODAY_SET && fx.rect.y > 0.5f) {
            curl_pipe_get(curlPipe, "/api/plugins", CUI3D_DAEMON_KIND_PLUGINS_JSON);
            curl_pipe_get(curlPipe, "/api/commands", CUI3D_DAEMON_KIND_COMMANDS_JSON);
        } else if (fx.arg0 == CUI3D_HTTP_PLUGINS_TOGGLE) {
            curl_pipe_get(curlPipe, "/api/commands", CUI3D_DAEMON_KIND_COMMANDS_JSON);
        }
    } else if (m.method == CUI3D_HTTP_METHOD_SESSION_PROMPT) curl_pipe_send_prompt(curlPipe, body, path);
    else if (m.method == CUI3D_HTTP_METHOD_SESSION_ABORT || m.method == CUI3D_HTTP_METHOD_SESSION_CONFIG) curl_pipe_session_post(curlPipe, path, body);
    else if (m.method == CUI3D_HTTP_METHOD_SESSION_GET) curl_pipe_session_get(curlPipe, path, m.daemon_kind);
    else if (m.method == CUI3D_HTTP_METHOD_SESSION_POST) curl_pipe_session_post_kind(curlPipe, path, body, m.daemon_kind);
    else if (m.method == CUI3D_HTTP_METHOD_SESSION_RESET) curl_pipe_reset_session(curlPipe);
}

void linux_effects_apply(
    SDL_Window *win, cui3d_app_state_t *state, void *curlPipe, const cui3d_host_effect_t *effects,
    uint32_t count, const cui3d_core_airlock_rect_t *airlock, std::string *ioDraft, bool *outRequestFrame, bool *outQuit
) {
    if (win && airlock && airlock->w_pt > 20.0f && airlock->h_pt > 10.0f) {
        SDL_Rect r{static_cast<int>(airlock->x_pt), static_cast<int>(airlock->y_pt), static_cast<int>(airlock->w_pt), static_cast<int>(airlock->h_pt)};
        SDL_SetTextInputArea(win, &r, 0);
    }
    if (!effects) return;
    for (uint32_t i = 0; i < count; ++i) {
        const auto &fx = effects[i];
        switch (fx.kind) {
            case CUI3D_EFFECT_REQUEST_FRAME: if (outRequestFrame) *outRequestFrame = true; break;
            case CUI3D_EFFECT_SET_CURSOR: applyCursor(fx.arg0); break;
            case CUI3D_EFFECT_FOCUS_AIRLOCK: if (win) SDL_StartTextInput(win); if (outRequestFrame) *outRequestFrame = true; break;
            case CUI3D_EFFECT_SYNC_AIRLOCK_TEXT: if (ioDraft) *ioDraft = (fx.arg1 == 0u) ? std::string{} : readArenaStr(state, fx.arg0, fx.arg1); break;
            case CUI3D_EFFECT_COPY_CLIPBOARD: { std::string txt = readArenaStr(state, fx.arg0, fx.arg1); if (!txt.empty()) SDL_SetClipboardText(txt.c_str()); break; }
            case CUI3D_EFFECT_OPEN_FOLDER_PICKER:
                if (win) {
                    if (fx.arg0 == 1u) SDL_ShowOpenFileDialog(sideloadPickedCb, curlPipe, win, nullptr, 0, nullptr, false);
                    else SDL_ShowOpenFolderDialog(folderPickedCb, curlPipe, win, nullptr, false);
                }
                break;
            case CUI3D_EFFECT_OPEN_URL: {
                char url[512]{};
                if (cui3d_app_resolve_open_url(state, fx, reinterpret_cast<uint8_t *>(url), sizeof(url)) >= 9 && std::strncmp(url, "https://", 8) == 0) SDL_OpenURL(url);
                break;
            }
            case CUI3D_EFFECT_HTTP_GET:
            case CUI3D_EFFECT_HTTP_POST: dispatchHttpEffect(state, curlPipe, fx); break;
            case CUI3D_EFFECT_QUIT_APP: if (outQuit) *outQuit = true; break;
            default: break;
        }
    }
}

} // namespace psionic
