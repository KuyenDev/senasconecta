/**
 * Vista de Exportación, Centro de Datos y Herramientas Administrativas:
 * - Descargas: Excel simplificado, Excel completo, CSV, JSON, KML y hoja imprimible.
 * - Vista previa de respaldo JSON.
 * - En Modo Administrador:
 *   1. Importar archivos (.csv, .tsv, .json, .kml, .txt) directo en el navegador
 *   2. Detector y fusionador de posibles duplicados
 *   3. Gestor de categorías y configuración del grupo
 *   4. Seguridad Cloudflare D1: clave de invitado, cuentas de usuario y bitácora
 */

import {
  APP_DOWNLOAD_LIST,
  detectClientPlatform,
  getInstalledAppVersion,
  isAppUpdateAvailable,
  isRunningInsideInstalledApp,
  triggerAppDownload,
} from '../appDownloads.js';
import { openAccountSettingsModal, openConfirmModal, openPrintTerritorySheet } from '../adminModals.js';
import {
  apiFetch,
  previewLocalJsonBackup,
  refreshReferenceData,
  restorePublishedJsonData,
  syncRemoteDataFromCloud,
} from '../api.js';
import {
  changeGroupAccessCode,
  createAdminUser,
  deleteAdminUser,
  fetchAdminAuditLog,
  isCloudBackendEnabled,
  listAdminUsers,
  resetAdminUserPassword,
  updateAdminUser,
} from '../cloudApi.js';
import { closeModal, downloadExportFile, openModal, openPersonDetailModal, showToast } from '../components.js';
import {
  importRecordsIntoDraft,
  mergePersonas,
  saveCategoryGroup,
  updateGroupMetadata,
} from '../dataStore.js';
import { icon } from '../icons.js';
import { openProposalsInboxModal } from '../proposalsPanel.js';
import { state } from '../state.js';
import {
  PRIVILEGE_DEFS,
  createUserAvatarNode,
  getGenderLabel,
  getUserPrivilegeLabels,
  normalizeUserGender,
  normalizeUserPermissions,
  resolveAssignedUser,
} from '../userDirectory.js';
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
      el('h2', { className: 'card-title', text: 'Exportar' })
    ),
    el(
      'div',
      { className: 'card-body', style: { display: 'grid', gap: '12px' } },
      el(
        'div',
        { style: { display: 'flex', gap: '8px', flexWrap: 'wrap' } },
        el(
          'button',
          {
            type: 'button',
            className: 'btn btn-primary btn-sm',
            onClick: () => downloadExportFile('xlsx_simple'),
          },
          icon('download', { size: 15 }),
          el('span', { text: 'Excel simple' })
        ),
        el(
          'button',
          {
            type: 'button',
            className: 'btn btn-secondary btn-sm',
            onClick: () => downloadExportFile('xlsx'),
          },
          icon('download', { size: 15 }),
          el('span', { text: 'Excel completo' })
        ),
        el('button', {
          type: 'button',
          className: 'btn btn-outline btn-sm',
          text: 'CSV',
          onClick: () => downloadExportFile('csv'),
        }),
        el('button', {
          type: 'button',
          className: 'btn btn-outline btn-sm',
          text: 'Mapa KML',
          onClick: () => downloadExportFile('kml'),
        }),
        el('button', {
          type: 'button',
          className: 'btn btn-outline btn-sm',
          text: 'Respaldo JSON',
          onClick: () => downloadExportFile('json'),
        }),
        el(
          'button',
          {
            type: 'button',
            className: 'btn btn-outline btn-sm',
            onClick: async () => {
              const all = await apiFetch('/api/personas?page=1&limit=1000&sort=localidad&order=asc');
              openPrintTerritorySheet({
                title: 'Directorio completo del territorio',
                subtitle: meta.grupo || 'Grupo Señas Osorno',
                personas: all.items || [],
              });
            },
          },
          icon('printer', { size: 15 }),
          el('span', { text: 'Imprimir' })
        )
      )
    )
  );

  // 2. Estado de los datos JSON
  const metaCard = el(
    'section',
    { className: 'card' },
    el(
      'div',
      { className: 'card-header' },
      el('h2', { className: 'card-title', text: 'Estado de la base' })
    ),
    el(
      'div',
      { className: 'card-body', style: { display: 'grid', gap: '12px' } },
      el(
        'div',
        { className: 'detail-kv-grid' },
        el('div', {}, el('span', { className: 'detail-label', text: 'Grupo' }), el('span', { className: 'detail-val', text: meta.grupo || 'Grupo Señas Osorno' })),
        el('div', {}, el('span', { className: 'detail-label', text: 'Actualización' }), el('span', { className: 'detail-val', text: meta.ultima_actualizacion ? formatDateTime(meta.ultima_actualizacion) : '—' })),
        el('div', {}, el('span', { className: 'detail-label', text: 'Personas' }), el('span', { className: 'detail-val', text: String(totales.personas ?? 0) })),
        el('div', {}, el('span', { className: 'detail-label', text: 'Localidades' }), el('span', { className: 'detail-val', text: String(totales.localidades ?? state.localidades.length) })),
        el('div', {}, el('span', { className: 'detail-label', text: 'Zonas' }), el('span', { className: 'detail-val', text: String(totales.territorios ?? state.territorios.length) }))
      ),
      el(
        'details',
        { className: 'clean-disclosure' },
        el('summary', {}, el('span', { text: 'Fuentes integradas' }), icon('chevronDown', { size: 15 })),
        el('p', {
          className: 'field-hint',
          style: { margin: 0 },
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
            `Pendientes de revisión: ${meta.archivos_requieren_revision.map((f) => `${f.archivo} (${formatDate(f.fecha_entrega)})`).join(', ')}.`
          )
        : null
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
        const { parseImportFile } = await import('../fileImportClient.js');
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

    // D. Seguridad, cuentas y base Cloudflare D1
    const isCloud = isCloudBackendEnabled();
    let syncCard;

    if (isCloud) {
      const codeInput = el('input', {
        id: 'admin-new-group-code',
        type: 'password',
        className: 'input',
        placeholder: 'Nueva clave de invitado (4 a 32 caracteres)',
        autocomplete: 'new-password',
        maxlength: '32',
      });
      const btnShowCode = el('button', {
        type: 'button',
        className: 'btn btn-outline btn-sm',
        text: 'Ver',
        onClick: () => {
          const showing = codeInput.type === 'text';
          codeInput.type = showing ? 'password' : 'text';
          btnShowCode.textContent = showing ? 'Ver' : 'Ocultar';
        },
      });
      const chkRevoke = el('input', {
        id: 'admin-revoke-sessions',
        type: 'checkbox',
        checked: true,
      });
      const codeMsg = el('div', { className: 'alert hidden' });
      const btnUpdateCode = el('button', {
        type: 'button',
        className: 'btn btn-primary btn-sm',
        text: 'Actualizar clave de invitado',
        onClick: async () => {
          codeMsg.className = 'alert hidden';
          const nextCode = codeInput.value.trim();
          if (nextCode.length < 4 || nextCode.length > 32) {
            codeMsg.className = 'alert alert-error';
            codeMsg.textContent = 'La clave de invitado debe tener entre 4 y 32 caracteres.';
            return;
          }
          btnUpdateCode.disabled = true;
          btnUpdateCode.textContent = 'Actualizando…';
          try {
            const res = await changeGroupAccessCode({
              token: state.auth.token,
              newCode: nextCode,
              revokeSessions: Boolean(chkRevoke.checked),
            });
            codeInput.value = '';
            codeMsg.className = 'alert alert-info';
            codeMsg.textContent = res.revoked
              ? `Clave de invitado actualizada (v${res.sessionVersion}). Los teléfonos en modo invitado deberán ingresar la nueva clave.`
              : 'Clave de invitado actualizada correctamente.';
            showToast('Clave de invitado actualizada.', 'success');
            loadAuditHistory();
          } catch (err) {
            codeMsg.className = 'alert alert-error';
            codeMsg.textContent = err.message || 'No se pudo actualizar la clave.';
          } finally {
            btnUpdateCode.disabled = false;
            btnUpdateCode.textContent = 'Actualizar clave de invitado';
          }
        },
      });

      // Gestión de cuentas registradas
      const usersBox = el('div', { style: { display: 'grid', gap: '8px' } });
      const userResetNotice = el('div', { className: 'alert hidden', role: 'status' });
      const userFormMsg = el('div', { className: 'alert hidden' });
      const inNewNombre = el('input', { type: 'text', className: 'input', maxlength: '60', placeholder: 'Nombre' });
      const inNewApellido = el('input', { type: 'text', className: 'input', maxlength: '60', placeholder: 'Apellido' });
      const inNewPwd = el('input', {
        type: 'password',
        className: 'input',
        maxlength: '64',
        placeholder: 'Contraseña (mín. 6 caracteres)',
        autocomplete: 'new-password',
      });
      const btnToggleNewPwd = el('button', {
        type: 'button',
        className: 'btn btn-outline btn-xs',
        text: 'Ver',
        onClick: () => {
          const showing = inNewPwd.type === 'text';
          inNewPwd.type = showing ? 'password' : 'text';
          btnToggleNewPwd.textContent = showing ? 'Ver' : 'Ocultar';
        },
      });
      function createPrivilegesEditor({ initialPermisos = {}, genero = 'M', idPrefix = 'perm' } = {}) {
        let curGenero = normalizeUserGender(genero);
        const statePerms = normalizeUserPermissions(initialPermisos, curGenero, 'member');
        const rowsByKey = new Map();
        const inputsByKey = new Map();

        const listNode = el('div', { style: { display: 'grid', gap: '8px' } });
        for (const def of PRIVILEGE_DEFS) {
          const chkId = `${idPrefix}-${def.key}`;
          const chk = el('input', {
            type: 'checkbox',
            id: chkId,
            checked: Boolean(statePerms[def.key]),
            onChange: () => {
              statePerms[def.key] = Boolean(chk.checked);
            },
          });
          const row = el(
            'label',
            {
              className: 'checkbox-row',
              for: chkId,
              style: { alignItems: 'flex-start', padding: '8px 10px', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border-subtle)' },
            },
            chk,
            el(
              'span',
              { style: { display: 'grid', gap: '2px' } },
              el('strong', { style: { fontSize: '0.86rem' }, text: def.label }),
              el('span', { className: 'field-hint', style: { margin: 0, fontSize: '0.78rem' }, text: def.description })
            )
          );
          rowsByKey.set(def.key, row);
          inputsByKey.set(def.key, chk);
          listNode.appendChild(row);
        }

        function setGenero(nextGenero) {
          curGenero = normalizeUserGender(nextGenero);
          const isF = curGenero === 'F';
          for (const def of PRIVILEGE_DEFS) {
            const row = rowsByKey.get(def.key);
            const chk = inputsByKey.get(def.key);
            if (!row || !chk) continue;
            const hide = isF && def.brotherOnly;
            row.classList.toggle('hidden', hide);
            if (hide) {
              chk.checked = false;
              statePerms[def.key] = false;
            }
          }
        }

        function reset() {
          for (const def of PRIVILEGE_DEFS) {
            const chk = inputsByKey.get(def.key);
            if (chk) chk.checked = false;
            statePerms[def.key] = false;
          }
        }

        setGenero(curGenero);

        const wrap = el(
          'div',
          { style: { display: 'grid', gap: '6px' } },
          el('span', { className: 'field-label', text: 'Privilegios asignados (opcional)' }),
          el('p', {
            className: 'field-hint',
            style: { margin: 0, fontSize: '0.78rem' },
            text: 'Tú eres el único administrador total. Cualquier cambio hecho con estos privilegios quedará pendiente hasta tu confirmación.',
          }),
          listNode
        );

        return {
          node: wrap,
          setGenero,
          reset,
          getValue: () => normalizeUserPermissions(statePerms, curGenero, 'member'),
        };
      }

      let newGenero = 'M';
      const genderHint = el('p', {
        className: 'field-hint',
        style: { margin: '0' },
        text: 'Los hombres pueden capitanear salidas (y reportar su territorio) y recibir privilegios de organización.',
      });

      const btnGenM = el('button', {
        type: 'button',
        className: 'choice-chip is-active',
        ariaPressed: 'true',
        text: 'Hombre',
      });
      const btnGenF = el('button', {
        type: 'button',
        className: 'choice-chip',
        ariaPressed: 'false',
        text: 'Mujer',
      });

      const newPrivilegesEditor = createPrivilegesEditor({
        initialPermisos: {},
        genero: 'M',
        idPrefix: 'new-user-perm',
      });

      function setNewGenero(next) {
        newGenero = next === 'F' ? 'F' : 'M';
        const isF = newGenero === 'F';
        btnGenM.classList.toggle('is-active', !isF);
        btnGenM.setAttribute('aria-pressed', String(!isF));
        btnGenF.classList.toggle('is-active', isF);
        btnGenF.setAttribute('aria-pressed', String(isF));
        if (isF) {
          genderHint.textContent =
            'Las cuentas de hermanas quedan disponibles para interpretación LSCh y asignaciones generales (y pueden recibir permiso para proponer fichas sordas si deseas).';
        } else {
          genderHint.textContent =
            'Los hombres pueden capitanear salidas (y reportar su territorio) y recibir privilegios de organización.';
        }
        newPrivilegesEditor.setGenero(newGenero);
      }

      btnGenM.addEventListener('click', () => setNewGenero('M'));
      btnGenF.addEventListener('click', () => setNewGenero('F'));
      const newGeneroRow = el('div', { className: 'choice-chips', role: 'group', ariaLabel: 'Sexo de la cuenta' }, btnGenM, btnGenF);

      const btnCreateUser = el('button', {
        type: 'button',
        className: 'btn btn-secondary btn-sm',
        text: 'Crear cuenta',
        onClick: async () => {
          userFormMsg.className = 'alert hidden';
          const nombre = inNewNombre.value.trim();
          const apellido = inNewApellido.value.trim();
          const password = inNewPwd.value;
          if (!nombre || !apellido || password.length < 6) {
            userFormMsg.className = 'alert alert-error';
            userFormMsg.textContent = 'Ingresa nombre, apellido y una contraseña de al menos 6 caracteres.';
            return;
          }
          btnCreateUser.disabled = true;
          btnCreateUser.textContent = 'Creando…';
          try {
            await createAdminUser({
              token: state.auth.token,
              nombre,
              apellido,
              password,
              genero: newGenero,
              permisos: newPrivilegesEditor.getValue(),
            });
            inNewNombre.value = '';
            inNewApellido.value = '';
            inNewPwd.value = '';
            newPrivilegesEditor.reset();
            setNewGenero('M');
            userFormMsg.className = 'alert alert-info';
            userFormMsg.textContent = `Cuenta creada para ${nombre} ${apellido}.`;
            showToast(`Cuenta de ${nombre} ${apellido} creada.`, 'success');
            syncRemoteDataFromCloud({ forceReload: true }).catch(() => {});
            loadUsersList();
            loadAuditHistory();
          } catch (err) {
            userFormMsg.className = 'alert alert-error';
            userFormMsg.textContent = err.message || 'No se pudo crear la cuenta.';
          } finally {
            btnCreateUser.disabled = false;
            btnCreateUser.textContent = 'Crear cuenta';
          }
        },
      });

      function openEditUserModal(targetUser) {
        const isMe = Number(targetUser.id) === Number(state.auth.user?.id);
        let editGenero = normalizeUserGender(targetUser.genero);
        const modalErr = el('div', { className: 'alert alert-error hidden', role: 'alert' });

        const hintEl = el('p', { className: 'field-hint', style: { margin: 0 } });
        const btnM = el('button', {
          type: 'button',
          className: 'choice-chip',
          disabled: isMe,
          text: 'Hombre',
        });
        const btnF = el('button', {
          type: 'button',
          className: 'choice-chip',
          disabled: isMe,
          text: 'Mujer',
        });

        const editPrivilegesEditor = createPrivilegesEditor({
          initialPermisos: targetUser.permisos || {},
          genero: editGenero,
          idPrefix: `edit-user-${targetUser.id}-perm`,
        });

        function applyEditGenero(next) {
          editGenero = next === 'F' ? 'F' : 'M';
          const isF = editGenero === 'F';
          btnM.classList.toggle('is-active', !isF);
          btnM.setAttribute('aria-pressed', String(!isF));
          btnF.classList.toggle('is-active', isF);
          btnF.setAttribute('aria-pressed', String(isF));
          if (isF) {
            hintEl.textContent =
              'Disponible para interpretación LSCh y asignaciones generales; no aparece como capitán de salida ni encargado de territorio.';
          } else {
            hintEl.textContent =
              'Disponible para capitanear salidas (y reportar su territorio), equipo técnico, discursos y recibir privilegios de organización.';
          }
          editPrivilegesEditor.setGenero(editGenero);
        }
        btnM.addEventListener('click', () => applyEditGenero('M'));
        btnF.addEventListener('click', () => applyEditGenero('F'));
        applyEditGenero(editGenero);

        const btnSaveEdit = el('button', {
          type: 'button',
          className: 'btn btn-primary',
          text: 'Guardar privilegios',
          onClick: async () => {
            modalErr.classList.add('hidden');
            btnSaveEdit.disabled = true;
            btnSaveEdit.textContent = 'Guardando…';
            try {
              await updateAdminUser({
                token: state.auth.token,
                userId: targetUser.id,
                genero: editGenero,
                permisos: editPrivilegesEditor.getValue(),
              });
              closeModal();
              showToast(`Privilegios de ${targetUser.fullName} actualizados.`, 'success');
              syncRemoteDataFromCloud({ forceReload: true }).catch(() => {});
              loadUsersList();
              loadAuditHistory();
            } catch (err) {
              modalErr.textContent = err.message || 'No se pudo actualizar la cuenta.';
              modalErr.classList.remove('hidden');
              btnSaveEdit.disabled = false;
              btnSaveEdit.textContent = 'Guardar privilegios';
            }
          },
        });

        openModal({
          title: `Privilegios · ${targetUser.fullName}`,
          size: 'md',
          body: el(
            'div',
            { style: { display: 'grid', gap: '14px' } },
            modalErr,
            el(
              'div',
              { className: 'field' },
              el('label', { className: 'field-label', text: 'Sexo' }),
              el('div', { className: 'choice-chips', role: 'group', ariaLabel: 'Sexo' }, btnM, btnF),
              hintEl
            ),
            editPrivilegesEditor.node
          ),
          footer: el(
            'div',
            { className: 'row-actions', style: { justifyContent: 'flex-end', width: '100%' } },
            el('button', { type: 'button', className: 'btn btn-outline', text: 'Cancelar', onClick: () => closeModal() }),
            btnSaveEdit
          ),
        });
      }

      async function loadUsersList() {
        clearNode(usersBox);
        usersBox.appendChild(el('p', { className: 'field-hint', style: { margin: 0 }, text: 'Cargando cuentas…' }));
        try {
          const users = await listAdminUsers(state.auth.token);
          clearNode(usersBox);
          if (!users.length) {
            usersBox.appendChild(el('p', { className: 'field-hint', style: { margin: 0 }, text: 'No hay cuentas registradas.' }));
            return;
          }
          usersBox.appendChild(
            el(
              'ul',
              { className: 'activity-list' },
              users.map((u) => {
                const isMe = Number(u.id) === Number(state.auth.user?.id);
                const gLabel = getGenderLabel(u.genero);
                const isFemale = normalizeUserGender(u.genero) === 'F';
                const privFull = getUserPrivilegeLabels(u, { short: false });
                const privShort = getUserPrivilegeLabels(u, { short: true });
                return el(
                  'li',
                  { className: 'activity-item' },
                  el(
                    'div',
                    { style: { display: 'flex', alignItems: 'center', gap: '10px', minWidth: 0 } },
                    createUserAvatarNode(resolveAssignedUser({ usuarioId: u.id, name: u.fullName }), 'sm'),
                    el(
                      'div',
                      { style: { minWidth: 0 } },
                      el('strong', { style: { fontSize: '0.88rem' }, text: `${u.fullName}${isMe ? ' (Tú)' : ''}` }),
                      el('div', {
                        className: 'activity-meta',
                        text: `${gLabel} · ${privFull.length ? privFull.join(', ') : 'Solo consulta'}`,
                      })
                    )
                  ),
                  el(
                    'div',
                    { className: 'row-actions', style: { flexWrap: 'wrap' } },
                    createBadge(gLabel, isFemale ? 'badge-neutral' : 'badge-info'),
                    u.role === 'admin'
                      ? createBadge('Admin principal', 'badge-success')
                      : privShort.length
                        ? privShort.map((lbl) => createBadge(lbl, 'badge-warning'))
                        : createBadge('Consulta', 'badge-neutral'),
                    !isMe
                      ? el('button', {
                          type: 'button',
                          className: 'btn btn-outline btn-xs',
                          text: 'Privilegios',
                          title: 'Asignar o quitar privilegios de esta cuenta',
                          onClick: () => openEditUserModal(u),
                        })
                      : null,
                    !isMe && u.canResetOriginal
                      ? el('button', {
                          type: 'button',
                          className: 'btn btn-secondary btn-xs',
                          text: 'Restablecer clave',
                          title: 'Volver a la contraseña inicial sin ver su contraseña actual',
                          onClick: () => {
                            openConfirmModal({
                              title: 'Restablecer a contraseña original',
                              message: `¿Restablecer la contraseña de ${u.fullName} a su clave inicial? Para cuidar su privacidad no se muestra su contraseña actual; simplemente volverá a la original y se cerrarán sus sesiones anteriores.`,
                              confirmLabel: 'Restablecer a clave original',
                              onConfirm: async () => {
                                userResetNotice.className = 'alert hidden';
                                try {
                                  const res = await resetAdminUserPassword({
                                    token: state.auth.token,
                                    userId: u.id,
                                  });
                                  userResetNotice.className = 'alert alert-info';
                                  userResetNotice.textContent = `Contraseña de ${res.fullName} restablecida a su clave original (${res.restoredPassword}). Sus sesiones anteriores fueron cerradas.`;
                                  showToast(`Contraseña de ${res.fullName} restablecida a la original.`, 'success');
                                  loadAuditHistory();
                                } catch (err) {
                                  showToast(err.message || 'No se pudo restablecer la contraseña.', 'error');
                                }
                              },
                            });
                          },
                        })
                      : null,
                    !isMe
                      ? el('button', {
                          type: 'button',
                          className: 'btn btn-outline btn-xs',
                          text: 'Eliminar',
                          onClick: () => {
                            openConfirmModal({
                              title: 'Eliminar cuenta de usuario',
                              message: `¿Seguro que deseas eliminar la cuenta de ${u.fullName}?`,
                              confirmLabel: 'Eliminar cuenta',
                              danger: true,
                              onConfirm: async () => {
                                try {
                                  await deleteAdminUser({ token: state.auth.token, userId: u.id });
                                  showToast(`Cuenta de ${u.fullName} eliminada.`, 'info');
                                  syncRemoteDataFromCloud({ forceReload: true }).catch(() => {});
                                  loadUsersList();
                                  loadAuditHistory();
                                } catch (err) {
                                  showToast(err.message, 'error');
                                }
                              },
                            });
                          },
                        })
                      : null
                  )
                );
              })
            )
          );
        } catch (err) {
          clearNode(usersBox);
          usersBox.appendChild(el('p', { className: 'field-hint', style: { margin: 0 }, text: err.message }));
        }
      }

      const auditBox = el('div', { style: { display: 'grid', gap: '8px' } });
      async function loadAuditHistory() {
        clearNode(auditBox);
        auditBox.appendChild(el('p', { className: 'field-hint', style: { margin: 0 }, text: 'Cargando bitácora…' }));
        try {
          const items = await fetchAdminAuditLog(state.auth.token);
          clearNode(auditBox);
          if (!items.length) {
            auditBox.appendChild(el('p', { className: 'field-hint', style: { margin: 0 }, text: 'Sin eventos recientes.' }));
            return;
          }
          auditBox.appendChild(
            el(
              'ul',
              { className: 'activity-list' },
              items.slice(0, 10).map((item) =>
                el(
                  'li',
                  { className: 'activity-item' },
                  el(
                    'div',
                    {},
                    el('strong', { style: { fontSize: '0.86rem' }, text: item.details || item.action }),
                    el('div', { className: 'activity-meta', text: `${item.actor} · ${formatDateTime(item.created_at)}` })
                  ),
                  createBadge(
                    item.action === 'change_group_code' ||
                      item.action === 'change_password' ||
                      item.action === 'reset_user_password'
                      ? 'Seguridad'
                      : item.action === 'create_proposal'
                        ? 'Propuesta'
                        : item.action === 'approve_proposal'
                          ? 'Confirmado'
                          : item.action === 'reject_proposal'
                            ? 'Rechazado'
                            : item.action === 'user_signin' ||
                                item.action === 'create_user' ||
                                item.action === 'update_user' ||
                                item.action === 'delete_user'
                              ? 'Cuenta'
                              : 'D1',
                    item.action === 'change_group_code' ||
                      item.action === 'change_password' ||
                      item.action === 'reset_user_password'
                      ? 'badge-warning'
                      : item.action === 'create_proposal'
                        ? 'badge-info'
                        : item.action === 'reject_proposal'
                          ? 'badge-neutral'
                          : 'badge-success'
                  )
                )
              )
            )
          );
        } catch (err) {
          clearNode(auditBox);
          auditBox.appendChild(el('p', { className: 'field-hint', style: { margin: 0 }, text: err.message }));
        }
      }

      syncCard = el(
        'section',
        { className: 'card' },
        el(
          'div',
          { className: 'card-header' },
          el(
            'div',
            {},
            el('h2', { className: 'card-title', text: 'Seguridad, cuentas y Cloudflare D1' }),
            el('p', {
              className: 'card-subtitle',
              text: `api.senasosorno.cl · Guardado automático · Rev. ${meta.revision || state.cloudSync.revision || 1}`,
            })
          ),
          el(
            'div',
            { className: 'row-actions', style: { flexWrap: 'wrap' } },
            el('button', {
              type: 'button',
              className: `btn ${Number(meta.pending_proposals || 0) > 0 ? 'btn-primary' : 'btn-outline'} btn-xs`,
              text:
                Number(meta.pending_proposals || 0) > 0
                  ? `Por confirmar (${Number(meta.pending_proposals)})`
                  : 'Por confirmar',
              onClick: () => {
                openProposalsInboxModal({ onResolved: rerender });
              },
            }),
            el('button', {
              type: 'button',
              className: 'btn btn-outline btn-xs',
              text: 'Mi cuenta y foto',
              onClick: () => {
                openAccountSettingsModal({
                  onUpdated: () => {
                    if (refreshMetaUi) refreshMetaUi();
                    loadUsersList();
                  },
                });
              },
            }),
            el('button', {
              type: 'button',
              className: 'btn btn-secondary btn-xs',
              text: 'Sincronizar ahora',
              onClick: async () => {
                try {
                  await syncRemoteDataFromCloud({ forceReload: true });
                  showToast('Datos actualizados desde Cloudflare D1.', 'success');
                  await rerender();
                } catch (err) {
                  showToast(err.message, 'error');
                }
              },
            })
          )
        ),
        el(
          'div',
          { className: 'card-body', style: { display: 'grid', gap: '16px' } },
          el(
            'div',
            { className: 'form-section', style: { margin: 0 } },
            el('h3', { className: 'form-section-title', text: 'Clave de acceso para invitados' }),
            el('p', {
              className: 'field-hint',
              style: { margin: '0 0 8px' },
              text: 'Permite a los hermanos consultar fichas, programas y territorios sin crear cuenta.',
            }),
            codeMsg,
            el('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap' } }, codeInput, btnShowCode),
            el(
              'label',
              { className: 'checkbox-row', for: 'admin-revoke-sessions', style: { marginTop: '8px' } },
              chkRevoke,
              el('span', { text: 'Cerrar sesiones de invitados en otros teléfonos (pedirá la nueva clave)' })
            ),
            el('div', { style: { marginTop: '10px' } }, btnUpdateCode)
          ),
          el(
            'div',
            { className: 'form-section', style: { margin: 0 } },
            el('h3', { className: 'form-section-title', text: 'Cuentas registradas' }),
            userResetNotice,
            usersBox,
            el(
              'details',
              { className: 'helper-details', style: { marginTop: '10px' } },
              el('summary', { text: '+ Crear nueva cuenta de usuario' }),
              el(
                'div',
                { style: { display: 'grid', gap: '8px', marginTop: '10px' } },
                userFormMsg,
                el('div', { className: 'access-name-grid' }, inNewNombre, inNewApellido),
                el('div', { style: { display: 'grid', gap: '6px' } }, newGeneroRow, genderHint),
                el('div', { style: { display: 'flex', gap: '8px' } }, inNewPwd, btnToggleNewPwd),
                newPrivilegesEditor.node,
                el('div', { style: { display: 'flex', justifyContent: 'flex-end' } }, btnCreateUser)
              )
            )
          ),
          el(
            'div',
            { className: 'form-section', style: { margin: 0 } },
            el('h3', { className: 'form-section-title', text: 'Actividad reciente en la nube' }),
            auditBox
          )
        )
      );
      loadUsersList();
      loadAuditHistory();
    } else {
      syncCard = el(
        'section',
        { className: 'card' },
        el(
          'div',
          { className: 'card-header' },
          el('h2', { className: 'card-title', text: 'Base local de desarrollo' })
        ),
        el(
          'div',
          { className: 'card-body' },
          el('p', {
            className: 'field-hint',
            style: { margin: 0 },
            text: 'Estás usando datos locales en modo desarrollo. En senasosorno.cl se conecta automáticamente a Cloudflare D1.',
          })
        )
      );
    }

    container.appendChild(el('div', { className: 'grid-2', style: { marginTop: '20px' } }, categoriesCard, syncCard));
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
      errorBox.textContent = 'Selecciona primero un archivo .json exportado por Señas Osorno.';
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

  const currentPlatform = detectClientPlatform();
  const isInstalledNow = isRunningInsideInstalledApp();
  const updateAvailableNow = isAppUpdateAvailable();
  const installedVerNow = getInstalledAppVersion();
  const appsDownloadCard = el(
    'section',
    { className: 'card', style: { marginTop: '20px' } },
    el(
      'div',
      { className: 'card-header' },
      el(
        'div',
        {},
        el('h2', {
          className: 'card-title',
          text: isInstalledNow && updateAvailableNow ? 'Actualización disponible' : 'Instalar o descargar aplicación',
        }),
        el('p', {
          className: 'card-subtitle',
          text: isInstalledNow
            ? updateAvailableNow
              ? 'Hay una versión más reciente disponible para tu dispositivo.'
              : `Tu app está al día${installedVerNow ? ` (v${installedVerNow})` : ''}. También puedes descargarla para otros dispositivos.`
            : 'Instaladores nativos y acceso directo en pantalla completa conectados en vivo a senasosorno.cl.',
        })
      )
    ),
    el(
      'div',
      { className: 'card-body', style: { display: 'flex', gap: '10px', flexWrap: 'wrap' } },
      ...APP_DOWNLOAD_LIST.map((item) => {
        const isCurrentHere = item.id === currentPlatform;
        const isUpdateHere = Boolean(isInstalledNow && isCurrentHere && item.installMode === 'download' && updateAvailableNow);
        const isUpToDateHere = Boolean(isInstalledNow && isCurrentHere && item.installMode === 'download' && !updateAvailableNow);
        return el(
          'button',
          {
            type: 'button',
            className: isUpdateHere
              ? 'btn btn-update-highlight btn-sm'
              : isCurrentHere && !isUpToDateHere
                ? 'btn btn-primary btn-sm'
                : 'btn btn-outline btn-sm',
            title: isUpdateHere && item.updateHint ? item.updateHint : item.hint,
            onClick: () => triggerAppDownload(item, { isUpdate: isUpdateHere }),
          },
          icon(item.installMode === 'ios-guide' ? 'smartphone' : 'download', { size: 15 }),
          el('span', {
            text: isUpdateHere
              ? `Actualizar ${item.osLabel} (${item.latestVersion ? `v${item.latestVersion}` : item.ext})`
              : isUpToDateHere
                ? `${item.osLabel} al día${installedVerNow ? ` (v${installedVerNow})` : ''}`
                : `${item.osLabel} (${item.ext})`,
          })
        );
      })
    )
  );

  container.appendChild(appsDownloadCard);
  container.appendChild(previewCard);
}
