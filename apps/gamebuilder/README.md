# OpenAgents GameBuilder (`@openagentsinc/gamebuilder`)

Apache-2.0 Effect-3D multiplayer sandbox & World Host living directly in the OpenAgents monorepo, consuming `@openagentsinc/effect-3d`, `@openagentsinc/worlds`, and `@openagentsinc/ui` live via `workspace:*`.

## Pluggable Content Packs
Private games and hosted deployments supply their own branding, starter worlds, data-pack mods, and `.glb` assets via environment variables without forking this engine:
- `CONTENT_PACK_FILE=/path/to/content-pack.json` (or `CONTENT_PACK_JSON`)
- `BOT_GLB_FILE=/path/to/custom-bot.glb`
- `WORLD_TITLE`, `DEFAULT_SEED`, `BOT_ASSET_LABEL`
- `DATABASE_URL` (PostgreSQL), `GCS_BUCKET` (Google Cloud Storage)

## Commands
```bash
pnpm check:gamebuilder
pnpm test:gamebuilder
pnpm build:gamebuilder
```
