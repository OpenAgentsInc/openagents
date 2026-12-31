#pragma once

#include <OAHighlights/HybridOAHighlightsSpec.hpp>

namespace margelo::nitro::oahighlights {

class HybridOAHighlights : public HybridOAHighlightsSpec {
public:
  HybridOAHighlights() = default;

  std::optional<ArrayBuffer> tokenize(const std::string& source, double language) override;
};

} // namespace margelo::nitro::oahighlights
