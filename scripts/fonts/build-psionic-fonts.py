#!/usr/bin/env python3
"""
Deterministic build pipeline for the canonical Psionic Sans & Psionic Mono variable fonts
(SIL Open Font License 1.1).

- Psionic Sans ("Precision Neo-Grotesque"):
  Built from Inter v4.1 (`InterVariable.ttf`, rsms/inter, SIL OFL 1.1):
  - Full 2-axis variable font: `opsz` (14..32 automatic Display/Text optical sizing) x `wght` (100..900)
  - Promoted precision technical alternates by default (in-place glyf/hmtx/gvar swap preserving kerning & tnum):
    - `1` -> straight-angled technical flag (`one.ss01` / `one.tf.ss01`)
    - `3` -> flat-top schematic `3` (`three.1` / `three.1.tf`)
    - `4` -> open-top drafting `4` (`four.ss01` / `four.tf.ss01`)
    - `6`, `9` -> straight-diagonal open `6` & `9` (`six.ss01`, `nine.ss01` + `.tf`)
    - `G` -> spurred architectural `G` (`G.1`)
  - Native Greek `Ψ`/`ψ` (`U+03A8`/`U+03C8`), `tnum`, `zero`, `case`, `ss01`..`ss08`, `cv01`..`cv13`.

- Psionic Mono ("Swiss Technical Mono"):
  Built from `GeistMono.glyphspackage` (vercel/geist-font, SIL OFL 1.1):
  - Full `wght` (100..900, default 400 Regular) variable font on a strict `600 / 1000` UPM cell
  - Preserves Geist Mono's crisp Swiss neo-grotesque letterforms, numerals, punctuation, and box/block geometry
  - Adds native 3-master zero-overlap `Ψ` (`U+03A8`), `ψ` (`U+03C8`), `❯` (`U+276F`), and `◇` (`U+25C7`)

Usage:
  python3 scripts/fonts/build-psionic-fonts.py \
    <path-to-InterVariable.ttf> \
    <path-to-GeistMono.glyphspackage> \
    <out-dir>
"""

from __future__ import annotations

import copy
import pathlib
import sys

import glyphsLib
from glyphsLib.classes import GSGlyph, GSLayer, GSNode, GSPath
from fontTools.subset import Options as SubsetOptions, Subsetter
from fontTools.ttLib import TTFont
import ufo2ft

KAPPA = 0.5522847498

OFL_TEXT = """Copyright 2026 OpenAgents, Inc. (https://openagents.com),
with Reserved Font Names "Psionic Sans" and "Psionic Mono".

Portions of Psionic Sans are Copyright 2020 The Inter Project Authors
(https://github.com/rsms/inter).
Portions of Psionic Mono are Copyright 2024 Vercel, Inc.
(https://github.com/vercel/geist-font).

This Font Software is licensed under the SIL Open Font License, Version 1.1.
This license is copied below, and is also available with a FAQ at:
https://openfontlicense.org
"""


def swap_glyph_data(tt: TTFont, g1: str, g2: str) -> None:
    glyf = tt["glyf"]
    hmtx = tt["hmtx"].metrics
    gvar = tt["gvar"].variations if "gvar" in tt else None
    if g1 not in glyf or g2 not in glyf:
        return
    # Materialize lazy gvar & glyf BEFORE mutating glyf point counts
    v1 = copy.deepcopy(gvar.get(g1, [])) if gvar is not None else []
    v2 = copy.deepcopy(gvar.get(g2, [])) if gvar is not None else []
    glyph1 = copy.deepcopy(glyf[g1])
    glyph2 = copy.deepcopy(glyf[g2])
    glyf[g1], glyf[g2] = glyph2, glyph1
    hmtx[g1], hmtx[g2] = hmtx[g2], hmtx[g1]
    if gvar is not None:
        gvar[g1] = v2
        gvar[g2] = v1


def scrub_metadata(tt: TTFont, family_name: str, upstream_credit: str, is_mono: bool) -> None:
    ps_base = family_name.replace(" ", "")
    copyright_str = (
        f"Copyright 2026 OpenAgents, Inc. (https://openagents.com), "
        f"with portions {upstream_credit}. Licensed under the SIL Open Font License, Version 1.1."
    )
    for rec in tt["name"].names:
        val = rec.toUnicode()
        if rec.nameID == 0:
            rec.string = copyright_str.encode(rec.getEncoding())
        elif rec.nameID in (1, 16):
            rec.string = family_name.encode(rec.getEncoding())
        elif rec.nameID in (2, 17):
            rec.string = "Regular".encode(rec.getEncoding())
        elif rec.nameID == 4:
            rec.string = f"{family_name} Regular".encode(rec.getEncoding())
        elif rec.nameID == 6:
            rec.string = f"{ps_base}-Regular".encode(rec.getEncoding())
        elif any(tok in val for tok in ("Inter", "Geist")):
            cleaned = (
                val.replace("Inter Variable", family_name)
                .replace("Inter", family_name)
                .replace("Geist Mono", family_name)
                .replace("GeistMono", ps_base)
                .replace("Geist", family_name)
            )
            rec.string = cleaned.encode(rec.getEncoding())

    tt["OS/2"].achVendID = "OAGN"
    tt["OS/2"].usWeightClass = 400
    if is_mono:
        tt["post"].isFixedPitch = 1
        tt["OS/2"].panose.bProportion = 9


def build_psionic_sans(inter_ttf: pathlib.Path, out_dir: pathlib.Path) -> None:
    tt = TTFont(str(inter_ttf))
    pairs = [
        ("one", "one.ss01"),
        ("one.tf", "one.tf.ss01"),
        ("three", "three.1"),
        ("three.tf", "three.1.tf"),
        ("four", "four.ss01"),
        ("four.tf", "four.tf.ss01"),
        ("six", "six.ss01"),
        ("six.tf", "six.tf.ss01"),
        ("nine", "nine.ss01"),
        ("nine.tf", "nine.tf.ss01"),
        ("G", "G.1"),
    ]
    for a, b in pairs:
        swap_glyph_data(tt, a, b)

    opts = SubsetOptions()
    opts.hinting = False
    opts.layout_features = [
        "kern", "liga", "calt", "ccmp", "locl", "mark", "mkmk",
        "tnum", "pnum", "zero", "case", "cpsp",
        "ss01", "ss02", "ss03", "ss04", "ss07", "ss08",
        "cv01", "cv02", "cv03", "cv04", "cv05", "cv06", "cv08", "cv09", "cv10", "cv11",
    ]
    opts.name_IDs = ["*"]
    opts.name_legacy = True
    opts.name_languages = ["*"]
    opts.notdef_outline = True
    opts.recalc_bounds = True
    subsetter = Subsetter(options=opts)
    keep_unicodes = (
        list(range(0x0020, 0x0180))
        + [0x0192, 0x0218, 0x0219, 0x021A, 0x021B, 0x0237, 0x0259]
        + list(range(0x02B0, 0x03D0))
        + list(range(0x1E80, 0x1F00))
        + list(range(0x2000, 0x2200))
        + list(range(0x2200, 0x2330))
        + list(range(0x25A0, 0x2600))
        + [0x2713, 0x2714, 0x2715, 0x2716, 0x2717, 0x2718, 0x2726, 0x2727, 0x276F, 0xFEFF, 0xFFFD]
    )
    subsetter.populate(unicodes=keep_unicodes)
    subsetter.subset(tt)

    scrub_metadata(
        tt,
        family_name="Psionic Sans",
        upstream_credit="Copyright 2020 The Inter Project Authors (https://github.com/rsms/inter)",
        is_mono=False,
    )

    out_dir.mkdir(parents=True, exist_ok=True)
    ttf_out = out_dir / "PsionicSans-Variable.ttf"
    woff2_out = out_dir / "PsionicSans-Variable.woff2"
    tt.save(str(ttf_out))
    tt.flavor = "woff2"
    tt.save(str(woff2_out))
    print(f"Wrote {ttf_out.name} ({ttf_out.stat().st_size // 1024} KB) & {woff2_out.name} ({woff2_out.stat().st_size // 1024} KB)")


def make_closed_path(pts: list[tuple[float, float, str]]) -> GSPath:
    p = GSPath()
    p.closed = True
    for x, y, ntype in pts:
        n = GSNode((round(x, 1), round(y, 1)), type=ntype)
        if ntype == "curve":
            n.smooth = True
        p.nodes.append(n)
    return p


def add_psi_glyph(font: glyphsLib.GSFont, is_upper: bool) -> None:
    name = "Psi" if is_upper else "psi"
    uni = "03A8" if is_upper else "03C8"
    if name in font.glyphs:
        del font.glyphs[name]

    g = GSGlyph(name)
    g.unicode = uni
    g.export = True
    font.glyphs.append(g)

    master_specs = {
        100: (32.0, 30.0, 224.0 if is_upper else 212.0),
        400: (84.0, 76.0, 224.0 if is_upper else 212.0),
        900: (138.0, 118.0, 232.0 if is_upper else 220.0),
    }

    y_top = 710.0 if is_upper else 530.0
    y_bot = 0.0 if is_upper else -150.0
    y_prong_top = 710.0 if is_upper else 530.0
    y_bend = 415.0 if is_upper else 270.0
    y_cup_bot = 180.0 if is_upper else 35.0

    for m in font.masters:
        w_axis = int(round(m.axes[0]))
        stem_w, prong_w, span = master_specs.get(w_axis, master_specs[400])
        hs = stem_w * 0.5
        hp = prong_w * 0.5
        cx = 300.0

        layer = GSLayer()
        layer.layerId = m.id
        layer.associatedMasterId = m.id
        layer.width = 600

        y_ci = y_cup_bot + prong_w * 0.94
        x_lo = cx - span - hp
        x_li = cx - span + hp
        x_ri = cx + span - hp
        x_ro = cx + span + hp

        dx_o = (cx - hs) - x_lo
        dy_o = y_bend - y_cup_bot
        dx_i = (cx - hs) - x_li
        dy_i = y_bend - y_ci

        pts = [
            (cx - hs, y_bot, "line"),
            (cx + hs, y_bot, "line"),
            (cx + hs, y_cup_bot, "line"),
            (cx + hs + KAPPA * dx_o, y_cup_bot, "offcurve"),
            (x_ro, y_bend - KAPPA * dy_o, "offcurve"),
            (x_ro, y_bend, "curve"),
            (x_ro, y_prong_top, "line"),
            (x_ri, y_prong_top, "line"),
            (x_ri, y_bend, "line"),
            (x_ri, y_bend - KAPPA * dy_i, "offcurve"),
            (cx + hs + KAPPA * dx_i, y_ci, "offcurve"),
            (cx + hs, y_ci, "curve"),
            (cx + hs, y_top, "line"),
            (cx - hs, y_top, "line"),
            (cx - hs, y_ci, "line"),
            (cx - hs - KAPPA * dx_i, y_ci, "offcurve"),
            (x_li, y_bend - KAPPA * dy_i, "offcurve"),
            (x_li, y_bend, "curve"),
            (x_li, y_prong_top, "line"),
            (x_lo, y_prong_top, "line"),
            (x_lo, y_bend, "line"),
            (x_lo, y_bend - KAPPA * dy_o, "offcurve"),
            (cx - hs - KAPPA * dx_o, y_cup_bot, "offcurve"),
            (cx - hs, y_cup_bot, "curve"),
        ]
        layer.paths.append(make_closed_path(pts))
        g.layers[m.id] = layer


def add_pointer_and_diamond(font: glyphsLib.GSFont) -> None:
    if "uni276F" not in font.glyphs:
        g = GSGlyph("uni276F")
        g.unicode = "276F"
        g.export = True
        font.glyphs.append(g)
        specs = {100: 36.0, 400: 84.0, 900: 142.0}
        for m in font.masters:
            sw = specs.get(int(round(m.axes[0])), 84.0)
            layer = GSLayer()
            layer.layerId = m.id
            layer.associatedMasterId = m.id
            layer.width = 600
            x_left, x_tip, y_mid, dy = 155.0, 445.0, 285.0, 220.0
            layer.paths.append(
                make_closed_path(
                    [
                        (x_left, y_mid - dy, "line"),
                        (x_left + sw, y_mid - dy, "line"),
                        (x_tip + sw * 0.45, y_mid, "line"),
                        (x_left + sw, y_mid + dy, "line"),
                        (x_left, y_mid + dy, "line"),
                        (x_tip - sw * 0.55, y_mid, "line"),
                    ]
                )
            )
            g.layers[m.id] = layer

    if "whiteDiamond" not in font.glyphs and "uni25C7" not in font.glyphs:
        g = GSGlyph("uni25C7")
        g.unicode = "25C7"
        g.export = True
        font.glyphs.append(g)
        specs = {100: 32.0, 400: 72.0, 900: 120.0}
        for m in font.masters:
            sw = specs.get(int(round(m.axes[0])), 72.0)
            layer = GSLayer()
            layer.layerId = m.id
            layer.associatedMasterId = m.id
            layer.width = 600
            cx, cy, ro = 300.0, 310.0, 235.0
            ri = max(60.0, ro - sw * 1.38)
            layer.paths.append(
                make_closed_path([(cx, cy - ro, "line"), (cx + ro, cy, "line"), (cx, cy + ro, "line"), (cx - ro, cy, "line")])
            )
            layer.paths.append(
                make_closed_path([(cx, cy - ri, "line"), (cx - ri, cy, "line"), (cx, cy + ri, "line"), (cx + ri, cy, "line")])
            )
            g.layers[m.id] = layer


def build_psionic_mono(geist_pkg: pathlib.Path, out_dir: pathlib.Path) -> None:
    font = glyphsLib.GSFont(str(geist_pkg))
    font.familyName = "Psionic Mono"
    add_psi_glyph(font, is_upper=True)
    add_psi_glyph(font, is_upper=False)
    add_pointer_and_diamond(font)

    ds = glyphsLib.to_designspace(font, minimal=True)
    var_tt = ufo2ft.compileVariableTTF(ds, inplace=True)

    out_dir.mkdir(parents=True, exist_ok=True)
    ttf_out = out_dir / "PsionicMono-Variable.ttf"
    woff2_out = out_dir / "PsionicMono-Variable.woff2"
    var_tt.save(str(ttf_out))

    tt = TTFont(str(ttf_out))
    scrub_metadata(
        tt,
        family_name="Psionic Mono",
        upstream_credit="Copyright 2024 Vercel, Inc. (https://github.com/vercel/geist-font)",
        is_mono=True,
    )
    tt.save(str(ttf_out))
    tt.flavor = "woff2"
    tt.save(str(woff2_out))
    print(f"Wrote {ttf_out.name} ({ttf_out.stat().st_size // 1024} KB) & {woff2_out.name} ({woff2_out.stat().st_size // 1024} KB)")


def main() -> None:
    if len(sys.argv) != 4:
        print(
            "Usage: build-psionic-fonts.py <InterVariable.ttf> <GeistMono.glyphspackage> <out-dir>",
            file=sys.stderr,
        )
        sys.exit(1)

    inter_ttf = pathlib.Path(sys.argv[1])
    geist_pkg = pathlib.Path(sys.argv[2])
    out_dir = pathlib.Path(sys.argv[3])
    build_psionic_sans(inter_ttf, out_dir)
    build_psionic_mono(geist_pkg, out_dir)


if __name__ == "__main__":
    main()
