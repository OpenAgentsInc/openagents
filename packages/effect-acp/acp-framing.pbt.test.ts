import { describe, expect } from "vitest"
import { gen, property } from "@anomaly/tear/pbt"
import { propTest } from "@anomaly/tear/pbt/vitest"
import {
  detectProtocolGeneration,
  envArrayToMap,
  envMapToArray,
  negotiateProtocolVersion
} from "./src/compat.ts"
import {
  isJsonRpcNotification,
  isJsonRpcRequest,
  isJsonRpcResponse,
  parseJsonRpcText,
  validateJsonRpcValue
} from "./src/rpc.ts"
import { AcpCookieJar } from "./src/transports/http.ts"

const safeKey = gen.string({ minLength: 1, maxLength: 10, charset: "alphanumeric" })
const safeVal = gen.string({ minLength: 1, maxLength: 16, charset: "alphanumeric" })

describe("packages/effect-acp framing & compat PBT (@anomaly/tear/pbt/vitest)", () => {
  propTest(
    "parseJsonRpcText round-trips valid JSON-RPC 2.0 request/notification/response frames",
    property(
      gen.constantFrom("request", "notification", "success", "error"),
      gen.int({ min: 0, max: 100 }),
      safeKey,
      (kind, id, method, cx) => {
        cx.collect(kind)
        const frame =
          kind === "request"
            ? { jsonrpc: "2.0", id, method, params: { k: method } }
            : kind === "notification"
              ? { jsonrpc: "2.0", method, params: { k: method } }
              : kind === "success"
                ? { jsonrpc: "2.0", id, result: { ok: true } }
                : { jsonrpc: "2.0", id, error: { code: -32000, message: method } }

        const parsed = parseJsonRpcText(JSON.stringify(frame))
        expect(parsed.kind).toBe("message")
        if (parsed.kind !== "message") return
        if (kind === "request") expect(isJsonRpcRequest(parsed.message)).toBe(true)
        if (kind === "notification") expect(isJsonRpcNotification(parsed.message)).toBe(true)
        if (kind === "success" || kind === "error") expect(isJsonRpcResponse(parsed.message)).toBe(true)
      }
    )
  )

  propTest(
    "parseJsonRpcText and validateJsonRpcValue fail closed on malformed inputs without throwing",
    property(
      gen.oneOf(
        gen.string({ minLength: 0, maxLength: 32 }),
        gen.constantFrom("[]", "{}", '{"jsonrpc":"1.0","method":"x"}', '{"jsonrpc":"2.0"}', "null", "42")
      ),
      (raw, cx) => {
        const res = parseJsonRpcText(raw)
        cx.collect(res.kind)
        expect(["message", "batch", "invalid", "parse_error"]).toContain(res.kind)
        const fromVal = validateJsonRpcValue(raw)
        expect(fromVal.kind).toBe("invalid")
      }
    )
  )

  propTest(
    "AcpCookieJar respects Set-Cookie overwrite, Max-Age=0 deletion, and Cookie header formatting",
    property(
      gen.array(
        gen.record({
          name: gen.constantFrom("sid", "route", "aff"),
          value: safeVal,
          expire: gen.bool()
        }),
        { minLength: 1, maxLength: 10 }
      ),
      (ops, cx) => {
        const jar = new AcpCookieJar()
        const expected = new Map<string, string>()
        for (const op of ops) {
          const header = op.expire
            ? `${op.name}=${op.value}; Max-Age=0; Path=/`
            : `${op.name}=${op.value}; Path=/; HttpOnly`
          jar.ingestSetCookieHeader(header, 1_000)
          if (op.expire) expected.delete(op.name)
          else expected.set(op.name, op.value)
        }
        cx.collect(expected.size === 0 ? "empty-jar" : `size-${expected.size}`)
        expect(jar.snapshot()).toEqual(Object.fromEntries(expected.entries()))
        const cookieHeader = jar.toCookieHeader()
        if (expected.size === 0) {
          expect(cookieHeader).toBeUndefined()
        } else {
          expect(cookieHeader).toBeDefined()
          for (const [k, v] of expected.entries()) {
            expect(cookieHeader).toContain(`${k}=${v}`)
          }
        }
      }
    )
  )

  propTest(
    "envMapToArray <-> envArrayToMap round-trips cleanly and protocol version negotiation is monotonic",
    property(
      gen.array(gen.tuple(safeKey, safeVal), { minLength: 0, maxLength: 8 }),
      gen.int({ min: 0, max: 5 }),
      gen.array(gen.int({ min: 1, max: 4 }), { minLength: 0, maxLength: 5 }),
      (entries, requested, supported, cx) => {
        const map = Object.fromEntries(entries)
        const roundTripped = envArrayToMap(envMapToArray(map))
        expect(roundTripped).toEqual(map)

        const negotiated = negotiateProtocolVersion(requested, supported)
        const eligible = supported.filter((v) => v <= requested)
        if (eligible.length === 0) {
          cx.collect("none-eligible")
          expect(negotiated).toBeNull()
        } else {
          cx.collect("negotiated")
          expect(negotiated).toBe(Math.max(...eligible))
          const genNum = detectProtocolGeneration({ protocolVersion: negotiated })
          expect(genNum === 1 || genNum === 2).toBe(true)
        }
      }
    )
  )
})
