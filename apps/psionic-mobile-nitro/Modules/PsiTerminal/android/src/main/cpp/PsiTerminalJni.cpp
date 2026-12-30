#include <jni.h>

#include <algorithm>
#include <cstdint>
#include <cstdlib>
#include <mutex>
#include <utility>
#include <vector>

#include <ghostty/vt.h>

namespace {

constexpr uint32_t kSnapshotMagic = 0x54565350;  // "PSVT" in little endian.
constexpr uint16_t kSnapshotVersion = 1;
// Match Ghostty's default scrollback-limit.
constexpr size_t kMaxScrollbackBytes = 10'000'000;

enum CellFlag : uint16_t {
  kBold = 1 << 0,
  kItalic = 1 << 1,
  kFaint = 1 << 2,
  kInverse = 1 << 3,
  kInvisible = 1 << 4,
  kStrikethrough = 1 << 5,
  kOverline = 1 << 6,
  kUnderline = 1 << 7,
  kSelected = 1 << 8,
};

struct Session {
  GhosttyTerminal terminal = nullptr;
  GhosttyRenderState render_state = nullptr;
  GhosttyRenderStateRowIterator row_iterator = nullptr;
  GhosttyRenderStateRowCells row_cells = nullptr;
  std::vector<uint8_t> responses;
  // Persistent scratch buffers reused across JNI calls under mutex (no per-cell allocations).
  std::vector<uint8_t> feed_scratch;
  std::vector<uint8_t> snapshot_bytes;
  std::vector<uint32_t> grapheme_codepoints;
  std::vector<uint8_t> grapheme_utf8;
  std::mutex mutex;
};

class ByteWriter {
 public:
  ByteWriter(std::vector<uint8_t>& buffer, size_t capacity) : bytes_(buffer) {
    bytes_.clear();
    if (bytes_.capacity() < capacity) {
      bytes_.reserve(capacity);
    }
  }

  void U8(uint8_t value) { bytes_.push_back(value); }

  void U16(uint16_t value) {
    U8(static_cast<uint8_t>(value));
    U8(static_cast<uint8_t>(value >> 8));
  }

  void U32(uint32_t value) {
    U16(static_cast<uint16_t>(value));
    U16(static_cast<uint16_t>(value >> 16));
  }

  void Bytes(const uint8_t* data, size_t length) {
    if (length > 0 && data != nullptr) {
      bytes_.insert(bytes_.end(), data, data + length);
    }
  }

  const std::vector<uint8_t>& Buffer() const { return bytes_; }

 private:
  std::vector<uint8_t>& bytes_;
};

Session* FromHandle(jlong handle) {
  return reinterpret_cast<Session*>(static_cast<intptr_t>(handle));
}

jbyteArray ToJavaBytes(JNIEnv* env, const std::vector<uint8_t>& bytes) {
  auto result = env->NewByteArray(static_cast<jsize>(bytes.size()));
  if (result != nullptr && !bytes.empty()) {
    env->SetByteArrayRegion(result, 0, static_cast<jsize>(bytes.size()),
                            reinterpret_cast<const jbyte*>(bytes.data()));
  }
  return result;
}

GhosttyColorRgb RgbFromArgb(jint color) {
  const auto value = static_cast<uint32_t>(color);
  return {
      .r = static_cast<uint8_t>(value >> 16),
      .g = static_cast<uint8_t>(value >> 8),
      .b = static_cast<uint8_t>(value),
  };
}

uint32_t ArgbFromRgb(GhosttyColorRgb color) {
  return 0xFF000000U | (static_cast<uint32_t>(color.r) << 16U) |
         (static_cast<uint32_t>(color.g) << 8U) | color.b;
}

GhosttyColorRgb Blend(GhosttyColorRgb foreground, GhosttyColorRgb background,
                      uint8_t foreground_weight) {
  const auto blend = [foreground_weight](uint8_t front, uint8_t back) {
    const uint16_t back_weight = 255 - foreground_weight;
    return static_cast<uint8_t>((front * foreground_weight + back * back_weight) / 255);
  };
  return {
      .r = blend(foreground.r, background.r),
      .g = blend(foreground.g, background.g),
      .b = blend(foreground.b, background.b),
  };
}

void AppendUtf8(std::vector<uint8_t>* output, uint32_t codepoint) {
  if (codepoint <= 0x7F) {
    output->push_back(static_cast<uint8_t>(codepoint));
  } else if (codepoint <= 0x7FF) {
    output->push_back(static_cast<uint8_t>(0xC0 | (codepoint >> 6)));
    output->push_back(static_cast<uint8_t>(0x80 | (codepoint & 0x3F)));
  } else if (codepoint <= 0xFFFF && !(codepoint >= 0xD800 && codepoint <= 0xDFFF)) {
    output->push_back(static_cast<uint8_t>(0xE0 | (codepoint >> 12)));
    output->push_back(static_cast<uint8_t>(0x80 | ((codepoint >> 6) & 0x3F)));
    output->push_back(static_cast<uint8_t>(0x80 | (codepoint & 0x3F)));
  } else if (codepoint <= 0x10FFFF) {
    output->push_back(static_cast<uint8_t>(0xF0 | (codepoint >> 18)));
    output->push_back(static_cast<uint8_t>(0x80 | ((codepoint >> 12) & 0x3F)));
    output->push_back(static_cast<uint8_t>(0x80 | ((codepoint >> 6) & 0x3F)));
    output->push_back(static_cast<uint8_t>(0x80 | (codepoint & 0x3F)));
  }
}

bool ModeEnabled(Session* session, GhosttyMode mode) {
  GhosttyTerminalModeConfig config{.mode = mode, .value = false};
  return ghostty_terminal_get(session->terminal, GHOSTTY_TERMINAL_DATA_MODE, &config) ==
             GHOSTTY_SUCCESS &&
         config.value;
}

void OnWritePty(GhosttyTerminal, void* userdata, const uint8_t* data, size_t len) {
  auto* session = static_cast<Session*>(userdata);
  if (session == nullptr || data == nullptr || len == 0) return;
  session->responses.insert(session->responses.end(), data, data + len);
}

void ApplyTheme(Session* session, jint foreground, jint background, jint cursor,
                JNIEnv* env, jintArray palette_array) {
  auto foreground_rgb = RgbFromArgb(foreground);
  auto background_rgb = RgbFromArgb(background);
  auto cursor_rgb = RgbFromArgb(cursor);
  ghostty_terminal_set(session->terminal, GHOSTTY_TERMINAL_OPT_COLOR_FOREGROUND,
                       &foreground_rgb);
  ghostty_terminal_set(session->terminal, GHOSTTY_TERMINAL_OPT_COLOR_BACKGROUND,
                       &background_rgb);
  ghostty_terminal_set(session->terminal, GHOSTTY_TERMINAL_OPT_COLOR_CURSOR, &cursor_rgb);

  if (palette_array == nullptr) return;
  const auto palette_length = env->GetArrayLength(palette_array);
  if (palette_length <= 0) return;

  GhosttyColorRgb palette[256];
  if (ghostty_terminal_get(session->terminal,
                           GHOSTTY_TERMINAL_DATA_COLOR_PALETTE_DEFAULT,
                           palette) != GHOSTTY_SUCCESS) {
    return;
  }

  const auto copied_length = std::min<jsize>(palette_length, 256);
  std::vector<jint> colors(static_cast<size_t>(copied_length));
  env->GetIntArrayRegion(palette_array, 0, copied_length, colors.data());
  for (jsize index = 0; index < copied_length; ++index) {
    palette[index] = RgbFromArgb(colors[index]);
  }
  ghostty_terminal_set(session->terminal, GHOSTTY_TERMINAL_OPT_COLOR_PALETTE, palette);
}

void FreeSession(Session* session) {
  if (session == nullptr) return;
  {
    // Synchronize with any in-flight JNI call before releasing Ghostty handles;
    // unlock before deleting session so the mutex is never destroyed while locked.
    std::lock_guard<std::mutex> lock(session->mutex);
    if (session->row_cells != nullptr) {
      ghostty_render_state_row_cells_free(session->row_cells);
      session->row_cells = nullptr;
    }
    if (session->row_iterator != nullptr) {
      ghostty_render_state_row_iterator_free(session->row_iterator);
      session->row_iterator = nullptr;
    }
    if (session->render_state != nullptr) {
      ghostty_render_state_free(session->render_state);
      session->render_state = nullptr;
    }
    if (session->terminal != nullptr) {
      ghostty_terminal_free(session->terminal);
      session->terminal = nullptr;
    }
    session->responses.clear();
    session->feed_scratch.clear();
    session->snapshot_bytes.clear();
    session->grapheme_codepoints.clear();
    session->grapheme_utf8.clear();
  }
  delete session;
}

std::vector<uint8_t> DrainResponses(Session* session) {
  std::vector<uint8_t> responses;
  responses.swap(session->responses);
  return responses;
}

bool ViewportGridRef(Session* session, jint x, jint y, GhosttyGridRef* out) {
  *out = GhosttyGridRef{};
  GhosttyPoint point{};
  point.tag = GHOSTTY_POINT_TAG_VIEWPORT;
  point.value.coordinate.x = static_cast<uint16_t>(std::max<jint>(x, 0));
  point.value.coordinate.y = static_cast<uint32_t>(std::max<jint>(y, 0));
  return ghostty_terminal_grid_ref(session->terminal, point, out) == GHOSTTY_SUCCESS;
}

uint16_t StyleFlags(const GhosttyStyle& style, bool selected) {
  uint16_t flags = 0;
  if (style.flags & GHOSTTY_STYLE_FLAG_BOLD) flags |= kBold;
  if (style.flags & GHOSTTY_STYLE_FLAG_ITALIC) flags |= kItalic;
  if (style.flags & GHOSTTY_STYLE_FLAG_FAINT) flags |= kFaint;
  if (style.flags & GHOSTTY_STYLE_FLAG_INVERSE) flags |= kInverse;
  if (style.flags & GHOSTTY_STYLE_FLAG_INVISIBLE) flags |= kInvisible;
  if (style.flags & GHOSTTY_STYLE_FLAG_STRIKETHROUGH) flags |= kStrikethrough;
  if (style.flags & GHOSTTY_STYLE_FLAG_OVERLINE) flags |= kOverline;
  if (style.flags & GHOSTTY_STYLE_UNDERLINE_MASK) flags |= kUnderline;
  if (selected) flags |= kSelected;
  return flags;
}

// Reads the current cell's grapheme UTF-8 bytes into session->grapheme_utf8 without per-cell
// heap allocations, returning the number of UTF-8 bytes written.
size_t ReadCellUtf8(Session* session) {
  auto& utf8 = session->grapheme_utf8;
  if (utf8.capacity() < 64) utf8.reserve(64);
  if (utf8.size() < 64) utf8.resize(64);

  GhosttyBuffer out{.ptr = utf8.data(), .cap = utf8.size(), .len = 0};
  auto res = ghostty_render_state_row_cells_get(
      session->row_cells, GHOSTTY_RENDER_STATE_ROW_CELLS_DATA_GRAPHEMES_UTF8, &out);
  if (res == GHOSTTY_OUT_OF_SPACE && out.len > utf8.size()) {
    utf8.resize(out.len);
    out = {.ptr = utf8.data(), .cap = utf8.size(), .len = 0};
    res = ghostty_render_state_row_cells_get(
        session->row_cells, GHOSTTY_RENDER_STATE_ROW_CELLS_DATA_GRAPHEMES_UTF8, &out);
  }
  if (res == GHOSTTY_SUCCESS) {
    return out.len;
  }

  // Fallback for libraries that only expose codepoint buffers.
  utf8.clear();
  uint32_t grapheme_count = 0;
  if (ghostty_render_state_row_cells_get(
          session->row_cells, GHOSTTY_RENDER_STATE_ROW_CELLS_DATA_GRAPHEMES_LEN,
          &grapheme_count) != GHOSTTY_SUCCESS ||
      grapheme_count == 0) {
    return 0;
  }
  session->grapheme_codepoints.resize(grapheme_count);
  GhosttyCodepointBuffer buffer{
      .ptr = session->grapheme_codepoints.data(),
      .cap = session->grapheme_codepoints.size(),
      .len = 0,
  };
  if (ghostty_render_state_row_cells_get(
          session->row_cells, GHOSTTY_RENDER_STATE_ROW_CELLS_DATA_GRAPHEMES_BUF,
          &buffer) == GHOSTTY_SUCCESS) {
    const size_t count =
        std::min<size_t>(buffer.len > 0 ? buffer.len : grapheme_count,
                         session->grapheme_codepoints.size());
    for (size_t i = 0; i < count; ++i) {
      AppendUtf8(&utf8, session->grapheme_codepoints[i]);
    }
  }
  return utf8.size();
}

}  // namespace

extern "C" JNIEXPORT jlong JNICALL
Java_com_margelo_nitro_psi_terminal_GhosttyBridge_nativeCreate(
    JNIEnv* env, jclass, jint cols, jint rows, jint cell_width, jint cell_height,
    jint foreground, jint background, jint cursor, jintArray palette) {
  auto* session = new Session();
  const auto terminal_cols = static_cast<uint16_t>(std::clamp(cols, 1, 65535));
  const auto terminal_rows = static_cast<uint16_t>(std::clamp(rows, 1, 65535));
  const size_t max_scrollback = kMaxScrollbackBytes;
  if (ghostty_terminal_new(nullptr, &session->terminal, terminal_cols, terminal_rows) !=
          GHOSTTY_SUCCESS ||
      ghostty_terminal_set(session->terminal, GHOSTTY_TERMINAL_OPT_SCROLLBACK_MAX_BYTES,
                           &max_scrollback) != GHOSTTY_SUCCESS ||
      ghostty_render_state_new(nullptr, &session->render_state) != GHOSTTY_SUCCESS ||
      ghostty_render_state_row_iterator_new(nullptr, &session->row_iterator) != GHOSTTY_SUCCESS ||
      ghostty_render_state_row_cells_new(nullptr, &session->row_cells) != GHOSTTY_SUCCESS) {
    FreeSession(session);
    return 0;
  }

  // Enable DEC 2027 (grapheme clusters) and DEC 1007 (alternate scroll) by default to match
  // iOS/Ghostty. DEC 2026 (synchronized output) is program-toggled and queried via
  // nativeIsSynchronizedOutput so frames hold cleanly until mode 2026 resets or times out.
  GhosttyTerminalModeConfig grapheme_clusters{
      .mode = GHOSTTY_MODE_GRAPHEME_CLUSTER,
      .value = true,
  };
  ghostty_terminal_set(session->terminal, GHOSTTY_TERMINAL_OPT_MODE_DEFAULT,
                       &grapheme_clusters);
  GhosttyTerminalModeConfig alternate_scroll{
      .mode = GHOSTTY_MODE_MOUSE_ALTERNATE_SCROLL,
      .value = true,
  };
  ghostty_terminal_set(session->terminal, GHOSTTY_TERMINAL_OPT_MODE_DEFAULT,
                       &alternate_scroll);

  ghostty_terminal_set(session->terminal, GHOSTTY_TERMINAL_OPT_USERDATA, session);
  ghostty_terminal_set(session->terminal, GHOSTTY_TERMINAL_OPT_WRITE_PTY,
                       reinterpret_cast<const void*>(OnWritePty));
  ApplyTheme(session, foreground, background, cursor, env, palette);
  ghostty_terminal_resize(session->terminal, terminal_cols, terminal_rows,
                          static_cast<uint32_t>(std::max(cell_width, 1)),
                          static_cast<uint32_t>(std::max(cell_height, 1)));
  return static_cast<jlong>(reinterpret_cast<intptr_t>(session));
}

extern "C" JNIEXPORT void JNICALL
Java_com_margelo_nitro_psi_terminal_GhosttyBridge_nativeDestroy(JNIEnv*, jclass, jlong handle) {
  FreeSession(FromHandle(handle));
}

extern "C" JNIEXPORT jbyteArray JNICALL
Java_com_margelo_nitro_psi_terminal_GhosttyBridge_nativeFeed(JNIEnv* env, jclass, jlong handle,
                                                             jbyteArray data) {
  auto* session = FromHandle(handle);
  if (session == nullptr || data == nullptr) return env->NewByteArray(0);
  std::lock_guard<std::mutex> lock(session->mutex);
  if (session->terminal == nullptr) return env->NewByteArray(0);
  const auto length = env->GetArrayLength(data);
  if (length > 0) {
    session->feed_scratch.resize(static_cast<size_t>(length));
    env->GetByteArrayRegion(data, 0, length,
                            reinterpret_cast<jbyte*>(session->feed_scratch.data()));
    ghostty_terminal_vt_write(session->terminal, session->feed_scratch.data(),
                              session->feed_scratch.size());
  }
  return ToJavaBytes(env, DrainResponses(session));
}

extern "C" JNIEXPORT jboolean JNICALL
Java_com_margelo_nitro_psi_terminal_GhosttyBridge_nativeIsSynchronizedOutput(
    JNIEnv*, jclass, jlong handle) {
  auto* session = FromHandle(handle);
  if (session == nullptr) return JNI_FALSE;
  std::lock_guard<std::mutex> lock(session->mutex);
  if (session->terminal == nullptr) return JNI_FALSE;
  return ModeEnabled(session, GHOSTTY_MODE_SYNCHRONIZED_OUTPUT) ? JNI_TRUE : JNI_FALSE;
}

extern "C" JNIEXPORT jbyteArray JNICALL
Java_com_margelo_nitro_psi_terminal_GhosttyBridge_nativeResize(
    JNIEnv* env, jclass, jlong handle, jint cols, jint rows, jint cell_width, jint cell_height) {
  auto* session = FromHandle(handle);
  if (session == nullptr) return env->NewByteArray(0);
  std::lock_guard<std::mutex> lock(session->mutex);
  if (session->terminal == nullptr) return env->NewByteArray(0);
  ghostty_terminal_resize(session->terminal,
                          static_cast<uint16_t>(std::clamp(cols, 1, 65535)),
                          static_cast<uint16_t>(std::clamp(rows, 1, 65535)),
                          static_cast<uint32_t>(std::max(cell_width, 1)),
                          static_cast<uint32_t>(std::max(cell_height, 1)));
  return ToJavaBytes(env, DrainResponses(session));
}

extern "C" JNIEXPORT jbyteArray JNICALL
Java_com_margelo_nitro_psi_terminal_GhosttyBridge_nativeScroll(JNIEnv* env, jclass, jlong handle,
                                                               jint rows) {
  auto* session = FromHandle(handle);
  if (session == nullptr || rows == 0) return env->NewByteArray(0);
  std::lock_guard<std::mutex> lock(session->mutex);
  if (session->terminal == nullptr) return env->NewByteArray(0);

  // Match iOS/Ghostty DEC 1007: swipes on the alternate screen send cursor keys.
  GhosttyTerminalScreen active_screen = GHOSTTY_TERMINAL_SCREEN_PRIMARY;
  if (ghostty_terminal_get(session->terminal, GHOSTTY_TERMINAL_DATA_ACTIVE_SCREEN,
                           &active_screen) == GHOSTTY_SUCCESS &&
      active_screen == GHOSTTY_TERMINAL_SCREEN_ALTERNATE &&
      ModeEnabled(session, GHOSTTY_MODE_MOUSE_ALTERNATE_SCROLL)) {
    const bool application_cursor = ModeEnabled(session, GHOSTTY_MODE_CURSOR_KEYS);
    const char* sequence = rows < 0 ? (application_cursor ? "\x1B" "OA" : "\x1B[A")
                                    : (application_cursor ? "\x1B" "OB" : "\x1B[B");
    const int repeat_count = std::min(std::abs(rows), 256);
    std::vector<uint8_t> encoded;
    encoded.reserve(static_cast<size_t>(repeat_count) * 3);
    for (int i = 0; i < repeat_count; ++i) {
      encoded.push_back(static_cast<uint8_t>(sequence[0]));
      encoded.push_back(static_cast<uint8_t>(sequence[1]));
      encoded.push_back(static_cast<uint8_t>(sequence[2]));
    }
    return ToJavaBytes(env, encoded);
  }

  GhosttyTerminalScrollViewport scroll = {
      .tag = GHOSTTY_TERMINAL_SCROLL_VIEWPORT_DELTA,
      .value = {.delta = rows},
  };
  ghostty_terminal_scroll_viewport(session->terminal, scroll);
  return env->NewByteArray(0);
}

extern "C" JNIEXPORT void JNICALL
Java_com_margelo_nitro_psi_terminal_GhosttyBridge_nativeSetTheme(
    JNIEnv* env, jclass, jlong handle, jint foreground, jint background, jint cursor,
    jintArray palette) {
  auto* session = FromHandle(handle);
  if (session == nullptr) return;
  std::lock_guard<std::mutex> lock(session->mutex);
  if (session->terminal == nullptr) return;
  ApplyTheme(session, foreground, background, cursor, env, palette);
}

extern "C" JNIEXPORT jboolean JNICALL
Java_com_margelo_nitro_psi_terminal_GhosttyBridge_nativeSelectWordAt(JNIEnv*, jclass,
                                                                     jlong handle, jint x,
                                                                     jint y) {
  auto* session = FromHandle(handle);
  if (session == nullptr) return JNI_FALSE;
  std::lock_guard<std::mutex> lock(session->mutex);
  if (session->terminal == nullptr) return JNI_FALSE;
  GhosttyTerminalSelectWordOptions options{};
  options.size = sizeof(options);
  if (!ViewportGridRef(session, x, y, &options.ref)) return JNI_FALSE;
  GhosttySelection selection{};
  if (ghostty_terminal_select_word(session->terminal, &options, &selection) !=
      GHOSTTY_SUCCESS) {
    return JNI_FALSE;
  }
  return ghostty_terminal_set(session->terminal, GHOSTTY_TERMINAL_OPT_SELECTION,
                              &selection) == GHOSTTY_SUCCESS
             ? JNI_TRUE
             : JNI_FALSE;
}

extern "C" JNIEXPORT void JNICALL
Java_com_margelo_nitro_psi_terminal_GhosttyBridge_nativeExtendSelection(
    JNIEnv*, jclass, jlong handle, jint anchor_x, jint anchor_y, jint x, jint y) {
  auto* session = FromHandle(handle);
  if (session == nullptr) return;
  std::lock_guard<std::mutex> lock(session->mutex);
  if (session->terminal == nullptr) return;
  GhosttySelection selection{};
  if (!ViewportGridRef(session, anchor_x, anchor_y, &selection.start)) return;
  if (!ViewportGridRef(session, x, y, &selection.end)) return;
  ghostty_terminal_set(session->terminal, GHOSTTY_TERMINAL_OPT_SELECTION, &selection);
}

extern "C" JNIEXPORT jboolean JNICALL
Java_com_margelo_nitro_psi_terminal_GhosttyBridge_nativeSelectAll(JNIEnv*, jclass,
                                                                  jlong handle) {
  auto* session = FromHandle(handle);
  if (session == nullptr) return JNI_FALSE;
  std::lock_guard<std::mutex> lock(session->mutex);
  if (session->terminal == nullptr) return JNI_FALSE;
  GhosttySelection selection{};
  if (ghostty_terminal_select_all(session->terminal, &selection) != GHOSTTY_SUCCESS) {
    return JNI_FALSE;
  }
  return ghostty_terminal_set(session->terminal, GHOSTTY_TERMINAL_OPT_SELECTION,
                              &selection) == GHOSTTY_SUCCESS
             ? JNI_TRUE
             : JNI_FALSE;
}

extern "C" JNIEXPORT void JNICALL
Java_com_margelo_nitro_psi_terminal_GhosttyBridge_nativeClearSelection(JNIEnv*, jclass,
                                                                       jlong handle) {
  auto* session = FromHandle(handle);
  if (session == nullptr) return;
  std::lock_guard<std::mutex> lock(session->mutex);
  if (session->terminal == nullptr) return;
  ghostty_terminal_set(session->terminal, GHOSTTY_TERMINAL_OPT_SELECTION, nullptr);
}

// Returns the active selection as UTF-8 bytes (soft-wrapped lines unwrapped,
// trailing whitespace trimmed), or null when there is no selection.
extern "C" JNIEXPORT jbyteArray JNICALL
Java_com_margelo_nitro_psi_terminal_GhosttyBridge_nativeGetSelectionText(JNIEnv* env, jclass,
                                                                         jlong handle) {
  auto* session = FromHandle(handle);
  if (session == nullptr) return nullptr;
  std::lock_guard<std::mutex> lock(session->mutex);
  if (session->terminal == nullptr) return nullptr;
  GhosttySelection selection{};
  if (ghostty_terminal_get(session->terminal, GHOSTTY_TERMINAL_DATA_SELECTION, &selection) !=
      GHOSTTY_SUCCESS) {
    return nullptr;
  }
  GhosttyFormatter formatter = nullptr;
  if (ghostty_formatter_terminal_new(nullptr, &formatter, session->terminal) !=
      GHOSTTY_SUCCESS) {
    return nullptr;
  }
  const bool unwrap = true;
  uint8_t* bytes = nullptr;
  size_t len = 0;
  const auto result_code =
      ghostty_formatter_set(formatter, GHOSTTY_FORMATTER_OPT_SELECTION, &selection) ==
                  GHOSTTY_SUCCESS &&
              ghostty_formatter_set(formatter, GHOSTTY_FORMATTER_OPT_UNWRAP, &unwrap) ==
                  GHOSTTY_SUCCESS
          ? ghostty_formatter_format_alloc(formatter, nullptr, &bytes, &len)
          : GHOSTTY_INVALID_VALUE;
  ghostty_formatter_free(formatter);
  if (result_code != GHOSTTY_SUCCESS || bytes == nullptr) return nullptr;
  auto result = env->NewByteArray(static_cast<jsize>(len));
  if (result != nullptr && len > 0) {
    env->SetByteArrayRegion(result, 0, static_cast<jsize>(len),
                            reinterpret_cast<const jbyte*>(bytes));
  }
  ghostty_free(nullptr, bytes, len);
  return result;
}

extern "C" JNIEXPORT jbyteArray JNICALL
Java_com_margelo_nitro_psi_terminal_GhosttyBridge_nativeSnapshot(JNIEnv* env, jclass,
                                                                 jlong handle) {
  auto* session = FromHandle(handle);
  if (session == nullptr) return env->NewByteArray(0);
  std::lock_guard<std::mutex> lock(session->mutex);
  if (session->terminal == nullptr || session->render_state == nullptr) {
    return env->NewByteArray(0);
  }

  if (ghostty_render_state_update(session->render_state, session->terminal) != GHOSTTY_SUCCESS) {
    return env->NewByteArray(0);
  }

  uint16_t cols = 0;
  uint16_t rows = 0;
  bool cursor_visible = false;
  bool cursor_in_viewport = false;
  bool cursor_blinking = false;
  uint16_t cursor_x = 0xFFFF;
  uint16_t cursor_y = 0xFFFF;
  GhosttyCursorStyle cursor_style = GHOSTTY_CURSOR_STYLE_BLOCK;
  ghostty_render_state_get(session->render_state, GHOSTTY_RENDER_STATE_DATA_COLS, &cols);
  ghostty_render_state_get(session->render_state, GHOSTTY_RENDER_STATE_DATA_ROWS, &rows);
  ghostty_render_state_get(session->render_state, GHOSTTY_RENDER_STATE_DATA_CURSOR_VISIBLE,
                           &cursor_visible);
  ghostty_render_state_get(session->render_state,
                           GHOSTTY_RENDER_STATE_DATA_CURSOR_VIEWPORT_HAS_VALUE,
                           &cursor_in_viewport);
  ghostty_render_state_get(session->render_state, GHOSTTY_RENDER_STATE_DATA_CURSOR_BLINKING,
                           &cursor_blinking);
  ghostty_render_state_get(session->render_state,
                           GHOSTTY_RENDER_STATE_DATA_CURSOR_VISUAL_STYLE, &cursor_style);
  if (cursor_in_viewport) {
    ghostty_render_state_get(session->render_state,
                             GHOSTTY_RENDER_STATE_DATA_CURSOR_VIEWPORT_X, &cursor_x);
    ghostty_render_state_get(session->render_state,
                             GHOSTTY_RENDER_STATE_DATA_CURSOR_VIEWPORT_Y, &cursor_y);
  }

  auto colors = GHOSTTY_INIT_SIZED(GhosttyRenderStateColors);
  if (ghostty_render_state_get(session->render_state, GHOSTTY_RENDER_STATE_DATA_COLORS,
                               &colors) != GHOSTTY_SUCCESS) {
    return env->NewByteArray(0);
  }
  const auto cursor_color = colors.cursor_has_value ? colors.cursor : colors.foreground;

  ByteWriter writer(session->snapshot_bytes, 32 + static_cast<size_t>(cols) * rows * 14);
  writer.U32(kSnapshotMagic);
  writer.U16(kSnapshotVersion);
  writer.U16(cols);
  writer.U16(rows);
  writer.U16(cursor_x);
  writer.U16(cursor_y);
  writer.U8(cursor_visible && cursor_in_viewport ? 1 : 0);
  writer.U8(static_cast<uint8_t>(cursor_style));
  writer.U8(cursor_blinking ? 1 : 0);
  writer.U8(0);
  writer.U32(ArgbFromRgb(colors.foreground));
  writer.U32(ArgbFromRgb(colors.background));
  writer.U32(ArgbFromRgb(cursor_color));

  if (ghostty_render_state_get(session->render_state,
                               GHOSTTY_RENDER_STATE_DATA_ROW_ITERATOR,
                               &session->row_iterator) != GHOSTTY_SUCCESS) {
    return env->NewByteArray(0);
  }

  uint16_t written_rows = 0;
  while (written_rows < rows &&
         ghostty_render_state_row_iterator_next(session->row_iterator)) {
    if (ghostty_render_state_row_get(session->row_iterator,
                                     GHOSTTY_RENDER_STATE_ROW_DATA_CELLS,
                                     &session->row_cells) != GHOSTTY_SUCCESS) {
      break;
    }

    uint16_t written_cols = 0;
    while (written_cols < cols && ghostty_render_state_row_cells_next(session->row_cells)) {
      GhosttyStyle style{};
      bool selected = false;
      GhosttyColorRgb foreground = colors.foreground;
      GhosttyColorRgb background = colors.background;
      ghostty_render_state_row_cells_get(session->row_cells,
                                         GHOSTTY_RENDER_STATE_ROW_CELLS_DATA_STYLE,
                                         &style);
      ghostty_render_state_row_cells_get(session->row_cells,
                                         GHOSTTY_RENDER_STATE_ROW_CELLS_DATA_SELECTED,
                                         &selected);
      ghostty_render_state_row_cells_get(session->row_cells,
                                         GHOSTTY_RENDER_STATE_ROW_CELLS_DATA_FG_COLOR,
                                         &foreground);
      ghostty_render_state_row_cells_get(session->row_cells,
                                         GHOSTTY_RENDER_STATE_ROW_CELLS_DATA_BG_COLOR,
                                         &background);
      if (style.flags & GHOSTTY_STYLE_FLAG_INVERSE) std::swap(foreground, background);
      if (style.flags & GHOSTTY_STYLE_FLAG_FAINT) foreground = Blend(foreground, background, 155);

      const size_t utf8_len = ReadCellUtf8(session);
      const auto text_length = static_cast<uint16_t>(std::min<size_t>(utf8_len, 65535));
      writer.U32(ArgbFromRgb(foreground));
      writer.U32(ArgbFromRgb(background));
      writer.U16(StyleFlags(style, selected));
      writer.U16(text_length);
      writer.Bytes(session->grapheme_utf8.data(), text_length);
      ++written_cols;
    }

    while (written_cols++ < cols) {
      writer.U32(ArgbFromRgb(colors.foreground));
      writer.U32(ArgbFromRgb(colors.background));
      writer.U16(0);
      writer.U16(0);
    }
    ++written_rows;
  }

  while (written_rows++ < rows) {
    for (uint16_t column = 0; column < cols; ++column) {
      writer.U32(ArgbFromRgb(colors.foreground));
      writer.U32(ArgbFromRgb(colors.background));
      writer.U16(0);
      writer.U16(0);
    }
  }

  return ToJavaBytes(env, writer.Buffer());
}
