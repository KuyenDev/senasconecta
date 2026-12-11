# SeñasConecta · Grupo Señas Osorno

> *"Conectando personas, acercando corazones."*

**SeñasConecta** es una aplicación web **100 % estática e instalable (PWA)** diseñada para consultar y administrar de forma simple y completa la información territorial de personas sordas vinculada al **Grupo Señas Osorno**, sus localidades, sectores, límites en mapa, visitas y preferencias de comunicación en Lengua de Señas Chilena (LSCh).

Funciona sin servidor y sin base de datos externa directamente en **GitHub Pages**:
- **Consulta abierta (modo lectura)** para el grupo, incluso sin conexión.
- **Modo Administrador exclusivo con tu cuenta GitHub (`@KuyenDev`)**: permite crear, editar y eliminar fichas de personas, registrar visitas, gestionar localidades, renombrar/fusionar sectores, mover pines o dibujar zonas en el mapa, importar archivos, detectar duplicados y **publicar todos tus cambios en 1 solo commit atómico directo a GitHub**.

---

## Modo Administrador desde la web (`@KuyenDev`)

1. Abre la aplicación y presiona **Administrar** (barra superior) o **Iniciar sesión con GitHub** (menú lateral).
2. Genera una sola vez un **Fine-Grained Personal Access Token** en [GitHub → Personal access tokens](https://github.com/settings/personal-access-tokens/new) restringido únicamente al repositorio `KuyenDev/senasconecta` con permiso **`Contents: Read and write`** (opcionalmente `Actions: Read-only` para ver el estado del despliegue).
3. Pega tu token: la aplicación verifica en vivo que seas **`@KuyenDev`**, sincroniza la última versión de `main` y desbloquea toda la edición.
4. Haz todos los cambios que necesites (quedan en borrador local con **Deshacer / Rehacer**) y presiona **Publicar en GitHub** para subir todo en un único commit.

---

## Cómo se organiza el proyecto

```text
señasConecta/
├── datos/
│   ├── README.md                    # Guía de formatos, fechas de entrega y columnas
│   └── plantilla_senasconecta.xlsx  # Plantilla vacía lista para llenar
├── docs/
│   ├── INSTALL.md                   # Uso local e integración de archivos
│   └── DEPLOYMENT.md                # Publicación automatizada en GitHub Pages
├── frontend/                        # Sitio web estático completo (GitHub Pages)
│   ├── .nojekyll
│   ├── index.html
│   ├── assets/
│   ├── css/styles.css
│   ├── data/                        # Base de datos JSON servida por GitHub Pages
│   │   ├── categorias.json
│   │   ├── localidades.json
│   │   ├── personas.json
│   │   └── meta.json
│   └── js/
├── scripts/
│   ├── importar_excel.py            # Integra archivos (.xlsx, .ods, .csv, .docx, .txt, etc.) a JSON por fecha
│   └── publicar.py                  # Automatiza integración -> pruebas -> Git -> GitHub Pages
├── tests/                           # Pruebas unitarias, importador multi-formato y E2E
└── .github/workflows/deploy-pages.yml
```

---

## Publicación y actualización automática

1. Coloca o actualiza tus archivos dentro de [datos/](datos/README.md) indicando la **fecha en que te los entregaron** (por ejemplo `2026-11-15_osorno.xlsx`, `2026-11-16_notas.docx` o en subcarpetas con fecha). Formatos admitidos directamente: `.xlsx`, `.ods`, `.csv`, `.tsv`, `.json`, `.docx`, `.odt`, `.txt` y `.md`. Si recibes un PDF o imagen, guárdalo igual con su fecha y el resumen lo marcará para extracción asistida.
2. Ejecuta un solo comando en la raíz del proyecto:

```bash
python3 scripts/publicar.py
```

Ese comando automáticamente:
- Integra todos los archivos de `datos/` en orden cronológico (siempre priorizando la información de **fecha de entrega más reciente**) hacia `frontend/data/*.json` (usa `--replace` si quieres reconstruir desde cero todos los registros anteriores).
- Ejecuta toda la batería de pruebas locales.
- Crea el commit, sube `main` a GitHub, asegura GitHub Pages activado por GitHub Actions y espera hasta verificar que el sitio web responde en vivo.

> También puedes subir archivos actualizados a `datos/` directamente desde la web de GitHub: el workflow `.github/workflows/deploy-pages.yml` ejecuta `scripts/importar_excel.py` automáticamente al construir GitHub Pages.

---

## Vista local y pruebas

Para probar localmente:

```bash
python3 -m http.server 8000 --directory frontend
```

Y abre `http://127.0.0.1:8000/` en tu navegador (o usa **Live Server** apuntando a `frontend/`).

Para ejecutar las pruebas por separado:

```bash
python3 tests/test_excel_importer.py
python3 tests/test_frontend_and_units.py
python3 tests/test_frontend_e2e.py
```
