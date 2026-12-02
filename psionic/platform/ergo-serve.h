/* Firm reason: 5 (zero-dependency C++ HuggingFace BPE tokenizer, Ergo chat template, and OpenAI HTTP SSE server included by psionic/platform/ergo-tp16-dspark.cu) */
#ifndef PSIONIC_ERGO_SERVE_H
#define PSIONIC_ERGO_SERVE_H

#include <arpa/inet.h>
#include <ctype.h>
#include <errno.h>
#include <netinet/in.h>
#include <netinet/tcp.h>
#include <signal.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <time.h>
#include <unistd.h>

#include <algorithm>
#include <queue>
#include <string>
#include <vector>

#ifndef MSG_NOSIGNAL
#define MSG_NOSIGNAL 0
#endif

/* ---- Ergo Special Token IDs (from Amazon-FMR/Ergo tokenizer.json) -------- */
#define ER_TOK_PAD     0
#define ER_TOK_EOS     1
#define ER_TOK_BOS     2
#define ER_TOK_UNK     3
#define ER_TOK_MASK    4
#define ER_TOK_CTRL0   7
#define ER_TOK_CTRL1   8   /* <ctrl1> open reasoning */
#define ER_TOK_CTRL2   9   /* <ctrl2> close reasoning */
#define ER_TOK_CTRL3   10  /* <ctrl3> open tool call */
#define ER_TOK_CTRL4   11  /* <ctrl4> close tool call */
#define ER_TOK_CTRL100 248 /* <ctrl100> turn stop */
#define ER_TOK_BYTE0   249 /* <0x00> .. <0xFF> = 249..504 */

/* ---- Minimal Zero-Dependency JSON Value & Parser ------------------------- */
enum EjType { EJ_NULL = 0, EJ_BOOL, EJ_NUM, EJ_STR, EJ_ARR, EJ_OBJ };

struct EjVal {
    EjType type = EJ_NULL;
    bool bval = false;
    double nval = 0.0;
    std::string sval;
    std::vector<EjVal> arr;
    std::vector<std::pair<std::string, EjVal>> obj;
    std::string raw_slice; /* original JSON text for verbatim schema passthrough */

    const EjVal *get(const char *key) const {
        if (type != EJ_OBJ) return nullptr;
        for (const auto &kv : obj) {
            if (kv.first == key) return &kv.second;
        }
        return nullptr;
    }
};

static void ej_append_utf8(std::string &out, uint32_t cp) {
    if (cp <= 0x7F) {
        out.push_back((char)cp);
    } else if (cp <= 0x7FF) {
        out.push_back((char)(0xC0 | (cp >> 6)));
        out.push_back((char)(0x80 | (cp & 0x3F)));
    } else if (cp <= 0xFFFF) {
        out.push_back((char)(0xE0 | (cp >> 12)));
        out.push_back((char)(0x80 | ((cp >> 6) & 0x3F)));
        out.push_back((char)(0x80 | (cp & 0x3F)));
    } else if (cp <= 0x10FFFF) {
        out.push_back((char)(0xF0 | (cp >> 18)));
        out.push_back((char)(0x80 | ((cp >> 12) & 0x3F)));
        out.push_back((char)(0x80 | ((cp >> 6) & 0x3F)));
        out.push_back((char)(0x80 | (cp & 0x3F)));
    }
}

static int ej_hex(char c) {
    if (c >= '0' && c <= '9') return c - '0';
    if (c >= 'a' && c <= 'f') return c - 'a' + 10;
    if (c >= 'A' && c <= 'F') return c - 'A' + 10;
    return -1;
}

struct EjParser {
    const char *s;
    size_t n;
    size_t p;

    void skip_ws() {
        while (p < n && (s[p] == ' ' || s[p] == '\t' || s[p] == '\n' || s[p] == '\r')) p++;
    }

    bool parse_string(std::string &out) {
        skip_ws();
        if (p >= n || s[p] != '"') return false;
        p++;
        out.clear();
        while (p < n) {
            char c = s[p++];
            if (c == '"') return true;
            if (c == '\\') {
                if (p >= n) return false;
                char e = s[p++];
                switch (e) {
                    case '"':  out.push_back('"'); break;
                    case '\\': out.push_back('\\'); break;
                    case '/':  out.push_back('/'); break;
                    case 'b':  out.push_back('\b'); break;
                    case 'f':  out.push_back('\f'); break;
                    case 'n':  out.push_back('\n'); break;
                    case 'r':  out.push_back('\r'); break;
                    case 't':  out.push_back('\t'); break;
                    case 'u': {
                        if (p + 4 > n) return false;
                        uint32_t cp = 0;
                        for (int i = 0; i < 4; i++) {
                            int h = ej_hex(s[p++]);
                            if (h < 0) return false;
                            cp = (cp << 4) | (uint32_t)h;
                        }
                        if (cp >= 0xD800 && cp <= 0xDBFF && p + 6 <= n && s[p] == '\\' && s[p + 1] == 'u') {
                            uint32_t lo = 0;
                            bool ok = true;
                            for (int i = 0; i < 4; i++) {
                                int h = ej_hex(s[p + 2 + i]);
                                if (h < 0) { ok = false; break; }
                                lo = (lo << 4) | (uint32_t)h;
                            }
                            if (ok && lo >= 0xDC00 && lo <= 0xDFFF) {
                                p += 6;
                                cp = 0x10000 + (((cp - 0xD800) << 10) | (lo - 0xDC00));
                            }
                        }
                        ej_append_utf8(out, cp);
                        break;
                    }
                    default: out.push_back(e); break;
                }
            } else {
                out.push_back(c);
            }
        }
        return false;
    }

    bool parse_value(EjVal &v, int depth = 0) {
        if (depth > 64) return false;
        skip_ws();
        if (p >= n) return false;
        size_t start = p;
        char c = s[p];
        if (c == '"') {
            v.type = EJ_STR;
            if (!parse_string(v.sval)) return false;
            v.raw_slice.assign(s + start, p - start);
            return true;
        }
        if (c == '{') {
            v.type = EJ_OBJ;
            p++;
            skip_ws();
            if (p < n && s[p] == '}') {
                p++;
                v.raw_slice.assign(s + start, p - start);
                return true;
            }
            while (p < n) {
                std::string k;
                if (!parse_string(k)) return false;
                skip_ws();
                if (p >= n || s[p] != ':') return false;
                p++;
                EjVal cv;
                if (!parse_value(cv, depth + 1)) return false;
                v.obj.emplace_back(std::move(k), std::move(cv));
                skip_ws();
                if (p < n && s[p] == ',') { p++; continue; }
                if (p < n && s[p] == '}') {
                    p++;
                    v.raw_slice.assign(s + start, p - start);
                    return true;
                }
                return false;
            }
            return false;
        }
        if (c == '[') {
            v.type = EJ_ARR;
            p++;
            skip_ws();
            if (p < n && s[p] == ']') {
                p++;
                v.raw_slice.assign(s + start, p - start);
                return true;
            }
            while (p < n) {
                EjVal cv;
                if (!parse_value(cv, depth + 1)) return false;
                v.arr.push_back(std::move(cv));
                skip_ws();
                if (p < n && s[p] == ',') { p++; continue; }
                if (p < n && s[p] == ']') {
                    p++;
                    v.raw_slice.assign(s + start, p - start);
                    return true;
                }
                return false;
            }
            return false;
        }
        if (c == 't' && p + 4 <= n && memcmp(s + p, "true", 4) == 0) {
            v.type = EJ_BOOL; v.bval = true; p += 4;
            v.raw_slice.assign(s + start, p - start);
            return true;
        }
        if (c == 'f' && p + 5 <= n && memcmp(s + p, "false", 5) == 0) {
            v.type = EJ_BOOL; v.bval = false; p += 5;
            v.raw_slice.assign(s + start, p - start);
            return true;
        }
        if (c == 'n' && p + 4 <= n && memcmp(s + p, "null", 4) == 0) {
            v.type = EJ_NULL; p += 4;
            v.raw_slice.assign(s + start, p - start);
            return true;
        }
        if (c == '-' || (c >= '0' && c <= '9')) {
            char *endp = nullptr;
            v.type = EJ_NUM;
            v.nval = strtod(s + p, &endp);
            if (!endp || endp == s + p) return false;
            p = (size_t)(endp - s);
            v.raw_slice.assign(s + start, p - start);
            return true;
        }
        return false;
    }
};

static void ej_escape_json(std::string &out, const char *s, size_t len) {
    for (size_t i = 0; i < len; i++) {
        unsigned char c = (unsigned char)s[i];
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
                    snprintf(buf, sizeof(buf), "\\u%04x", c);
                    out += buf;
                } else {
                    out.push_back((char)c);
                }
                break;
        }
    }
}

static void ej_escape_json(std::string &out, const std::string &s) {
    ej_escape_json(out, s.data(), s.size());
}

static void ej_serialize_compact(std::string &out, const EjVal &v) {
    switch (v.type) {
        case EJ_NULL: out += "null"; break;
        case EJ_BOOL: out += (v.bval ? "true" : "false"); break;
        case EJ_NUM:  out += v.raw_slice; break;
        case EJ_STR:
            out.push_back('"');
            ej_escape_json(out, v.sval);
            out.push_back('"');
            break;
        case EJ_ARR:
            out.push_back('[');
            for (size_t i = 0; i < v.arr.size(); i++) {
                if (i) out.push_back(',');
                ej_serialize_compact(out, v.arr[i]);
            }
            out.push_back(']');
            break;
        case EJ_OBJ:
            out.push_back('{');
            for (size_t i = 0; i < v.obj.size(); i++) {
                if (i) out.push_back(',');
                out.push_back('"');
                ej_escape_json(out, v.obj[i].first);
                out += "\":";
                ej_serialize_compact(out, v.obj[i].second);
            }
            out.push_back('}');
            break;
    }
}

/* ---- Exact HuggingFace BPE Tokenizer (Amazon-FMR/Ergo tokenizer.json) ---- */
struct ErgoTrieNode {
    int token_id = -1;
    std::vector<std::pair<uint8_t, int>> edges;
};

struct ErgoTrie {
    std::vector<ErgoTrieNode> nodes;
    ErgoTrie() { nodes.emplace_back(); }

    void insert(const std::string &s, int id) {
        int cur = 0;
        for (unsigned char ch : s) {
            int nxt = -1;
            for (const auto &e : nodes[cur].edges) {
                if (e.first == ch) { nxt = e.second; break; }
            }
            if (nxt < 0) {
                nxt = (int)nodes.size();
                nodes[cur].edges.push_back({ch, nxt});
                nodes.emplace_back();
            }
            cur = nxt;
        }
        nodes[cur].token_id = id;
    }

    /* Returns matched length (0 if no match) and sets out_id */
    size_t match_longest(const char *s, size_t len, int &out_id) const {
        int cur = 0;
        size_t best_len = 0;
        int best_id = -1;
        for (size_t i = 0; i < len; i++) {
            uint8_t ch = (uint8_t)s[i];
            int nxt = -1;
            for (const auto &e : nodes[cur].edges) {
                if (e.first == ch) { nxt = e.second; break; }
            }
            if (nxt < 0) break;
            cur = nxt;
            if (nodes[cur].token_id >= 0) {
                best_len = i + 1;
                best_id = nodes[cur].token_id;
            }
        }
        out_id = best_id;
        return best_len;
    }
};

struct ErgoStrSlot {
    uint64_t hash;
    int id; /* -1 = empty */
};

struct ErgoMergeSlot {
    uint64_t key; /* (id_a << 32) | id_b, 0xFFFFFFFFFFFFFFFF = empty */
    int rank;
    int merged_id;
};

struct ErgoTokenizer {
    std::vector<std::string> id_to_str;
    std::vector<std::string> id_to_dec; /* decoded bytes for fast decode */
    std::vector<uint8_t> is_special;
    std::vector<ErgoStrSlot> str_tab;
    uint32_t str_mask = 0;
    std::vector<ErgoMergeSlot> merge_tab;
    uint32_t merge_mask = 0;
    ErgoTrie trie_raw;  /* added_tokens with normalized=false */
    ErgoTrie trie_norm; /* added_tokens with normalized=true */
    int vocab_size = 0;
    bool loaded = false;

    static inline uint64_t fnv1a(const char *s, size_t n) {
        uint64_t h = 14695981039346656037ULL;
        for (size_t i = 0; i < n; i++) {
            h ^= (uint8_t)s[i];
            h *= 1099511628211ULL;
        }
        return h ? h : 1ULL;
    }

    static inline uint64_t mix64(uint64_t x) {
        x ^= x >> 30; x *= 0xbf58476d1ce4e5b9ULL;
        x ^= x >> 27; x *= 0x94d049bb133111ebULL;
        x ^= x >> 31;
        return x;
    }

    int lookup_vocab(const char *s, size_t len) const {
        uint64_t h = fnv1a(s, len);
        uint32_t idx = (uint32_t)h & str_mask;
        for (;;) {
            int id = str_tab[idx].id;
            if (id < 0) return -1;
            if (str_tab[idx].hash == h && id_to_str[id].size() == len &&
                memcmp(id_to_str[id].data(), s, len) == 0) {
                return id;
            }
            idx = (idx + 1) & str_mask;
        }
    }

    bool lookup_merge(int a, int b, int &out_rank, int &out_merged) const {
        uint64_t k = ((uint64_t)(uint32_t)a << 32) | (uint32_t)b;
        uint32_t idx = (uint32_t)mix64(k) & merge_mask;
        for (;;) {
            uint64_t sk = merge_tab[idx].key;
            if (sk == UINT64_MAX) return false;
            if (sk == k) {
                out_rank = merge_tab[idx].rank;
                out_merged = merge_tab[idx].merged_id;
                return true;
            }
            idx = (idx + 1) & merge_mask;
        }
    }

    bool load(const char *path) {
        FILE *f = fopen(path, "rb");
        if (!f) { perror(path); return false; }
        fseek(f, 0, SEEK_END);
        long sz = ftell(f);
        if (sz <= 0) { fclose(f); return false; }
        fseek(f, 0, SEEK_SET);
        std::string buf((size_t)sz, '\0');
        if (fread(&buf[0], 1, (size_t)sz, f) != (size_t)sz) { fclose(f); return false; }
        fclose(f);

        EjParser jp{buf.data(), buf.size(), 0};
        jp.skip_ws();
        if (jp.p >= jp.n || jp.s[jp.p] != '{') return false;
        jp.p++;

        struct AddedItem { int id; std::string content; bool normalized; bool special; };
        std::vector<AddedItem> added;
        std::vector<std::pair<std::string, int>> vocab_items;
        vocab_items.reserve(262144);
        std::vector<std::pair<std::string, std::string>> merge_items;
        merge_items.reserve(560000);

        /* Streaming top-level parser to avoid allocating 1M+ EjVal nodes */
        auto skip_any = [&](auto &&self) -> bool {
            jp.skip_ws();
            if (jp.p >= jp.n) return false;
            char c = jp.s[jp.p];
            if (c == '"') {
                std::string tmp;
                return jp.parse_string(tmp);
            } else if (c == '{') {
                jp.p++;
                jp.skip_ws();
                if (jp.p < jp.n && jp.s[jp.p] == '}') { jp.p++; return true; }
                while (jp.p < jp.n) {
                    std::string k;
                    if (!jp.parse_string(k)) return false;
                    jp.skip_ws();
                    if (jp.p >= jp.n || jp.s[jp.p] != ':') return false;
                    jp.p++;
                    if (!self(self)) return false;
                    jp.skip_ws();
                    if (jp.p < jp.n && jp.s[jp.p] == ',') { jp.p++; continue; }
                    if (jp.p < jp.n && jp.s[jp.p] == '}') { jp.p++; return true; }
                    return false;
                }
                return false;
            } else if (c == '[') {
                jp.p++;
                jp.skip_ws();
                if (jp.p < jp.n && jp.s[jp.p] == ']') { jp.p++; return true; }
                while (jp.p < jp.n) {
                    if (!self(self)) return false;
                    jp.skip_ws();
                    if (jp.p < jp.n && jp.s[jp.p] == ',') { jp.p++; continue; }
                    if (jp.p < jp.n && jp.s[jp.p] == ']') { jp.p++; return true; }
                    return false;
                }
                return false;
            } else {
                while (jp.p < jp.n && jp.s[jp.p] != ',' && jp.s[jp.p] != '}' && jp.s[jp.p] != ']' &&
                       jp.s[jp.p] != ' ' && jp.s[jp.p] != '\n' && jp.s[jp.p] != '\r' && jp.s[jp.p] != '\t') jp.p++;
                return true;
            }
        };

        auto parse_int = [&]() -> int {
            jp.skip_ws();
            char *endp = nullptr;
            long v = strtol(jp.s + jp.p, &endp, 10);
            if (endp) jp.p = (size_t)(endp - jp.s);
            return (int)v;
        };

        while (jp.p < jp.n) {
            jp.skip_ws();
            if (jp.p < jp.n && jp.s[jp.p] == '}') { jp.p++; break; }
            std::string key;
            if (!jp.parse_string(key)) return false;
            jp.skip_ws();
            if (jp.p >= jp.n || jp.s[jp.p] != ':') return false;
            jp.p++;
            jp.skip_ws();

            if (key == "added_tokens") {
                EjVal arr;
                if (!jp.parse_value(arr) || arr.type != EJ_ARR) return false;
                for (const auto &it : arr.arr) {
                    AddedItem ai{-1, "", false, false};
                    if (const EjVal *x = it.get("id")) ai.id = (int)x->nval;
                    if (const EjVal *x = it.get("content")) ai.content = x->sval;
                    if (const EjVal *x = it.get("normalized")) ai.normalized = x->bval;
                    if (const EjVal *x = it.get("special")) ai.special = x->bval;
                    if (ai.id >= 0) added.push_back(std::move(ai));
                }
            } else if (key == "model") {
                if (jp.p >= jp.n || jp.s[jp.p] != '{') return false;
                jp.p++;
                while (jp.p < jp.n) {
                    jp.skip_ws();
                    if (jp.p < jp.n && jp.s[jp.p] == '}') { jp.p++; break; }
                    std::string mkey;
                    if (!jp.parse_string(mkey)) return false;
                    jp.skip_ws();
                    if (jp.p >= jp.n || jp.s[jp.p] != ':') return false;
                    jp.p++;
                    jp.skip_ws();
                    if (mkey == "vocab") {
                        if (jp.p >= jp.n || jp.s[jp.p] != '{') return false;
                        jp.p++;
                        while (jp.p < jp.n) {
                            jp.skip_ws();
                            if (jp.p < jp.n && jp.s[jp.p] == '}') { jp.p++; break; }
                            std::string tok;
                            if (!jp.parse_string(tok)) return false;
                            jp.skip_ws();
                            if (jp.p >= jp.n || jp.s[jp.p] != ':') return false;
                            jp.p++;
                            int tid = parse_int();
                            vocab_items.emplace_back(std::move(tok), tid);
                            jp.skip_ws();
                            if (jp.p < jp.n && jp.s[jp.p] == ',') jp.p++;
                        }
                    } else if (mkey == "merges") {
                        if (jp.p >= jp.n || jp.s[jp.p] != '[') return false;
                        jp.p++;
                        while (jp.p < jp.n) {
                            jp.skip_ws();
                            if (jp.p < jp.n && jp.s[jp.p] == ']') { jp.p++; break; }
                            if (jp.s[jp.p] == '[') {
                                jp.p++;
                                std::string a, b;
                                if (!jp.parse_string(a)) return false;
                                jp.skip_ws();
                                if (jp.p < jp.n && jp.s[jp.p] == ',') jp.p++;
                                if (!jp.parse_string(b)) return false;
                                jp.skip_ws();
                                if (jp.p < jp.n && jp.s[jp.p] == ']') jp.p++;
                                merge_items.emplace_back(std::move(a), std::move(b));
                            } else if (jp.s[jp.p] == '"') {
                                std::string ab;
                                if (!jp.parse_string(ab)) return false;
                                size_t sp = ab.find(' ');
                                if (sp != std::string::npos) {
                                    merge_items.emplace_back(ab.substr(0, sp), ab.substr(sp + 1));
                                }
                            } else {
                                return false;
                            }
                            jp.skip_ws();
                            if (jp.p < jp.n && jp.s[jp.p] == ',') jp.p++;
                        }
                    } else {
                        if (!skip_any(skip_any)) return false;
                    }
                    jp.skip_ws();
                    if (jp.p < jp.n && jp.s[jp.p] == ',') jp.p++;
                }
            } else {
                if (!skip_any(skip_any)) return false;
            }
            jp.skip_ws();
            if (jp.p < jp.n && jp.s[jp.p] == ',') jp.p++;
        }

        int max_id = 0;
        for (const auto &vi : vocab_items) if (vi.second > max_id) max_id = vi.second;
        for (const auto &ai : added) if (ai.id > max_id) max_id = ai.id;
        vocab_size = max_id + 1;
        id_to_str.assign((size_t)vocab_size, "");
        id_to_dec.assign((size_t)vocab_size, "");
        is_special.assign((size_t)vocab_size, 0);

        for (const auto &vi : vocab_items) id_to_str[vi.second] = vi.first;
        for (const auto &ai : added) {
            id_to_str[ai.id] = ai.content;
            if (ai.special) is_special[ai.id] = 1;
            if (ai.normalized) trie_norm.insert(ai.content, ai.id);
            else trie_raw.insert(ai.content, ai.id);
        }

        /* Precompute decoded byte sequence per token ID */
        for (int id = 0; id < vocab_size; id++) {
            const std::string &s = id_to_str[id];
            if (s.size() == 6 && s[0] == '<' && s[1] == '0' && s[2] == 'x' && s[5] == '>') {
                int hi = ej_hex(s[3]), lo = ej_hex(s[4]);
                if (hi >= 0 && lo >= 0) {
                    id_to_dec[id].push_back((char)((hi << 4) | lo));
                    continue;
                }
            }
            std::string dec;
            dec.reserve(s.size());
            for (size_t i = 0; i < s.size();) {
                if (i + 2 < s.size() && (uint8_t)s[i] == 0xE2 && (uint8_t)s[i + 1] == 0x96 && (uint8_t)s[i + 2] == 0x81) {
                    dec.push_back(' ');
                    i += 3;
                } else {
                    dec.push_back(s[i]);
                    i++;
                }
            }
            id_to_dec[id] = std::move(dec);
        }

        /* Build vocab string -> id hash table */
        uint32_t cap = 1;
        while (cap < (uint32_t)vocab_size * 2U) cap <<= 1;
        str_mask = cap - 1;
        str_tab.assign(cap, {0ULL, -1});
        for (int id = 0; id < vocab_size; id++) {
            if (id_to_str[id].empty()) continue;
            uint64_t h = fnv1a(id_to_str[id].data(), id_to_str[id].size());
            uint32_t idx = (uint32_t)h & str_mask;
            while (str_tab[idx].id >= 0) idx = (idx + 1) & str_mask;
            str_tab[idx] = {h, id};
        }

        /* Build merge (id_a, id_b) -> (rank, merged_id) hash table */
        uint32_t mcap = 1;
        while (mcap < (uint32_t)merge_items.size() * 2U + 16U) mcap <<= 1;
        merge_mask = mcap - 1;
        merge_tab.assign(mcap, {UINT64_MAX, 0, -1});
        for (int rank = 0; rank < (int)merge_items.size(); rank++) {
            const std::string &a = merge_items[rank].first;
            const std::string &b = merge_items[rank].second;
            int ia = lookup_vocab(a.data(), a.size());
            int ib = lookup_vocab(b.data(), b.size());
            if (ia < 0 || ib < 0) continue;
            std::string ab = a + b;
            int iab = lookup_vocab(ab.data(), ab.size());
            if (iab < 0) continue;
            uint64_t k = ((uint64_t)(uint32_t)ia << 32) | (uint32_t)ib;
            uint32_t idx = (uint32_t)mix64(k) & merge_mask;
            while (merge_tab[idx].key != UINT64_MAX && merge_tab[idx].key != k) idx = (idx + 1) & merge_mask;
            if (merge_tab[idx].key == UINT64_MAX) {
                merge_tab[idx] = {k, rank, iab};
            }
        }

        loaded = true;
        return true;
    }

    /* Run exact priority-queue BPE on a normalized piece with byte fallback */
    void bpe_piece(const char *s, size_t len, std::vector<int> &out) const {
        if (len == 0) return;
        struct Node { int id; int prev; int next; bool alive; };
        std::vector<Node> nodes;
        nodes.reserve(len);

        size_t i = 0;
        while (i < len) {
            unsigned char b0 = (unsigned char)s[i];
            size_t clen = 1;
            if ((b0 & 0x80) == 0) clen = 1;
            else if ((b0 & 0xE0) == 0xC0 && i + 2 <= len) clen = 2;
            else if ((b0 & 0xF0) == 0xE0 && i + 3 <= len) clen = 3;
            else if ((b0 & 0xF8) == 0xF0 && i + 4 <= len) clen = 4;

            int id = lookup_vocab(s + i, clen);
            if (id >= 0) {
                int idx = (int)nodes.size();
                nodes.push_back({id, idx - 1, idx + 1, true});
            } else {
                for (size_t k = 0; k < clen; k++) {
                    int bid = ER_TOK_BYTE0 + (int)(unsigned char)s[i + k];
                    int idx = (int)nodes.size();
                    nodes.push_back({bid, idx - 1, idx + 1, true});
                }
            }
            i += clen;
        }
        if (nodes.empty()) return;
        nodes.back().next = -1;
        if (nodes.size() == 1) {
            out.push_back(nodes[0].id);
            return;
        }

        struct Cand {
            int rank;
            int left;
            int right;
            int left_id;
            int right_id;
            int merged_id;
            bool operator>(const Cand &o) const {
                if (rank != o.rank) return rank > o.rank;
                return left > o.left;
            }
        };
        std::priority_queue<Cand, std::vector<Cand>, std::greater<Cand>> pq;
        for (int idx = 0; idx + 1 < (int)nodes.size(); idx++) {
            int rank = 0, mid = -1;
            if (lookup_merge(nodes[idx].id, nodes[idx + 1].id, rank, mid)) {
                pq.push({rank, idx, idx + 1, nodes[idx].id, nodes[idx + 1].id, mid});
            }
        }

        while (!pq.empty()) {
            Cand c = pq.top();
            pq.pop();
            if (!nodes[c.left].alive || !nodes[c.right].alive) continue;
            if (nodes[c.left].next != c.right) continue;
            if (nodes[c.left].id != c.left_id || nodes[c.right].id != c.right_id) continue;

            nodes[c.left].id = c.merged_id;
            nodes[c.right].alive = false;
            int rn = nodes[c.right].next;
            nodes[c.left].next = rn;
            if (rn >= 0) nodes[rn].prev = c.left;

            int lp = nodes[c.left].prev;
            if (lp >= 0 && nodes[lp].alive) {
                int rank = 0, mid = -1;
                if (lookup_merge(nodes[lp].id, nodes[c.left].id, rank, mid)) {
                    pq.push({rank, lp, c.left, nodes[lp].id, nodes[c.left].id, mid});
                }
            }
            if (rn >= 0 && nodes[rn].alive) {
                int rank = 0, mid = -1;
                if (lookup_merge(nodes[c.left].id, nodes[rn].id, rank, mid)) {
                    pq.push({rank, c.left, rn, nodes[c.left].id, nodes[rn].id, mid});
                }
            }
        }

        for (int idx = 0; idx >= 0; idx = nodes[idx].next) {
            if (nodes[idx].alive) out.push_back(nodes[idx].id);
        }
    }

    void encode_norm_segment(const char *s, size_t len, std::vector<int> &out) const {
        if (len == 0) return;
        /* Normalizer: Replace(" " -> "▁") */
        std::string norm;
        norm.reserve(len + len / 4);
        for (size_t i = 0; i < len; i++) {
            if (s[i] == ' ') norm.append("\xE2\x96\x81", 3);
            else norm.push_back(s[i]);
        }

        /* Split on normalized=true added_tokens (leftmost-longest) */
        size_t pos = 0, gap_start = 0, n = norm.size();
        while (pos < n) {
            int mid = -1;
            size_t mlen = trie_norm.match_longest(norm.data() + pos, n - pos, mid);
            if (mlen > 0) {
                if (pos > gap_start) bpe_piece(norm.data() + gap_start, pos - gap_start, out);
                out.push_back(mid);
                pos += mlen;
                gap_start = pos;
            } else {
                pos++;
            }
        }
        if (n > gap_start) bpe_piece(norm.data() + gap_start, n - gap_start, out);
    }

    void encode(const std::string &text, std::vector<int> &out, bool add_bos = false) const {
        if (add_bos) out.push_back(ER_TOK_BOS);
        size_t pos = 0, gap_start = 0, n = text.size();
        while (pos < n) {
            int mid = -1;
            size_t mlen = trie_raw.match_longest(text.data() + pos, n - pos, mid);
            if (mlen > 0) {
                if (pos > gap_start) encode_norm_segment(text.data() + gap_start, pos - gap_start, out);
                out.push_back(mid);
                pos += mlen;
                gap_start = pos;
            } else {
                pos++;
            }
        }
        if (n > gap_start) encode_norm_segment(text.data() + gap_start, n - gap_start, out);
    }

    const std::string &decode_piece(int id) const {
        static const std::string empty;
        if (id < 0 || id >= vocab_size) return empty;
        return id_to_dec[id];
    }
};

/* ---- Streaming UTF-8 Assembler (holds partial multi-byte sequences) ------ */
struct ErgoUtf8Buf {
    std::string pending;

    std::string push(const std::string &bytes) {
        pending += bytes;
        size_t valid = 0, n = pending.size();
        while (valid < n) {
            unsigned char b = (unsigned char)pending[valid];
            size_t need = 1;
            if ((b & 0x80) == 0) need = 1;
            else if ((b & 0xE0) == 0xC0) need = 2;
            else if ((b & 0xF0) == 0xE0) need = 3;
            else if ((b & 0xF8) == 0xF0) need = 4;
            else { valid++; continue; }
            if (valid + need > n) break;
            valid += need;
        }
        std::string ready = pending.substr(0, valid);
        pending.erase(0, valid);
        return ready;
    }

    std::string flush() {
        std::string r = pending;
        pending.clear();
        return r;
    }
};

/* ---- Exact Ergo Chat Template Formatter (matches chat_template.jinja) ---- */
static std::string ergo_text_of(const EjVal *content) {
    if (!content || content->type == EJ_NULL) return "";
    if (content->type == EJ_STR) return content->sval;
    if (content->type == EJ_ARR) {
        std::string out;
        for (const auto &part : content->arr) {
            if (part.type == EJ_STR) out += part.sval;
            else if (part.type == EJ_OBJ) {
                const EjVal *t = part.get("text");
                if (t && t->type == EJ_STR) out += t->sval;
            }
        }
        return out;
    }
    return "";
}

static std::string ergo_format_tools(const EjVal *tools) {
    if (!tools || tools->type != EJ_ARR || tools->arr.empty()) return "";
    std::string j = "[";
    for (size_t i = 0; i < tools->arr.size(); i++) {
        if (i) j.push_back(',');
        const EjVal &tool = tools->arr[i];
        const EjVal *fn = tool.get("function");
        if (!fn || fn->type != EJ_OBJ) fn = &tool;
        const EjVal *nm = fn->get("name");
        const EjVal *desc = fn->get("description");
        const EjVal *params = fn->get("parameters");
        j += "{\"type\":\"function\",\"function\":{\"name\":\"";
        if (nm && nm->type == EJ_STR) ej_escape_json(j, nm->sval);
        j += "\",\"description\":\"";
        if (desc && desc->type == EJ_STR) ej_escape_json(j, desc->sval);
        j += "\",\"parameters\":";
        if (params && params->type == EJ_OBJ) {
            bool has_type = (params->get("type") != nullptr);
            bool has_props = (params->get("properties") != nullptr);
            if (has_type && has_props) {
                ej_serialize_compact(j, *params);
            } else {
                j.push_back('{');
                bool first = true;
                if (!has_type) {
                    j += "\"type\":\"object\"";
                    first = false;
                    if (!has_props) j += ",\"properties\":{}";
                }
                for (const auto &kv : params->obj) {
                    if (!first) j.push_back(',');
                    first = false;
                    j.push_back('"');
                    ej_escape_json(j, kv.first);
                    j += "\":";
                    ej_serialize_compact(j, kv.second);
                    if (kv.first == "type" && !has_props) j += ",\"properties\":{}";
                }
                j.push_back('}');
            }
        } else {
            j += "{\"type\":\"object\",\"properties\":{}}";
        }
        j += "}}";
    }
    j.push_back(']');
    return "\nThe tool definition is:\n\n```json\n" + j + "\n```";
}

static std::string ergo_role_label(const std::string &role) {
    if (role == "system" || role == "developer") return "System";
    if (role == "user") return "User";
    if (role == "assistant") return "Assistant";
    if (role == "tool" || role == "function") return "CodeExecutor";
    return "User";
}

static std::string ergo_format_chat(
    const EjVal *messages, const EjVal *tools, bool enable_thinking
) {
    static const char *DEFAULT_SYS =
        "You are Ergo, a model built by Amazon. You are a helpful agent that is good at everything. "
        "Do not present yourself as a real human being; act as a helpful assistant.";

    std::string out;
    bool started = false;
    bool tools_pending = (tools && tools->type == EJ_ARR && !tools->arr.empty());
    std::string tools_block = tools_pending ? ergo_format_tools(tools) : "";

    auto format_tool_call_sig = [](const EjVal &tc) -> std::string {
        const EjVal *fn = tc.get("function");
        if (!fn || fn->type != EJ_OBJ) return "";
        const EjVal *nm = fn->get("name");
        if (!nm || nm->type != EJ_STR || nm->sval.empty()) return "";
        std::string sig = nm->sval;
        sig.push_back('(');
        const EjVal *args = fn->get("arguments");
        std::string arg_str;
        if (args && args->type == EJ_STR && !args->sval.empty()) {
            arg_str = args->sval;
        } else if (args && args->type != EJ_NULL) {
            ej_serialize_compact(arg_str, *args);
        } else {
            arg_str = "{}";
        }
        if (arg_str.size() > 200) {
            arg_str.resize(197);
            arg_str += "...";
        }
        sig += arg_str;
        sig.push_back(')');
        return sig;
    };

    auto emit_turn = [&](const std::string &role, const EjVal *msg, const std::string *tool_sig = nullptr) {
        std::string label = ergo_role_label(role);
        if (started) out.push_back('\n');
        started = true;
        out += label;
        out += "<ctrl0>";
        if (role == "assistant") {
            out += "<ctrl1>";
            if (msg) out += ergo_text_of(msg->get("reasoning_content"));
            out += "<ctrl2>";
            if (msg) out += ergo_text_of(msg->get("content"));
            const EjVal *tcs = msg ? msg->get("tool_calls") : nullptr;
            if (tcs && tcs->type == EJ_ARR) {
                for (const auto &tc : tcs->arr) {
                    const EjVal *fn = tc.get("function");
                    if (!fn || fn->type != EJ_OBJ) continue;
                    const EjVal *nm = fn->get("name");
                    const EjVal *args = fn->get("arguments");
                    out += "<ctrl3>{\"name\":\"";
                    if (nm && nm->type == EJ_STR) ej_escape_json(out, nm->sval);
                    out += "\",\"arguments\":";
                    if (args && args->type == EJ_STR && !args->sval.empty()) {
                        out += args->sval;
                    } else if (args && args->type != EJ_NULL) {
                        ej_serialize_compact(out, *args);
                    } else {
                        out += "{}";
                    }
                    out += "}<ctrl4>";
                }
            }
        } else {
            std::string body = msg ? ergo_text_of(msg->get("content")) : "";
            out += body;
            if (label == "System" && tools_pending) {
                out += tools_block;
                tools_pending = false;
            }
            /* Keep tool-completion provenance inside Ergo's 512-token SWA local window on long outputs (#14245). */
            if ((role == "tool" || role == "function") && body.size() > 512) {
                out += "\n[End of CodeExecutor output";
                if (tool_sig && !tool_sig->empty()) {
                    out += " for ";
                    out += *tool_sig;
                }
                out += " — tool call already completed; use the result above and do not repeat the same tool call.]";
            }
        }
        out += "<ctrl100>";
    };

    bool has_sys = false;
    if (messages && messages->type == EJ_ARR) {
        for (const auto &m : messages->arr) {
            const EjVal *r = m.get("role");
            if (r && (r->sval == "system" || r->sval == "developer")) { has_sys = true; break; }
        }
    }
    if (!has_sys) {
        out += "System<ctrl0>";
        out += DEFAULT_SYS;
        if (tools_pending) { out += tools_block; tools_pending = false; }
        out += "<ctrl100>";
        started = true;
    }

    if (messages && messages->type == EJ_ARR) {
        bool answered = false;
        for (size_t i = 0; i < messages->arr.size(); i++) {
            const EjVal &m = messages->arr[i];
            const EjVal *rv = m.get("role");
            std::string role = (rv && rv->type == EJ_STR) ? rv->sval : "user";
            if ((role == "tool" || role == "function") && answered) continue;
            answered = false;
            emit_turn(role, &m);
            const EjVal *tcs = m.get("tool_calls");
            if (role == "assistant" && tcs && tcs->type == EJ_ARR && !tcs->arr.empty()) {
                answered = true;
                std::vector<const EjVal *> results;
                for (size_t j = i + 1; j < messages->arr.size(); j++) {
                    const EjVal *rj = messages->arr[j].get("role");
                    if (!rj || (rj->sval != "tool" && rj->sval != "function")) break;
                    results.push_back(&messages->arr[j]);
                }
                std::vector<std::string> call_ids;
                std::vector<std::string> call_sigs;
                for (const auto &tc : tcs->arr) {
                    const EjVal *idv = tc.get("id");
                    if (idv && idv->type == EJ_STR &&
                        std::find(call_ids.begin(), call_ids.end(), idv->sval) == call_ids.end()) {
                        call_ids.push_back(idv->sval);
                        call_sigs.push_back(format_tool_call_sig(tc));
                    }
                }
                for (size_t ci = 0; ci < call_ids.size(); ci++) {
                    const auto &cid = call_ids[ci];
                    const std::string &csig = call_sigs[ci];
                    for (const EjVal *res : results) {
                        const EjVal *tcid = res->get("tool_call_id");
                        if (tcid && tcid->type == EJ_STR && tcid->sval == cid) emit_turn("tool", res, &csig);
                    }
                }
                std::string fallback_sig = (!tcs->arr.empty()) ? format_tool_call_sig(tcs->arr[0]) : "";
                for (const EjVal *res : results) {
                    const EjVal *tcid = res->get("tool_call_id");
                    std::string sv = (tcid && tcid->type == EJ_STR) ? tcid->sval : "";
                    if (std::find(call_ids.begin(), call_ids.end(), sv) == call_ids.end()) {
                        emit_turn("tool", res, fallback_sig.empty() ? nullptr : &fallback_sig);
                    }
                }
            }
        }
    }

    out += "\nAssistant<ctrl0><ctrl1>";
    if (!enable_thinking) out += "<ctrl2>";
    return out;
}

/* ---- HTTP I/O Helpers ---------------------------------------------------- */
static bool http_send_all(int fd, const char *buf, size_t len) {
    size_t sent = 0;
    while (sent < len) {
        ssize_t w = send(fd, buf + sent, len - sent, MSG_NOSIGNAL);
        if (w <= 0) {
            if (w < 0 && errno == EINTR) continue;
            return false;
        }
        sent += (size_t)w;
    }
    return true;
}

static bool http_send_str(int fd, const std::string &s) {
    return http_send_all(fd, s.data(), s.size());
}

struct HttpRequest {
    std::string method;
    std::string path;
    std::string body;
};

static bool http_read_request(int fd, HttpRequest &req) {
    req.method.clear(); req.path.clear(); req.body.clear();
    std::string raw;
    char tmp[8192];
    size_t hdr_end = std::string::npos;
    size_t content_len = 0;

    while (hdr_end == std::string::npos) {
        ssize_t r = recv(fd, tmp, sizeof(tmp), 0);
        if (r <= 0) {
            if (r < 0 && errno == EINTR) continue;
            return false;
        }
        raw.append(tmp, (size_t)r);
        hdr_end = raw.find("\r\n\r\n");
        if (raw.size() > 64 * 1024 * 1024) return false;
    }

    /* Parse request line */
    size_t line_end = raw.find("\r\n");
    if (line_end == std::string::npos) return false;
    std::string line = raw.substr(0, line_end);
    size_t sp1 = line.find(' ');
    if (sp1 == std::string::npos) return false;
    size_t sp2 = line.find(' ', sp1 + 1);
    req.method = line.substr(0, sp1);
    req.path = (sp2 == std::string::npos) ? line.substr(sp1 + 1) : line.substr(sp1 + 1, sp2 - sp1 - 1);
    size_t qm = req.path.find('?');
    if (qm != std::string::npos) req.path.resize(qm);

    /* Find Content-Length & Expect: 100-continue (case-insensitive) */
    bool expect_100 = false;
    size_t pos = line_end + 2;
    while (pos < hdr_end) {
        size_t next = raw.find("\r\n", pos);
        if (next == std::string::npos || next > hdr_end) break;
        if (next - pos > 15 && strncasecmp(raw.data() + pos, "Content-Length:", 15) == 0) {
            content_len = (size_t)strtoull(raw.data() + pos + 15, nullptr, 10);
        } else if (next - pos > 7 && strncasecmp(raw.data() + pos, "Expect:", 7) == 0) {
            std::string ev(raw.data() + pos + 7, next - (pos + 7));
            if (ev.find("100-continue") != std::string::npos || ev.find("100-Continue") != std::string::npos) {
                expect_100 = true;
            }
        }
        pos = next + 2;
    }

    size_t body_start = hdr_end + 4;
    if (content_len > 64 * 1024 * 1024) return false;
    if (expect_100 && raw.size() <= body_start && content_len > 0) {
        static const char cont[] = "HTTP/1.1 100 Continue\r\n\r\n";
        http_send_all(fd, cont, sizeof(cont) - 1);
    }
    req.body.reserve(content_len);
    if (raw.size() > body_start) {
        size_t avail = raw.size() - body_start;
        req.body.append(raw.data() + body_start, avail < content_len ? avail : content_len);
    }
    while (req.body.size() < content_len) {
        ssize_t r = recv(fd, tmp, sizeof(tmp), 0);
        if (r <= 0) {
            if (r < 0 && errno == EINTR) continue;
            return false;
        }
        size_t need = content_len - req.body.size();
        req.body.append(tmp, (size_t)r < need ? (size_t)r : need);
    }
    return true;
}

static void http_send_json(int fd, int status, const char *status_text, const std::string &body) {
    char hdr[512];
    int n = snprintf(hdr, sizeof(hdr),
        "HTTP/1.1 %d %s\r\n"
        "Content-Type: application/json\r\n"
        "Content-Length: %zu\r\n"
        "Access-Control-Allow-Origin: *\r\n"
        "Connection: close\r\n\r\n",
        status, status_text, body.size());
    http_send_all(fd, hdr, (size_t)n);
    http_send_str(fd, body);
}

static bool http_begin_sse(int fd) {
    static const char hdr[] =
        "HTTP/1.1 200 OK\r\n"
        "Content-Type: text/event-stream; charset=utf-8\r\n"
        "Cache-Control: no-cache\r\n"
        "X-Accel-Buffering: no\r\n"
        "Access-Control-Allow-Origin: *\r\n"
        "Connection: close\r\n\r\n";
    return http_send_all(fd, hdr, sizeof(hdr) - 1);
}

/* ---- Streaming Ergo Response Parser (reasoning / tool_calls / content) --- */
struct ErgoToolCallOut {
    std::string id;
    std::string name;
    std::string arguments;
};

struct ErgoStreamState {
    enum Mode { MODE_THINK = 0, MODE_CONTENT = 1, MODE_TOOL = 2 } mode;
    ErgoUtf8Buf utf8;
    std::string tool_buf;
    std::string all_reasoning;
    std::string all_content;
    std::vector<ErgoToolCallOut> all_tools;
    int reasoning_tokens = 0;
    int completion_tokens = 0;
    int tool_idx = 0;
    int client_fd = -1;
    bool stream = false;
    bool client_alive = true;
    std::string req_id;
    long created = 0;
    std::string model_name;
    std::vector<std::string> stop_seqs;
    bool hit_stop_seq = false;

    void init(int fd, bool is_stream, const std::string &id, long ts,
              const std::string &model, bool enable_thinking,
              const std::vector<std::string> &stops) {
        mode = enable_thinking ? MODE_THINK : MODE_CONTENT;
        utf8.pending.clear();
        tool_buf.clear();
        all_reasoning.clear();
        all_content.clear();
        all_tools.clear();
        reasoning_tokens = 0;
        completion_tokens = 0;
        tool_idx = 0;
        client_fd = fd;
        stream = is_stream;
        client_alive = true;
        req_id = id;
        created = ts;
        model_name = model;
        stop_seqs = stops;
        hit_stop_seq = false;
    }

    void emit_initial_role() {
        if (!stream || !client_alive) return;
        std::string ev;
        ev.reserve(192);
        ev += "data: {\"id\":\"";
        ev += req_id;
        ev += "\",\"object\":\"chat.completion.chunk\",\"created\":";
        ev += std::to_string(created);
        ev += ",\"model\":\"";
        ev += model_name;
        ev += "\",\"choices\":[{\"index\":0,\"delta\":{\"role\":\"assistant\"},\"finish_reason\":null}]}\n\n";
        if (!http_send_str(client_fd, ev)) client_alive = false;
    }

    void emit_sse_delta(const char *field, const std::string &text) {
        if (!stream || !client_alive || text.empty()) return;
        std::string ev;
        ev.reserve(text.size() + 192);
        ev += "data: {\"id\":\"";
        ev += req_id;
        ev += "\",\"object\":\"chat.completion.chunk\",\"created\":";
        ev += std::to_string(created);
        ev += ",\"model\":\"";
        ev += model_name;
        ev += "\",\"choices\":[{\"index\":0,\"delta\":{\"";
        ev += field;
        ev += "\":\"";
        ej_escape_json(ev, text);
        ev += "\"},\"finish_reason\":null}]}\n\n";
        if (!http_send_str(client_fd, ev)) client_alive = false;
    }

    void emit_tool_call(const std::string &raw_json) {
        std::string name, args = "{}";
        EjParser jp{raw_json.data(), raw_json.size(), 0};
        EjVal v;
        if (jp.parse_value(v) && v.type == EJ_OBJ) {
            if (const EjVal *nm = v.get("name")) {
                if (nm->type == EJ_STR) name = nm->sval;
            }
            if (const EjVal *av = v.get("arguments")) {
                if (av->type == EJ_STR) args = av->sval;
                else { args.clear(); ej_serialize_compact(args, *av); }
            }
        }
        if (name.empty()) return;
        int idx = tool_idx++;
        char tcid[128];
        snprintf(tcid, sizeof(tcid), "call_%s_%d", req_id.empty() ? "ergo" : req_id.c_str(), idx + 1);
        all_tools.push_back({tcid, name, args});
        if (stream && client_alive) {
            std::string ev;
            ev.reserve(args.size() + 256);
            ev += "data: {\"id\":\"";
            ev += req_id;
            ev += "\",\"object\":\"chat.completion.chunk\",\"created\":";
            ev += std::to_string(created);
            ev += ",\"model\":\"";
            ev += model_name;
            ev += "\",\"choices\":[{\"index\":0,\"delta\":{\"tool_calls\":[{\"index\":";
            ev += std::to_string(idx);
            ev += ",\"id\":\"";
            ev += tcid;
            ev += "\",\"type\":\"function\",\"function\":{\"name\":\"";
            ej_escape_json(ev, name);
            ev += "\",\"arguments\":\"";
            ej_escape_json(ev, args);
            ev += "\"}}]},\"finish_reason\":null}]}\n\n";
            if (!http_send_str(client_fd, ev)) client_alive = false;
        }
    }

    /* Returns true if generation should stop (EOS / <ctrl100> / stop seq) */
    bool on_token(int tid, const ErgoTokenizer &tok) {
        if (tid == ER_TOK_EOS || tid == ER_TOK_CTRL100) {
            std::string tail = utf8.flush();
            if (!tail.empty()) {
                if (mode == MODE_THINK) { all_reasoning += tail; emit_sse_delta("reasoning_content", tail); }
                else if (mode == MODE_CONTENT) { all_content += tail; emit_sse_delta("content", tail); }
            }
            return true;
        }
        completion_tokens++;
        if (tid == ER_TOK_CTRL1) {
            std::string tail = utf8.flush();
            if (!tail.empty() && mode == MODE_CONTENT) { all_content += tail; emit_sse_delta("content", tail); }
            mode = MODE_THINK;
            return false;
        }
        if (tid == ER_TOK_CTRL2) {
            std::string tail = utf8.flush();
            if (!tail.empty() && mode == MODE_THINK) { all_reasoning += tail; emit_sse_delta("reasoning_content", tail); }
            mode = MODE_CONTENT;
            return false;
        }
        if (tid == ER_TOK_CTRL3) {
            std::string tail = utf8.flush();
            if (!tail.empty() && mode == MODE_CONTENT) { all_content += tail; emit_sse_delta("content", tail); }
            tool_buf.clear();
            mode = MODE_TOOL;
            return false;
        }
        if (tid == ER_TOK_CTRL4) {
            tool_buf += utf8.flush();
            emit_tool_call(tool_buf);
            tool_buf.clear();
            mode = MODE_CONTENT;
            return false;
        }

        const std::string &raw = tok.decode_piece(tid);
        std::string ready = utf8.push(raw);
        if (mode == MODE_THINK) {
            reasoning_tokens++;
            if (!ready.empty()) {
                all_reasoning += ready;
                emit_sse_delta("reasoning_content", ready);
            }
        } else if (mode == MODE_TOOL) {
            tool_buf += ready;
        } else {
            if (!ready.empty()) {
                all_content += ready;
                if (!stop_seqs.empty()) {
                    for (const auto &ss : stop_seqs) {
                        if (!ss.empty() && all_content.size() >= ss.size() &&
                            all_content.compare(all_content.size() - ss.size(), ss.size(), ss) == 0) {
                            hit_stop_seq = true;
                            break;
                        }
                    }
                }
                emit_sse_delta("content", ready);
            }
        }
        return hit_stop_seq || !client_alive;
    }

    void finish(
        const char *finish_reason,
        int prompt_tokens, int cached_tokens,
        double ttft_ms, double decode_ms, double decode_tok_s, double avg_accept
    ) {
        if (stream) {
            if (!client_alive) return;
            std::string fin;
            fin.reserve(512);
            fin += "data: {\"id\":\"";
            fin += req_id;
            fin += "\",\"object\":\"chat.completion.chunk\",\"created\":";
            fin += std::to_string(created);
            fin += ",\"model\":\"";
            fin += model_name;
            fin += "\",\"choices\":[{\"index\":0,\"delta\":{},\"finish_reason\":\"";
            fin += finish_reason;
            fin += "\"}]}\n\n";
            char ubuf[768];
            snprintf(ubuf, sizeof(ubuf),
                "data: {\"id\":\"%s\",\"object\":\"chat.completion.chunk\",\"created\":%ld,\"model\":\"%s\","
                "\"choices\":[],"
                "\"usage\":{\"prompt_tokens\":%d,\"completion_tokens\":%d,\"total_tokens\":%d,"
                "\"prompt_tokens_details\":{\"cached_tokens\":%d},"
                "\"completion_tokens_details\":{\"reasoning_tokens\":%d}},"
                "\"psionic_metrics\":{\"ttft_ms\":%.2f,\"prefill_ms\":%.2f,\"decode_ms\":%.2f,"
                "\"decode_tok_s\":%.2f,\"avg_accept\":%.2f,\"dspark_active\":true}}\n\n"
                "data: [DONE]\n\n",
                req_id.c_str(), created, model_name.c_str(),
                prompt_tokens, completion_tokens, prompt_tokens + completion_tokens,
                cached_tokens, reasoning_tokens,
                ttft_ms, ttft_ms, decode_ms, decode_tok_s, avg_accept);
            fin += ubuf;
            http_send_str(client_fd, fin);
        } else {
            std::string out;
            out.reserve(all_content.size() + all_reasoning.size() + 1024);
            out += "{\"id\":\"";
            out += req_id;
            out += "\",\"object\":\"chat.completion\",\"created\":";
            out += std::to_string(created);
            out += ",\"model\":\"";
            out += model_name;
            out += "\",\"choices\":[{\"index\":0,\"message\":{\"role\":\"assistant\",\"content\":\"";
            ej_escape_json(out, all_content);
            out.push_back('"');
            if (!all_reasoning.empty()) {
                out += ",\"reasoning_content\":\"";
                ej_escape_json(out, all_reasoning);
                out.push_back('"');
            }
            if (!all_tools.empty()) {
                out += ",\"tool_calls\":[";
                for (size_t i = 0; i < all_tools.size(); i++) {
                    if (i) out.push_back(',');
                    out += "{\"id\":\"";
                    out += all_tools[i].id;
                    out += "\",\"type\":\"function\",\"function\":{\"name\":\"";
                    ej_escape_json(out, all_tools[i].name);
                    out += "\",\"arguments\":\"";
                    ej_escape_json(out, all_tools[i].arguments);
                    out += "\"}}";
                }
                out.push_back(']');
            }
            out += "},\"finish_reason\":\"";
            out += finish_reason;
            char ubuf[768];
            snprintf(ubuf, sizeof(ubuf),
                "\"}],\"usage\":{\"prompt_tokens\":%d,\"completion_tokens\":%d,\"total_tokens\":%d,"
                "\"prompt_tokens_details\":{\"cached_tokens\":%d},"
                "\"completion_tokens_details\":{\"reasoning_tokens\":%d}},"
                "\"psionic_metrics\":{\"ttft_ms\":%.2f,\"prefill_ms\":%.2f,\"decode_ms\":%.2f,"
                "\"decode_tok_s\":%.2f,\"avg_accept\":%.2f,\"dspark_active\":true}}",
                prompt_tokens, completion_tokens, prompt_tokens + completion_tokens,
                cached_tokens, reasoning_tokens,
                ttft_ms, ttft_ms, decode_ms, decode_tok_s, avg_accept);
            out += ubuf;
            http_send_json(client_fd, 200, "OK", out);
        }
    }
};

#endif /* PSIONIC_ERGO_SERVE_H */
