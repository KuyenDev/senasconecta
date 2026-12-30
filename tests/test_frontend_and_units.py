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
        self.assertEqual(personas, [], 'Los datos personales no deben exponerse en el JSON público de GitHub Pages')
        self.assertEqual(territorios, [], 'Los territorios privados deben residir en Cloudflare D1')
        self.assertEqual(congregaciones, [], 'Los territorios de congregaciones deben residir en Cloudflare D1')
        salidas = json.loads((DATA_DIR / 'salidas.json').read_text(encoding='utf-8'))
        reuniones = json.loads((DATA_DIR / 'reuniones.json').read_text(encoding='utf-8'))
        eventos = json.loads((DATA_DIR / 'eventos.json').read_text(encoding='utf-8'))
        anuncios = json.loads((DATA_DIR / 'anuncios.json').read_text(encoding='utf-8'))
        self.assertEqual(salidas, [], 'Las salidas privadas deben residir en Cloudflare D1')
        self.assertEqual(reuniones, [], 'Las reuniones privadas deben residir en Cloudflare D1')
        self.assertEqual(eventos, [], 'Los eventos especiales privados deben residir en Cloudflare D1')
        self.assertEqual(anuncios, [], 'Los anuncios del mural deben residir en Cloudflare D1')

        # Verificar que las tarjetas cartográficas estáticas siguen presentes en assets/tarjetas/
        self.assertGreaterEqual(len(list((FRONTEND_DIR / 'assets' / 'tarjetas' / 'mirasur').glob('*.png'))), 86)
        self.assertGreaterEqual(len(list((FRONTEND_DIR / 'assets' / 'tarjetas' / 'francke').glob('*.png'))), 50)
        self.assertGreaterEqual(len(list((FRONTEND_DIR / 'assets' / 'tarjetas' / 'ovejeria').glob('*.png'))), 45)
        self.assertGreaterEqual(len(list((FRONTEND_DIR / 'assets' / 'tarjetas' / 'las-quemas').glob('*.png'))), 34)
        self.assertGreaterEqual(len(list((FRONTEND_DIR / 'assets' / 'tarjetas' / 'rio-negro').glob('*.png'))), 24)

        self.assertEqual(meta['app'], 'senasconecta')
        self.assertEqual(meta['grupo'], 'Grupo Señas Osorno')
        self.assertEqual(meta.get('almacenamiento'), 'cloudflare-d1')
        self.assertEqual(meta.get('api'), 'https://api.senasosorno.cl')
        self.assertNotIn('seguimientos', meta.get('totales', {}))
        self.assertNotIn('data-route="seguimientos"', (FRONTEND_DIR / 'index.html').read_text(encoding='utf-8'))

    def test_cloudflare_worker_and_cloud_client_security_invariants(self):
        worker_src = ROOT_DIR / 'worker' / 'src' / 'index.js'
        worker_cfg = ROOT_DIR / 'worker' / 'wrangler.jsonc'
        worker_sql = ROOT_DIR / 'worker' / 'schema.sql'
        cloud_client = FRONTEND_DIR / 'js' / 'cloudApi.js'

        for p in (worker_src, worker_cfg, worker_sql, cloud_client):
            self.assertTrue(p.exists(), f'Falta archivo de backend seguro: {p}')

        w_text = worker_src.read_text(encoding='utf-8')
        self.assertIn('PBKDF2', w_text)
        self.assertIn('timingSafeEqual', w_text)
        self.assertIn('SESSION_SIGNING_SECRET', w_text)
        self.assertIn("https://senasosorno.cl", w_text)
        self.assertIn('rate_limits', w_text)
        self.assertIn('audit_log', w_text)
        self.assertIsNone(
            re.search(r'\b(?:ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b', w_text),
            'Hardcoded GitHub token detected in worker',
        )

        c_text = cloud_client.read_text(encoding='utf-8')
        self.assertIn("CLOUD_API_BASE = 'https://api.senasosorno.cl'", c_text)
        self.assertIn('/api/auth/unlock', c_text)
        self.assertIn('/api/auth/signin', c_text)
        self.assertIn('/api/account/profile', c_text)
        self.assertIn('/api/account/secret', c_text)
        self.assertIn('/api/account/password', c_text)
        self.assertIn('updateAdminUser', c_text)
        self.assertIn('genero', w_text)
        self.assertIn('handleUpdateUser', w_text)
        self.assertIn('propuestas_cambios', w_text)
        self.assertIn('handleCreateProposal', w_text)
        self.assertIn('handleApproveProposal', w_text)
        self.assertIn('handleRejectProposal', w_text)
        self.assertIn('permisos_json', w_text)
        self.assertIn('submitProposal', c_text)
        self.assertIn('approveProposal', c_text)
        self.assertIn('rejectProposal', c_text)
        ud_text = (FRONTEND_DIR / 'js' / 'userDirectory.js').read_text(encoding='utf-8')
        self.assertIn('genderFilter', ud_text)
        self.assertIn('isBrotherOnlyMeetingPart', ud_text)
        self.assertIn('openUserAvatarZoomModal', ud_text)
        self.assertIn('canCurrentUserManageReuniones', ud_text)
        self.assertIn('canCurrentUserManageTerritorios', ud_text)
        self.assertIn('canCurrentUserManagePredicacion', ud_text)
        self.assertIn('canCurrentUserManageAnuncios', ud_text)
        self.assertIn('canCurrentUserManagePersonas', ud_text)
        self.assertIn('PRIVILEGE_DEFS', ud_text)
        self.assertIn('isCurrentUserCaptainOfSalida', ud_text)
        self.assertIn('salida_crear', w_text)
        self.assertIn('anuncio_crear', w_text)
        self.assertIn('persona_crear', w_text)
        self.assertIn('parseReunionesSpreadsheetFile', (FRONTEND_DIR / 'js' / 'reunionesExcel.js').read_text(encoding='utf-8'))
        self.assertIn('openProposalsInboxModal', (FRONTEND_DIR / 'js' / 'proposalsPanel.js').read_text(encoding='utf-8'))
        self.assertIn('/api/dataset', c_text)
        self.assertIn('/api/admin/group-code', c_text)
        self.assertIn('/api/admin/users', c_text)
        self.assertIn('/reset-password', c_text)
        self.assertIn('/api/notifications/vapid-public-key', c_text)
        self.assertIn('/api/notifications/subscribe', c_text)
        self.assertIn('/api/notifications/read', c_text)
        self.assertIn('/api/notifications/test', c_text)

        self.assertIn('AES-GCM', w_text)
        self.assertIn('/api/auth/signin', w_text)
        self.assertIn('/api/account/profile', w_text)
        self.assertIn('/api/account/secret', w_text)
        self.assertIn('/api/account/password', w_text)
        self.assertIn('reset-password', w_text)
        self.assertIn('push_subscriptions', w_text)
        self.assertIn('notificaciones_usuario', w_text)
        self.assertIn('encryptWebPushPayload', w_text)
        self.assertIn('runScheduledNotifications', w_text)
        self.assertIn('week_before', w_text)
        self.assertIn('day_before', w_text)
        self.assertIn('hour_before', w_text)
        self.assertIn('async scheduled(', w_text)

        cfg_text = worker_cfg.read_text(encoding='utf-8')
        self.assertIn('senas-osorno-api', cfg_text)
        self.assertIn('api.senasosorno.cl', cfg_text)
        self.assertIn('"observability"', cfg_text)
        self.assertIn('"crons"', cfg_text)

        sql_text = worker_sql.read_text(encoding='utf-8')
        self.assertIn('CREATE TABLE IF NOT EXISTS eventos', sql_text)
        self.assertIn('CREATE TABLE IF NOT EXISTS push_subscriptions', sql_text)
        self.assertIn('CREATE TABLE IF NOT EXISTS notificaciones_usuario', sql_text)

        self.assertIn('sanitizeEventoPayload', w_text)
        self.assertIn('evento_crear', w_text)

        evt_panel = FRONTEND_DIR / 'js' / 'views' / 'eventosPanel.js'
        self.assertTrue(evt_panel.exists(), 'Falta frontend/js/views/eventosPanel.js')
        evt_panel_text = evt_panel.read_text(encoding='utf-8')
        self.assertIn('renderEventosSection', evt_panel_text)
        self.assertIn('nombre_asamblea', evt_panel_text)
        self.assertIn('initialUsuarioId: existing?.anfitrion_usuario_id', evt_panel_text)
        self.assertIn('anf.usuario_id', evt_panel_text)
        self.assertIn('anf.nombre', evt_panel_text)

        cal_text = (FRONTEND_DIR / 'js' / 'calendarExport.js').read_text(encoding='utf-8')
        self.assertIn('buildEventoCalendarEvent', cal_text)

        twa_launcher = (ROOT_DIR / 'android-twa' / 'app' / 'src' / 'main' / 'java' / 'io' / 'github' / 'kuyendev' / 'senasosorno' / 'LauncherActivity.java').read_text(encoding='utf-8')
        self.assertIn('POST_NOTIFICATIONS', twa_launcher)
        self.assertIn('app_ver', twa_launcher)

        push_sw = FRONTEND_DIR / 'push-sw.js'
        self.assertTrue(push_sw.exists(), 'Falta frontend/push-sw.js para Web Push')
        push_sw_text = push_sw.read_text(encoding='utf-8')
        self.assertIn("addEventListener('push'", push_sw_text)
        self.assertIn("addEventListener('notificationclick'", push_sw_text)
        self.assertIn("badge: './assets/badge-96.png'", push_sw_text)
        self.assertNotIn("addEventListener('fetch'", push_sw_text)

        badge_file = FRONTEND_DIR / 'assets' / 'badge-96.png'
        self.assertTrue(badge_file.exists(), 'Falta frontend/assets/badge-96.png para el badge monocromático de Android')
        badge_raw = badge_file.read_bytes()
        self.assertTrue(badge_raw.startswith(b'\x89PNG\r\n\x1a\n'))
        bw, bh, _bdepth, bcolor_type = struct.unpack('>IIBB', badge_raw[16:26])
        self.assertEqual((bw, bh), (96, 96))
        self.assertEqual(bcolor_type, 6, 'badge-96.png debe ser PNG RGBA con transparencia para Android')

        notif_mod = FRONTEND_DIR / 'js' / 'notifications.js'
        self.assertTrue(notif_mod.exists(), 'Falta frontend/js/notifications.js')
        notif_text = notif_mod.read_text(encoding='utf-8')
        self.assertIn('openNotificationsModal', notif_text)
        self.assertIn('enablePushNotifications', notif_text)
        self.assertIn('createNotifyAssignedToggle', notif_text)
        self.assertIn('withTimeout', notif_text)
        self.assertIn('waitForServiceWorkerActive', notif_text)
        self.assertIn("if (info.permission === 'granted' || notifState.deviceSubscribed) return null;", notif_text)
        self.assertIn('silentNotificationIds', w_text)
        self.assertIn('notificar_asignados', w_text)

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
            + [FRONTEND_DIR / 'sw.js', FRONTEND_DIR / 'push-sw.js']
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
        self.assertNotIn('manifest.webmanifest', html_text, 'Legacy PWA manifest must not be linked')
        self.assertIn('href="./ios-app.webmanifest"', html_text)
        self.assertIn('name="apple-mobile-web-app-capable"', html_text)
        self.assertIn('name="apple-mobile-web-app-title"', html_text)
        self.assertIn('id="btn-install-gate"', html_text)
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

    def test_native_app_downloads_desktop_projects_and_pwa_cleanup(self):
        self.assertFalse((FRONTEND_DIR / 'manifest.webmanifest').exists())

        ios_manifest_path = FRONTEND_DIR / 'ios-app.webmanifest'
        self.assertTrue(ios_manifest_path.exists(), 'Falta frontend/ios-app.webmanifest para iPhone/iPad')
        ios_manifest = json.loads(ios_manifest_path.read_text(encoding='utf-8'))
        self.assertEqual(ios_manifest.get('display'), 'standalone')
        self.assertEqual(ios_manifest.get('short_name'), 'Señas Osorno')
        self.assertGreaterEqual(len(ios_manifest.get('icons', [])), 2)

        sw_path = FRONTEND_DIR / 'sw.js'
        self.assertTrue(sw_path.exists())
        sw_text = sw_path.read_text(encoding='utf-8')
        self.assertIn('unregister()', sw_text)
        self.assertNotIn('PRECACHE_SHELL_URLS', sw_text)

        dl_path = FRONTEND_DIR / 'js' / 'appDownloads.js'
        self.assertTrue(dl_path.exists())
        dl_text = dl_path.read_text(encoding='utf-8')
        self.assertIn('SenasOsorno.apk', dl_text)
        self.assertIn('SenasOsorno-Setup.exe', dl_text)
        self.assertIn('SenasOsorno.flatpak', dl_text)
        self.assertIn('openIosInstallModal', dl_text)
        self.assertIn('ios-guide', dl_text)
        self.assertIn('updateButtonLabel', dl_text)
        self.assertIn('isAppUpdateAvailable', dl_text)
        self.assertIn('getInstalledAppVersion', dl_text)

        # Iconos del sitio y proyectos de escritorio (Linux Flatpak y Windows EXE)
        for rel_path, dims in (
            ('frontend/assets/icon-192.png', (192, 192)),
            ('frontend/assets/icon-512.png', (512, 512)),
            ('frontend/assets/apple-touch-icon.png', (180, 180)),
            ('desktop-linux/icons/icon-128.png', (128, 128)),
            ('desktop-linux/icons/icon-256.png', (256, 256)),
            ('desktop-linux/icons/icon-512.png', (512, 512)),
            ('desktop-windows/src-tauri/icons/128x128.png', (128, 128)),
        ):
            icon_file = ROOT_DIR / rel_path
            self.assertTrue(icon_file.exists(), f'Missing icon: {rel_path}')
            raw = icon_file.read_bytes()
            self.assertTrue(raw.startswith(b'\x89PNG\r\n\x1a\n'))
            w, h = struct.unpack('>II', raw[16:24])
            self.assertEqual((w, h), dims)

        # Verificar proyecto Linux Flatpak
        flatpak_manifest = json.loads((ROOT_DIR / 'desktop-linux' / 'io.github.kuyendev.senasosorno.json').read_text(encoding='utf-8'))
        self.assertEqual(flatpak_manifest['app-id'], 'io.github.kuyendev.senasosorno')
        self.assertEqual(flatpak_manifest['runtime'], 'org.gnome.Platform')
        self.assertTrue((ROOT_DIR / 'desktop-linux' / 'src' / 'main.c').exists())
        self.assertTrue((ROOT_DIR / 'desktop-linux' / 'Makefile').exists())
        self.assertTrue((ROOT_DIR / 'desktop-linux' / 'io.github.kuyendev.senasosorno.desktop').exists())
        self.assertTrue((ROOT_DIR / 'desktop-linux' / 'io.github.kuyendev.senasosorno.metainfo.xml').exists())

        # Verificar proyecto Windows .exe (Tauri v2)
        tauri_cfg = json.loads((ROOT_DIR / 'desktop-windows' / 'src-tauri' / 'tauri.conf.json').read_text(encoding='utf-8'))
        self.assertEqual(tauri_cfg['identifier'], 'io.github.kuyendev.senasosorno')
        self.assertIn('nsis', tauri_cfg['bundle']['targets'])
        self.assertTrue((ROOT_DIR / 'desktop-windows' / 'src-tauri' / 'Cargo.toml').exists())
        self.assertTrue((ROOT_DIR / 'desktop-windows' / 'src-tauri' / 'src' / 'main.rs').exists())
        self.assertTrue((ROOT_DIR / 'desktop-windows' / 'src-tauri' / 'icons' / 'icon.ico').exists())
        self.assertTrue((ROOT_DIR / '.github' / 'workflows' / 'build-desktop-apps.yml').exists())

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
