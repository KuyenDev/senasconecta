#!/usr/bin/env python3
"""
Extrae, georreferencia y audita los 22 territorios y 186 manzanas (A–O)
de Congregación Río Negro (Río Negro + Riachuelo) a partir de los dos PDFs
vectoriales de Affinity Publisher:
  1. Tarjetas_de_Territorios_25-09-2022.pdf (23 páginas: índice + 22 tarjetas S-12-S)
  2. Mapa_de_Territorios_25-09-2022.pdf (2 páginas: plano general Río Negro T1-T21 + Riachuelo T22)

Uso:
  python3 scripts/importar_rio_negro.py \
      --tarjetas /ruta/Tarjetas_de_Territorios_25-09-2022.pdf \
      --mapa /ruta/Mapa_de_Territorios_25-09-2022.pdf \
      --out /ruta/rio_negro_congregacion.json \
      --verify-dir /ruta/verificacion
"""

from __future__ import annotations

import argparse
import json
import math
import pathlib
import re
import subprocess
import tempfile
import xml.etree.ElementTree as ET
from collections import deque
from datetime import datetime, timezone

from PIL import Image, ImageDraw

# Colores RGB exactos exportados por Affinity Publisher para cada territorio (1..22)
TERR_COLORS = {
    1: "rgb(93.728638%, 60.389709%, 60.389709%)",
    2: "rgb(77.249146%, 88.238525%, 64.709473%)",
    3: "rgb(70.199585%, 61.569214%, 85.879517%)",
    4: "rgb(95.689392%, 56.079102%, 69.40918%)",
    5: "rgb(100%, 96.078491%, 61.569214%)",
    6: "rgb(47.44873%, 52.549744%, 79.60968%)",
    7: "rgb(100%, 33.329773%, 33.329773%)",
    8: "rgb(56.469727%, 79.219055%, 97.648621%)",
    9: "rgb(100%, 71.759033%, 30.198669%)",
    10: "rgb(100%, 93.328857%, 34.509277%)",
    11: "rgb(58.428955%, 45.878601%, 80.389404%)",
    12: "rgb(30.979919%, 76.469421%, 96.859741%)",
    13: "rgb(100%, 54.119873%, 39.608765%)",
    14: "rgb(94.119263%, 38.42926%, 57.249451%)",
    15: "rgb(36.079407%, 41.958618%, 75.289917%)",
    16: "rgb(100%, 84.609985%, 42.298889%)",
    17: "rgb(50.19989%, 87.059021%, 91.758728%)",
    18: "rgb(61.178589%, 79.998779%, 39.608765%)",
    19: "rgb(50.588989%, 78.039551%, 51.759338%)",
    20: "rgb(83.139038%, 88.238525%, 34.118652%)",
    21: "rgb(50.588989%, 70.588684%, 99.609375%)",
    22: "rgb(97.44873%, 91.249084%, 52.888489%)",
}

TERR_META = {
    1: ("Población Altos de Chifín 1", "Los Gladiolos, Mónica Villaroel Alvarado, Río Blanco, Río Rahue, República"),
    2: ("Población Altos de Chifín 2", "Los Gladiolos, Las Orquídeas, Río Chifín, Río Huellelhue, Río Forrahue, El Mirador, Los Girasoles, Los Copihues, Los Pensamientos"),
    3: ("Población Vista Hermosa", "Las Orquídeas, Los Robles, Los Coihues, Los Aromos, Los Alerces, Rafael Alderete, Rosauro Guzmán, Cleonor Romero, Manuel Verro, Bernardo Mella, Mario Sandoval"),
    4: ("Población Alejandrino González 1", "Arturo Cárcamo, Jorge Nur, Alfredo Villaroel, Eduardo Geisse, Mario Sandoval, Omar Herrera"),
    5: ("Población Alejandrino González 2", "Teodoro Busch, Adolfo Santibáñez, Luis Basay, Omar Herrera, Ignacio Uribe, Nuevo Horizonte, Mario Sandoval, Arturo Cárcamo"),
    6: ("Villa Fernando Hubach", "Valparaíso, Concepción, Santiago, Cauquenes, Linares, Talca"),
    7: ("Sector Escuela Andrew Jackson", "Los Radales, Aníbal Pinto, Mac-Iver, Balmaceda, Antofagasta, Av. Padre Alberto Hurtado, Av. Buschmann"),
    8: ("Población Valentín Letelier", "Av. Padre Alberto Hurtado, Av. Buschmann, Temuco, Angol, Ancud, Castro"),
    9: ("Sector Terminal", "Av. Buschmann, Balmaceda, Baquedano, Pedro Montt, Caupolicán, Mac-Iver"),
    10: ("Sector Punta Arenas", "Caupolicán, Aysén, Lautaro, O'Higgins, Balmaceda, Punta Arenas"),
    11: ("Sector Plaza Río Negro", "Vicuña Mackenna, Reyes, Freire, Fresia, Pedro Montt, Eleuterio Ramírez, Bilbao, Bernardo O'Higgins, Plaza de Río Negro, Parque Municipal La Toma"),
    12: ("Rincón de Río Negro", "Bernardo O'Higgins, Pedro Aguirre Cerda, Carlos Condell, Ramón Freire"),
    13: ("Sector Portales", "Bernardo O'Higgins, Diego Portales, Pedro Aguirre Cerda, José Miguel Carrera, Bellavista, Manuel Rodríguez"),
    14: ("Sector Hospital", "Bernardo O'Higgins, Teniente Serrano, Sargento Aldea, Isabel Larrañaga, José Miguel Alderete, Eleuterio Ramírez, Pedro Montt, Arturo Prat, Av. La Paz, Hospital, Salón del Reino"),
    15: ("Sector Pedro Aguirre Cerda Sur", "Pedro Aguirre Cerda, Miguel Grau, Bernardo Angulo"),
    16: ("Población Lagos de Chile 1", "Gral. Carrera, Lago Budi, Lago Panguipulli, Lago Caburgua, Lago Riñihue, Tránsito, Burgos, Lago Llanquihue, Rolando Chávez, Calafquén, Lago Villarrica"),
    17: ("Población Lagos de Chile 2", "Rolando Chávez, Ranco, Lago Llanquihue, Lago Panguipulli, Yelcho, Lago Puyehue, Lago Esmeralda, Encalada, Latorre, Covadonga"),
    18: ("Villa Vista Hermosa Sur", "Covadonga, Patau, Osvaldo Sáez, Alfonso Neira, Evaristo Sánchez, Humberto Maquevoy, Las Ilusiones, La Unión, El Esfuerzo"),
    19: ("Villa Gabriela Mistral", "Arturo Prat, José Miguel Alderete, Portales, Müller, Pedro Rob, Irigoin, Delgado, David Martínez, Joaquín Rosas, Escuela Río Negro"),
    20: ("Sector Pedro Montt Sur", "Pedro Montt, Los Notros, Los Chilcos, Gral. Pedro Lagos, Gral. Escala, Sotomayor"),
    21: ("Villa Los Volcanes", "Choshuenco, Calbuco, Antillanca, Puyehue, Tronador, Osorno, Pedro Montt"),
    22: ("Riachuelo", "Arturo Prat, Barros Arana, Manuel Rodríguez, Bernardo O'Higgins, Pedro de Valdivia, Pedro Montt, Balmaceda, Los Notros, Las Rosas, Los Copihues, David Martínez, Riachuelo-Huellelhue-Mirador, Riachuelo-Crucero, Río Negro-Riachuelo"),
}


def rgb_pct_to_hex(rgb_str: str) -> str:
    nums = [float(x) for x in re.findall(r"[\d.]+", rgb_str)]
    r, g, b = [max(0, min(255, round(v * 2.55))) for v in nums[:3]]
    return f"#{r:02x}{g:02x}{b:02x}"


def parse_matrix(s: str) -> tuple[float, ...]:
    if not s:
        return (1.0, 0.0, 0.0, 1.0, 0.0, 0.0)
    m = re.search(r"matrix\(([^)]+)\)", s)
    if not m:
        return (1.0, 0.0, 0.0, 1.0, 0.0, 0.0)
    return tuple(float(x) for x in re.split(r"[,\s]+", m.group(1).strip()) if x)


def apply_mat(mat: tuple[float, ...], x: float, y: float) -> tuple[float, float]:
    a, b, c, d, e, f = mat
    return (a * x + c * y + e, b * x + d * y + f)


def parse_path_d(d: str, mat: tuple[float, ...], curve_steps: int = 5) -> list[list[tuple[float, float]]]:
    tokens = re.findall(r"[MLCZmlcz]|-?\d*\.?\d+(?:[eE][+-]?\d+)?", d)
    polys, cur = [], []
    cx = cy = 0.0
    i = 0
    cmd = None
    while i < len(tokens):
        if tokens[i].isalpha():
            cmd = tokens[i]
            i += 1
            if cmd in ("Z", "z"):
                if len(cur) >= 3:
                    polys.append(cur)
                cur = []
                continue
        if cmd == "M":
            if len(cur) >= 3:
                polys.append(cur)
            cx, cy = float(tokens[i]), float(tokens[i + 1])
            i += 2
            cur = [apply_mat(mat, cx, cy)]
            cmd = "L"
        elif cmd == "L":
            cx, cy = float(tokens[i]), float(tokens[i + 1])
            i += 2
            cur.append(apply_mat(mat, cx, cy))
        elif cmd == "C":
            x1, y1, x2, y2, x3, y3 = [float(tokens[i + k]) for k in range(6)]
            i += 6
            p0 = (cx, cy)
            for s in range(1, curve_steps + 1):
                t = s / float(curve_steps)
                mt = 1.0 - t
                px = mt**3 * p0[0] + 3 * mt**2 * t * x1 + 3 * mt * t**2 * x2 + t**3 * x3
                py = mt**3 * p0[1] + 3 * mt**2 * t * y1 + 3 * mt * t**2 * y2 + t**3 * y3
                cur.append(apply_mat(mat, px, py))
            cx, cy = x3, y3
        else:
            i += 1
    if len(cur) >= 3:
        polys.append(cur)
    cleaned = []
    for p in polys:
        out = []
        for pt in p:
            if not out or math.hypot(pt[0] - out[-1][0], pt[1] - out[-1][1]) > 1e-3:
                out.append(pt)
        if len(out) >= 3 and math.hypot(out[0][0] - out[-1][0], out[0][1] - out[-1][1]) < 1e-3:
            out.pop()
        if len(out) >= 3:
            cleaned.append(out)
    return cleaned


def poly_area_centroid(pts: list[tuple[float, float]]) -> tuple[float, float, float]:
    a = cx = cy = 0.0
    n = len(pts)
    for i in range(n):
        x0, y0 = pts[i]
        x1, y1 = pts[(i + 1) % n]
        cr = x0 * y1 - x1 * y0
        a += cr
        cx += (x0 + x1) * cr
        cy += (y0 + y1) * cr
    a *= 0.5
    if abs(a) < 1e-9:
        return 0.0, sum(p[0] for p in pts) / n, sum(p[1] for p in pts) / n
    return abs(a), cx / (6 * a), cy / (6 * a)


def point_in_poly(x: float, y: float, poly: list[tuple[float, float]]) -> bool:
    inside = False
    n = len(poly)
    j = n - 1
    for i in range(n):
        xi, yi = poly[i]
        xj, yj = poly[j]
        if ((yi > y) != (yj > y)) and (x < (xj - xi) * (y - yi) / ((yj - yi) or 1e-12) + xi):
            inside = not inside
        j = i
    return inside


def dist_pt_seg(px: float, py: float, a: tuple[float, float], b: tuple[float, float]) -> float:
    dx, dy = b[0] - a[0], b[1] - a[1]
    l2 = dx * dx + dy * dy
    t = max(0.0, min(1.0, ((px - a[0]) * dx + (py - a[1]) * dy) / l2)) if l2 > 0 else 0.0
    return math.hypot(px - (a[0] + t * dx), py - (a[1] + t * dy))


def dist_pt_poly(x: float, y: float, poly: list[tuple[float, float]]) -> float:
    if point_in_poly(x, y, poly):
        return 0.0
    n = len(poly)
    return min(dist_pt_seg(x, y, poly[i], poly[(i + 1) % n]) for i in range(n))


def closest_pt_on_poly_edge(x: float, y: float, poly: list[tuple[float, float]]) -> tuple[float, float]:
    best = (1e18, poly[0])
    n = len(poly)
    for i in range(n):
        x1, y1 = poly[i]
        x2, y2 = poly[(i + 1) % n]
        dx, dy = x2 - x1, y2 - y1
        l2 = dx * dx + dy * dy
        t = max(0.0, min(1.0, ((x - x1) * dx + (y - y1) * dy) / l2)) if l2 > 0 else 0.0
        px, py = x1 + t * dx, y1 + t * dy
        d = math.hypot(x - px, y - py)
        if d < best[0]:
            best = (d, (px, py))
    return best[1]


def simplify_ring(pts: list[tuple[float, float]], eps: float) -> list[tuple[float, float]]:
    """Douglas-Peucker cerrado que conserva polígonos limpios y compactos."""
    if len(pts) <= 4:
        return pts

    def dp(arr):
        if len(arr) <= 2:
            return arr
        a, b = arr[0], arr[-1]
        best_i, best_d = 0, -1.0
        for i in range(1, len(arr) - 1):
            d = dist_pt_seg(arr[i][0], arr[i][1], a, b)
            if d > best_d:
                best_d, best_i = d, i
        if best_d > eps:
            left = dp(arr[: best_i + 1])
            right = dp(arr[best_i:])
            return left[:-1] + right
        return [a, b]

    # Split at two most distant vertices for seam-free closed simplification
    p0 = pts[0]
    far_i = max(range(1, len(pts)), key=lambda i: math.hypot(pts[i][0] - p0[0], pts[i][1] - p0[1]))
    h1 = dp(pts[: far_i + 1])
    h2 = dp(pts[far_i:] + [pts[0]])
    res = h1[:-1] + h2[:-1]
    return res if len(res) >= 3 else pts


def extract_polys_by_color(svg_path: pathlib.Path, color_set: set[str]) -> dict[str, list[dict]]:
    tree = ET.parse(svg_path)
    out = {c: [] for c in color_set}
    for el in tree.getroot().iter():
        if el.tag.split("}")[-1] == "path":
            style = el.attrib.get("style", "")
            m = re.search(r"fill:\s*([^;]+)", style)
            f = m.group(1) if m else el.attrib.get("fill", "")
            if f in color_set:
                mat = parse_matrix(el.attrib.get("transform", ""))
                rings = parse_path_d(el.attrib.get("d", ""), mat)
                if rings:
                    ra = sorted([(poly_area_centroid(r), r) for r in rings], key=lambda x: x[0][0], reverse=True)
                    out[f].append({"outer": ra[0][1], "area": ra[0][0][0], "c": (ra[0][0][1], ra[0][0][2])})
    return out


def fit_similarity(src_pts, dst_pts):
    n = len(src_pts)
    sx = sum(p[0] for p in src_pts) / n
    sy = sum(p[1] for p in src_pts) / n
    dx = sum(p[0] for p in dst_pts) / n
    dy = sum(p[1] for p in dst_pts) / n
    num_a = num_b = den = 0.0
    for (x, y), (u, v) in zip(src_pts, dst_pts):
        xc, yc = x - sx, y - sy
        uc, vc = u - dx, v - dy
        num_a += xc * uc + yc * vc
        num_b += xc * vc - yc * uc
        den += xc * xc + yc * yc
    a = num_a / den
    b = num_b / den
    tx = dx - (a * sx - b * sy)
    ty = dy - (b * sx + a * sy)
    err = max(math.hypot((a * x - b * y + tx) - u, (b * x + a * y + ty) - v) for (x, y), (u, v) in zip(src_pts, dst_pts))
    return (a, b, tx, ty), err


def apply_sim(tf, pt):
    a, b, tx, ty = tf
    return (a * pt[0] - b * pt[1] + tx, b * pt[0] + a * pt[1] + ty)


def match_card_to_mapa(cp, mp):
    tf, err = fit_similarity([p["c"] for p in cp], [p["c"] for p in mp])
    if err < 0.5:
        return tf, err, list(range(len(cp)))
    best = (1e18, None, None)
    c_cs = [p["c"] for p in cp]
    m_cs = [p["c"] for p in mp]
    _, i0, i1 = max(
        ((math.hypot(c_cs[i][0] - c_cs[j][0], c_cs[i][1] - c_cs[j][1]), i, j) for i in range(len(cp)) for j in range(i + 1, len(cp)))
    )
    for j0 in range(len(mp)):
        for j1 in range(len(mp)):
            if j0 == j1:
                continue
            tf0, _ = fit_similarity([c_cs[i0], c_cs[i1]], [m_cs[j0], m_cs[j1]])
            used = set()
            perm = []
            max_d = 0.0
            for ci in range(len(cp)):
                tp = apply_sim(tf0, c_cs[ci])
                d, mi = min((math.hypot(tp[0] - m_cs[k][0], tp[1] - m_cs[k][1]), k) for k in range(len(mp)) if k not in used)
                used.add(mi)
                perm.append(mi)
                max_d = max(max_d, d)
            if max_d < best[0]:
                tf_ref, err_ref = fit_similarity(c_cs, [m_cs[mi] for mi in perm])
                if err_ref < best[0]:
                    best = (err_ref, tf_ref, perm)
    return best[1], best[0], best[2]


def seg_cross(a, b, c, d):
    def ccw(p, q, r):
        return (r[1] - p[1]) * (q[0] - p[0]) - (q[1] - p[1]) * (r[0] - p[0])

    d1, d2 = ccw(a, b, c), ccw(a, b, d)
    d3, d4 = ccw(c, d, a), ccw(c, d, b)
    return (d1 * d2 < -1e-9) and (d3 * d4 < -1e-9)


def chord_is_interior(poly, i, pA, j, pB):
    for t in (0.15, 0.35, 0.50, 0.65, 0.85):
        px = pA[0] + t * (pB[0] - pA[0])
        py = pA[1] + t * (pB[1] - pA[1])
        if not point_in_poly(px, py, poly):
            return False
    n = len(poly)
    for k in range(n):
        if k == i or k == j:
            continue
        if seg_cross(pA, pB, poly[k], poly[(k + 1) % n]):
            return False
    return True


def split_poly_by_chord(poly, i, pA, j, pB):
    if i > j:
        i, j, pA, pB = j, i, pB, pA
    n = len(poly)
    r1 = [pA] + [poly[k] for k in range(i + 1, j + 1)] + [pB]
    r2 = [pB] + [poly[k] for k in range(j + 1, n)] + [poly[k] for k in range(0, i + 1)] + [pA]

    def clean(r):
        out = []
        for pt in r:
            if not out or math.hypot(pt[0] - out[-1][0], pt[1] - out[-1][1]) > 1e-3:
                out.append(pt)
        if len(out) >= 3 and math.hypot(out[0][0] - out[-1][0], out[0][1] - out[-1][1]) < 1e-3:
            out.pop()
        return out

    return clean(r1), clean(r2)


def find_best_neck_split(poly, letters_pts):
    """Encuentra el corte interior más angosto (cuello) que separa limpiamente las letras sin atravesarlas."""
    poly_s = simplify_ring(poly, 0.35)
    n = len(poly_s)
    samples = []
    for i in range(n):
        a = poly_s[i]
        b = poly_s[(i + 1) % n]
        samples.append((i, a))
        L = math.hypot(b[0] - a[0], b[1] - a[1])
        steps = max(1, min(10, int(L / 6.0)))
        for s in range(1, steps):
            t = s / steps
            samples.append((i, (a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1]))))
    for v_idx in range(n):
        vx, vy = poly_s[v_idx]
        for j in range(n):
            if j == v_idx or (j + 1) % n == v_idx:
                continue
            x1, y1 = poly_s[j]
            x2, y2 = poly_s[(j + 1) % n]
            dx, dy = x2 - x1, y2 - y1
            l2 = dx * dx + dy * dy
            if l2 < 1e-9:
                continue
            t = ((vx - x1) * dx + (vy - y1) * dy) / l2
            if 0.02 < t < 0.98:
                samples.append((j, (x1 + t * dx, y1 + t * dy)))
    dedup = []
    for ei, pt in samples:
        if not any(e2 == ei and math.hypot(pt[0] - p2[0], pt[1] - p2[1]) < 1.5 for e2, p2 in dedup):
            dedup.append((ei, pt))
    samples = dedup

    best = (1e18, None)
    m = len(samples)
    for a_idx in range(m):
        i, pA = samples[a_idx]
        for b_idx in range(a_idx + 1, m):
            j, pB = samples[b_idx]
            if i == j:
                continue
            L = math.hypot(pA[0] - pB[0], pA[1] - pB[1])
            if L < 1.5 or L >= best[0]:
                continue
            # El corte NO puede pasar encima ni pegado al centro de ninguna letra
            if any(dist_pt_seg(lx, ly, pA, pB) < 4.0 for _, lx, ly in letters_pts):
                continue
            if not chord_is_interior(poly_s, i, pA, j, pB):
                continue
            r1, r2 = split_poly_by_chord(poly_s, i, pA, j, pB)
            if len(r1) < 3 or len(r2) < 3:
                continue
            g1, g2 = [], []
            for item in letters_pts:
                _, lx, ly = item
                d1 = dist_pt_poly(lx, ly, r1)
                d2 = dist_pt_poly(lx, ly, r2)
                if d1 <= d2:
                    g1.append(item)
                else:
                    g2.append(item)
            if g1 and g2:
                a1, _, _ = poly_area_centroid(r1)
                a2, _, _ = poly_area_centroid(r2)
                if a1 > 12.0 and a2 > 12.0:
                    best = (L, (r1, g1, r2, g2))
    return best[1]


def recursive_neck_split(poly, letters_pts):
    if len(letters_pts) == 1:
        return [(letters_pts[0][0], poly, letters_pts[0][1], letters_pts[0][2])]
    res = find_best_neck_split(poly, letters_pts)
    if not res:
        raise RuntimeError(f"No se pudo dividir polígono compuesto {[l[0] for l in letters_pts]}")
    r1, g1, r2, g2 = res
    return recursive_neck_split(r1, g1) + recursive_neck_split(r2, g2)


def build_territory_outer_ring(polys: list[list[tuple[float, float]]], pad_svg: float = 11.0, shrink_ratio: float = 0.62) -> list[tuple[float, float]]:
    """
    Construye un contorno cóncavo limpio y ceñido que envuelve todos los bloques
    del territorio (cierre morfológico + trazado de contorno Moore + simplificación).
    """
    all_pts = [pt for p in polys for pt in p]
    minx = min(p[0] for p in all_pts) - pad_svg * 2.5
    maxx = max(p[0] for p in all_pts) + pad_svg * 2.5
    miny = min(p[1] for p in all_pts) - pad_svg * 2.5
    maxy = max(p[1] for p in all_pts) + pad_svg * 2.5
    scale = min(3.0, 420.0 / max(maxx - minx, maxy - miny, 1.0))
    W = int(math.ceil((maxx - minx) * scale)) + 8
    H = int(math.ceil((maxy - miny) * scale)) + 8

    im = Image.new("L", (W, H), 0)
    dr = ImageDraw.Draw(im)
    for poly in polys:
        px = [((p[0] - minx) * scale + 4, (p[1] - miny) * scale + 4) for p in poly]
        dr.polygon(px, fill=255)

    # Dilate with disk of radius r_dil to bridge internal streets, then erode by r_ero so outer border hugs blocks tightly
    r_dil = max(4, int(round(pad_svg * scale)))
    r_ero = max(2, int(round(pad_svg * shrink_ratio * scale)))

    px_data = im.load()
    grid = [[1 if px_data[x, y] > 127 else 0 for x in range(W)] for y in range(H)]

    def bfs_dist(src_val: int, max_d: int) -> list[list[int]]:
        INF = max_d + 5
        dist = [[INF] * W for _ in range(H)]
        q = deque()
        for y in range(H):
            row = grid[y]
            for x in range(W):
                if row[x] == src_val:
                    dist[y][x] = 0
                    q.append((x, y))
        while q:
            x, y = q.popleft()
            nd = dist[y][x] + 1
            if nd > max_d:
                continue
            for nx, ny in ((x + 1, y), (x - 1, y), (x, y + 1), (x, y - 1)):
                if 0 <= nx < W and 0 <= ny < H and dist[ny][nx] > nd:
                    dist[ny][nx] = nd
                    q.append((nx, ny))
        return dist

    # Dilate (L1 metric with slight Euclidean rounding via r_dil * 1.15)
    d1 = bfs_dist(1, int(r_dil * 1.25))
    grid = [[1 if d1[y][x] <= int(r_dil * 1.15) else 0 for x in range(W)] for y in range(H)]

    # If multiple disconnected components still remain (e.g. across a river/gap), connect each smaller component to main one with a clean narrow bridge
    def label_components():
        comp = [[-1] * W for _ in range(H)]
        comps = []
        for y in range(H):
            for x in range(W):
                if grid[y][x] == 1 and comp[y][x] == -1:
                    cid = len(comps)
                    q = deque([(x, y)])
                    comp[y][x] = cid
                    pts_c = []
                    while q:
                        cx, cy = q.popleft()
                        pts_c.append((cx, cy))
                        for nx, ny in ((cx + 1, cy), (cx - 1, cy), (cx, cy + 1), (cx, cy - 1)):
                            if 0 <= nx < W and 0 <= ny < H and grid[ny][nx] == 1 and comp[ny][nx] == -1:
                                comp[ny][nx] = cid
                                q.append((nx, ny))
                    comps.append(pts_c)
        return comps

    comps = label_components()
    if len(comps) > 1:
        # Increase dilation iteratively until 1 connected component!
        for extra in range(1, 12):
            d_ex = bfs_dist(1, r_dil)
            grid = [[1 if d_ex[y][x] <= max(4, r_dil // 2) else 0 for x in range(W)] for y in range(H)]
            comps = label_components()
            if len(comps) == 1:
                r_ero += max(3, int(round(r_dil * 0.42))) * extra
                break

    # Fill internal holes (flood fill background from border)
    bg = [[False] * W for _ in range(H)]
    q = deque()
    for x in range(W):
        if grid[0][x] == 0:
            bg[0][x] = True
            q.append((x, 0))
        if grid[H - 1][x] == 0:
            bg[H - 1][x] = True
            q.append((x, H - 1))
    for y in range(H):
        if grid[y][0] == 0 and not bg[y][0]:
            bg[y][0] = True
            q.append((0, y))
        if grid[y][W - 1] == 0 and not bg[y][W - 1]:
            bg[y][W - 1] = True
            q.append((W - 1, y))
    while q:
        x, y = q.popleft()
        for nx, ny in ((x + 1, y), (x - 1, y), (x, y + 1), (x, y - 1)):
            if 0 <= nx < W and 0 <= ny < H and grid[ny][nx] == 0 and not bg[ny][nx]:
                bg[ny][nx] = True
                q.append((nx, ny))
    for y in range(H):
        for x in range(W):
            if not bg[y][x]:
                grid[y][x] = 1

    # Erode back (but never break connectivity or shrink below original blocks!)
    d0 = bfs_dist(0, r_ero + 2)
    orig_im = im.load()
    eroded = [[1 if (d0[y][x] > r_ero or orig_im[x, y] > 127) else 0 for x in range(W)] for y in range(H)]
    # Make sure eroded stays 1 component; if split, use smaller erosion
    grid_backup = grid
    grid = eroded
    if len(label_components()) > 1:
        r_ero2 = max(1, r_ero // 2)
        grid = [[1 if (d0[y][x] > r_ero2 or orig_im[x, y] > 127) else 0 for x in range(W)] for y in range(H)]
        if len(label_components()) > 1:
            grid = grid_backup

    # Trace exact outer boundary contour (Moore-Neighbor tracing, 8-connected clockwise)
    start = None
    for y in range(H):
        for x in range(W):
            if grid[y][x] == 1:
                start = (x, y)
                break
        if start:
            break
    dirs = [(-1, 0), (-1, -1), (0, -1), (1, -1), (1, 0), (1, 1), (0, 1), (-1, 1)]
    contour = [start]
    curr = start
    back_dir = 0  # came from west (which is 0)
    for _ in range(W * H * 2):
        found = None
        for k in range(8):
            di = (back_dir + 1 + k) % 8
            nx, ny = curr[0] + dirs[di][0], curr[1] + dirs[di][1]
            if 0 <= nx < W and 0 <= ny < H and grid[ny][nx] == 1:
                found = (nx, ny, (di + 4) % 8)
                break
        if not found:
            break
        nx, ny, nb = found
        if (nx, ny) == start and len(contour) > 3:
            break
        contour.append((nx, ny))
        curr = (nx, ny)
        back_dir = nb

    svg_pts = [((x - 4) / scale + minx, (y - 4) / scale + miny) for x, y in contour]
    return simplify_ring(svg_pts, max(1.8, pad_svg * 0.22))


def merge_two_touching_polys(p1: list[tuple[float, float]], p2: list[tuple[float, float]]) -> list[tuple[float, float]]:
    """Une dos polígonos adyacentes que comparten borde (ej. T09 manzana C) en un solo polígono limpio."""
    return build_territory_outer_ring([p1, p2], pad_svg=2.2, shrink_ratio=0.85)


def solve_3x3(A, b):
    M = [row[:] + [bv] for row, bv in zip(A, b)]
    for col in range(3):
        piv = max(range(col, 3), key=lambda r: abs(M[r][col]))
        M[col], M[piv] = M[piv], M[col]
        for r in range(col + 1, 3):
            f = M[r][col] / M[col][col]
            for c in range(col, 4):
                M[r][c] -= f * M[col][c]
    x = [0.0] * 3
    for r in range(2, -1, -1):
        x[r] = (M[r][3] - sum(M[r][c] * x[c] for c in range(r + 1, 3))) / M[r][r]
    return x


def fit_affine(pairs):
    AtA = [[0.0] * 3 for _ in range(3)]
    AtLat = [0.0] * 3
    AtLng = [0.0] * 3
    for _, (x, y), (lat, lng) in pairs:
        v = [x, y, 1.0]
        for i in range(3):
            AtLat[i] += v[i] * lat
            AtLng[i] += v[i] * lng
            for j in range(3):
                AtA[i][j] += v[i] * v[j]
    c_lat = solve_3x3(AtA, AtLat)
    c_lng = solve_3x3(AtA, AtLng)
    errs = []
    for name, (x, y), (lat, lng) in pairs:
        plat = c_lat[0] * x + c_lat[1] * y + c_lat[2]
        plng = c_lng[0] * x + c_lng[1] * y + c_lng[2]
        dm = math.hypot((plat - lat) * 111111, (plng - lng) * 111111 * math.cos(math.radians(lat)))
        errs.append(dm)
    rms = math.sqrt(sum(e * e for e in errs) / len(errs))
    return c_lat, c_lng, rms, max(errs)


def edge_inter_mid(*polys):
    best = (1e18, None)
    for p1 in polys[0]:
        for p2 in polys[1]:
            d = math.hypot(p1[0] - p2[0], p1[1] - p2[1])
            if d < best[0]:
                best = (d, ((p1[0] + p2[0]) / 2, (p1[1] + p2[1]) / 2))
    x, y = best[1]
    for _ in range(25):
        pts = [closest_pt_on_poly_edge(x, y, p) for p in polys]
        x = sum(pt[0] for pt in pts) / len(pts)
        y = sum(pt[1] for pt in pts) / len(pts)
    return (x, y)


def apply_affine_pt(c_lat, c_lng, pt) -> list[float]:
    x, y = pt
    lat = round(c_lat[0] * x + c_lat[1] * y + c_lat[2], 6)
    lng = round(c_lng[0] * x + c_lng[1] * y + c_lng[2], 6)
    return [lat, lng]


def extract_congregacion(tarjetas_pdf: pathlib.Path, mapa_pdf: pathlib.Path, work_dir: pathlib.Path, verify_dir: pathlib.Path | None = None) -> dict:
    work_dir.mkdir(parents=True, exist_ok=True)
    cards_svg = work_dir / "cards_svg"
    cards_svg.mkdir(exist_ok=True)

    m1_svg = work_dir / "mapa_p1.svg"
    m2_svg = work_dir / "mapa_p2.svg"
    bbox_html_path = work_dir / "tarjetas_bbox.html"

    if not m1_svg.exists():
        subprocess.run(["pdftocairo", "-svg", "-f", "1", "-l", "1", str(mapa_pdf), str(m1_svg)], check=True)
    if not m2_svg.exists():
        subprocess.run(["pdftocairo", "-svg", "-f", "2", "-l", "2", str(mapa_pdf), str(m2_svg)], check=True)
    if not bbox_html_path.exists():
        subprocess.run(["pdftotext", "-bbox", str(tarjetas_pdf), str(bbox_html_path)], check=True)
    for t in range(1, 23):
        p = t + 1
        out_s = cards_svg / f"p{p:02d}.svg"
        if not out_s.exists():
            subprocess.run(["pdftocairo", "-svg", "-f", str(p), "-l", str(p), str(tarjetas_pdf), str(out_s)], check=True)

    bbox_html = bbox_html_path.read_text(encoding="utf-8")
    pages = re.findall(r"<page\b[^>]*>(.*?)</page>", bbox_html, re.S)

    m1 = extract_polys_by_color(m1_svg, {TERR_COLORS[t] for t in range(1, 22)})
    m2 = extract_polys_by_color(m2_svg, {TERR_COLORS[22]})

    # Paso 1: Extraer bloques y dividir polígonos compuestos en espacio SVG del plano general
    terr_svg = {}
    labeled_block = {}
    for t in range(1, 23):
        col = TERR_COLORS[t]
        mp = m2[col] if t == 22 else m1[col]
        cp = extract_polys_by_color(cards_svg / f"p{t+1:02d}.svg", {col})[col]
        tf, sim_err, perm = match_card_to_mapa(cp, mp)

        words = re.findall(r'<word xMin="([^"]+)" yMin="([^"]+)" xMax="([^"]+)" yMax="([^"]+)">([^<]*)</word>', pages[t])
        by_mp = {i: [] for i in range(len(mp))}
        for x0, y0, x1, y1, w in words:
            x0, y0, x1, y1 = float(x0), float(y0), float(x1), float(y1)
            bw, bh = x1 - x0, y1 - y0
            if re.fullmatch(r"[A-Z]", w) and 52 <= y0 <= 200 and bh >= 9.7 and (bh >= 10.5 or bw >= 5.5):
                cx, cy = (x0 + x1) / 2, (y0 + y1) / 2
                _, ci = min((dist_pt_poly(cx, cy, p["outer"]), i) for i, p in enumerate(cp))
                mx, my = apply_sim(tf, (cx, cy))
                by_mp[perm[ci]].append((w, mx, my))

        # Identificar polígonos sin letra propia (sub-bloques auxiliares como T09 C-izq, T12 B-sur, T18 A-oeste)
        orphan_polys = [mp[i]["outer"] for i, ls in by_mp.items() if not ls]

        manzanas_svg = []
        for mi, lpts in by_mp.items():
            if not lpts:
                continue
            if len(lpts) == 1:
                lbl, lx, ly = lpts[0]
                poly = simplify_ring(mp[mi]["outer"], 0.45)
                manzanas_svg.append((lbl, poly, lx, ly))
            else:
                split_res = recursive_neck_split(mp[mi]["outer"], lpts)
                for lbl, spoly, lx, ly in split_res:
                    manzanas_svg.append((lbl, simplify_ring(spoly, 0.45), lx, ly))

        # Caso especial T09 C: unir los dos rectángulos tocándose de la manzana C en uno solo
        if t == 9 and orphan_polys:
            for idx_m, (lbl, poly, lx, ly) in enumerate(manzanas_svg):
                if lbl == "C":
                    merged = merge_two_touching_polys(poly, orphan_polys[0])
                    manzanas_svg[idx_m] = (lbl, simplify_ring(merged, 0.55), lx, ly)
                    break

        manzanas_svg.sort(key=lambda x: x[0])
        for lbl, poly, lx, ly in manzanas_svg:
            labeled_block[(t, lbl)] = poly

        # Polígono exterior del territorio envolviendo TODOS sus bloques (incluidos sub-bloques auxiliares)
        all_blocks = [p["outer"] for p in mp]
        pad = 22.0 if t == 22 else 11.5
        outer_svg = build_territory_outer_ring(all_blocks, pad_svg=pad, shrink_ratio=0.60)
        terr_svg[t] = {
            "outer": outer_svg,
            "manzanas": manzanas_svg,
            "raw_blocks": all_blocks,
            "sim_err": sim_err,
        }

    # Paso 2: Calibración afín precisa con intersecciones reales de OpenStreetMap
    def em(*keys):
        return edge_inter_mid(*[labeled_block[k] for k in keys])

    rn_pairs = [
        ("Baquedano x Mac-Iver (T09)",             em((9, "D"), (9, "E"), (9, "H"), (9, "I")), (-40.7938953, -73.2152888)),
        ("Pedro Montt x Mac-Iver (T09)",           em((9, "E"), (9, "F"), (9, "I"), (9, "J")), (-40.7951054, -73.214417)),
        ("Bilbao x Pedro Montt (T11)",             em((11, "D"), (11, "H"), (11, "I")),        (-40.7975161, -73.2167186)),
        ("Bilbao x Eleuterio Ramirez (T11)",       em((11, "H"), (11, "I"), (11, "J")),        (-40.7976621, -73.2156972)),
        ("O'Higgins x Pedro Montt (T11/T14)",      em((11, "D"), (11, "I"), (14, "B"), (14, "C")), (-40.7984826, -73.2169157)),
        ("Ignacio Serrano x Pedro Montt (T14)",    em((14, "B"), (14, "D"), (14, "C"), (14, "E")), (-40.7995482, -73.2166643)),
        ("Sargento Aldea x Pedro Montt (T14)",     em((14, "D"), (14, "G"), (14, "E"), (14, "H")), (-40.800736, -73.216089)),
        ("Arturo Prat x Sargento Aldea (T14)",     em((14, "E"), (14, "F"), (14, "H"), (14, "I")), (-40.801060, -73.217472)),
        ("Isabel Larranaga x Pedro Montt (T14)",   em((14, "G"), (14, "H"), (14, "J")),        (-40.8020158, -73.2152661)),
        ("Lago Calafquen x Villarrica (T16)",      em((16, "I"), (16, "J"), (16, "K")),        (-40.8061168, -73.2209474)),
        ("Almirante Latorre x Esmeralda (T17)",    em((17, "C"), (17, "D"), (17, "E"), (17, "F")), (-40.807060, -73.219954)),
        ("Covadonga x Las Ilusiones (T18)",        em((18, "A"), (18, "B")),                   (-40.8079265, -73.2199221)),
        ("Los Notros x Pedro Montt (T20)",         em((20, "B"), (20, "C"), (20, "E")),        (-40.8074445, -73.2118833)),
    ]
    rn_lat, rn_lng, rn_rms, rn_max = fit_affine(rn_pairs)
    print(f"[geo] Río Negro (T1-T21): {len(rn_pairs)} puntos OSM -> RMS={rn_rms:.1f} m, MAX={rn_max:.1f} m")

    ria_pairs = [
        ("Arturo Prat x Pedro de Valdivia", em((22, "M"), (22, "A"), (22, "L"), (22, "B")), (-40.819610, -73.338577)),
        ("Barros Arana x Pedro de Valdivia", em((22, "B"), (22, "C"), (22, "L")),            (-40.820414, -73.339201)),
        ("Barros Arana x Pedro Montt",       em((22, "B"), (22, "C"), (22, "F")),            (-40.820855, -73.337521)),
        ("Barros Arana x Balmaceda",         em((22, "E"), (22, "F"), (22, "I"), (22, "J")), (-40.821436, -73.335884)),
        ("Manuel Rodriguez x P. Valdivia",   em((22, "C"), (22, "D"), (22, "L")),            (-40.821586, -73.340080)),
        ("Manuel Rodriguez x Pedro Montt",   em((22, "C"), (22, "D"), (22, "F"), (22, "G")), (-40.822039, -73.338327)),
        ("Manuel Rodriguez x Balmaceda",     em((22, "F"), (22, "G"), (22, "J"), (22, "K")), (-40.822624, -73.336738)),
    ]
    ria_lat, ria_lng, ria_rms, ria_max = fit_affine(ria_pairs)
    print(f"[geo] Riachuelo (T22):    {len(ria_pairs)} puntos OSM -> RMS={ria_rms:.1f} m, MAX={ria_max:.1f} m")

    # Paso 3: Construir estructura final de congregación compatible 100% con Señas Osorno (dataStore.js / D1)
    now_iso = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.000Z")
    territorios = []
    total_mz = 0

    for t in range(1, 23):
        c_lat, c_lng = (ria_lat, ria_lng) if t == 22 else (rn_lat, rn_lng)
        sector, calles = TERR_META[t]
        data = terr_svg[t]

        outer_ll = [apply_affine_pt(c_lat, c_lng, pt) for pt in data["outer"]]
        _, tcx, tcy = poly_area_centroid(data["outer"])
        # Si el centroide cae fuera del polígono cóncavo, usar promedio de manzanas
        if not point_in_poly(tcx, tcy, data["outer"]):
            tcx = sum(m[2] for m in data["manzanas"]) / len(data["manzanas"])
            tcy = sum(m[3] for m in data["manzanas"]) / len(data["manzanas"])
        terr_centro = apply_affine_pt(c_lat, c_lng, (tcx, tcy))

        manzanas_out = []
        for lbl, poly, lx, ly in data["manzanas"]:
            m_ll = [apply_affine_pt(c_lat, c_lng, pt) for pt in poly]
            # Usar la posición exacta de la letra oficial (si está dentro del polígono; si no, su centroide)
            if point_in_poly(lx, ly, poly):
                mc_svg = (lx, ly)
            else:
                _, mx, my = poly_area_centroid(poly)
                mc_svg = (mx, my)
            manzanas_out.append({
                "numero": lbl,
                "nombre": f"Manzana {lbl}",
                "completada": False,
                "fecha": "",
                "notas": "",
                "centro": apply_affine_pt(c_lat, c_lng, mc_svg),
                "coordenadas": m_ll,
            })
        total_mz += len(manzanas_out)

        territorios.append({
            "id": f"rio-negro-t{t:03d}",
            "numero": t,
            "etiqueta": str(t),
            "nombre": f"Territorio N° {t}",
            "sector": sector,
            "color": rgb_pct_to_hex(TERR_COLORS[t]),
            "imagen_local": f"./assets/tarjetas/rio-negro/t{t:03d}.png",
            "imagen_url": "",
            "centro": terr_centro,
            "coordenadas": outer_ll,
            "manzanas": manzanas_out,
            "estado": "pendiente",
            "encargado": "",
            "encargado_usuario_id": None,
            "fecha_ultimo_trabajo": "",
            "notas": f"Calles: {calles}.",
        })

    cong = {
        "id": "rio-negro",
        "nombre": "Congregación Río Negro",
        "localidad": "Río Negro",
        "fuente_url": "",
        "mymaps_mid": "",
        "color": "#2f6f9f",
        "notas": "22 territorios oficiales (T1–T21 Río Negro urbano, T22 Riachuelo) con 186 manzanas delimitadas por letras (A–O) y tarjetas cartográficas S-12-S.",
        "mapas_referencia": [
            {
                "id": "rio-negro-general",
                "titulo": "Mapa general Río Negro (Territorios 1–21)",
                "imagen_local": "./assets/tarjetas/rio-negro/mapa_general_rio_negro.png",
                "descripcion": "Plano oficial completo de los 21 territorios urbanos de Río Negro con calles, Hospital y Salón del Reino.",
            },
            {
                "id": "rio-negro-riachuelo",
                "titulo": "Mapa general Riachuelo (Territorio 22)",
                "imagen_local": "./assets/tarjetas/rio-negro/mapa_general_riachuelo.png",
                "descripcion": "Plano oficial completo de Riachuelo (Territorio N° 22, manzanas A–O).",
            },
        ],
        "territorios": territorios,
        "fecha_creacion": now_iso,
        "fecha_actualizacion": now_iso,
    }
    print(f"[ok] Congregación Río Negro generada: {len(territorios)} territorios, {total_mz} manzanas")

    if verify_dir:
        verify_dir.mkdir(parents=True, exist_ok=True)
        render_verification_images(terr_svg, verify_dir)

    return cong


def render_verification_images(terr_svg: dict, verify_dir: pathlib.Path) -> None:
    palette = [
        (230, 120, 120), (120, 190, 120), (120, 150, 230), (235, 190, 90),
        (190, 130, 220), (100, 200, 200), (235, 145, 95), (170, 210, 100),
        (230, 130, 180), (140, 180, 235),
    ]
    # 1. Contact sheet of the 6 compound territories (T03, T06, T11, T16, T18, T19)
    W, H = 480, 480
    sheet = Image.new("RGB", (W * 3, H * 2), (255, 255, 255))
    draw = ImageDraw.Draw(sheet)
    for idx, t in enumerate([3, 6, 11, 16, 18, 19]):
        data = terr_svg[t]
        ox = (idx % 3) * W
        oy = (idx // 3) * H
        all_pts = list(data["outer"]) + [pt for _, p, _, _ in data["manzanas"] for pt in p]
        minx, maxx = min(p[0] for p in all_pts), max(p[0] for p in all_pts)
        miny, maxy = min(p[1] for p in all_pts), max(p[1] for p in all_pts)
        sc = min((W - 60) / (maxx - minx + 1e-6), (H - 70) / (maxy - miny + 1e-6))

        def to_px(pt):
            return (ox + 30 + (pt[0] - minx) * sc, oy + 45 + (pt[1] - miny) * sc)

        draw.rectangle([ox + 2, oy + 2, ox + W - 3, oy + H - 3], outline=(210, 210, 210), width=1)
        draw.text((ox + 14, oy + 10), f"Territorio {t} ({len(data['manzanas'])} manzanas)", fill=(18, 58, 105))
        # Outer boundary in dashed-like navy outline
        draw.polygon([to_px(p) for p in data["outer"]], outline=(18, 58, 105), width=2)
        for k, (lbl, poly, lx, ly) in enumerate(data["manzanas"]):
            draw.polygon([to_px(p) for p in poly], fill=palette[k % len(palette)], outline=(30, 30, 30))
            p_lbl = to_px((lx, ly))
            draw.ellipse([p_lbl[0] - 9, p_lbl[1] - 9, p_lbl[0] + 9, p_lbl[1] + 9], fill=(255, 255, 255), outline=(0, 0, 0))
            draw.text((p_lbl[0] - 3, p_lbl[1] - 5), lbl, fill=(0, 0, 0))
    sheet.save(verify_dir / "verify_splits_v2.png")

    # 2. Full overview of all 21 Río Negro territory contours + 171 manzanas
    im_all = Image.new("RGB", (1400, 1980), (252, 253, 255))
    dr = ImageDraw.Draw(im_all)
    sx, sy = 1400 / 1683.84, 1980 / 2384.16
    for t in range(1, 22):
        hex_c = rgb_pct_to_hex(TERR_COLORS[t])
        rgb = (int(hex_c[1:3], 16), int(hex_c[3:5], 16), int(hex_c[5:7], 16))
        soft = tuple(min(255, int(c * 0.45 + 255 * 0.55)) for c in rgb)
        data = terr_svg[t]
        dr.polygon([(p[0] * sx, p[1] * sy) for p in data["outer"]], fill=soft, outline=rgb, width=2)
        for lbl, poly, lx, ly in data["manzanas"]:
            dr.polygon([(p[0] * sx, p[1] * sy) for p in poly], fill=rgb, outline=(35, 35, 35))
        _, cx, cy = poly_area_centroid(data["outer"])
        dr.ellipse([cx * sx - 12, cy * sy - 12, cx * sx + 12, cy * sy + 12], fill=(255, 255, 255), outline=(18, 58, 105), width=2)
        dr.text((cx * sx - (6 if t >= 10 else 3), cy * sy - 6), str(t), fill=(18, 58, 105))
    im_all.save(verify_dir / "verify_all_territories_rn.png")
    print(f"[verify] Imágenes guardadas en {verify_dir}")


def main() -> int:
    ap = argparse.ArgumentParser(description="Importador vectorial de Congregación Río Negro (PDF -> JSON)")
    ap.add_argument("--tarjetas", required=True, type=pathlib.Path)
    ap.add_argument("--mapa", required=True, type=pathlib.Path)
    ap.add_argument("--out", required=True, type=pathlib.Path)
    ap.add_argument("--work-dir", type=pathlib.Path, default=None)
    ap.add_argument("--verify-dir", type=pathlib.Path, default=None)
    args = ap.parse_args()

    if args.work_dir:
        cong = extract_congregacion(args.tarjetas, args.mapa, args.work_dir, args.verify_dir)
    else:
        with tempfile.TemporaryDirectory() as tmp:
            cong = extract_congregacion(args.tarjetas, args.mapa, pathlib.Path(tmp), args.verify_dir)

    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(cong, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    sz_kb = args.out.stat().st_size / 1024
    print(f"[out] Guardado {args.out} ({sz_kb:.1f} KB)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
