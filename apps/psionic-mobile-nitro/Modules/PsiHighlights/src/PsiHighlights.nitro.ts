import { Android, iOS, type HybridObject } from "nitro-core";

export * from "#nitro/PsiHighlights";

/** Native @pierre/highlights syntax lexer compiled to C with wasm2c. */
@iOS({
  language: "c++",
  implementation: { include: '"HybridPsiHighlights.hpp"', className: "HybridPsiHighlights" },
})
@Android({
  language: "c++",
  implementation: { include: '"HybridPsiHighlights.hpp"', className: "HybridPsiHighlights" },
})
export declare class PsiHighlights extends HybridObject {
  public constructor();

  /**
   * Lexes `source` with @pierre/highlights language `language`. Returns
   * `(endUtf16, tokenId)` uint32 pairs, where token ID 0xffffffff ends a line,
   * or undefined when the lexer could not run.
   */
  tokenize(source: string, language: number): ArrayBuffer | undefined;
}
