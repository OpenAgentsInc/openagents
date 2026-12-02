#!/usr/bin/env bash
# Firm reason: 5 (thin wrapper; holds no logic)
# Dead Gears' Coax checks at the step budgets they need: the rules
# (metaverse/worlds/deadgears/rules.coax, with ecs.coax and arena.coax) and the page
# (metaverse/web/deadgears.coax). Each #test has its own budget; the page's
# full games play 6000 frames on one state (~2.8e9 steps each, measured
# 2026-10-29), over the 2e9 other realms' checks use, so both run at 4e9.
#   metaverse/worlds/deadgears/test.sh
set -euo pipefail
cd "$(dirname "$0")/../../.."
coax/bin/coax test metaverse/worlds/deadgears/rules.coax --library --steps 4000000000
coax/bin/coax test metaverse/web/deadgears.coax --steps 4000000000
# the mutants against the Metaverse Engine's navigation and sight oracles, and crowds in a passage (#12854)
coax/bin/coax test metaverse/engine/tests/crowd-deadgears.coax --library --steps 4000000000
