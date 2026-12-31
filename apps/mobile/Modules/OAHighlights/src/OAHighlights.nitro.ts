import { Android, iOS, type HybridObject } from "nitro-core";

export * from "#nitro/OAHighlights";

/** Native @pierre/highlights 153-language syntax lexer compiled to C with wasm2c. */
@iOS({
  language: "c++",
  implementation: { include: '"HybridOAHighlights.hpp"', className: "HybridOAHighlights" },
})
@Android({
  language: "c++",
  implementation: { include: '"HybridOAHighlights.hpp"', className: "HybridOAHighlights" },
})
export declare class OAHighlights extends HybridObject {
  public constructor();

  /**
   * Lexes `source` with @pierre/highlights language `language`. Returns
   * `(endUtf16, tokenId)` uint32 pairs, where token ID 0xffffffff ends a line,
   * or undefined when the lexer could not run.
   */
  tokenize(source: string, language: number): ArrayBuffer | undefined;
}
