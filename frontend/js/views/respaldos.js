/**
 * Vista de Exportación, Centro de Datos y Herramientas Administrativas:
 * - Descargas: Excel simplificado, Excel completo, CSV, JSON, KML y hoja imprimible.
 * - Vista previa de respaldo JSON.
 * - En Modo Administrador (@KuyenDev):
 *   1. Importar archivos (.csv, .tsv, .json, .kml, .txt) directo en el navegador
 *   2. Detector y fusionador de posibles duplicados
 *   3. Gestor de categorías y configuración del grupo
 *   4. Historial de commits y sincronización con GitHub
 */

import { openConfirmModal, openPrintTerritorySheet } from '../adminModals.js';
import {
  apiFetch,
  previewLocalJsonBackup,
  refreshReferenceData,
  restorePublishedJsonData,
  syncRemoteDataFromGitHub,
} from '../api.js';
import { downloadExportFile, openPersonDetailModal, showToast } from '../components.js';
import {
  importRecordsIntoDraft,
  mergePersonas,
  saveCategoryGroup,
  updateGroupMetadata,
} from '../dataStore.js';
import { parseImportFile } from '../fileImportClient.js';
import {
  fetchLatestDeployRun,
  fetchRecentCommits,
  GITHUB_CONFIG,
} from '../githubSync.js';
import { state } from '../state.js';
import {
  clearNode,
  createBadge,
  el,
  formatDate,
  formatDateTime,
  fullName,
  slugifyKey,
} from '../utils.js';

const CATEGORY_GROUP_META = [
  { key: 'estado_registro', label: 'Estados del registro' },
  { key: 'medio_comunicacion', label: 'Medios de comunicación' },
  { key: 'nivel_lsch', label: 'Niveles de LSCh' },
];

export async function renderRespaldosView(container, { navigateTo, refreshMetaUi } = {}) {
  const isAdmin = Boolean(state.auth?.isAdmin && !state.previewMode);
  clearNode(container);

  const meta = state.meta || {};
  const totales = meta.totales || {};

  const rerender = async () => {
    await refreshReferenceData(false);
    if (refreshMetaUi) refreshMetaUi();
    await renderRespaldosView(container, { navigateTo, refreshMetaUi });
  };

  // 1. Tarjeta de exportación (disponible para todos)
  const exportCard = el(
    'section',
    { className: 'card' },
    el(
      'div',
      { className: 'card-header' },
      el(
        'div',
        {},
        el('h2', { className: 'card-title', text: 'Exportar datos' }),
        el('p', {
          className: 'card-subtitle',
          text: 'Descarga directorios listos para compartir, planillas completas, mapa KML o respaldo JSON.',
        })
      )
    ),
    el(
      'div',
      { className: 'card-body', style: { display: 'grid', gap: '14px' } },
      el(
        'div',
        { style: { display: 'flex', gap: '10px', flexWrap: 'wrap' } },
        el('button', {
          type: 'button',
          className: 'btn btn-primary',
          text: 'Descargar Excel simplificado (.xlsx)',
          onClick: () => downloadExportFile('xlsx_simple'),
        }),
        el('button', {
          type: 'button',
          className: 'btn btn-secondary',
          text: 'Descargar Excel completo (.xlsx)',
          onClick: () => downloadExportFile('xlsx'),
        }),
        el('button', {
          type: 'button',
          className: 'btn btn-outline',
          text: 'Descargar CSV',
          onClick: () => downloadExportFile('csv'),
        }),
        el('button', {
          type: 'button',
          className: 'btn btn-outline',
          text: 'Descargar mapa KML',
          onClick: () => downloadExportFile('kml'),
        }),
        el('button', {
          type: 'button',
          className: 'btn btn-outline',
          text: 'Descargar base JSON',
          onClick: () => downloadExportFile('json'),
        }),
        el('button', {
          type: 'button',
          className: 'btn btn-outline',
          text: 'Imprimir directorio',
          onClick: async () => {
            const all = await apiFetch('/api/personas?page=1&limit=1000&sort=localidad&order=asc');
            openPrintTerritorySheet({
              title: 'Directorio completo del territorio',
              subtitle: meta.grupo || 'Grupo Señas Osorno',
              personas: all.items || [],
            });
          },
        })
      ),
      el('p', {
        className: 'field-hint',
        text: 'El Excel simplificado incluye datos básicos y enlace de Google Maps. El mapa KML exporta todos los marcadores y polígonos territoriales para abrir en Google Earth o Google My Maps.',
      })
    )
  );

  // 2. Estado de los datos JSON
  const metaCard = el(
    'section',
    { className: 'card' },
    el(
      'div',
      { className: 'card-header' },
      el(
        'div',
        {},
        el('h2', { className: 'card-title', text: 'Estado de los datos JSON' }),
        el('p', {
          className: 'card-subtitle',
          text: 'Resumen de la base territorial actual y fuentes integradas.',
        })
      )
    ),
    el(
      'div',
      { className: 'card-body', style: { display: 'grid', gap: '12px' } },
      el(
        'div',
        { className: 'detail-grid' },
        el('div', { className: 'detail-item' }, el('span', { className: 'detail-label', text: 'Grupo' }), el('span', { className: 'detail-val', text: meta.grupo || 'Grupo Señas Osorno' })),
        el('div', { className: 'detail-item' }, el('span', { className: 'detail-label', text: 'Última actualización' }), el('span', { className: 'detail-val', text: meta.ultima_actualizacion ? formatDateTime(meta.ultima_actualizacion) : '—' })),
        el('div', { className: 'detail-item' }, el('span', { className: 'detail-label', text: 'Localidades' }), el('span', { className: 'detail-val', text: String(totales.localidades ?? state.localidades.length) })),
        el('div', { className: 'detail-item' }, el('span', { className: 'detail-label', text: 'Personas registradas' }), el('span', { className: 'detail-val', text: String(totales.personas ?? 0) })),
        el('div', { className: 'detail-item' }, el('span', { className: 'detail-label', text: 'Zonas en mapa' }), el('span', { className: 'detail-val', text: String(totales.territorios ?? state.territorios.length) }))
      ),
      el(
        'div',
        { style: { fontSize: '0.88rem', color: 'var(--text-secondary)' } },
        el('strong', { text: 'Fuentes integradas: ' }),
        el('span', {
          text:
            Array.isArray(meta.fuentes) && meta.fuentes.length
              ? meta.fuentes.map((f) => `${f.archivo} (${formatDate(f.fecha_entrega)})`).join(', ')
              : Array.isArray(meta.fuentes_excel) && meta.fuentes_excel.length
                ? meta.fuentes_excel.join(', ')
                : 'Base territorial',
        })
      ),
      Array.isArray(meta.archivos_requieren_revision) && meta.archivos_requieren_revision.length
        ? el(
            'div',
            { className: 'alert alert-warning', style: { marginBottom: 0 } },
            `Archivos pendientes de revisión asistida: ${meta.archivos_requieren_revision.map((f) => `${f.archivo} (${formatDate(f.fecha_entrega)})`).join(', ')}.`
          )
        : null,
      el(
        'div',
        { className: 'alert alert-info', style: { marginBottom: 0 } },
        isAdmin
          ? 'Estás conectado como @KuyenDev: cualquier edición, importación o limpieza que realices aquí queda en tu borrador y se sube en 1 solo commit al presionar "Publicar en GitHub".'
          : 'Puedes actualizar datos iniciando sesión con la cuenta GitHub del administrador (@KuyenDev) o integrando planillas desde la carpeta datos/.'
      )
    )
  );

  container.appendChild(el('div', { className: 'grid-2' }, exportCard, metaCard));

  // ============================================================================
  // Sección exclusiva de Administrador (@KuyenDev)
  // ============================================================================
  if (isAdmin) {
    // A. Importación directa desde el navegador
    const importFileInput = el('input', {
      id: 'admin-import-file',
      type: 'file',
      accept: '.csv,.tsv,.json,.kml,.txt,.md',
      className: 'input',
    });
    const chkUpdateExisting = el('input', {
      id: 'admin-import-update',
      type: 'checkbox',
      checked: true,
    });
    const importPreviewBox = el('div', { className: 'hidden', style: { display: 'grid', gap: '10px' } });
    const importErrBox = el('div', { className: 'alert alert-error hidden' });
    let parsedImportBatch = null;

    const btnAnalyzeImport = el('button', {
      type: 'button',
      className: 'btn btn-secondary',
      text: 'Analizar archivo',
    });
    const btnApplyImport = el('button', {
      type: 'button',
      className: 'btn btn-primary hidden',
      text: 'Aplicar importación al borrador',
    });

    btnAnalyzeImport.addEventListener('click', async () => {
      importErrBox.classList.add('hidden');
      importPreviewBox.classList.add('hidden');
      btnApplyImport.classList.add('hidden');
      clearNode(importPreviewBox);
      parsedImportBatch = null;

      const file = importFileInput.files?.[0];
      if (!file) {
        importErrBox.textContent = 'Selecciona un archivo .csv, .tsv, .json, .kml o .txt primero.';
        importErrBox.classList.remove('hidden');
        return;
      }

      try {
        const res = await parseImportFile(file);
        if (!res.records.length) {
          importErrBox.textContent = 'No se detectaron fichas con nombre válido en ese archivo.';
          importErrBox.classList.remove('hidden');
          return;
        }
        parsedImportBatch = { fileName: file.name, ...res };
        importPreviewBox.classList.remove('hidden');
        btnApplyImport.classList.remove('hidden');
        importPreviewBox.appendChild(
          el(
            'div',
            { className: 'alert alert-info', style: { marginBottom: 0 } },
            `Archivo ${res.format} leído correctamente: ${res.records.length} registro(s) detectado(s). Muestra previa:`
          )
        );
        importPreviewBox.appendChild(
          el(
            'ul',
            { className: 'activity-list' },
            res.records.slice(0, 6).map((r) =>
              el(
                'li',
                { className: 'activity-item' },
                el('span', { text: `${[r.nombre, r.apellido].filter(Boolean).join(' ')}${r.localidad ? ` · ${r.localidad}` : ''}${r.sector ? ` (${r.sector})` : ''}` }),
                el('span', { className: 'activity-meta', text: r.direccion || (r.latitud ? `${r.latitud}, ${r.longitud}` : 'Sin dirección') })
              )
            ),
            res.records.length > 6
              ? el('li', { className: 'activity-item field-hint', text: `… y ${res.records.length - 6} registro(s) más.` })
              : null
          )
        );
      } catch (err) {
        importErrBox.textContent = err.message || 'No se pudo procesar el archivo.';
        importErrBox.classList.remove('hidden');
      }
    });

    btnApplyImport.addEventListener('click', async () => {
      if (!parsedImportBatch) return;
      try {
        const stats = importRecordsIntoDraft(parsedImportBatch.records, {
          sourceLabel: `Importación web: ${parsedImportBatch.fileName}`,
          updateExisting: Boolean(chkUpdateExisting.checked),
        });
        showToast(
          `Importación aplicada al borrador: ${stats.added} nueva(s), ${stats.updated} actualizada(s), ${stats.skipped} omitida(s).`,
          'success'
        );
        await rerender();
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    const webImportCard = el(
      'section',
      { className: 'card' },
      el(
        'div',
        { className: 'card-header' },
        el(
          'div',
          {},
          el('h2', { className: 'card-title', text: 'Importar archivo desde el navegador' }),
          el('p', {
            className: 'card-subtitle',
            text: 'Integra listas .csv, .tsv, .kml (Google My Maps), .json o .txt directo a tu borrador sin usar terminal.',
          })
        )
      ),
      el(
        'div',
        { className: 'card-body', style: { display: 'grid', gap: '12px' } },
        importErrBox,
        el('div', { className: 'field' }, el('label', { className: 'field-label', for: 'admin-import-file', text: 'Archivo fuente' }), importFileInput),
        el('label', { className: 'checkbox-row', for: 'admin-import-update' }, chkUpdateExisting, el('span', { text: 'Actualizar fichas existentes si coincide código o nombre' })),
        el('div', { className: 'row-actions' }, btnAnalyzeImport, btnApplyImport),
        importPreviewBox
      )
    );

    // B. Detector y fusionador de posibles duplicados
    const dupBody = el('div', { className: 'card-body', style: { display: 'grid', gap: '10px' } });
    async function loadDuplicates() {
      clearNode(dupBody);
      const { items } = await apiFetch('/api/duplicados');
      if (!items.length) {
        dupBody.appendChild(
          el('p', { className: 'field-hint', style: { margin: 0 }, text: 'Excelente: no se detectaron fichas duplicadas por nombre, dirección ni proximidad GPS.' })
        );
        return;
      }
      dupBody.appendChild(
        el('p', {
          className: 'field-hint',
          style: { margin: 0 },
          text: `Se encontraron ${items.length} posible(s) coincidencia(s). Al fusionar se combinan notas, visitas, etiquetas y coordenadas sin perder información.`,
        })
      );
      dupBody.appendChild(
        el(
          'ul',
          { className: 'activity-list' },
          items.slice(0, 12).map((pair) =>
            el(
              'li',
              { className: 'activity-item', style: { alignItems: 'flex-start' } },
              el(
                'div',
                {},
                el('div', {}, el('strong', { text: `${fullName(pair.a)} (${pair.a.codigo_interno})` }), '  ↔  ', el('strong', { text: `${fullName(pair.b)} (${pair.b.codigo_interno})` })),
                el('div', {
                  className: 'activity-meta',
                  text: `${pair.a.localidad_nombre}${pair.a.direccion ? ` · ${pair.a.direccion}` : ''} / ${pair.b.localidad_nombre}${pair.b.direccion ? ` · ${pair.b.direccion}` : ''}`,
                }),
                el(
                  'div',
                  { className: 'chip-group', style: { marginTop: '4px' } },
                  pair.reasons.map((rsn) => createBadge(rsn, 'badge-warning'))
                )
              ),
              el(
                'div',
                { className: 'row-actions' },
                el('button', {
                  type: 'button',
                  className: 'btn btn-outline btn-xs',
                  text: 'Ver A',
                  onClick: () => openPersonDetailModal(pair.a.id, rerender),
                }),
                el('button', {
                  type: 'button',
                  className: 'btn btn-outline btn-xs',
                  text: 'Ver B',
                  onClick: () => openPersonDetailModal(pair.b.id, rerender),
                }),
                el('button', {
                  type: 'button',
                  className: 'btn btn-secondary btn-xs',
                  text: `Fusionar en ${pair.a.codigo_interno}`,
                  onClick: () =>
                    openConfirmModal({
                      title: 'Fusionar fichas duplicadas',
                      message: `Se mantendrá ${fullName(pair.a)} (${pair.a.codigo_interno}) absorbiendo los datos, notas, etiquetas y visitas de ${fullName(pair.b)} (${pair.b.codigo_interno}).`,
                      confirmLabel: 'Fusionar fichas',
                      onConfirm: async () => {
                        mergePersonas(pair.a.id, pair.b.id);
                        showToast(`Fichas fusionadas en ${pair.a.codigo_interno}.`, 'success');
                        await rerender();
                      },
                    }),
                })
              )
            )
          )
        )
      );
    }
    await loadDuplicates();

    const duplicatesCard = el(
      'section',
      { className: 'card' },
      el(
        'div',
        { className: 'card-header' },
        el(
          'div',
          {},
          el('h2', { className: 'card-title', text: 'Detector de posibles duplicados' }),
          el('p', { className: 'card-subtitle', text: 'Revisa nombres repetidos, direcciones iguales o pines a menos de 25 metros.' })
        )
      ),
      dupBody
    );

    container.appendChild(el('div', { className: 'grid-2', style: { marginTop: '20px' } }, webImportCard, duplicatesCard));

    // C. Gestor de Categorías y Configuración del Grupo
    let activeCatGroup = 'estado_registro';
    const inGroupName = el('input', {
      id: 'cfg-group-name',
      type: 'text',
      className: 'input',
      value: meta.grupo || 'Grupo Señas Osorno',
    });
    const catListBox = el('div', { style: { display: 'grid', gap: '8px' } });
    const inNewCatLabel = el('input', {
      type: 'text',
      className: 'input',
      placeholder: 'Nueva categoría (ej. En seguimiento telefónico)',
    });
    const catTabs = el('div', { className: 'chip-group' });

    function renderCategoryEditor() {
      clearNode(catTabs);
      for (const g of CATEGORY_GROUP_META) {
        catTabs.appendChild(
          el('button', {
            type: 'button',
            className: `chip-btn ${activeCatGroup === g.key ? 'chip-btn-active' : ''}`,
            text: g.label,
            onClick: () => {
              activeCatGroup = g.key;
              renderCategoryEditor();
            },
          })
        );
      }

      clearNode(catListBox);
      const list = [...(state.categorias[activeCatGroup] || [])];
      for (let i = 0; i < list.length; i += 1) {
        const item = list[i];
        const labelInput = el('input', {
          type: 'text',
          className: 'input input-sm',
          value: item.etiqueta,
          ariaLabel: `Etiqueta ${item.clave}`,
        });
        catListBox.appendChild(
          el(
            'div',
            { className: 'cat-editor-row' },
            el('span', { className: 'code-pill', text: item.clave }),
            labelInput,
            el('button', {
              type: 'button',
              className: 'btn btn-outline btn-xs',
              text: 'Guardar',
              onClick: async () => {
                const updatedList = list.map((c, idx) => (idx === i ? { ...c, etiqueta: labelInput.value.trim() || c.etiqueta } : c));
                saveCategoryGroup(activeCatGroup, updatedList);
                await refreshReferenceData(false);
                showToast('Categoría actualizada en el borrador.', 'success');
                renderCategoryEditor();
              },
            }),
            el('button', {
              type: 'button',
              className: 'btn btn-outline btn-xs',
              text: item.activa === 0 ? 'Activar' : 'Ocultar',
              onClick: async () => {
                const updatedList = list.map((c, idx) => (idx === i ? { ...c, activa: c.activa === 0 ? 1 : 0 } : c));
                saveCategoryGroup(activeCatGroup, updatedList);
                await refreshReferenceData(false);
                renderCategoryEditor();
              },
            }),
            list.length > 1
              ? el('button', {
                  type: 'button',
                  className: 'btn btn-danger btn-xs',
                  text: '✕',
                  title: 'Quitar categoría',
                  onClick: async () => {
                    const updatedList = list.filter((_, idx) => idx !== i);
                    saveCategoryGroup(activeCatGroup, updatedList);
                    await refreshReferenceData(false);
                    renderCategoryEditor();
                  },
                })
              : null
          )
        );
      }
    }
    renderCategoryEditor();

    const categoriesCard = el(
      'section',
      { className: 'card' },
      el(
        'div',
        { className: 'card-header' },
        el(
          'div',
          {},
          el('h2', { className: 'card-title', text: 'Categorías y configuración del grupo' }),
          el('p', { className: 'card-subtitle', text: 'Personaliza el nombre del grupo y las listas desplegables de toda la aplicación.' })
        )
      ),
      el(
        'div',
        { className: 'card-body', style: { display: 'grid', gap: '14px' } },
        el(
          'div',
          { style: { display: 'flex', gap: '8px', alignItems: 'flex-end', flexWrap: 'wrap' } },
          el('div', { className: 'field field-grow' }, el('label', { className: 'field-label', for: 'cfg-group-name', text: 'Nombre del grupo' }), inGroupName),
          el('button', {
            type: 'button',
            className: 'btn btn-secondary btn-sm',
            text: 'Actualizar nombre',
            onClick: async () => {
              try {
                updateGroupMetadata({ grupo: inGroupName.value.trim() });
                showToast('Nombre del grupo actualizado en el borrador.', 'success');
                await rerender();
              } catch (err) {
                showToast(err.message, 'error');
              }
            },
          })
        ),
        catTabs,
        catListBox,
        el(
          'div',
          { style: { display: 'flex', gap: '8px', flexWrap: 'wrap' } },
          inNewCatLabel,
          el('button', {
            type: 'button',
            className: 'btn btn-primary btn-sm',
            text: '+ Agregar opción',
            onClick: async () => {
              const label = inNewCatLabel.value.trim();
              if (!label) return;
              const current = [...(state.categorias[activeCatGroup] || [])];
              current.push({ clave: slugifyKey(label), etiqueta: label, activa: 1 });
              try {
                saveCategoryGroup(activeCatGroup, current);
                inNewCatLabel.value = '';
                await refreshReferenceData(false);
                showToast(`Opción "${label}" agregada.`, 'success');
                renderCategoryEditor();
              } catch (err) {
                showToast(err.message, 'error');
              }
            },
          })
        )
      )
    );

    // D. Historial GitHub y sincronización remota
    const ghHistoryBody = el('div', { className: 'card-body', style: { display: 'grid', gap: '12px' } });
    async function loadGitHubActivity() {
      clearNode(ghHistoryBody);
      ghHistoryBody.appendChild(el('p', { className: 'field-hint', text: 'Consultando últimos commits en GitHub…' }));
      try {
        const [commits, deployRun] = await Promise.all([
          fetchRecentCommits(state.auth.token, 6),
          fetchLatestDeployRun(state.auth.token),
        ]);
        clearNode(ghHistoryBody);

        if (deployRun) {
          const statusLabel =
            deployRun.status === 'completed'
              ? deployRun.conclusion === 'success'
                ? 'Despliegue en GitHub Pages: Correcto'
                : `Despliegue: ${deployRun.conclusion}`
              : `Despliegue en progreso (${deployRun.status})…`;
          ghHistoryBody.appendChild(
            el(
              'div',
              { className: 'alert alert-info', style: { marginBottom: 0, display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } },
              el('span', { text: `${statusLabel} · ${formatDateTime(deployRun.updatedAt)}` }),
              deployRun.htmlUrl
                ? el('a', {
                    href: deployRun.htmlUrl,
                    target: '_blank',
                    rel: 'noopener noreferrer',
                    className: 'btn btn-outline btn-xs',
                    text: 'Ver workflow',
                  })
                : null
            )
          );
        }

        if (commits.length) {
          ghHistoryBody.appendChild(
            el(
              'ul',
              { className: 'activity-list' },
              commits.map((c) =>
                el(
                  'li',
                  { className: 'activity-item' },
                  el(
                    'div',
                    {},
                    el('strong', { style: { fontSize: '0.88rem' }, text: c.message }),
                    el('div', { className: 'activity-meta', text: `${c.shortSha} · @${c.author} · ${formatDateTime(c.date)}` })
                  ),
                  c.htmlUrl
                    ? el('a', {
                        href: c.htmlUrl,
                        target: '_blank',
                        rel: 'noopener noreferrer',
                        className: 'btn btn-outline btn-xs',
                        text: 'Commit',
                      })
                    : null
                )
              )
            )
          );
        }
      } catch (err) {
        clearNode(ghHistoryBody);
        ghHistoryBody.appendChild(el('p', { className: 'field-hint', text: err.message }));
      }
    }

    const githubCard = el(
      'section',
      { className: 'card' },
      el(
        'div',
        { className: 'card-header' },
        el(
          'div',
          {},
          el('h2', { className: 'card-title', text: 'Repositorio GitHub (@KuyenDev)' }),
          el('p', { className: 'card-subtitle', text: `${GITHUB_CONFIG.owner}/${GITHUB_CONFIG.repo} · rama ${GITHUB_CONFIG.branch}` })
        ),
        el(
          'div',
          { className: 'row-actions' },
          el('button', {
            type: 'button',
            className: 'btn btn-secondary btn-xs',
            text: 'Sincronizar desde GitHub',
            onClick: async () => {
              try {
                await syncRemoteDataFromGitHub(state.auth.token);
                showToast('Datos sincronizados directamente desde la rama main en GitHub.', 'success');
                await rerender();
              } catch (err) {
                showToast(err.message, 'error');
              }
            },
          }),
          el('a', {
            href: GITHUB_CONFIG.repoHtmlUrl,
            target: '_blank',
            rel: 'noopener noreferrer',
            className: 'btn btn-outline btn-xs',
            text: 'Abrir repo',
          })
        )
      ),
      ghHistoryBody
    );
    loadGitHubActivity();

    container.appendChild(el('div', { className: 'grid-2', style: { marginTop: '20px' } }, categoriesCard, githubCard));
  }

  // 3. Vista previa de archivo JSON local (modo lectura o prueba segura)
  const fileInput = el('input', {
    id: 'preview-json-file',
    type: 'file',
    accept: '.json,application/json',
    className: 'input',
  });

  const errorBox = el('div', { className: 'alert alert-error hidden' });
  const btnPreview = el('button', {
    type: 'button',
    className: 'btn btn-secondary',
    text: 'Previsualizar respaldo JSON',
  });

  const btnRestorePublished = el('button', {
    type: 'button',
    className: `btn btn-outline ${state.previewMode ? '' : 'hidden'}`,
    text: 'Volver a datos publicados',
    onClick: async () => {
      await restorePublishedJsonData();
      if (refreshMetaUi) refreshMetaUi();
      showToast('Volviste a los datos publicados en JSON.', 'info');
      await renderRespaldosView(container, { navigateTo, refreshMetaUi });
    },
  });

  btnPreview.addEventListener('click', async () => {
    errorBox.classList.add('hidden');
    const file = fileInput.files?.[0];
    if (!file) {
      errorBox.textContent = 'Selecciona primero un archivo .json exportado por SeñasConecta.';
      errorBox.classList.remove('hidden');
      return;
    }

    let parsed;
    try {
      const content = await file.text();
      parsed = JSON.parse(content);
    } catch {
      errorBox.textContent = 'No se pudo leer el archivo JSON seleccionado.';
      errorBox.classList.remove('hidden');
      return;
    }

    try {
      const snapshot = await previewLocalJsonBackup(parsed, file.name);
      if (refreshMetaUi) refreshMetaUi();
      showToast(
        `Vista previa cargada (${snapshot.personas.length} persona(s), ${snapshot.localidades.length} localidad(es)).`,
        'success'
      );
      await renderRespaldosView(container, { navigateTo, refreshMetaUi });
    } catch (err) {
      errorBox.textContent = err.message || 'El archivo JSON no tiene el formato esperado.';
      errorBox.classList.remove('hidden');
    }
  });

  const previewCard = el(
    'section',
    { className: 'card', style: { marginTop: '20px' } },
    el(
      'div',
      { className: 'card-header' },
      el(
        'div',
        {},
        el('h2', { className: 'card-title', text: 'Previsualizar archivo JSON en el navegador' }),
        el('p', {
          className: 'card-subtitle',
          text: 'Permite revisar temporalmente un respaldo JSON local en toda la aplicación sin alterar los datos.',
        })
      )
    ),
    el(
      'div',
      { className: 'card-body', style: { display: 'grid', gap: '12px' } },
      errorBox,
      el('div', { className: 'field' }, el('label', { className: 'field-label', for: 'preview-json-file', text: 'Archivo JSON local' }), fileInput),
      el('div', { style: { display: 'flex', gap: '10px', flexWrap: 'wrap' } }, btnPreview, btnRestorePublished)
    )
  );

  container.appendChild(previewCard);
}
