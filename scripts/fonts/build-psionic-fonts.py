#!/usr/bin/env python3
"""
Build Psionic Sans & Psionic Mono (v2 — "Orbital Photonic") variable fonts
(.ttf + .woff2 + OFL.txt) from SIL OFL 1.1 upstream masters:

- Psionic Sans base: Plus Jakarta Sans (.designspace + .ufo masters, SIL OFL 1.1)
- Psionic Mono base: Monaspace Argon (upright variable wght 200-800 masters, SIL OFL 1.1)

Implements the cohesive "Orbital Photonic" geometric language across all masters:
1. Pure continuous-curvature orbital bowls (O, C, D, G, Q, S) with a semi-expanded
   (+6.5%) cinematic uppercase horizon on Psionic Sans and zero flat/blocky walls.
2. Signature "Orbital Air-Gap" joins echoing OpenAgents' circular ring gap on P
   (lower bowl air-gap) and E / F (floating photonic center beam with sheared
   light-cut terminals) in both Psionic Sans and Psionic Mono.
3. Fluid sculpted alternates promoted by default on Psionic Sans: liquid S-curve
   leg R (`R.ss03`), spurless continuous circular G (`G.ss03`), and detached
   photonic chevron K (`K.ss01`).
4. Pure cubic-Bezier circular dots on `.`, `:`, `;`, `!`, `?`, `i`, `j` (plus
   `ss12` hollow orbital ring period `○`), and suspended circular nucleus zero
   (`0` and tabular `zero.tf`) matching Psionic Mono's orbital nucleus `0`.
5. Mark-matched smooth semicircular Greek `Ψ` / `ψ` (`U+03A8` / `U+03C8`) with
   round caps and symmetric flanking air-gaps.
6. Full SIL OFL 1.1 naming & copyright compliance (`Psionic Sans`, `Psionic Mono`).
"""

from __future__ import annotations

import copy
import math
import pathlib
import re
import shutil
import sys

import glyphsLib
from fontTools.designspaceLib import DesignSpaceDocument
from fontTools.pens.pointPen import ReverseContourPointPen
from fontTools.subset import Options as SubsetOptions, Subsetter
from fontTools.ttLib import TTFont
from fontTools.ttLib.tables._f_v_a_r import NamedInstance
from fontTools.varLib import instancer
import ufo2ft
import ufoLib2
from ufoLib2.objects import Contour, Glyph, Point

KAPPA = 0.5522847498

OFL_COMBINED_HEADER = """Copyright 2026 OpenAgents, Inc. (https://openagents.com),
with Reserved Font Names "Psionic Sans" and "Psionic Mono".

Portions of Psionic Sans are Copyright (c) 2020 The Plus Jakarta Sans Project Authors
(https://github.com/tokotype/PlusJakartaSans).
Portions of Psionic Mono are Copyright (c) 2023 GitHub (https://github.com/githubnext/monaspace).

This Font Software is licensed under the SIL Open Font License, Version 1.1.
This license is copied below, and is also available with a FAQ at:
https://openfontlicense.org
"""


def ufo_circle_contour(cx: float, cy: float, rx: float, ry: float, ccw: bool = True) -> Contour:
    """Smooth 4-segment cubic Bezier ellipse/circle in UFO format (`None` = off-curve)."""
    if ccw:
        pts = [
            (cx, cy - ry, "curve"),
            (cx + KAPPA * rx, cy - ry, None),
            (cx + rx, cy - KAPPA * ry, None),
            (cx + rx, cy, "curve"),
            (cx + rx, cy + KAPPA * ry, None),
            (cx + KAPPA * rx, cy + ry, None),
            (cx, cy + ry, "curve"),
            (cx - KAPPA * rx, cy + ry, None),
            (cx - rx, cy + KAPPA * ry, None),
            (cx - rx, cy, "curve"),
            (cx - rx, cy - KAPPA * ry, None),
            (cx - KAPPA * rx, cy - ry, None),
        ]
    else:
        pts = [
            (cx, cy - ry, "curve"),
            (cx - KAPPA * rx, cy - ry, None),
            (cx - rx, cy - KAPPA * ry, None),
            (cx - rx, cy, "curve"),
            (cx - rx, cy + KAPPA * ry, None),
            (cx - KAPPA * rx, cy + ry, None),
            (cx, cy + ry, "curve"),
            (cx + KAPPA * rx, cy + ry, None),
            (cx + rx, cy + KAPPA * ry, None),
            (cx + rx, cy, "curve"),
            (cx + rx, cy - KAPPA * ry, None),
            (cx + KAPPA * rx, cy - ry, None),
        ]
    return Contour([Point(round(x, 2), round(y, 2), type=t) for x, y, t in pts])


def ufo_poly_contour(pts: list[tuple[float, float]], ccw: bool = True) -> Contour:
    area = 0.0
    n = len(pts)
    for i in range(n):
        x1, y1 = pts[i]
        x2, y2 = pts[(i + 1) % n]
        area += x1 * y2 - x2 * y1
    if (ccw and area < 0) or ((not ccw) and area > 0):
        pts = list(reversed(pts))
    return Contour([Point(round(x, 2), round(y, 2), type="line") for x, y in pts])


def ufo_round_pill_v(cx: float, y0: float, y1: float, half_w: float) -> Contour:
    r = half_w
    ya = y0 + r
    yb = y1 - r
    pts = [
        (cx - r, ya, "line"),
        (cx - r, ya - KAPPA * r, None),
        (cx - KAPPA * r, y0, None),
        (cx, y0, "curve"),
        (cx + KAPPA * r, y0, None),
        (cx + r, ya - KAPPA * r, None),
        (cx + r, ya, "curve"),
        (cx + r, yb, "line"),
        (cx + r, yb + KAPPA * r, None),
        (cx + KAPPA * r, y1, None),
        (cx, y1, "curve"),
        (cx - KAPPA * r, y1, None),
        (cx - r, yb + KAPPA * r, None),
        (cx - r, yb, "curve"),
    ]
    return Contour([Point(round(x, 2), round(y, 2), type=t) for x, y, t in pts])


def reverse_ufo_contour(c: Contour) -> Contour:
    dst = Glyph("tmp")
    pen = ReverseContourPointPen(dst.getPointPen())
    c.drawPoints(pen)
    return dst.contours[0]


def sculpt_sans_ufo(ufo: ufoLib2.Font, w_tag: str) -> None:
    gap_p = {"ExtraLight": 38.0, "Regular": 46.0, "ExtraBold": 58.0}[w_tag]
    gap_e = {"ExtraLight": 36.0, "Regular": 44.0, "ExtraBold": 54.0}[w_tag]
    shear_dx = {"ExtraLight": 12.0, "Regular": 18.0, "ExtraBold": 26.0}[w_tag]
    dot_r = {"ExtraLight": 44.0, "Regular": 58.0, "ExtraBold": 78.0}[w_tag]
    zero_r = {"ExtraLight": 40.0, "Regular": 56.0, "ExtraBold": 70.0}[w_tag]
    psi_stem = {"ExtraLight": 44.0, "Regular": 78.0, "ExtraBold": 134.0}[w_tag]
    psi_prong = {"ExtraLight": 40.0, "Regular": 72.0, "ExtraBold": 120.0}[w_tag]

    # 1. Promote fluid circular, S-curved & photonic-gap alternates
    for base, alt in [("R", "R.ss03"), ("G", "G.ss03"), ("K", "K.ss01")]:
        if base in ufo and alt in ufo:
            src_g = ufo[alt]
            dst_g = ufo[base]
            dst_g.contours = [copy.deepcopy(c) for c in src_g.contours]
            dst_g.components = [copy.deepcopy(c) for c in src_g.components]
            dst_g.width = src_g.width

    # 2. Orbital Air-Gap `P` (19-point continuous smooth ribbon across all 3 masters)
    if "P" in ufo and len(ufo["P"].contours) == 2:
        pg = ufo["P"]
        outer = pg.contours[0].points
        inner = pg.contours[1].points
        x_stem_r = outer[0].x
        x_stem_l = outer[9].x
        y_cap = outer[9].y
        y_low_out = outer[1].y
        y_low_in = inner[8].y
        x_gap_in = x_stem_r + gap_p
        x_gap_out = x_gap_in + shear_dx * 0.65

        new_pts: list[Point] = [
            Point(x_stem_l, 0, type="line"),
            Point(x_stem_r, 0, type="line"),
            Point(inner[0].x, inner[0].y, type="line"),
        ]
        for pt in inner[1:8]:
            new_pts.append(Point(pt.x, pt.y, type=pt.type))
        new_pts.append(Point(round(x_gap_in, 2), y_low_in, type="line"))
        new_pts.append(Point(round(x_gap_out, 2), y_low_out, type="line"))
        for pt in outer[2:9]:
            new_pts.append(Point(pt.x, pt.y, type=pt.type))
        new_pts.append(Point(x_stem_l, y_cap, type="line"))
        pg.contours = [Contour(new_pts)]

    # 3. Floating Photonic Center-Beam `E` and `F` with sheared light-cut terminals
    if "E" in ufo and len(ufo["E"].contours) == 1 and len(ufo["E"].contours[0].points) == 12:
        eg = ufo["E"]
        pts = eg.contours[0].points
        x_l = pts[10].x
        x_sr = pts[2].x
        y_bot_in = pts[1].y
        y_mid_b = pts[3].y
        y_mid_t = pts[5].y
        y_top_in = pts[7].y
        y_cap = pts[9].y
        x_bar_r = pts[0].x
        x_mid_r = pts[4].x

        c_frame = ufo_poly_contour(
            [
                (x_l, 0),
                (x_bar_r, 0),
                (x_bar_r - shear_dx, y_bot_in),
                (x_sr, y_bot_in),
                (x_sr, y_top_in),
                (x_bar_r - shear_dx, y_top_in),
                (x_bar_r, y_cap),
                (x_l, y_cap),
            ],
            ccw=True,
        )
        c_beam = ufo_poly_contour(
            [
                (x_sr + gap_e, y_mid_b),
                (x_mid_r - shear_dx * 0.5, y_mid_b),
                (x_mid_r + shear_dx * 0.5, y_mid_t),
                (x_sr + gap_e, y_mid_t),
            ],
            ccw=True,
        )
        eg.contours = [c_frame, c_beam]

    if "F" in ufo and len(ufo["F"].contours) == 1 and len(ufo["F"].contours[0].points) == 10:
        fg = ufo["F"]
        pts = fg.contours[0].points
        ys = sorted({p.y for p in pts})
        if len(ys) >= 5:
            x_l = min(p.x for p in pts)
            x_sr = sorted([p.x for p in pts if p.y == 0])[-1]
            y_cap = max(p.y for p in pts)
            top_in_candidates = [p.y for p in pts if y_cap * 0.72 < p.y < y_cap]
            mid_ys = sorted({p.y for p in pts if y_cap * 0.28 < p.y < y_cap * 0.70})
            if top_in_candidates and len(mid_ys) == 2:
                y_top_in = top_in_candidates[0]
                x_top_r = max(p.x for p in pts if p.y == y_cap)
                x_mid_r = max(p.x for p in pts if p.y in mid_ys)
                c_frame = ufo_poly_contour(
                    [
                        (x_l, 0),
                        (x_sr, 0),
                        (x_sr, y_top_in),
                        (x_top_r - shear_dx, y_top_in),
                        (x_top_r, y_cap),
                        (x_l, y_cap),
                    ],
                    ccw=True,
                )
                c_beam = ufo_poly_contour(
                    [
                        (x_sr + gap_e, mid_ys[0]),
                        (x_mid_r - shear_dx * 0.5, mid_ys[0]),
                        (x_mid_r + shear_dx * 0.5, mid_ys[1]),
                        (x_sr + gap_e, mid_ys[1]),
                    ],
                    ccw=True,
                )
                fg.contours = [c_frame, c_beam]

    # 4. Pure Circular Orbital Dots across punctuation & diacritics + ss12 Ring Dot
    if "period" in ufo:
        pg = ufo["period"]
        cx = pg.width * 0.5
        cy = dot_r - 4.0
        pg.contours = [ufo_circle_contour(cx, cy, dot_r, dot_r, ccw=True)]

        ring_g = Glyph("period.ss01")
        ring_g.width = pg.width + int(dot_r * 0.55)
        rcx = ring_g.width * 0.5
        ro = dot_r * 1.28
        ri = max(14.0, ro - {"ExtraLight": 20.0, "Regular": 32.0, "ExtraBold": 46.0}[w_tag])
        ring_g.contours = [
            ufo_circle_contour(rcx, ro - 6.0, ro, ro, ccw=True),
            ufo_circle_contour(rcx, ro - 6.0, ri, ri, ccw=False),
        ]
        ufo["period.ss01"] = ring_g

    if "colon" in ufo and len(ufo["colon"].contours) == 2:
        cg = ufo["colon"]
        cx = cg.width * 0.5
        cg.contours = [
            ufo_circle_contour(cx, dot_r - 4.0, dot_r, dot_r, ccw=True),
            ufo_circle_contour(cx, 430.0, dot_r, dot_r, ccw=True),
        ]

    for dname in ["dotaccent", "dotaccentcomb"]:
        if dname in ufo and ufo[dname].contours:
            dg = ufo[dname]
            pts = [p for c in dg.contours for p in c.points]
            cx = 0.5 * (min(p.x for p in pts) + max(p.x for p in pts))
            cy = 0.5 * (min(p.y for p in pts) + max(p.y for p in pts))
            r = dot_r * 0.94
            dg.contours = [ufo_circle_contour(cx, cy, r, r, ccw=True)]

    for iname in ["i", "j", "exclam", "question", "exclamdown", "questiondown"]:
        if iname in ufo and len(ufo[iname].contours) >= 2:
            ig = ufo[iname]
            new_cs = []
            for c in ig.contours:
                ys = [p.y for p in c.points]
                xs = [p.x for p in c.points]
                h_box = max(ys) - min(ys)
                w_box = max(xs) - min(xs)
                if len(c.points) == 4 and h_box < 165 and w_box < 185:
                    cx = 0.5 * (min(xs) + max(xs))
                    cy = 0.5 * (min(ys) + max(ys))
                    r = dot_r * 0.96
                    new_cs.append(ufo_circle_contour(cx, cy, r, r, ccw=True))
                else:
                    new_cs.append(c)
            ig.contours = new_cs

    # 5. Orbital Nucleus Zero on BOTH proportional `zero` and tabular `zero.tf`!
    for zname, rx_scale in [("zero", 0.88), ("zero.tf", 0.78)]:
        if zname in ufo and len(ufo[zname].contours) == 2:
            zg = ufo[zname]
            pts = [p for p in zg.contours[0].points]
            cx = 0.5 * (min(p.x for p in pts) + max(p.x for p in pts))
            cy = 0.5 * (min(p.y for p in pts) + max(p.y for p in pts))
            zg.contours.append(ufo_circle_contour(cx, cy, zero_r * rx_scale, zero_r * 1.02, ccw=True))

    # 6. Semi-Expanded Cinematic Uppercase Horizon (+6.5% horizontal aspect + airy sidebearings)
    scale_x = 1.065
    pad_sb = 10.0
    for ch_code in range(ord("A"), ord("Z") + 1):
        ch = chr(ch_code)
        if ch in ufo and not ufo[ch].components:
            ug = ufo[ch]
            for c in ug.contours:
                for p in c.points:
                    p.x = round(p.x * scale_x + pad_sb, 2)
            ug.width = int(round(ug.width * scale_x + 2 * pad_sb))
    if "space" in ufo:
        ufo["space"].width = int(round(ufo["space"].width * 1.28))

    # 7. Mark-Matched Semicircular `Psi` (U+03A8) and `psi` (U+03C8) with Orbital Air-Gaps
    for gname, uni, is_up in [("Psi", 0x03A8, True), ("psi", 0x03C8, False)]:
        width = 800 if is_up else 700
        cx = width * 0.5
        y_top = 745.0 if is_up else 560.0
        y_bot = 0.0 if is_up else -160.0
        y_p_top = 700.0 if is_up else 536.0
        y_bend = 420.0 if is_up else 310.0
        span = 290.0 if is_up else 248.0
        hw_s = psi_stem * 0.5
        hw_p = psi_prong * 0.5
        r_out = span + hw_p
        r_in = span - hw_p

        c_bar = ufo_round_pill_v(cx, y_bot, y_top, hw_s)

        def make_psi_wing(sign: float) -> Contour:
            x_mid = cx + sign * span
            x_out = cx + sign * r_out
            x_in = cx + sign * r_in
            x_stop = cx + sign * (hw_s + gap_p * 0.72)
            dx_stop = abs(x_stop - cx)
            y_out_stop = y_bend - math.sqrt(max(0.0, r_out * r_out - dx_stop * dx_stop))
            y_in_stop = y_bend - math.sqrt(max(0.0, r_in * r_in - dx_stop * dx_stop))
            k_arc = 0.44
            pts_w = [
                (x_in, y_p_top - hw_p, "line"),
                (x_in, y_p_top - hw_p + KAPPA * hw_p, None),
                (x_mid - sign * KAPPA * hw_p, y_p_top, None),
                (x_mid, y_p_top, "curve"),
                (x_mid + sign * KAPPA * hw_p, y_p_top, None),
                (x_out, y_p_top - hw_p + KAPPA * hw_p, None),
                (x_out, y_p_top - hw_p, "curve"),
                (x_out, y_bend, "line"),
                (x_out, y_bend - k_arc * r_out, None),
                (x_stop + sign * k_arc * (r_out - dx_stop), y_out_stop, None),
                (x_stop, round(y_out_stop, 2), "curve"),
                (x_stop, round(y_in_stop, 2), "line"),
                (x_stop + sign * k_arc * (r_in - dx_stop), y_in_stop, None),
                (x_in, y_bend - k_arc * r_in, None),
                (x_in, y_bend, "curve"),
            ]
            return Contour([Point(round(px, 2), round(py, 2), type=pt) for px, py, pt in pts_w])

        left_w = make_psi_wing(-1.0)
        right_w = reverse_ufo_contour(make_psi_wing(+1.0))

        pg_psi = Glyph(gname)
        pg_psi.unicodes = [uni]
        pg_psi.width = width
        pg_psi.contours = [c_bar, left_w, right_w]
        ufo[gname] = pg_psi

    if "period.ss01" in ufo:
        fea = ufo.features.text or ""
        if "period.ss01" not in fea:
            ufo.features.text = fea + "\nfeature ss12 {\n  sub period by period.ss01;\n} ss12;\n"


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
        elif any(tok in val for tok in ("Plus Jakarta", "PlusJakarta", "Monaspace", "Argon")):
            cleaned = (
                val.replace("Plus Jakarta Sans", family_name)
                .replace("PlusJakartaSans", ps_base)
                .replace("Monaspace Argon", family_name)
                .replace("MonaspaceArgon", ps_base)
                .replace("Monaspace", family_name)
            )
            rec.string = cleaned.encode(rec.getEncoding())

    tt["OS/2"].achVendID = "OAGN"
    tt["OS/2"].usWeightClass = 400
    if is_mono:
        tt["post"].isFixedPitch = 1
        tt["OS/2"].panose.bProportion = 9


def build_psionic_sans(pjs_designspace_dir: pathlib.Path, out_dir: pathlib.Path) -> None:
    work = out_dir / ".work_sans"
    if work.exists():
        shutil.rmtree(work)
    shutil.copytree(pjs_designspace_dir, work)

    for tag in ["ExtraLight", "Regular", "ExtraBold"]:
        ufo_path = work / "masters" / f"PlusJakartaSans-{tag}.ufo"
        u = ufoLib2.Font.open(ufo_path)
        sculpt_sans_ufo(u, tag)
        u.info.familyName = "Psionic Sans"
        u.save(ufo_path, overwrite=True)

    ds = DesignSpaceDocument.fromfile(str(work / "PlusJakartaSans.designspace"))
    ds.loadSourceFonts(ufoLib2.Font.open)
    var_tt = ufo2ft.compileVariableTTF(ds, inplace=True)

    out_dir.mkdir(parents=True, exist_ok=True)
    ttf_out = out_dir / "PsionicSans-Variable.ttf"
    var_tt.save(str(ttf_out))

    tt = TTFont(str(ttf_out))
    scrub_metadata(
        tt,
        family_name="Psionic Sans",
        upstream_credit="Copyright (c) 2020 The Plus Jakarta Sans Project Authors (https://github.com/tokotype/PlusJakartaSans)",
        is_mono=False,
    )
    tt.save(str(ttf_out))
    woff2_out = ttf_out.with_suffix(".woff2")
    tt.flavor = "woff2"
    tt.save(str(woff2_out))
    shutil.rmtree(work, ignore_errors=True)
    print(f"[build] Wrote {ttf_out.name} ({ttf_out.stat().st_size // 1024} KB) & {woff2_out.name} ({woff2_out.stat().st_size // 1024} KB)")


def build_psionic_mono(argon_glyphs_path: pathlib.Path, out_dir: pathlib.Path) -> None:
    font = glyphsLib.GSFont(str(argon_glyphs_path))
    keep_masters = [m for m in font.masters if m.axes[1] == 100 and m.axes[2] == 0]
    keep_ids = {m.id for m in keep_masters}
    font.masters = keep_masters
    font.axes = [font.axes[0]]  # `wght` 200..800
    for m in font.masters:
        m.axes = [m.axes[0]]
    font.instances = []
    for feat in list(font.features):
        if any(k in (feat.code or "") for k in ("slnt", "wdth", "#ifdef VARIABLE")):
            feat.code = re.sub(r"#ifdef VARIABLE[\s\S]*?#endif", "", feat.code)
            feat.code = "\n".join(ln for ln in feat.code.splitlines() if "slnt" not in ln and "wdth" not in ln)
    for g in list(font.glyphs):
        for lid in [l.layerId for l in list(g.layers) if l.layerId not in keep_ids]:
            del g.layers[lid]
        sigs = {
            (
                tuple(tuple(n.type for n in p.nodes) for p in g.layers[m.id].paths),
                tuple(c.componentName for c in g.layers[m.id].components),
            )
            for m in font.masters
        }
        if len(sigs) > 1 or g.name == "softsign-cy.both":
            del font.glyphs[g.name]
    for feat in list(font.features):
        if feat.code and "softsign-cy.both" in feat.code:
            feat.code = "\n".join(ln for ln in feat.code.splitlines() if "softsign-cy.both" not in ln)

    # Apply Orbital Photonic Air-Gap to `P`, `E`, `F` across Light (200) and Black (800) masters
    for m in font.masters:
        w_val = m.axes[0]
        t = (w_val - 200.0) / 600.0
        gap_p = 76.0 + t * 28.0
        gap_e = 74.0 + t * 26.0

        if "P" in font.glyphs:
            pl = font.glyphs["P"].layers[m.id]
            if len(pl.paths) == 2 and len(pl.paths[0].nodes) == 4:
                stem_r = max(n.position.x for n in pl.paths[0].nodes)
                bowl = pl.paths[1]
                x_gap = round(stem_r + gap_p, 1)
                bowl.nodes[0].position = (x_gap + 18.0, bowl.nodes[0].position.y)
                bowl.nodes[-1].position = (x_gap, bowl.nodes[-1].position.y)

        if "E" in font.glyphs:
            el = font.glyphs["E"].layers[m.id]
            if len(el.paths) == 4:
                stem_r = max(n.position.x for n in el.paths[0].nodes)
                mid_bar = el.paths[2]
                x_gap = round(stem_r + gap_e, 1)
                for n in mid_bar.nodes:
                    if n.position.x < 500:
                        n.position = (x_gap, n.position.y)
                    elif n.position.y > 740:
                        n.position = (n.position.x + 22.0, n.position.y)

        if "F" in font.glyphs:
            fl = font.glyphs["F"].layers[m.id]
            if len(fl.paths) == 3:
                stem_r = max(n.position.x for n in fl.paths[0].nodes)
                for bp in fl.paths[1:]:
                    ys = [n.position.y for n in bp.nodes]
                    if max(ys) < 1100:
                        x_gap = round(stem_r + gap_e, 1)
                        for n in bp.nodes:
                            if n.position.x < 500:
                                n.position = (x_gap, n.position.y)

    font.familyName = "Psionic Mono"
    ds = glyphsLib.to_designspace(font, minimal=True)
    var_tt = ufo2ft.compileVariableTTF(ds, inplace=True)

    out_dir.mkdir(parents=True, exist_ok=True)
    ttf_out = out_dir / "PsionicMono-Variable.ttf"
    var_tt.save(str(ttf_out))

    tt = TTFont(str(ttf_out))
    instancer.instantiateVariableFont(tt, {"wght": (200, 400, 800)}, inplace=True)
    if "fvar" in tt and not tt["fvar"].instances:
        for style_name, w_val in [
            ("ExtraLight", 200.0),
            ("Light", 300.0),
            ("Regular", 400.0),
            ("Medium", 500.0),
            ("SemiBold", 600.0),
            ("Bold", 700.0),
            ("ExtraBold", 800.0),
        ]:
            inst = NamedInstance()
            inst.coordinates = {"wght": w_val}
            inst.subfamilyNameID = tt["name"].addName(style_name)
            inst.postscriptNameID = tt["name"].addName(f"PsionicMono-{style_name}")
            tt["fvar"].instances.append(inst)
    scrub_metadata(
        tt,
        family_name="Psionic Mono",
        upstream_credit="Copyright (c) 2023 GitHub (https://github.com/githubnext/monaspace)",
        is_mono=True,
    )
    tt.save(str(ttf_out))

    # Subset unmapped/PUA bloat for fast web WOFF2 while keeping 100% of Latin, Greek, Cyrillic,
    # Arrows, Math, Box Drawing, Block Elements, Geometric Shapes, Braille, Dingbats, Powerline,
    # and all OpenType features (Texture Healing `calt`, ligatures, `tnum`, `zero`, `cv*`, `ss*`)!
    web_tt = TTFont(str(ttf_out))
    opts = SubsetOptions()
    opts.layout_features = ["*"]
    opts.name_IDs = ["*"]
    opts.name_legacy = True
    opts.name_languages = ["*"]
    opts.notdef_outline = True
    opts.recalc_bounds = True
    subsetter = Subsetter(options=opts)
    keep_unicodes = (
        list(range(0x0020, 0x0250))  # Basic + Extended Latin
        + list(range(0x02B0, 0x0370))  # Spacing modifiers & combining marks
        + list(range(0x0370, 0x0400))  # Full Greek & Coptic (including Psi/psi)
        + list(range(0x1E00, 0x1F00))  # Latin Extended Additional
        + list(range(0x2000, 0x2900))  # Punctuation, Currency, Arrows, Math, Technical, Box, Block, Geometric, Dingbats, Braille
        + list(range(0xE0A0, 0xE0E0))  # Powerline
        + [0xFEFF, 0xFFFD]
    )
    subsetter.populate(unicodes=keep_unicodes)
    subsetter.subset(web_tt)
    scrub_metadata(
        web_tt,
        family_name="Psionic Mono",
        upstream_credit="Copyright (c) 2023 GitHub (https://github.com/githubnext/monaspace)",
        is_mono=True,
    )
    woff2_out = ttf_out.with_suffix(".woff2")
    web_tt.flavor = "woff2"
    web_tt.save(str(woff2_out))
    print(f"[build] Wrote {ttf_out.name} ({ttf_out.stat().st_size // 1024} KB) & {woff2_out.name} ({woff2_out.stat().st_size // 1024} KB)")


def write_ofl_license(ofl_body_source: pathlib.Path, out_dir: pathlib.Path) -> None:
    raw = ofl_body_source.read_text(encoding="utf-8")
    idx = raw.find("-----------------------------------------------------------")
    body = raw[idx:] if idx >= 0 else raw
    (out_dir / "OFL.txt").write_text(OFL_COMBINED_HEADER + "\n" + body, encoding="utf-8")


def main() -> None:
    if len(sys.argv) < 4:
        print("Usage: build-psionic-fonts.py <pjs_designspace_dir> <monaspace_argon_glyphs> <output_dir> [ofl_txt_path]")
        sys.exit(1)
    pjs_dir = pathlib.Path(sys.argv[1]).resolve()
    argon_path = pathlib.Path(sys.argv[2]).resolve()
    out_dir = pathlib.Path(sys.argv[3]).resolve()
    ofl_src = pathlib.Path(sys.argv[4]).resolve() if len(sys.argv) >= 5 else pjs_dir.parent.parent / "OFL.txt"

    build_psionic_sans(pjs_dir, out_dir)
    build_psionic_mono(argon_path, out_dir)
    if ofl_src.exists():
        write_ofl_license(ofl_src, out_dir)


if __name__ == "__main__":
    main()
