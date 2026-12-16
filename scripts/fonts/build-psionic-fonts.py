#!/usr/bin/env python3
"""
Build Psionic Sans & Psionic Mono variable fonts (.ttf + .woff2) from SIL OFL 1.1
Geist / GeistMono .glyphspackage vector masters with deterministic geometric
modifications ("The Psionic Cut", spec: docs/design/PSIONIC-TYPEFACE.md):

1. Asymmetric 45-degree exterior chamfers ("Octagon Shoulders") on vertical stem
   crowns (P, D, E, B, F, H, K, L, R, N), horizontal bar terminals (E, F, L, T, Z),
   asymmetric blade I, octagon-chamfered period/colon/dots (., :, !, ?, i, j),
   and HUD square brackets ([ ]).
2. Vertical-sided superellipse ("Conduit") flanks on oval/round contours
   (O, C, D, P, S, G, Q, B, R, U, 0, 6, 8, 9, o, c, e, b, d, p, q, g) with
   level 0-degree horizontal jaw cuts on C, G, S, c, e, s.
3. Promote sleek neo-grotesque alternates from upstream masters:
   straight-leg R (R.ss04), spurless G (G.ss06), clean-stem a (a.ss01),
   and chamfered-foot l (l.ss03 in Mono).
4. Detached internal 45-degree plasma-slash zero (0) + cv01 diamond-core zero,
   and Kranox 45-degree cusp curly braces ({ }).
5. Native 3-master Greek Psi/psi (U+03A8 / U+03C8) derived from PSIONIC_MARK
   plus 1-column TUI geometric & block glyphs (U+2571..U+276F) in Psionic Mono.
6. Full SIL OFL 1.1 naming & copyright compliance (zero upstream family name
   collisions; upstream Geist copyright preserved alongside OpenAgents, Inc.).
"""

from __future__ import annotations

import copy
import math
import pathlib
import shutil
import sys
from typing import Iterable

import glyphsLib
from glyphsLib.classes import GSComponent, GSFeature, GSGlyph, GSLayer, GSNode, GSPath
from fontTools.ttLib import TTFont
import ufo2ft
import fontmake.font_project


def dist(ax: float, ay: float, bx: float, by: float) -> float:
    return math.hypot(bx - ax, by - ay)


def find_regular_master_idx(font: glyphsLib.GSFont) -> int:
    for idx, m in enumerate(font.masters):
        if m.axes and m.axes[0] == 400:
            return idx
    return 0


def master_scale(weight_axis: float, thin_v: float, reg_v: float, black_v: float) -> float:
    if weight_axis <= 400:
        t = max(0.0, min(1.0, (weight_axis - 100.0) / 300.0))
        return thin_v + t * (reg_v - thin_v)
    t = max(0.0, min(1.0, (weight_axis - 400.0) / 500.0))
    return reg_v + t * (black_v - reg_v)


def clone_path(p: GSPath) -> GSPath:
    np = GSPath()
    np.closed = p.closed
    np.nodes = [GSNode((n.position.x, n.position.y), type=n.type, smooth=n.smooth) for n in p.nodes]
    return np


def clone_paths(paths) -> list[GSPath]:
    return [clone_path(p) for p in paths]


def promote_glyph_alternate(font: glyphsLib.GSFont, base_name: str, alt_name: str) -> None:
    """Copy master outlines from `alt_name` into `base_name` while preserving `base_name` unicode."""
    if base_name not in font.glyphs or alt_name not in font.glyphs:
        return
    base_g = font.glyphs[base_name]
    alt_g = font.glyphs[alt_name]
    for m in font.masters:
        b_layer = base_g.layers[m.id]
        a_layer = alt_g.layers[m.id]
        b_layer.paths = clone_paths(a_layer.paths)
        b_layer.components = [
            GSComponent(c.componentName, offset=(0, 0), scale=(1, 1)) if False else copy.copy(c)
            for c in a_layer.components
        ]
        b_layer.width = a_layer.width


def decompose_layer_if_needed(font: glyphsLib.GSFont, glyph_name: str) -> None:
    """Decompose simple component-backed glyphs so contour transforms apply cleanly across masters."""
    if glyph_name not in font.glyphs:
        return
    g = font.glyphs[glyph_name]
    for m in font.masters:
        layer = g.layers[m.id]
        if not layer.components:
            continue
        new_paths: list[GSPath] = []
        for comp in list(layer.components):
            ref = font.glyphs[comp.componentName]
            if ref is None:
                continue
            ref_layer = ref.layers[m.id]
            t = comp.transform  # (xx, xy, yx, yy, dx, dy)
            for p in ref_layer.paths:
                np = clone_path(p)
                for n in np.nodes:
                    x, y = n.position.x, n.position.y
                    nx = t[0] * x + t[2] * y + t[4]
                    ny = t[1] * x + t[3] * y + t[5]
                    n.position = (round(nx, 2), round(ny, 2))
                # If mirror transform (det < 0), reverse node direction while keeping cubic structure!
                det = t[0] * t[3] - t[1] * t[2]
                if det < 0 and all(n.type == "line" for n in np.nodes):
                    np.nodes = list(reversed(np.nodes))
                new_paths.append(np)
        layer.paths.extend(new_paths)
        layer.components = []


def apply_conduit_vertical_flanks(
    font: glyphsLib.GSFont,
    glyph_names: Iterable[str],
    alpha: float = 0.44,
    alpha_horiz: float = 0.22,
    handle_pull: float = 0.32,
    horiz_tension: float = 0.26,
    min_span: float = 80.0,
) -> None:
    """
    Transform smooth elliptical cubic contours into precision superellipse ("conduit")
    forms across all masters with 100% node-count parity:
    - Splits vertical-tangent extrema into straight vertical conduit flanks (`alpha`)
    - Optionally splits horizontal-tangent extrema into sleek flat crown/base plateaus (`alpha_horiz`)
    - Tightens corner cubic handles (`handle_pull`, `horiz_tension`) for crisp squircle shoulders
    """
    reg_idx = find_regular_master_idx(font)
    reg_id = font.masters[reg_idx].id

    for gname in glyph_names:
        if gname not in font.glyphs:
            continue
        g = font.glyphs[gname]
        reg_layer = g.layers[reg_id]
        if reg_layer.components:
            continue
        sig = [tuple(len(p.nodes) for p in g.layers[m.id].paths) for m in font.masters]
        if len(set(sig)) != 1:
            continue

        for p_idx, reg_path in enumerate(reg_layer.paths):
            n_count = len(reg_path.nodes)
            if n_count < 6:
                continue

            vert_splits: set[int] = set()
            horiz_splits: set[int] = set()
            for i in range(n_count):
                cur = reg_path.nodes[i]
                prev_n = reg_path.nodes[(i - 1) % n_count]
                next_n = reg_path.nodes[(i + 1) % n_count]
                if cur.type == "curve" and prev_n.type == "offcurve" and next_n.type == "offcurve":
                    if (
                        abs(prev_n.position.x - cur.position.x) <= 3.0
                        and abs(next_n.position.x - cur.position.x) <= 3.0
                    ):
                        dy1 = abs(cur.position.y - prev_n.position.y)
                        dy2 = abs(next_n.position.y - cur.position.y)
                        if min(dy1, dy2) >= min_span and (prev_n.position.y - cur.position.y) * (
                            next_n.position.y - cur.position.y
                        ) < 0:
                            vert_splits.add(i)
                    elif (
                        abs(prev_n.position.y - cur.position.y) <= 3.0
                        and abs(next_n.position.y - cur.position.y) <= 3.0
                    ):
                        dx1 = abs(cur.position.x - prev_n.position.x)
                        dx2 = abs(next_n.position.x - cur.position.x)
                        if (
                            alpha_horiz > 0.0
                            and min(dx1, dx2) >= min_span * 0.72
                            and (prev_n.position.x - cur.position.x) * (next_n.position.x - cur.position.x) < 0
                        ):
                            horiz_splits.add(i)

            if not vert_splits and not horiz_splits:
                continue

            for m in font.masters:
                m_path = g.layers[m.id].paths[p_idx]
                old_nodes = list(m_path.nodes)

                # First adjust offcurve handle positions before building the expanded node list
                split_meta: dict[int, tuple[tuple[float, float], tuple[float, float]]] = {}
                for i in range(n_count):
                    node = old_nodes[i]
                    if i in vert_splits:
                        prev_h = old_nodes[(i - 1) % n_count]
                        next_h = old_nodes[(i + 1) % n_count]
                        x_e, y_e = node.position.x, node.position.y
                        dy_in = y_e - prev_h.position.y
                        dy_out = next_h.position.y - y_e
                        direction = 1.0 if (dy_in + dy_out) >= 0 else -1.0
                        s = round(alpha * min(abs(dy_in), abs(dy_out)), 2)
                        y1 = round(y_e - direction * s, 2)
                        y2 = round(y_e + direction * s, 2)
                        prev_h.position = (
                            x_e,
                            round(prev_h.position.y + handle_pull * (y1 - prev_h.position.y), 2),
                        )
                        next_h.position = (
                            x_e,
                            round(next_h.position.y + handle_pull * (y2 - next_h.position.y), 2),
                        )
                        split_meta[i] = ((x_e, y1), (x_e, y2))
                    elif i in horiz_splits:
                        prev_h = old_nodes[(i - 1) % n_count]
                        next_h = old_nodes[(i + 1) % n_count]
                        x_e, y_e = node.position.x, node.position.y
                        dx_in = x_e - prev_h.position.x
                        dx_out = next_h.position.x - x_e
                        direction = 1.0 if (dx_in + dx_out) >= 0 else -1.0
                        s = round(alpha_horiz * min(abs(dx_in), abs(dx_out)), 2)
                        x1 = round(x_e - direction * s, 2)
                        x2 = round(x_e + direction * s, 2)
                        prev_h.position = (
                            round(prev_h.position.x + horiz_tension * (x1 - prev_h.position.x), 2),
                            y_e,
                        )
                        next_h.position = (
                            round(next_h.position.x + horiz_tension * (x2 - next_h.position.x), 2),
                            y_e,
                        )
                        split_meta[i] = ((x1, y_e), (x2, y_e))

                new_nodes: list[GSNode] = []
                for i, node in enumerate(old_nodes):
                    if i in split_meta:
                        p1, p2 = split_meta[i]
                        new_nodes.append(GSNode(p1, type="curve", smooth=True))
                        new_nodes.append(GSNode(p2, type="line", smooth=True))
                    else:
                        new_nodes.append(node)

                m_path.nodes = new_nodes


def level_horizontal_jaws(font: glyphsLib.GSFont, glyph_names: Iterable[str]) -> None:
    """Level slightly tilted jaw cuts on C, S, G, c, s to crisp 0-degree horizontal cuts."""
    reg_id = font.masters[find_regular_master_idx(font)].id
    for gname in glyph_names:
        if gname not in font.glyphs:
            continue
        g = font.glyphs[gname]
        reg_layer = g.layers[reg_id]
        for p_idx, rpath in enumerate(reg_layer.paths):
            nc = len(rpath.nodes)
            jaw_pairs: list[tuple[int, int]] = []
            for i in range(nc):
                n_cur = rpath.nodes[i]
                n_nxt = rpath.nodes[(i + 1) % nc]
                # Jaw cut: curve -> line (or line -> curve) almost horizontal (4 <= |dy| <= 18, |dx| >= 45)
                if n_cur.type == "curve" and n_nxt.type == "line":
                    dx = abs(n_nxt.position.x - n_cur.position.x)
                    dy = abs(n_nxt.position.y - n_cur.position.y)
                    if dx >= 45 and 1 <= dy <= 20:
                        jaw_pairs.append((i, (i + 1) % nc))
            for i_a, i_b in jaw_pairs:
                for m in font.masters:
                    mp = g.layers[m.id].paths[p_idx]
                    na = mp.nodes[i_a]
                    nb = mp.nodes[i_b]
                    y_avg = round(0.5 * (na.position.y + nb.position.y), 2)
                    na.position = (na.position.x, y_avg)
                    nb.position = (nb.position.x, y_avg)


def chamfer_matching_corners(
    font: glyphsLib.GSFont,
    glyph_name: str,
    predicate,
    chamfer_sizes: tuple[float, float, float] = (26.0, 44.0, 64.0),
    max_edge_ratio: float = 0.42,
) -> None:
    """
    Chamfer convex straight-line corners selected by `predicate(node, prev_node, next_node, bbox)`
    on the Regular master, applying identical index splits across all 3 masters.
    """
    if glyph_name not in font.glyphs:
        return
    g = font.glyphs[glyph_name]
    reg_id = font.masters[find_regular_master_idx(font)].id
    reg_layer = g.layers[reg_id]
    if reg_layer.components:
        return
    sig = [tuple(len(p.nodes) for p in g.layers[m.id].paths) for m in font.masters]
    if len(set(sig)) != 1:
        return

    all_xs = [n.position.x for p in reg_layer.paths for n in p.nodes]
    all_ys = [n.position.y for p in reg_layer.paths for n in p.nodes]
    if not all_xs:
        return
    bbox = (min(all_xs), min(all_ys), max(all_xs), max(all_ys))

    for p_idx, rpath in enumerate(reg_layer.paths):
        nc = len(rpath.nodes)
        if nc < 3:
            continue
        targets: list[int] = []
        for i in range(nc):
            cur = rpath.nodes[i]
            prv = rpath.nodes[(i - 1) % nc]
            nxt = rpath.nodes[(i + 1) % nc]
            # Incoming segment is straight if cur.type == 'line'; outgoing is straight if nxt.type == 'line'
            if cur.type == "line" and nxt.type == "line":
                if predicate(cur, prv, nxt, bbox):
                    targets.append(i)
        if not targets:
            continue

        tset = set(targets)
        for m in font.masters:
            w_val = m.axes[0] if m.axes else 400.0
            c_target = master_scale(w_val, *chamfer_sizes)
            mpath = g.layers[m.id].paths[p_idx]
            old_nodes = list(mpath.nodes)
            new_nodes: list[GSNode] = []
            for i, cur in enumerate(old_nodes):
                if i not in tset:
                    new_nodes.append(cur)
                    continue
                prv = old_nodes[(i - 1) % nc]
                nxt = old_nodes[(i + 1) % nc]
                px, py = cur.position.x, cur.position.y
                len_in = dist(px, py, prv.position.x, prv.position.y)
                len_out = dist(px, py, nxt.position.x, nxt.position.y)
                c = min(c_target, max_edge_ratio * len_in, max_edge_ratio * len_out)
                if c < 2.0 or len_in < 1e-3 or len_out < 1e-3:
                    new_nodes.append(cur)
                    continue
                ux_in = (prv.position.x - px) / len_in
                uy_in = (prv.position.y - py) / len_in
                ux_out = (nxt.position.x - px) / len_out
                uy_out = (nxt.position.y - py) / len_out
                p1 = GSNode((round(px + c * ux_in, 2), round(py + c * uy_in, 2)), type="line")
                p2 = GSNode((round(px + c * ux_out, 2), round(py + c * uy_out, 2)), type="line")
                new_nodes.append(p1)
                new_nodes.append(p2)
            mpath.nodes = new_nodes


def make_rect_octagon_path(
    x0: float, y0: float, x1: float, y1: float, c_tl: float = 0.0, c_br: float = 0.0
) -> GSPath:
    """CCW outer contour for an octagon-clipped rectangle (top-left & bottom-right 45-deg chamfers)."""
    pts: list[tuple[float, float]] = []
    # Bottom-left -> bottom-right -> top-right -> top-left (CCW!)
    pts.append((x0, y0))
    if c_br > 0:
        pts.append((x1 - c_br, y0))
        pts.append((x1, y0 + c_br))
    else:
        pts.append((x1, y0))
    pts.append((x1, y1))
    if c_tl > 0:
        pts.append((x0 + c_tl, y1))
        pts.append((x0, y1 - c_tl))
    else:
        pts.append((x0, y1))
    path = GSPath()
    path.closed = True
    path.nodes = [GSNode((round(px, 2), round(py, 2)), type="line") for px, py in pts]
    return path


def make_poly_path(pts: list[tuple[float, float]], ccw: bool = True) -> GSPath:
    # Signed area check so outer contours are always CCW (>0) and inner counters CW (<0)
    area = 0.0
    n = len(pts)
    for i in range(n):
        x1, y1 = pts[i]
        x2, y2 = pts[(i + 1) % n]
        area += x1 * y2 - x2 * y1
    if (ccw and area < 0) or ((not ccw) and area > 0):
        pts = list(reversed(pts))
    p = GSPath()
    p.closed = True
    p.nodes = [GSNode((round(x, 2), round(y, 2)), type="line") for x, y in pts]
    return p


def build_detached_slash_zero(font: glyphsLib.GSFont, is_mono: bool) -> None:
    """
    Replace overlapping slash on `zero` with:
    - Vertical-sided conduit superellipse outer/inner bowl
    - Detached internal 45-degree faceted plasma slash inside the counter
    - Plus `zero.cv01` with a centered hollow 45-degree diamond core (`◇`)
    """
    if is_mono and "zero.ss09" in font.glyphs:
        # Copy clean unslashed bowl from zero.ss09 into zero first, then apply conduit flanks
        promote_glyph_alternate(font, "zero", "zero.ss09")
    elif not is_mono:
        # Geist Sans `zero` is unslashed bowl; keep clean copy in zero.ss09 if present
        pass

    apply_conduit_vertical_flanks(font, ["zero"], alpha=0.42, handle_pull=0.25, horiz_tension=0.12)

    zero_g = font.glyphs["zero"]
    # Also build zero.cv01 (diamond core)
    cv01_g = GSGlyph("zero.cv01")
    cv01_g.export = True

    for m in font.masters:
        w_val = m.axes[0] if m.axes else 400.0
        layer = zero_g.layers[m.id]
        # Compute counter bounds from inner contour (path[1])
        inner = layer.paths[1]
        ixs = [n.position.x for n in inner.nodes]
        iys = [n.position.y for n in inner.nodes]
        cx = 0.5 * (min(ixs) + max(ixs))
        cy = 0.5 * (min(iys) + max(iys))
        inner_w = max(ixs) - min(ixs)
        inner_h = max(iys) - min(iys)

        # Detached internal plasma slash (CCW solid shape inside CW counter across all 3 masters)
        slash_thick = min(inner_w * 0.28, master_scale(w_val, 26.0, 56.0, 74.0))
        dx = min(inner_w * 0.25, 86.0)
        dy = min(inner_h * 0.26, 136.0)
        hx = slash_thick * 0.50
        slash_pts = [
            (cx - dx - hx, cy - dy + hx * 0.35),
            (cx - dx + hx, cy - dy - hx * 0.35),
            (cx + dx + hx, cy + dy - hx * 0.35),
            (cx + dx - hx, cy + dy + hx * 0.35),
        ]
        layer.paths.append(make_poly_path(slash_pts, ccw=True))

        # Clone into zero.cv01 with a faceted hollow diamond (`◇`) core across all 3 masters
        cv_layer = GSLayer()
        cv_layer.layerId = m.id
        cv_layer.associatedMasterId = m.id
        cv_layer.width = layer.width
        cv_layer.paths = clone_paths(layer.paths[:2])
        r_outer = min(inner_w * 0.32, 86.0)
        r_inner = max(8.0, r_outer - min(r_outer * 0.72, master_scale(w_val, 22.0, 42.0, 52.0)))
        cv_layer.paths.append(
            make_poly_path(
                [(cx, cy - r_outer), (cx + r_outer, cy), (cx, cy + r_outer), (cx - r_outer, cy)],
                ccw=True,
            )
        )
        cv_layer.paths.append(
            make_poly_path(
                [(cx, cy - r_inner), (cx + r_inner, cy), (cx, cy + r_inner), (cx - r_inner, cy)],
                ccw=False,
            )
        )
        cv01_g.layers.append(cv_layer)

    if "zero.cv01" in font.glyphs:
        del font.glyphs["zero.cv01"]
    font.glyphs.append(cv01_g)


def build_kranox_braces(font: glyphsLib.GSFont, is_mono: bool) -> None:
    """Build crisp 45-degree Kranox curly braces `{` and `}` across all 3 masters."""
    for name, mirror in [("braceleft", False), ("braceright", True)]:
        if name not in font.glyphs:
            continue
        g = font.glyphs[name]
        for m in font.masters:
            w_val = m.axes[0] if m.axes else 400.0
            layer = g.layers[m.id]
            width = layer.width
            stroke = master_scale(w_val, 30.0, 78.0, 146.0)
            bar_h = master_scale(w_val, 28.0, 74.0, 134.0)
            y_top = 750.0
            y_bot = -120.0
            y_mid = 315.0

            if is_mono:
                x_tip = 486.0
                x_stem_l = 246.0
                x_cusp = 112.0
            else:
                x_tip = width - 42.0
                x_stem_l = max(118.0, width * 0.42)
                x_cusp = max(28.0, x_stem_l - 108.0)

            x_stem_r = x_stem_l + stroke
            chamf = min(76.0, (x_tip - x_stem_l) * 0.52)
            cusp_d = x_stem_l - x_cusp
            cusp_half = bar_h * 0.52

            # Outer left-to-right polygon for `{` (CCW)
            pts = [
                # Top arm outer -> down to center cusp -> down to bottom arm outer -> inner return
                (x_tip, y_top),
                (x_stem_l + chamf, y_top),
                (x_stem_l, y_top - chamf),
                (x_stem_l, y_mid + cusp_d + cusp_half * 0.35),
                (x_cusp, y_mid + cusp_half * 0.45),
                (x_cusp, y_mid - cusp_half * 0.45),
                (x_stem_l, y_mid - cusp_d - cusp_half * 0.35),
                (x_stem_l, y_bot + chamf),
                (x_stem_l + chamf, y_bot),
                (x_tip, y_bot),
                (x_tip, y_bot + bar_h),
                (x_stem_r + chamf * 0.42, y_bot + bar_h),
                (x_stem_r, y_bot + bar_h + chamf * 0.42),
                (x_stem_r, y_mid - cusp_d * 0.72 - cusp_half * 0.3),
                (x_cusp + stroke * 0.92, y_mid),
                (x_stem_r, y_mid + cusp_d * 0.72 + cusp_half * 0.3),
                (x_stem_r, y_top - bar_h - chamf * 0.42),
                (x_stem_r + chamf * 0.42, y_top - bar_h),
                (x_tip, y_top - bar_h),
            ]
            if mirror:
                pts = [(width - x, y) for x, y in pts]
            layer.components = []
            layer.paths = [make_poly_path(pts, ccw=True)]


def add_psi_and_tui_glyphs(font: glyphsLib.GSFont, is_mono: bool) -> None:
    """
    Author flagship brand-matched Greek `Psi` (U+03A8) and `psi` (U+03C8) from PSIONIC_MARK
    in both Psionic Sans and Psionic Mono, plus missing 1-column TUI glyphs in Psionic Mono.
    """

    def upsert_glyph(gname: str, uni_hex: str, builder_fn) -> None:
        # Remove any existing glyph with the same name OR same unicode hex!
        target_int = int(uni_hex, 16)
        to_remove = [
            eg.name
            for eg in font.glyphs
            if eg.name == gname or (eg.unicode and int(eg.unicode, 16) == target_int)
        ]
        for rname in to_remove:
            del font.glyphs[rname]
        g = GSGlyph(gname)
        g.unicode = uni_hex
        g.export = True
        for m in font.masters:
            w_val = m.axes[0] if m.axes else 400.0
            layer = GSLayer()
            layer.layerId = m.id
            layer.associatedMasterId = m.id
            width, paths = builder_fn(w_val)
            layer.width = width
            layer.paths = paths
            g.layers.append(layer)
        font.glyphs.append(g)

    def build_psi_glyph(is_upper: bool):
        def _fn(w_val: float) -> tuple[int, list[GSPath]]:
            width = 600 if is_mono else (740 if is_upper else 660)
            cx = width * 0.5
            stem = master_scale(w_val, 32.0, 84.0, 138.0)
            prong = master_scale(w_val, 30.0, 76.0, 122.0)
            bowl_h = master_scale(w_val, 28.0, 74.0, 122.0)
            y_top = 710.0 if is_upper else 540.0
            y_bot = 0.0 if is_upper else -150.0
            y_prong_top = 676.0 if is_upper else 530.0
            y_bowl_bot = 212.0 if is_upper else 120.0
            span = (254.0 if is_mono else 306.0) if is_upper else (232.0 if is_mono else 268.0)
            chamf = min(prong * 0.45, master_scale(w_val, 16.0, 32.0, 44.0))
            b_chamf = span * 0.34

            # Single closed non-overlapping 24-node CCW contour across all 3 masters!
            sx0, sx1 = cx - stem * 0.5, cx + stem * 0.5
            lx0, lx1 = cx - span, cx - span + prong
            rx0, rx1 = cx + span - prong, cx + span
            y_bowl_top = y_bowl_bot + bowl_h
            inner_chamf = max(18.0, min(b_chamf - prong * 0.58, (sx0 - lx1) * 0.48))

            psi_pts = [
                (sx0, y_bot),
                (sx1 - chamf, y_bot),
                (sx1, y_bot + chamf),
                (sx1, y_bowl_bot),
                (rx1 - b_chamf, y_bowl_bot),
                (rx1, y_bowl_bot + b_chamf),
                (rx1, y_prong_top - chamf),
                (rx1 - chamf, y_prong_top),
                (rx0, y_prong_top),
                (rx0, y_bowl_top + inner_chamf),
                (rx0 - inner_chamf, y_bowl_top),
                (sx1, y_bowl_top),
                (sx1, y_top),
                (sx0 + chamf, y_top),
                (sx0, y_top - chamf),
                (sx0, y_bowl_top),
                (lx1 + inner_chamf, y_bowl_top),
                (lx1, y_bowl_top + inner_chamf),
                (lx1, y_prong_top),
                (lx0 + chamf, y_prong_top),
                (lx0, y_prong_top - chamf),
                (lx0, y_bowl_bot + b_chamf),
                (lx0 + b_chamf, y_bowl_bot),
                (sx0, y_bowl_bot),
            ]
            return int(width), [make_poly_path(psi_pts, ccw=True)]

        return _fn

    upsert_glyph("Psi", "03A8", build_psi_glyph(True))
    upsert_glyph("psi", "03C8", build_psi_glyph(False))

    if not is_mono:
        return

    # Key Psionic TUI / Pylon / Emblem single-column (600 UPM) glyphs
    def build_lozenge(with_core: bool):
        def _fn(w_val: float):
            cx, cy = 300.0, 315.0
            ro = 235.0
            thick = master_scale(w_val, 28.0, 62.0, 108.0)
            ri = max(30.0, ro - thick * 1.35)
            paths = [
                make_poly_path([(cx, cy - ro), (cx + ro, cy), (cx, cy + ro), (cx - ro, cy)], ccw=True),
                make_poly_path([(cx, cy - ri), (cx + ri, cy), (cx, cy + ri), (cx - ri, cy)], ccw=False),
            ]
            if with_core:
                rc = min(78.0, ri * 0.54)
                paths.append(
                    make_poly_path([(cx, cy - rc), (cx + rc, cy), (cx, cy + rc), (cx - rc, cy)], ccw=True)
                )
            return 600, paths

        return _fn

    def build_chevron_pointer(w_val: float):
        thick = master_scale(w_val, 34.0, 78.0, 136.0)
        y_mid = 315.0
        dy = 220.0
        x_l = 140.0
        x_tip = 468.0
        pts = [
            (x_l, y_mid + dy),
            (x_l + thick, y_mid + dy),
            (x_tip, y_mid),
            (x_l + thick, y_mid - dy),
            (x_l, y_mid - dy),
            (x_tip - thick, y_mid),
        ]
        return 600, [make_poly_path(pts, ccw=True)]

    def build_diag_slash(forward: bool):
        def _fn(w_val: float):
            h = master_scale(w_val, 18.0, 42.0, 74.0)
            if forward:
                pts = [(0.0, -150.0), (h, -150.0), (600.0, 800.0), (600.0 - h, 800.0)]
            else:
                pts = [(600.0 - h, -150.0), (600.0, -150.0), (h, 800.0), (0.0, 800.0)]
            return 600, [make_poly_path(pts, ccw=True)]

        return _fn

    upsert_glyph("whiteDiamond", "25C7", build_lozenge(False))
    upsert_glyph("whiteDiamondContainingBlackSmallDiamond", "25C8", build_lozenge(True))
    upsert_glyph("heavyRightPointingAngleQuotationMarkOrnament", "276F", build_chevron_pointer)
    upsert_glyph("boxDrawingsLightDiagonalUpperRightToLowerLeft", "2571", build_diag_slash(True))
    upsert_glyph("boxDrawingsLightDiagonalUpperLeftToLowerRight", "2572", build_diag_slash(False))


def apply_psionic_cut(font: glyphsLib.GSFont, family_name: str, is_mono: bool) -> None:
    """Apply the cohesive Psionic geometric cut across the font's masters."""
    if is_mono:
        # Monospace fonts never use pair kerning; clear vestigial upstream kerning table
        font.kerning = {}

    # 1. Promote sleek geometric upstream alternates before applying cuts
    promote_glyph_alternate(font, "R", "R.ss04")
    promote_glyph_alternate(font, "G", "G.ss06")
    promote_glyph_alternate(font, "a", "a.ss01")
    if is_mono:
        promote_glyph_alternate(font, "l", "l.ss03")

    # Decompose bracketright FIRST if needed, then bracketleft (since bracketleft references bracketright!)
    for bname in ["bracketright", "bracketleft", "colon", "semicolon", "exclam", "question"]:
        decompose_layer_if_needed(font, bname)

    # 2. Conduit superellipse flanks + subtle flat crown/base plateaus on oval/round bowls
    upper_bowls = ["O", "C", "D", "P", "G", "Q", "B", "R", "U"]
    lower_bowls = ["o", "c", "e", "b", "d", "p", "q", "g"]
    digit_bowls = ["six", "eight", "nine"]
    apply_conduit_vertical_flanks(
        font,
        upper_bowls + digit_bowls,
        alpha=0.45,
        alpha_horiz=0.24,
        handle_pull=0.34,
        horiz_tension=0.28,
        min_span=75.0,
    )
    apply_conduit_vertical_flanks(
        font,
        lower_bowls,
        alpha=0.38,
        alpha_horiz=0.18,
        handle_pull=0.26,
        horiz_tension=0.22,
        min_span=62.0,
    )
    apply_conduit_vertical_flanks(
        font,
        ["S"],
        alpha=0.34,
        alpha_horiz=0.26,
        handle_pull=0.28,
        horiz_tension=0.26,
        min_span=50.0,
    )

    # Level jaw apertures to crisp 0-degree horizontal cuts
    level_horizontal_jaws(font, ["C", "S", "G", "c", "s", "e"])

    # 3. Signature 45-degree asymmetric exterior chamfers ("Octagon Shoulders")
    # 3a. Top-left vertical stem crown `(x_min, 710)` on P, D, E, B, F, H, K, L, R (bold architectural bevel)
    for gname in ["P", "D", "E", "B", "F", "H", "K", "L", "R"]:
        chamfer_matching_corners(
            font,
            gname,
            lambda cur, prv, nxt, bb: abs(cur.position.x - bb[0]) <= 8 and abs(cur.position.y - 710) <= 6,
            chamfer_sizes=(28.0, 56.0, 86.0),
            max_edge_ratio=0.48,
        )

    # A & V: subtle asymmetric crown/apex 45-degree bevel
    chamfer_matching_corners(
        font,
        "A",
        lambda cur, prv, nxt, bb: abs(cur.position.y - 710) <= 6 and cur.position.x < 0.5 * (bb[0] + bb[2]),
        chamfer_sizes=(18.0, 36.0, 52.0),
        max_edge_ratio=0.42,
    )
    chamfer_matching_corners(
        font,
        "V",
        lambda cur, prv, nxt, bb: abs(cur.position.y - 0) <= 6 and cur.position.x > 0.5 * (bb[0] + bb[2]),
        chamfer_sizes=(18.0, 36.0, 52.0),
        max_edge_ratio=0.42,
    )

    # 3b. N & M: asymmetric Octagon pair (top-left crown + bottom-right heel!)
    for gname in ["N", "M"]:
        chamfer_matching_corners(
            font,
            gname,
            lambda cur, prv, nxt, bb: (
                (abs(cur.position.x - bb[0]) <= 8 and abs(cur.position.y - 710) <= 6)
                or (abs(cur.position.x - bb[2]) <= 8 and abs(cur.position.y - 0) <= 6)
            ),
            chamfer_sizes=(24.0, 46.0, 70.0),
        )

    # 3c. Horizontal bar right-end terminals on E, F, L, T, Z
    # E & F: top-right of top bar `(x_max, 710)` + bottom-right of middle bar + bottom-right of E bottom bar
    for gname in ["E", "F"]:
        chamfer_matching_corners(
            font,
            gname,
            lambda cur, prv, nxt, bb: (
                (cur.position.x >= bb[2] - 35 and abs(cur.position.y - 710) <= 6)
                or (cur.position.x >= bb[2] - 35 and abs(cur.position.y - 0) <= 6)
                or (cur.position.x >= bb[2] - 45 and 290 <= cur.position.y <= 340)
            ),
            chamfer_sizes=(16.0, 34.0, 52.0),
            max_edge_ratio=0.46,
        )

    # L: bottom-right bar terminal (pairs with top-left stem crown -> true Octagon L!)
    chamfer_matching_corners(
        font,
        "L",
        lambda cur, prv, nxt, bb: abs(cur.position.x - bb[2]) <= 8 and abs(cur.position.y - 0) <= 6,
        chamfer_sizes=(16.0, 34.0, 52.0),
        max_edge_ratio=0.46,
    )

    # T: top-left of left arm + bottom-right of right arm on top bar
    chamfer_matching_corners(
        font,
        "T",
        lambda cur, prv, nxt, bb: (
            (abs(cur.position.x - bb[0]) <= 8 and abs(cur.position.y - 710) <= 6)
            or (abs(cur.position.x - bb[2]) <= 8 and 560 <= cur.position.y <= 665)
        ),
        chamfer_sizes=(16.0, 34.0, 52.0),
        max_edge_ratio=0.46,
    )

    # Z: top-left bar + bottom-right bar
    chamfer_matching_corners(
        font,
        "Z",
        lambda cur, prv, nxt, bb: (
            (cur.position.x <= bb[0] + 30 and abs(cur.position.y - 710) <= 6)
            or (cur.position.x >= bb[2] - 30 and abs(cur.position.y - 0) <= 6)
        ),
        chamfer_sizes=(16.0, 34.0, 52.0),
        max_edge_ratio=0.46,
    )

    # 3d. Uppercase I (and I.ss05 crossbar variant): asymmetric plasma-blade bevels (`leftTop` + `rightBottom`)
    for i_name in ["I", "I.ss05"]:
        chamfer_matching_corners(
            font,
            i_name,
            lambda cur, prv, nxt, bb: (
                (abs(cur.position.x - bb[0]) <= 8 and abs(cur.position.y - 710) <= 6)
                or (abs(cur.position.x - bb[2]) <= 8 and abs(cur.position.y - 0) <= 6)
            ),
            chamfer_sizes=(15.0, 34.0, 54.0),
            max_edge_ratio=0.46,
        )

    # 3e. Digits `1`, `4`, `7` and lowercase `l`, `r`, `t`
    chamfer_matching_corners(
        font,
        "one",
        lambda cur, prv, nxt, bb: abs(cur.position.y - 710) <= 6 and cur.position.x >= bb[0] + 40,
        chamfer_sizes=(18.0, 36.0, 54.0),
    )
    chamfer_matching_corners(
        font,
        "seven",
        lambda cur, prv, nxt, bb: abs(cur.position.x - bb[0]) <= 8 and abs(cur.position.y - 710) <= 6,
        chamfer_sizes=(16.0, 34.0, 50.0),
        max_edge_ratio=0.46,
    )
    chamfer_matching_corners(
        font,
        "four",
        lambda cur, prv, nxt, bb: abs(cur.position.y - 710) <= 6 and cur.position.x <= bb[2] - 20,
        chamfer_sizes=(18.0, 36.0, 54.0),
    )
    for gname in ["r", "l"]:
        chamfer_matching_corners(
            font,
            gname,
            lambda cur, prv, nxt, bb: (
                (abs(cur.position.x - bb[0]) <= 12 and cur.position.y >= 520)
                or (abs(cur.position.x - bb[2]) <= 12 and abs(cur.position.y - 0) <= 8)
            ),
            chamfer_sizes=(14.0, 28.0, 44.0),
            max_edge_ratio=0.45,
        )

    # 3f. Signature Octagon Period `.` (`leftTop` + `rightBottom` 45-degree facets!), `:`, `!`, `?`, `[ ]`
    for dot_glyph in ["period", "dotaccentcomb", "colon", "exclam", "question"]:
        chamfer_matching_corners(
            font,
            dot_glyph,
            lambda cur, prv, nxt, bb: (
                # Any square dot box (`height <= 170`): chamfer its top-left and bottom-right corners!
                (cur.position.y <= 175 and prv.position.y <= 175 and nxt.position.y <= 175)
                and (
                    (cur.position.x < prv.position.x and nxt.position.y < cur.position.y)
                    or (cur.position.x > prv.position.x and nxt.position.y > cur.position.y)
                )
            ),
            chamfer_sizes=(14.0, 36.0, 58.0),
            max_edge_ratio=0.38,
        )

    # HUD square brackets `[` and `]`: chamfer the two outer spine 90-degree corners prominently
    chamfer_matching_corners(
        font,
        "bracketleft",
        lambda cur, prv, nxt, bb: abs(cur.position.x - bb[0]) <= 10
        and (abs(cur.position.y - bb[3]) <= 10 or abs(cur.position.y - bb[1]) <= 10),
        chamfer_sizes=(36.0, 72.0, 108.0),
    )
    chamfer_matching_corners(
        font,
        "bracketright",
        lambda cur, prv, nxt, bb: abs(cur.position.x - bb[2]) <= 10
        and (abs(cur.position.y - bb[3]) <= 10 or abs(cur.position.y - bb[1]) <= 10),
        chamfer_sizes=(36.0, 72.0, 108.0),
    )

    # 4. Detached internal 45-degree plasma-slash zero + cv01 diamond-core zero + Kranox `{ }` braces
    build_detached_slash_zero(font, is_mono=is_mono)
    build_kranox_braces(font, is_mono=is_mono)

    # 5. Native Psi/psi + TUI glyphs
    add_psi_and_tui_glyphs(font, is_mono=is_mono)

    # Add cv01 OpenType feature (`zero -> zero.cv01`)
    cv01_feat = GSFeature("cv01", "sub zero by zero.cv01;\n")
    font.features.append(cv01_feat)

    # 6. SIL OFL 1.1 renaming & copyright preservation
    font.familyName = family_name
    font.copyright = (
        "Copyright 2026 OpenAgents, Inc. (https://openagents.com), "
        "with portions Copyright 2026 The Geist Project Authors (https://github.com/vercel/geist-font). "
        "Licensed under the SIL Open Font License, Version 1.1."
    )
    font.designer = "OpenAgents Design & Geist Project Authors"
    font.designerURL = "https://openagents.com"
    font.manufacturer = "OpenAgents, Inc."
    font.manufacturerURL = "https://openagents.com"
    for inst in font.instances:
        if hasattr(inst, "properties"):
            for prop in list(inst.properties):
                if "Geist" in str(getattr(prop, "value", "")):
                    prop.value = str(prop.value).replace("Geist Mono", family_name).replace("Geist", family_name)


def scrub_name_table(ttf_path: pathlib.Path, family_name: str, is_mono: bool) -> None:
    """Ensure every OpenType `name`, `OS/2`, and `post` record reflects Psionic naming & OFL 1.1."""
    tt = TTFont(str(ttf_path))
    ps_base = family_name.replace(" ", "")
    copyright_str = (
        "Copyright 2026 OpenAgents, Inc. (https://openagents.com), "
        "with portions Copyright 2026 The Geist Project Authors (https://github.com/vercel/geist-font)."
    )
    for rec in tt["name"].names:
        val = rec.toUnicode()
        if rec.nameID == 0:
            rec.string = copyright_str.encode(rec.getEncoding())
        elif rec.nameID in (1, 16):
            rec.string = family_name.encode(rec.getEncoding())
        elif rec.nameID == 4:
            rec.string = f"{family_name} Regular".encode(rec.getEncoding())
        elif rec.nameID == 6:
            rec.string = f"{ps_base}-Regular".encode(rec.getEncoding())
        elif "Geist" in val:
            updated = val.replace("Geist Mono", family_name).replace("GeistMono", ps_base).replace("Geist", family_name)
            rec.string = updated.encode(rec.getEncoding())

    tt["OS/2"].achVendID = "OAGN"
    if is_mono:
        tt["post"].isFixedPitch = 1
        tt["OS/2"].panose.bProportion = 9
        # Enforce strict 600 UPM advance width on all non-zero-width glyphs
        hmtx = tt["hmtx"].metrics
        for gname, (adv, lsb) in list(hmtx.items()):
            if adv != 0 and adv != 600 and gname not in (".null", "CR"):
                hmtx[gname] = (600, lsb)

    tt.save(str(ttf_path))
    # Also save WOFF2 right alongside TTF
    woff2_path = ttf_path.with_suffix(".woff2")
    tt.flavor = "woff2"
    tt.save(str(woff2_path))


def compile_family(
    src_pkg: pathlib.Path,
    family_name: str,
    out_stem: str,
    is_mono: bool,
    work_dir: pathlib.Path,
    out_dir: pathlib.Path,
) -> tuple[pathlib.Path, pathlib.Path]:
    print(f"[build] Loading {src_pkg.name} -> {family_name}...")
    font = glyphsLib.GSFont(str(src_pkg))
    apply_psionic_cut(font, family_name=family_name, is_mono=is_mono)

    # Convert to DesignSpace + UFO and compile variable TTF via ufo2ft
    ds = glyphsLib.to_designspace(font, minimal=True)
    print(f"[build] Compiling variable TTF for {family_name} via ufo2ft.compileVariableTTF...")
    var_tt = ufo2ft.compileVariableTTF(ds, inplace=True)
    out_dir.mkdir(parents=True, exist_ok=True)
    ttf_out = out_dir / f"{out_stem}-Variable.ttf"
    var_tt.save(str(ttf_out))
    scrub_name_table(ttf_out, family_name=family_name, is_mono=is_mono)
    woff2_out = ttf_out.with_suffix(".woff2")
    print(f"[build] Wrote {ttf_out.name} ({ttf_out.stat().st_size // 1024} KB) & {woff2_out.name} ({woff2_out.stat().st_size // 1024} KB)")
    return ttf_out, woff2_out


def main() -> None:
    if len(sys.argv) < 3:
        print("Usage: build-psionic-fonts.py <upstream_sources_dir> <output_dir>")
        sys.exit(1)
    upstream = pathlib.Path(sys.argv[1]).resolve()
    out_dir = pathlib.Path(sys.argv[2]).resolve()
    work_dir = out_dir / ".work"
    if work_dir.exists():
        shutil.rmtree(work_dir)
    work_dir.mkdir(parents=True, exist_ok=True)

    compile_family(
        upstream / "Geist.glyphspackage",
        family_name="Psionic Sans",
        out_stem="PsionicSans",
        is_mono=False,
        work_dir=work_dir,
        out_dir=out_dir,
    )
    compile_family(
        upstream / "GeistMono.glyphspackage",
        family_name="Psionic Mono",
        out_stem="PsionicMono",
        is_mono=True,
        work_dir=work_dir,
        out_dir=out_dir,
    )
    shutil.rmtree(work_dir, ignore_errors=True)


if __name__ == "__main__":
    main()
