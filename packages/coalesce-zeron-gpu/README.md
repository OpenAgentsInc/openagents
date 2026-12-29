# `@openagentsinc/coalesce-zeron-gpu`

Standalone Coalesce Pure-GPU component library porting **100% of Zeron `v0.3.39` (`apps/zgx/ui/ds/`)** into single-source Coax (`runtime/local/ui/zeron_kit/*.coax`) + multi-target GPU shaders (`.metallib`, `.spv`, `.wgsl`).

## Launch the Interactive Pure-GPU Gallery

```sh
pnpm --dir apps/zeron-gpu-gallery start
```

Or run the automated 40-frame GPU verification suite (`20` pages × `Zeron Dark` & `Zeron Light`):

```sh
pnpm --dir apps/zeron-gpu-gallery self-test
```

## Shortcuts inside the Gallery

- `↑` / `↓` — Step through all 20 component pages
- `T` — Cycle themes (`Zeron Dark`, `Zeron Light`, `Psionic`, `Psionic UNN`)
- `F` — Toggle Frosted Glass vs Solid surface material
- Click any control (`Switch`, `Checkbox`, `Radio`, `Segmented`, `Slider`, `EffortSlider`, `NumberStepper`, `Tabs`, `Select`, `DatePicker`, `EmojiPicker`, `Overlays`, `Composer`, `OptionCards`, `Steps`, `Activity`, `Diff`) to test it live at 60–120 Hz on GPU.
