import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/vitest";
import { expect } from "vitest";
import { detectSecrets, redactSecrets } from "./secretMasking.ts";
import { healStreamingMarkdown } from "./streamingMarkdown.ts";

const ALNUM = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";

const genAlnum = (len: number) =>
  gen.stringOf(gen.constantFrom(...ALNUM.split("")), { minLength: len, maxLength: len });

const genProse = gen.string({ maxLength: 40 });

propTest(
  "redactSecrets is idempotent and never leaks generated GitHub/Anthropic/AWS tokens",
  property(
    genProse,
    genProse,
    gen.oneOf(
      genAlnum(36).map((s) => `ghp_${s}`),
      genAlnum(40).map((s) => `sk-ant-api03-${s}`),
      genAlnum(16).map((s) => `AKIA${s.toUpperCase()}`),
    ),
    (prefix, suffix, secret, cx) => {
      const sample = `${prefix} ${secret} ${suffix}`;
      cx.collect(secret.slice(0, 4));
      const once = redactSecrets(sample);
      const twice = redactSecrets(once);
      expect(once).not.toContain(secret);
      expect(twice).toBe(once);
      expect(detectSecrets(sample).length).toBeGreaterThanOrEqual(1);
    },
  ),
);

propTest(
  "healStreamingMarkdown never throws and returns a string for arbitrary partial markdown chunks",
  property(
    gen.string({ maxLength: 120 }),
    gen.constantFrom("", "| Col A | Col B |\n", "```ts\nconst x = 1", "**bold"),
    (body, tail) => {
      const input = `${body}\n${tail}`;
      const healed = healStreamingMarkdown(input);
      expect(typeof healed).toBe("string");
    },
  ),
);
