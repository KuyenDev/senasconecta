#!/usr/bin/env python3
"""Importa los territorios y tarjetas de manzanas de una congregación de español
desde un enlace de Google My Maps / Google Maps o un archivo .kml/.kmz local hacia
frontend/data/congregaciones_territorios.json (y guarda las tarjetas localmente para uso offline).

Uso:
    python3 scripts/importar_congregacion_kml.py \
        --url "https://maps.app.goo.gl/6KH8qujm1EM5caqQ6?g_st=iw" \
        --nombre "Congregación Mirasur" \
        --localidad "Osorno"

Sin dependencias externas: solo biblioteca estándar de Python 3.
"""

from __future__ import annotations

import argparse
import concurrent.futures
import datetime as dt
import html
import json
import pathlib
import re
import unicodedata
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
import zipfile

ROOT_DIR = pathlib.Path(__file__).resolve().parents[1]
DATA_DIR = ROOT_DIR / 'frontend' / 'data'
CARDS_ROOT = ROOT_DIR / 'frontend' / 'assets' / 'tarjetas'
CONG_KML_DIR = ROOT_DIR / 'datos' / 'congregaciones'
OUT_JSON = DATA_DIR / 'congregaciones_territorios.json'

DEFAULT_PALETTE = [
    '#2b5742',
    '#b98e3d',
    '#3a6b7c',
    '#7a4d6b',
    '#5c7855',
    '#9a5233',
    '#2f5d50',
    '#b84a39',
]


def utc_now_iso() -> str:
    return dt.datetime.now(dt.timezone.utc).replace(microsecond=0).isoformat().replace('+00:00', '.000Z')


def slugify(text: str) -> str:
    norm = ''.join(c for c in unicodedata.normalize('NFD', str(text or '')) if unicodedata.category(c) != 'Mn')
    slug = re.sub(r'[^a-z0-9]+', '-', norm.lower()).strip('-')
    return slug or 'congregacion'


def _tag(elem: ET.Element) -> str:
    return elem.tag.split('}')[-1]


def _child_text(parent: ET.Element, tag_name: str) -> str:
    for c in parent:
        if _tag(c) == tag_name:
            return ''.join(c.itertext()).strip()
    return ''


def kml_color_to_hex(raw_kml_color: str, fallback: str = '#2b5742') -> str:
    """Convierte color KML (aabbggrr) a hex web (#rrggbb)."""
    s = re.sub(r'[^0-9a-fA-F]', '', str(raw_kml_color or ''))
    if len(s) == 8:
        bb, gg, rr = s[2:4], s[4:6], s[6:8]
        return f'#{rr}{gg}{bb}'.lower()
    if len(s) == 6:
        return f'#{s}'.lower()
    return fallback


def resolve_mymaps_mid(url: str) -> tuple[str | None, str]:
    """Resuelve redirecciones (ej. maps.app.goo.gl) y extrae el parámetro mid de Google My Maps."""
    req = urllib.request.Request(url, headers={'User-Agent': 'Mozilla/5.0 (SeñasConecta)'})
    with urllib.request.urlopen(req, timeout=20) as resp:
        final_url = resp.geturl()
    parsed = urllib.parse.urlparse(final_url)
    qs = urllib.parse.parse_qs(parsed.query)
    mid = (qs.get('mid') or [None])[0]
    if not mid:
        m = re.search(r'[?&]mid=([A-Za-z0-9_-]+)', final_url)
        if m:
            mid = m.group(1)
    return mid, final_url


def fetch_kml_from_mymaps(mid: str) -> bytes:
    kml_url = f'https://www.google.com/maps/d/kml?mid={urllib.parse.quote(mid)}&forcekml=1'
    req = urllib.request.Request(kml_url, headers={'User-Agent': 'Mozilla/5.0 (SeñasConecta)'})
    with urllib.request.urlopen(req, timeout=25) as resp:
        return resp.read()


def read_local_kml(path: pathlib.Path) -> bytes:
    if path.suffix.lower() == '.kmz':
        with zipfile.ZipFile(path, 'r') as zf:
            names = [n for n in zf.namelist() if n.lower().endswith('.kml')]
            if not names:
                raise RuntimeError('El archivo KMZ no contiene ningún KML interno.')
            target = 'doc.kml' if 'doc.kml' in names else names[0]
            return zf.read(target)
    return path.read_bytes()


def normalize_territory_title(raw_name: str, fallback_num: int) -> tuple[int, str]:
    clean = re.sub(r'\s+', ' ', str(raw_name or '')).strip()
    # Corregir typos comunes como "Territorno N° 32"
    clean = re.sub(r'^territor[a-z]{1,4}\b', 'Territorio', clean, flags=re.IGNORECASE)
    m = re.search(r'(\d+)', clean)
    num = int(m.group(1)) if m else fallback_num
    if re.fullmatch(r'territorio\s*(?:n[°ºo.]*)?\s*\d+', clean, flags=re.IGNORECASE):
        return num, f'Territorio N° {num}'
    return num, clean or f'Territorio N° {num}'


def _point_in_polygon(lat: float, lng: float, ring: list[list[float]]) -> bool:
    inside = False
    n = len(ring)
    j = n - 1
    for i in range(n):
        yi, xi = ring[i][0], ring[i][1]
        yj, xj = ring[j][0], ring[j][1]
        if ((yi > lat) != (yj > lat)) and (lng < (xj - xi) * (lat - yi) / ((yj - yi) or 1e-12) + xi):
            inside = not inside
        j = i
    return inside


def _extract_polygon_ring(pm: ET.Element) -> list[list[float]]:
    poly = next((el for el in pm.iter() if _tag(el) == 'Polygon'), None)
    if poly is None:
        return []
    coord_el = next((el for el in poly.iter() if _tag(el) == 'coordinates'), None)
    if coord_el is None or not coord_el.text:
        return []
    ring: list[list[float]] = []
    for tok in coord_el.text.strip().split():
        parts = tok.split(',')
        if len(parts) >= 2:
            try:
                lat = round(float(parts[1]), 6)
                lng = round(float(parts[0]), 6)
            except ValueError:
                continue
            if -90 <= lat <= 90 and -180 <= lng <= 180 and not (lat == 0 and lng == 0):
                ring.append([lat, lng])
    return ring if len(ring) >= 3 else []


def _ring_center(ring: list[list[float]]) -> list[float]:
    pts = ring[:-1] if len(ring) > 3 and ring[0] == ring[-1] else ring
    return [
        round(sum(p[0] for p in pts) / len(pts), 6),
        round(sum(p[1] for p in pts) / len(pts), 6),
    ]


def _manzana_sort_key(mz: dict) -> tuple[int, str]:
    raw = str(mz.get('numero', ''))
    m = re.match(r'^(\d+)(.*)$', raw)
    return (int(m.group(1)), m.group(2).lower()) if m else (999999, raw.lower())


def parse_congregation_kml(raw_bytes: bytes, cong_slug: str) -> tuple[str, list[dict]]:
    root = ET.fromstring(raw_bytes)
    doc = next((el for el in root.iter() if _tag(el) == 'Document'), root)
    doc_name = _child_text(doc, 'name')

    # Mapear estilos KML -> color hex
    style_colors: dict[str, str] = {}
    for s in doc:
        if _tag(s) == 'Style':
            sid = s.attrib.get('id', '')
            line_style = next((c for c in s if _tag(c) == 'LineStyle'), None)
            poly_style = next((c for c in s if _tag(c) == 'PolyStyle'), None)
            raw_col = ''
            if line_style is not None:
                raw_col = _child_text(line_style, 'color')
            if not raw_col and poly_style is not None:
                raw_col = _child_text(poly_style, 'color')
            if sid and raw_col:
                style_colors[f'#{sid}'] = kml_color_to_hex(raw_col)

    stylemap_colors: dict[str, str] = {}
    for sm in doc:
        if _tag(sm) == 'StyleMap':
            smid = sm.attrib.get('id', '')
            for pair in sm:
                if _tag(pair) == 'Pair' and _child_text(pair, 'key') == 'normal':
                    ref = _child_text(pair, 'styleUrl')
                    if ref in style_colors:
                        stylemap_colors[f'#{smid}'] = style_colors[ref]

    folders = [c for c in doc if _tag(c) == 'Folder']
    territory_pms: list[ET.Element] = []
    manzana_pms: list[ET.Element] = []

    if folders:
        has_named_terr_folder = any('territorio' in slugify(_child_text(f, 'name')) and 'rural' not in slugify(_child_text(f, 'name')) and 'limite' not in slugify(_child_text(f, 'name')) for f in folders)
        for f in folders:
            fn_slug = slugify(_child_text(f, 'name'))
            if any(skip in fn_slug for skip in ('no-pasar', 'consideracion', 'rural', 'limite', 'encuesta')):
                continue
            pms = [p for p in f if _tag(p) == 'Placemark']
            if 'manzana' in fn_slug:
                manzana_pms.extend(pms)
            elif not has_named_terr_folder or 'territorio' in fn_slug or 'capa-sin-nombre' in fn_slug:
                territory_pms.extend(pms)
    else:
        territory_pms = [p for p in doc.iter() if _tag(p) == 'Placemark']

    territorios: list[dict] = []
    idx = 0
    for pm in territory_pms:
        ring = _extract_polygon_ring(pm)
        if not ring:
            continue

        idx += 1
        raw_name = _child_text(pm, 'name')
        num, display_name = normalize_territory_title(raw_name, idx)

        style_url = _child_text(pm, 'styleUrl')
        color = (
            stylemap_colors.get(style_url)
            or style_colors.get(style_url)
            or DEFAULT_PALETTE[(num - 1) % len(DEFAULT_PALETTE)]
        )

        # Extraer enlace de imagen de tarjeta (gx_media_links o <img src="..."> en description)
        img_url = ''
        for d in pm.iter():
            if _tag(d) == 'Data' and d.attrib.get('name') == 'gx_media_links':
                val = _child_text(d, 'value').strip()
                if val:
                    img_url = val.split()[0]
                    break

        raw_desc = _child_text(pm, 'description')
        if not img_url and raw_desc:
            m_img = re.search(r'<img[^>]+src=["\']([^"\']+)["\']', raw_desc, flags=re.IGNORECASE)
            if m_img:
                img_url = html.unescape(m_img.group(1)).strip()

        clean_notes = html.unescape(re.sub(r'<[^>]+>', ' ', raw_desc))
        clean_notes = re.sub(r'\s+', ' ', clean_notes).strip()

        territorios.append(
            {
                'id': f'{cong_slug}-t{num:03d}',
                'numero': num,
                'nombre': display_name,
                'sector': '',
                'color': color,
                'imagen_local': '',
                'imagen_url': img_url,
                'centro': _ring_center(ring),
                'coordenadas': ring,
                'manzanas': [],
                'estado': 'pendiente',
                'encargado': '',
                'fecha_ultimo_trabajo': '',
                'notas': clean_notes,
            }
        )

    # Asociar polígonos de manzanas (ej. "T2 M1") a su territorio padre
    terr_by_num = {t['numero']: t for t in territorios}
    for pm in manzana_pms:
        ring = _extract_polygon_ring(pm)
        if not ring:
            continue
        raw_mz_name = re.sub(r'\s+', ' ', _child_text(pm, 'name')).strip()
        center = _ring_center(ring)
        parent = None
        mz_num = ''

        m_tm = re.match(r'^T\s*(\d+)\s*[-_ ]?\s*M\s*([A-Za-z0-9]+)$', raw_mz_name, flags=re.IGNORECASE)
        if m_tm:
            parent = terr_by_num.get(int(m_tm.group(1)))
            mz_num = m_tm.group(2).upper()
        else:
            m_only_m = re.search(r'\bM(?:anzana)?\s*([A-Za-z0-9]+)\b', raw_mz_name, flags=re.IGNORECASE)
            mz_num = m_only_m.group(1).upper() if m_only_m else raw_mz_name

        if parent is None:
            for cand in territorios:
                if _point_in_polygon(center[0], center[1], cand['coordenadas']):
                    parent = cand
                    break

        if parent is not None:
            parent['manzanas'].append(
                {
                    'numero': mz_num or str(len(parent['manzanas']) + 1),
                    'nombre': raw_mz_name or f"T{parent['numero']} M{mz_num}",
                    'completada': False,
                    'fecha': '',
                    'notas': '',
                    'centro': center,
                    'coordenadas': ring,
                }
            )

    for t in territorios:
        if t['manzanas']:
            t['manzanas'].sort(key=_manzana_sort_key)

    territorios.sort(key=lambda t: (t['numero'], t['nombre']))
    # Asegurar IDs únicos si hubiera dos polígonos con el mismo número
    seen_ids: dict[str, int] = {}
    for t in territorios:
        base_id = t['id']
        seen_ids[base_id] = seen_ids.get(base_id, 0) + 1
        if seen_ids[base_id] > 1:
            t['id'] = f'{base_id}-{seen_ids[base_id]}'

    return doc_name, territorios


def download_card_images(cong_slug: str, territorios: list[dict], max_workers: int = 8) -> int:
    target_dir = CARDS_ROOT / cong_slug
    target_dir.mkdir(parents=True, exist_ok=True)

    def _download_one(terr: dict) -> bool:
        url = str(terr.get('imagen_url') or '').strip()
        if not url:
            return False
        req = urllib.request.Request(url, headers={'User-Agent': 'Mozilla/5.0 (SeñasConecta)'})
        try:
            with urllib.request.urlopen(req, timeout=20) as resp:
                data = resp.read()
                ctype = (resp.headers.get('Content-Type') or '').lower()
            ext = '.jpg' if 'jpeg' in ctype or 'jpg' in ctype else '.webp' if 'webp' in ctype else '.png'
            fname = f"t{terr['numero']:03d}{ext}"
            out_file = target_dir / fname
            out_file.write_bytes(data)
            terr['imagen_local'] = f'./assets/tarjetas/{cong_slug}/{fname}'
            return True
        except Exception:
            return False

    downloaded = 0
    with concurrent.futures.ThreadPoolExecutor(max_workers=max_workers) as pool:
        for ok in pool.map(_download_one, territorios):
            if ok:
                downloaded += 1
    return downloaded


def upsert_congregation(
    *,
    nombre: str,
    localidad: str,
    fuente_url: str,
    mymaps_mid: str,
    territorios: list[dict],
    cong_slug: str,
    color: str = '#2b5742',
) -> dict:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    existing_list: list[dict] = []
    if OUT_JSON.exists():
        try:
            loaded = json.loads(OUT_JSON.read_text(encoding='utf-8'))
            if isinstance(loaded, list):
                existing_list = loaded
        except Exception:
            existing_list = []

    now = utc_now_iso()
    existing_cong = next((c for c in existing_list if c.get('id') == cong_slug), None)

    if existing_cong:
        # Preservar progreso manual de manzanas, estado, encargado y notas por territorio
        prev_by_id = {t.get('id'): t for t in existing_cong.get('territorios', []) if isinstance(t, dict)}
        for t in territorios:
            prev = prev_by_id.get(t['id'])
            if prev:
                if prev.get('sector'):
                    t['sector'] = prev['sector']
                if prev.get('manzanas'):
                    t['manzanas'] = prev['manzanas']
                if prev.get('estado'):
                    t['estado'] = prev['estado']
                if prev.get('encargado'):
                    t['encargado'] = prev['encargado']
                if prev.get('fecha_ultimo_trabajo'):
                    t['fecha_ultimo_trabajo'] = prev['fecha_ultimo_trabajo']
                if prev.get('notas') and not t['notas']:
                    t['notas'] = prev['notas']
                if prev.get('imagen_local') and not t['imagen_local']:
                    t['imagen_local'] = prev['imagen_local']
        existing_cong.update(
            {
                'nombre': nombre,
                'localidad': localidad,
                'fuente_url': fuente_url or existing_cong.get('fuente_url', ''),
                'mymaps_mid': mymaps_mid or existing_cong.get('mymaps_mid', ''),
                'color': existing_cong.get('color') or color,
                'territorios': territorios,
                'fecha_actualizacion': now,
            }
        )
        result_cong = existing_cong
    else:
        total_mz = sum(len(t.get('manzanas', [])) for t in territorios)
        nota_base = (
            f'{len(territorios)} territorios y {total_mz} manzanas vectoriales importados.'
            if total_mz
            else f'{len(territorios)} territorios importados con polígonos y tarjetas de manzanas.'
        )
        result_cong = {
            'id': cong_slug,
            'nombre': nombre,
            'localidad': localidad,
            'fuente_url': fuente_url,
            'mymaps_mid': mymaps_mid,
            'color': color,
            'notas': nota_base,
            'territorios': territorios,
            'fecha_creacion': now,
            'fecha_actualizacion': now,
        }
        existing_list.append(result_cong)

    existing_list.sort(key=lambda c: str(c.get('nombre', '')).lower())
    OUT_JSON.write_text(json.dumps(existing_list, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    return result_cong


def main() -> int:
    parser = argparse.ArgumentParser(description='Importa territorios y manzanas de una congregación desde Google My Maps o KML.')
    parser.add_argument('--url', help='Enlace de Google Maps / My Maps (ej. https://maps.app.goo.gl/...)')
    parser.add_argument('--kml', type=pathlib.Path, help='Ruta a archivo .kml o .kmz local')
    parser.add_argument('--nombre', help='Nombre de la congregación (ej. "Congregación Mirasur")')
    parser.add_argument('--localidad', default='Osorno', help='Localidad principal (default: Osorno)')
    parser.add_argument('--slug', help='Identificador corto opcional (ej. mirasur)')
    parser.add_argument('--skip-images', action='store_true', help='No descargar imágenes localmente')
    args = parser.parse_args()

    if not args.url and not args.kml:
        parser.error('Debes indicar --url o --kml')

    mymaps_mid = ''
    fuente_url = args.url or ''
    if args.url:
        mid, final_url = resolve_mymaps_mid(args.url)
        if not mid:
            raise RuntimeError(f'No se encontró parámetro mid de Google My Maps en: {final_url}')
        mymaps_mid = mid
        raw_kml = fetch_kml_from_mymaps(mid)
    else:
        raw_kml = read_local_kml(args.kml)

    temp_doc_name, _ = parse_congregation_kml(raw_kml, 'tmp')
    raw_title = args.nombre or re.sub(r'^territorios\s+', '', temp_doc_name, flags=re.IGNORECASE).strip() or 'Congregación'
    cong_slug = slugify(args.slug or re.sub(r'^congregaci[oó]n\s+', '', raw_title, flags=re.IGNORECASE))

    # Guardar respaldo KML
    CONG_KML_DIR.mkdir(parents=True, exist_ok=True)
    (CONG_KML_DIR / f'{cong_slug}_territorios.kml').write_bytes(raw_kml)

    _, territorios = parse_congregation_kml(raw_kml, cong_slug)
    if not territorios:
        raise RuntimeError('No se encontraron polígonos de territorio en el KML.')

    downloaded = 0 if args.skip_images else download_card_images(cong_slug, territorios)
    total_manzanas = sum(len(t.get('manzanas', [])) for t in territorios)
    saved = upsert_congregation(
        nombre=raw_title,
        localidad=args.localidad,
        fuente_url=fuente_url,
        mymaps_mid=mymaps_mid,
        territorios=territorios,
        cong_slug=cong_slug,
        color='#b98e3d' if cong_slug != 'mirasur' else '#2b5742',
    )

    print(
        json.dumps(
            {
                'congregacion': saved['nombre'],
                'id': saved['id'],
                'localidad': saved['localidad'],
                'territorios_importados': len(territorios),
                'manzanas_vectoriales_importadas': total_manzanas,
                'tarjetas_descargadas_offline': downloaded,
                'json_generado': str(OUT_JSON.relative_to(ROOT_DIR)),
            },
            ensure_ascii=False,
            indent=2,
        )
    )
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
