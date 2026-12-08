# Model Picker

## Controls

| Control | data-testid | What it does | Where it sits |
|---|---|---|---|
| Search models | `oa-model-picker-search` | Filters available models | Top of left column |
| Model option | `oa-model-option-*` | Selects enabled model | Left column model list |
| Effort option | `oa-effort-option-*` | Selects reasoning effort (`Low`..`Max`) | Right column effort list |
| Runtime permission | `oa-model-popover-perm-*` | Switches Ask / Plan / Full access (optional) | Bottom of right column |

## Findings

- `.oa-composer-popover` in `darklit-thread.css` overrode `left: 0` with `right: 0`, opening the model picker ~225px away from `oa-model-picker-trigger` — anchored `left: 0` in `#14515`.
