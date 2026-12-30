#pragma once

#include <PsiHighlights/HybridPsiHighlightsSpec.hpp>

namespace margelo::nitro::psi::highlights {

class HybridPsiHighlights : public HybridPsiHighlightsSpec {
public:
  HybridPsiHighlights() = default;

  std::optional<ArrayBuffer> tokenize(const std::string& source, double language) override;
};

} // namespace margelo::nitro::psi::highlights
