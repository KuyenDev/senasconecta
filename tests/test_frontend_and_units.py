"""Pruebas unitarias estáticas, integridad de JSON publicados e higiene de seguridad."""

import json
import pathlib
import re
import shutil
import struct
import subprocess
import unittest

ROOT_DIR = pathlib.Path(__file__).resolve().parents[1]
FRONTEND_DIR = ROOT_DIR / 'frontend'
DATA_DIR = FRONTEND_DIR / 'data'


class FrontendUnitsAndSecurityTests(unittest.TestCase):
    def test_all_frontend_modules_parse_cleanly(self):
        import tempfile

        gjs_bin = shutil.which('gjs')
        node_bin = shutil.which('node')
        if not gjs_bin and not node_bin:
            self.skipTest('No hay runtime JS local (gjs/node) instalado para chequeo CLI de módulos')

        js_files = sorted(FRONTEND_DIR.rglob('*.js')) + sorted(FRONTEND_DIR.rglob('*.mjs'))
        self.assertGreaterEqual(len(js_files), 14)
        with tempfile.TemporaryDirectory() as tmp:
            for idx, js_file in enumerate(js_files):
                with self.subTest(file=js_file.name):
                    if gjs_bin:
                        probe = pathlib.Path(tmp) / f'check_{idx}.mjs'
                        probe.write_text(
                            f"import {json.dumps(js_file.as_uri())};\n",
                            encoding='utf-8',
                        )
                        proc = subprocess.run([gjs_bin, '-m', str(probe)], capture_output=True, text=True, check=False)
                        self.assertNotIn('SyntaxError', proc.stderr, proc.stderr)
                        self.assertNotIn('Unable to load file', proc.stderr, proc.stderr)
                        self.assertNotIn('ImportError', proc.stderr, proc.stderr)
                    else:
                        proc = subprocess.run([node_bin, '--check', str(js_file)], capture_output=True, text=True, check=False)
                        self.assertEqual(proc.returncode, 0, proc.stderr)

    def test_published_json_database_files_valid(self):
        required = [
            'categorias.json',
            'localidades.json',
            'personas.json',
            'territorios.json',
            'congregaciones_territorios.json',
            'meta.json',
        ]
        for name in required:
            path = DATA_DIR / name
            self.assertTrue(path.exists(), f'Falta archivo de datos publicado: {path}')
        self.assertFalse((DATA_DIR / 'seguimientos.json').exists())

        categorias = json.loads((DATA_DIR / 'categorias.json').read_text(encoding='utf-8'))
        localidades = json.loads((DATA_DIR / 'localidades.json').read_text(encoding='utf-8'))
        personas = json.loads((DATA_DIR / 'personas.json').read_text(encoding='utf-8'))
        territorios = json.loads((DATA_DIR / 'territorios.json').read_text(encoding='utf-8'))
        congregaciones = json.loads((DATA_DIR / 'congregaciones_territorios.json').read_text(encoding='utf-8'))
        meta = json.loads((DATA_DIR / 'meta.json').read_text(encoding='utf-8'))

        for group in ('estado_registro', 'medio_comunicacion', 'nivel_lsch'):
            self.assertIn(group, categorias)
            self.assertGreater(len(categorias[group]), 0)

        loc_names = {l['nombre'] for l in localidades}
        for base_loc in ('Osorno', 'Río Negro', 'San Pablo'):
            self.assertIn(base_loc, loc_names)
        self.assertIsInstance(personas, list)
        self.assertIsInstance(territorios, list)
        self.assertIsInstance(congregaciones, list)
        mirasur = next((c for c in congregaciones if c.get('id') == 'mirasur'), None)
        self.assertIsNotNone(mirasur, 'Falta Congregación Mirasur en congregaciones_territorios.json')
        self.assertEqual(len(mirasur.get('territorios', [])), 86)
        for terr in mirasur['territorios']:
            local_img = str(terr.get('imagen_local') or '')
            self.assertTrue(local_img.startswith('./assets/tarjetas/mirasur/'))
            self.assertTrue((FRONTEND_DIR / local_img.removeprefix('./')).exists(), f'Falta tarjeta {local_img}')

        los_notros = next((c for c in congregaciones if c.get('id') == 'los-notros'), None)
        self.assertIsNotNone(los_notros, 'Falta Congregación Los Notros en congregaciones_territorios.json')
        self.assertEqual(len(los_notros.get('territorios', [])), 33)
        total_mz_ln = sum(len(t.get('manzanas', [])) for t in los_notros['territorios'])
        self.assertEqual(total_mz_ln, 214)
        for terr in los_notros['territorios']:
            for mz in terr.get('manzanas', []):
                self.assertGreaterEqual(len(mz.get('coordenadas', [])), 3)

        francke = next((c for c in congregaciones if c.get('id') == 'francke'), None)
        self.assertIsNotNone(francke, 'Falta Congregación Francke en congregaciones_territorios.json')
        self.assertEqual(len(francke.get('territorios', [])), 54)
        etiquetas_fr = {str(t.get('etiqueta', '')) for t in francke['territorios']}
        for lbl in ('1', '18', '50', 'A', 'B', 'C', 'D'):
            self.assertIn(lbl, etiquetas_fr)
        for terr in francke['territorios']:
            local_img = str(terr.get('imagen_local') or '')
            self.assertTrue(local_img.startswith('./assets/tarjetas/francke/'))
            self.assertTrue((FRONTEND_DIR / local_img.removeprefix('./')).exists(), f'Falta tarjeta {local_img}')
        for ref_map in francke.get('mapas_referencia', []):
            ref_img = str(ref_map.get('imagen_local') or '')
            self.assertTrue((FRONTEND_DIR / ref_img.removeprefix('./')).exists(), f'Falta mapa ref {ref_img}')

        ovejeria = next((c for c in congregaciones if c.get('id') == 'ovejeria'), None)
        self.assertIsNotNone(ovejeria, 'Falta Congregación Ovejería en congregaciones_territorios.json')
        self.assertEqual(len(ovejeria.get('territorios', [])), 45)
        total_mz_ov = sum(len(t.get('manzanas', [])) for t in ovejeria['territorios'])
        self.assertEqual(total_mz_ov, 332)
        for terr in ovejeria['territorios']:
            local_img = str(terr.get('imagen_local') or '')
            self.assertTrue(local_img.startswith('./assets/tarjetas/ovejeria/'))
            self.assertTrue((FRONTEND_DIR / local_img.removeprefix('./')).exists(), f'Falta tarjeta {local_img}')
            for mz in terr.get('manzanas', []):
                self.assertGreaterEqual(len(mz.get('coordenadas', [])), 3)
        for ref_map in ovejeria.get('mapas_referencia', []):
            ref_img = str(ref_map.get('imagen_local') or '')
            self.assertTrue((FRONTEND_DIR / ref_img.removeprefix('./')).exists(), f'Falta mapa ref {ref_img}')

        real_cong = next((c for c in congregaciones if c.get('id') == 'real'), None)
        self.assertIsNotNone(real_cong, 'Falta Congregación Real en congregaciones_territorios.json')
        self.assertEqual(len(real_cong.get('territorios', [])), 66)
        total_mz_real = sum(len(t.get('manzanas', [])) for t in real_cong['territorios'])
        self.assertEqual(total_mz_real, 444)
        for terr in real_cong['territorios']:
            local_img = str(terr.get('imagen_local') or '')
            if local_img:
                self.assertTrue(local_img.startswith('./assets/tarjetas/real/'))
                self.assertTrue((FRONTEND_DIR / local_img.removeprefix('./')).exists(), f'Falta tarjeta {local_img}')
            for mz in terr.get('manzanas', []):
                self.assertGreaterEqual(len(mz.get('coordenadas', [])), 3)

        rahue = next((c for c in congregaciones if c.get('id') == 'rahue'), None)
        self.assertIsNotNone(rahue, 'Falta Congregación Rahue en congregaciones_territorios.json')
        self.assertEqual(len(rahue.get('territorios', [])), 62)
        etiquetas_rh = {str(t.get('etiqueta', '')) for t in rahue['territorios']}
        for lbl in ('3', '12', '27', '39', '40', '60', 'C1', 'C2', 'C3', 'C4'):
            self.assertIn(lbl, etiquetas_rh)
        total_mz_rh = sum(len(t.get('manzanas', [])) for t in rahue['territorios'])
        self.assertEqual(total_mz_rh, 412)
        for terr in rahue['territorios']:
            mz_nums = [str(m.get('numero', '')) for m in terr.get('manzanas', [])]
            self.assertEqual(len(mz_nums), len(set(mz_nums)), f'Manzanas duplicadas en {terr.get("id")}')
            for mz in terr.get('manzanas', []):
                self.assertGreaterEqual(len(mz.get('coordenadas', [])), 3)

        las_quemas = next((c for c in congregaciones if c.get('id') == 'las-quemas'), None)
        self.assertIsNotNone(las_quemas, 'Falta Congregación Las Quemas en congregaciones_territorios.json')
        self.assertEqual(len(las_quemas.get('territorios', [])), 34)
        total_mz_lq = sum(len(t.get('manzanas', [])) for t in las_quemas['territorios'])
        self.assertEqual(total_mz_lq, 214)
        for terr in las_quemas['territorios']:
            local_img = str(terr.get('imagen_local') or '')
            self.assertTrue(local_img.startswith('./assets/tarjetas/las-quemas/'))
            self.assertTrue((FRONTEND_DIR / local_img.removeprefix('./')).exists(), f'Falta tarjeta {local_img}')
            for mz in terr.get('manzanas', []):
                self.assertGreaterEqual(len(mz.get('coordenadas', [])), 3)
        for ref_map in las_quemas.get('mapas_referencia', []):
            ref_img = str(ref_map.get('imagen_local') or '')
            self.assertTrue((FRONTEND_DIR / ref_img.removeprefix('./')).exists(), f'Falta mapa ref {ref_img}')
        self.assertEqual(meta['app'], 'senasconecta')
        self.assertEqual(meta['grupo'], 'Grupo Señas Osorno')
        self.assertNotIn('seguimientos', meta.get('totales', {}))
        self.assertNotIn('data-route="seguimientos"', (FRONTEND_DIR / 'index.html').read_text(encoding='utf-8'))

    def test_security_and_static_hygiene_invariants(self):
        forbidden_tokens = [
            'innerHTML',
            'outerHTML',
            'insertAdjacentHTML',
            'document.write',
            'eval(',
            'jw.org',
            'workers.dev',
            '/auth/login',
            'config.js',
        ]
        files_to_scan = (
            list(FRONTEND_DIR.glob('*.html'))
            + [FRONTEND_DIR / 'sw.js', FRONTEND_DIR / 'manifest.webmanifest']
            + list((FRONTEND_DIR / 'js').rglob('*.js'))
            + list((FRONTEND_DIR / 'css').rglob('*.css'))
        )
        for path in files_to_scan:
            text = path.read_text(encoding='utf-8')
            for token in forbidden_tokens:
                self.assertNotIn(token, text, f'Prohibited token "{token}" found in {path}')
            # Verificar que no haya tokens reales hardcodeados
            self.assertIsNone(
                re.search(r'\b(?:ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b', text),
                f'Hardcoded GitHub token detected in {path}',
            )

        gh_sync_text = (FRONTEND_DIR / 'js' / 'githubSync.js').read_text(encoding='utf-8')
        self.assertIn("allowedLogin: 'kuyendev'", gh_sync_text)
        self.assertIn("owner: 'KuyenDev'", gh_sync_text)
        self.assertIn("repo: 'senasconecta'", gh_sync_text)

        html_text = (FRONTEND_DIR / 'index.html').read_text(encoding='utf-8')
        self.assertIsNone(re.search(r'\son[a-z]+\s*=', html_text, re.IGNORECASE), 'Inline HTML event handlers forbidden')
        self.assertIn('href="./manifest.webmanifest"', html_text)
        self.assertIn('href="./assets/apple-touch-icon.png"', html_text)
        self.assertIn('href="./assets/favicon.svg"', html_text)
        self.assertIn('href="./css/styles.css"', html_text)
        self.assertIn('src="./js/app.js"', html_text)
        self.assertIn('draggable="false"', html_text)
        self.assertNotIn('href="/', html_text)
        self.assertNotIn('src="/', html_text)

        css_text = (FRONTEND_DIR / 'css' / 'styles.css').read_text(encoding='utf-8')
        self.assertIn('user-select: none;', css_text)
        self.assertIn('-webkit-user-drag: none;', css_text)

        self.assertTrue((FRONTEND_DIR / '.nojekyll').exists())
        wf_text = (ROOT_DIR / '.github' / 'workflows' / 'deploy-pages.yml').read_text(encoding='utf-8')
        self.assertIn('path: "frontend"', wf_text)
        self.assertNotIn('SENASCONECTA_API_URL', wf_text)

    def test_pwa_manifest_service_worker_and_icons(self):
        manifest_path = FRONTEND_DIR / 'manifest.webmanifest'
        self.assertTrue(manifest_path.exists())
        manifest = json.loads(manifest_path.read_text(encoding='utf-8'))

        self.assertEqual(manifest.get('display'), 'standalone')
        self.assertEqual(manifest.get('scope'), './')
        self.assertTrue(str(manifest.get('start_url', '')).startswith('./'))
        self.assertEqual(manifest.get('theme_color'), '#123A69')

        expected_png_dims = {
            './assets/icon-192.png': (192, 192),
            './assets/icon-512.png': (512, 512),
            './assets/icon-maskable-512.png': (512, 512),
        }
        seen_purposes = set()
        for icon in manifest.get('icons', []):
            src = icon.get('src', '')
            self.assertTrue(src.startswith('./'), f'Icon src must be relative: {src}')
            seen_purposes.add(icon.get('purpose', 'any'))
            icon_file = FRONTEND_DIR / src.removeprefix('./')
            self.assertTrue(icon_file.exists(), f'Missing icon referenced in manifest: {icon_file}')
            if src in expected_png_dims:
                raw = icon_file.read_bytes()
                self.assertTrue(raw.startswith(b'\x89PNG\r\n\x1a\n'))
                w, h = struct.unpack('>II', raw[16:24])
                self.assertEqual((w, h), expected_png_dims[src])

        self.assertIn('any', seen_purposes)
        self.assertIn('maskable', seen_purposes)

        apple_icon = FRONTEND_DIR / 'assets' / 'apple-touch-icon.png'
        self.assertTrue(apple_icon.exists())
        aw, ah = struct.unpack('>II', apple_icon.read_bytes()[16:24])
        self.assertEqual((aw, ah), (180, 180))

        sw_path = FRONTEND_DIR / 'sw.js'
        self.assertTrue(sw_path.exists())
        sw_text = sw_path.read_text(encoding='utf-8')
        for block_name in ('PRECACHE_SHELL_URLS', 'PRECACHE_DATA_URLS'):
            match = re.search(rf'const {block_name}\s*=\s*\[(.*?)\];', sw_text, re.DOTALL)
            self.assertIsNotNone(match, f'Missing {block_name} in sw.js')
            urls = re.findall(r"'(./[^']*)'", match.group(1))
            self.assertGreater(len(urls), 0)
            for rel in urls:
                if rel == './':
                    target = FRONTEND_DIR / 'index.html'
                else:
                    target = FRONTEND_DIR / rel.removeprefix('./')
                self.assertTrue(target.exists(), f'SW precache target missing: {rel}')

    def test_module_imports_exports_and_dom_ids_consistent(self):
        js_files = sorted((FRONTEND_DIR / 'js').rglob('*.js')) + [FRONTEND_DIR / 'sw.js']
        html_text = (FRONTEND_DIR / 'index.html').read_text(encoding='utf-8')
        html_ids = set(re.findall(r'id="([^"]+)"', html_text))

        exports_by_file = {}
        for js_file in js_files:
            text = js_file.read_text(encoding='utf-8')
            names = set(re.findall(r'export\s+(?:async\s+)?function\s+([A-Za-z_$][\w$]*)', text))
            names.update(re.findall(r'export\s+(?:const|let|var|class)\s+([A-Za-z_$][\w$]*)', text))
            exports_by_file[js_file.resolve()] = names

        for js_file in js_files:
            text = js_file.read_text(encoding='utf-8')
            for m in re.finditer(r"import\s*\{([^}]+)\}\s*from\s*['\"]([^'\"]+)['\"]", text, re.DOTALL):
                block, rel = m.group(1), m.group(2)
                target = (js_file.parent / rel).resolve()
                self.assertTrue(target.exists(), f'{js_file.name} imports missing module {rel}')
                avail = exports_by_file.get(target, set())
                for raw_item in block.split(','):
                    item = raw_item.strip()
                    if not item:
                        continue
                    orig = item.split(' as ')[0].strip()
                    self.assertIn(orig, avail, f'{js_file.name} imports missing symbol "{orig}" from {rel}')

        app_text = (FRONTEND_DIR / 'js' / 'app.js').read_text(encoding='utf-8')
        for dom_id in re.findall(r"getElementById\(['\"]([^'\"]+)['\"]\)", app_text):
            self.assertIn(dom_id, html_ids, f'app.js references missing HTML id "{dom_id}"')


if __name__ == '__main__':
    unittest.main(verbosity=2)
