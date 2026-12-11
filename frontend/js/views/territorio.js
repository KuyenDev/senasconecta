/**
 * Vista de Localidades, Sectores y Límites Territoriales (Grupo Señas Osorno):
 * consulta completa, hojas imprimibles y administración integral (crear/editar/eliminar localidades,
 * renombrar/fusionar sectores y administrar polígonos territoriales).
 */

import {
  openDeleteLocalidadModal,
  openLocalidadFormModal,
  openPersonFormModal,
  openPrintTerritorySheet,
  openRenameSectorModal,
  openTerritorioFormModal,
} from '../adminModals.js';
import { apiFetch, refreshReferenceData } from '../api.js';
import {
  closeModal,
  openModal,
  openPersonDetailModal,
  renderEmptyState,
  renderLoading,
  showToast,
} from '../components.js';
import { updateLocalidad, updateTerritorio } from '../dataStore.js';
import { state } from '../state.js';
import {
  clearNode,
  createBadge,
  el,
  fullName,
  getCategoryLabel,
  getStatusBadgeClass,
} from '../utils.js';

export async function renderTerritorioView(container, { navigateTo }) {
  const isAdmin = Boolean(state.auth?.isAdmin && !state.previewMode);
  clearNode(container);

  const contentBox = el('div', { style: { display: 'grid', gap: '20px' } });
  container.appendChild(contentBox);

  async function showLocalidadDetail(locId) {
    openModal({ title: 'Registros asociados a la localidad', body: renderLoading('Cargando detalle…') });
    try {
      const data = await apiFetch(`/api/localidades/${locId}`);
      const loc = data.localidad;
      const sectoresList = loc.sectores || [];
      const sectorNames = sectoresList.map((s) => s.nombre);

      const body = el(
        'div',
        {},
        el(
          'div',
          { className: 'form-section' },
          el('h3', { className: 'form-section-title', text: `${loc.nombre}${loc.region ? ` — ${loc.region}` : ''}` }),
          loc.descripcion ? el('p', { style: { marginBottom: '10px', fontSize: '0.9rem' }, text: loc.descripcion }) : null,
          el(
            'div',
            { className: 'detail-grid' },
            el('div', { className: 'detail-item' }, el('span', { className: 'detail-label', text: 'Personas asociadas' }), el('span', { className: 'detail-val', text: String(data.personas.length) })),
            el('div', { className: 'detail-item' }, el('span', { className: 'detail-label', text: 'Sectores con registros' }), el('span', { className: 'detail-val', text: String(sectoresList.length) })),
            el('div', { className: 'detail-item' }, el('span', { className: 'detail-label', text: 'Sin sector asignado' }), el('span', { className: 'detail-val', text: String(loc.sin_sector_count || 0) }))
          )
        ),
        el(
          'div',
          { className: 'form-section' },
          el('h3', { className: 'form-section-title', text: 'Sectores registrados' }),
          sectoresList.length
            ? el(
                'div',
                { className: 'sector-manage-list' },
                sectoresList.map((sec) =>
                  el(
                    'div',
                    { className: 'sector-manage-row' },
                    el(
                      'button',
                      {
                        type: 'button',
                        className: 'chip-btn',
                        text: `${sec.nombre} (${sec.total})`,
                        onClick: () => {
                          closeModal();
                          state.personasFilterPreset = { localidad_id: String(loc.id), sector: sec.nombre };
                          navigateTo('personas');
                        },
                      }
                    ),
                    el(
                      'div',
                      { className: 'row-actions' },
                      el('button', {
                        type: 'button',
                        className: 'btn btn-outline btn-xs',
                        text: 'Hoja imprimible',
                        onClick: () => {
                          const secPeople = data.personas.filter(
                            (p) => String(p.sector || '').trim().toLowerCase() === sec.nombre.toLowerCase()
                          );
                          openPrintTerritorySheet({
                            title: `${loc.nombre} — ${sec.nombre}`,
                            subtitle: `Territorio de sector (${secPeople.length} personas)`,
                            personas: secPeople,
                          });
                        },
                      }),
                      isAdmin
                        ? el('button', {
                            type: 'button',
                            className: 'btn btn-secondary btn-xs',
                            text: 'Renombrar / Fusionar',
                            onClick: () =>
                              openRenameSectorModal({
                                localidadId: loc.id,
                                localidadNombre: loc.nombre,
                                oldSector: sec.nombre,
                                existingSectors: sectorNames,
                                onSaved: async () => {
                                  await loadAll();
                                  await showLocalidadDetail(loc.id);
                                },
                              }),
                          })
                        : null
                    )
                  )
                )
              )
            : el('p', { className: 'field-hint', text: 'Sin sectores especificados aún en las fichas.' })
        ),
        el(
          'div',
          { className: 'form-section' },
          el('h3', { className: 'form-section-title', text: `Personas en ${loc.nombre} (${data.personas.length})` }),
          data.personas.length
            ? el(
                'ul',
                { className: 'activity-list' },
                data.personas.map((p) =>
                  el(
                    'li',
                    { className: 'activity-item' },
                    el(
                      'div',
                      {},
                      el(
                        'button',
                        {
                          type: 'button',
                          className: 'activity-title',
                          style: { background: 'none', border: 0, padding: 0, cursor: 'pointer', textDecoration: 'underline' },
                          onClick: () => openPersonDetailModal(p.id, () => loadAll()),
                        },
                        `${fullName(p)} (${p.codigo_interno})`
                      ),
                      el('div', { className: 'activity-meta', text: [p.sector || 'Sin sector', p.direccion].filter(Boolean).join(' · ') })
                    ),
                    createBadge(getCategoryLabel(state.categorias, 'estado_registro', p.estado, p.estado), getStatusBadgeClass(p.estado))
                  )
                )
              )
            : el('p', { className: 'field-hint', text: 'No hay personas registradas en esta localidad.' })
        )
      );

      const footer = [
        el('button', {
          type: 'button',
          className: 'btn btn-outline btn-sm',
          text: 'Ver en Personas',
          onClick: () => {
            closeModal();
            state.personasFilterPreset = { localidad_id: String(loc.id) };
            navigateTo('personas');
          },
        }),
        el('button', {
          type: 'button',
          className: 'btn btn-secondary btn-sm',
          text: 'Imprimir hoja de territorio',
          disabled: !data.personas.length,
          onClick: () =>
            openPrintTerritorySheet({
              title: `Localidad ${loc.nombre}`,
              subtitle: loc.region || '',
              personas: data.personas,
            }),
        }),
      ];

      if (isAdmin) {
        footer.push(
          el('button', {
            type: 'button',
            className: 'btn btn-primary btn-sm',
            text: '+ Agregar persona aquí',
            onClick: () =>
              openPersonFormModal({
                presetLocalidadId: loc.id,
                allPersonas: data.personas,
                onSaved: () => loadAll(),
              }),
          })
        );
      }

      openModal({
        title: `Localidad — ${loc.nombre}`,
        size: 'lg',
        body,
        footer,
      });
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  async function loadAll() {
    clearNode(contentBox);
    contentBox.appendChild(renderLoading('Cargando localidades y límites territoriales…'));

    try {
      const [locData, terrData] = await Promise.all([
        apiFetch('/api/localidades?incluir_inactivas=1'),
        apiFetch('/api/territorios?incluir_inactivos=1'),
      ]);
      const items = locData.items || [];
      const territorios = terrData.items || [];
      clearNode(contentBox);

      // Tarjeta 1: Localidades y sectores
      const locCard = el(
        'section',
        { className: 'card' },
        el(
          'div',
          { className: 'card-header' },
          el(
            'div',
            {},
            el('h2', { className: 'card-title', text: `Localidades y sectores (${items.length})` }),
            el('p', {
              className: 'card-subtitle',
              text: isAdmin
                ? 'Crea, edita o reorganiza localidades y renombra o fusiona sectores en lote'
                : 'Consulta las localidades configuradas, sus sectores y registros asociados',
            })
          ),
          isAdmin
            ? el('button', {
                type: 'button',
                className: 'btn btn-primary btn-sm',
                text: '+ Nueva localidad',
                onClick: () => openLocalidadFormModal({ onSaved: loadAll }),
              })
            : null
        ),
        items.length
          ? el(
              'div',
              { className: 'table-wrap' },
              el(
                'table',
                { className: 'data-table' },
                el(
                  'thead',
                  {},
                  el(
                    'tr',
                    {},
                    el('th', { scope: 'col', text: 'Localidad' }),
                    el('th', { scope: 'col', text: 'Sectores' }),
                    el('th', { scope: 'col', text: 'Región / Descripción' }),
                    el('th', { scope: 'col', text: 'Personas' }),
                    el('th', { scope: 'col', text: 'Estado' }),
                    el('th', { scope: 'col', text: 'Acciones' })
                  )
                ),
                el(
                  'tbody',
                  {},
                  items.map((l) =>
                    el(
                      'tr',
                      {},
                      el('td', {}, el('strong', { text: l.nombre })),
                      el(
                        'td',
                        {},
                        l.sectores?.length
                          ? el(
                              'div',
                              { className: 'chip-group' },
                              l.sectores.map((s) =>
                                el('button', {
                                  type: 'button',
                                  className: 'chip-btn chip-xs',
                                  text: `${s.nombre} (${s.total})`,
                                  title: 'Ver personas de este sector',
                                  onClick: () => {
                                    state.personasFilterPreset = { localidad_id: String(l.id), sector: s.nombre };
                                    navigateTo('personas');
                                  },
                                })
                              )
                            )
                          : el('span', { className: 'field-hint', text: 'Sin sectores' })
                      ),
                      el(
                        'td',
                        {},
                        el('div', { text: l.region || '—' }),
                        l.descripcion ? el('div', { className: 'activity-meta', text: l.descripcion }) : null
                      ),
                      el('td', {}, el('strong', { text: String(l.personas_count || 0) })),
                      el('td', {}, createBadge(l.activa ? 'Activa' : 'Inactiva', l.activa ? 'badge-success' : 'badge-neutral')),
                      el(
                        'td',
                        {},
                        el(
                          'div',
                          { className: 'row-actions' },
                          el('button', {
                            type: 'button',
                            className: 'btn btn-outline btn-xs',
                            text: isAdmin ? 'Sectores / Ver' : 'Consultar',
                            onClick: () => showLocalidadDetail(l.id),
                          }),
                          isAdmin
                            ? el('button', {
                                type: 'button',
                                className: 'btn btn-secondary btn-xs',
                                text: 'Editar',
                                onClick: () => openLocalidadFormModal({ localidad: l, onSaved: loadAll }),
                              })
                            : null,
                          isAdmin
                            ? el('button', {
                                type: 'button',
                                className: 'btn btn-outline btn-xs',
                                text: l.activa ? 'Desactivar' : 'Activar',
                                onClick: async () => {
                                  updateLocalidad(l.id, { activa: l.activa ? 0 : 1 });
                                  await refreshReferenceData(false);
                                  showToast(`Localidad "${l.nombre}" ${l.activa ? 'desactivada' : 'activada'}.`, 'info');
                                  await loadAll();
                                },
                              })
                            : null,
                          isAdmin
                            ? el('button', {
                                type: 'button',
                                className: 'btn btn-danger btn-xs',
                                text: 'Eliminar',
                                onClick: () => openDeleteLocalidadModal(l, { onDeleted: loadAll }),
                              })
                            : null
                        )
                      )
                    )
                  )
                )
              )
            )
          : renderEmptyState(
              'No hay localidades creadas',
              'Aún no hay localidades registradas en la base JSON.'
            )
      );

      // Tarjeta 2: Zonas y límites territoriales (polígonos del mapa)
      const terrCard = el(
        'section',
        { className: 'card' },
        el(
          'div',
          { className: 'card-header' },
          el(
            'div',
            {},
            el('h2', { className: 'card-title', text: `Límites y zonas territoriales en mapa (${territorios.length})` }),
            el('p', {
              className: 'card-subtitle',
              text: 'Polígonos geográficos visibles como capa en el Mapa territorial y usados para detectar sectores automáticamente',
            })
          ),
          el(
            'div',
            { className: 'row-actions' },
            el('button', {
              type: 'button',
              className: 'btn btn-secondary btn-sm',
              text: isAdmin ? 'Dibujar zona en el mapa' : 'Ver límites en el mapa',
              onClick: () => {
                if (isAdmin) {
                  state.mapActionPreset = { startDrawZone: true };
                }
                navigateTo('mapa');
              },
            })
          )
        ),
        territorios.length
          ? el(
              'div',
              { className: 'table-wrap' },
              el(
                'table',
                { className: 'data-table' },
                el(
                  'thead',
                  {},
                  el(
                    'tr',
                    {},
                    el('th', { scope: 'col', text: 'Zona / Límite' }),
                    el('th', { scope: 'col', text: 'Localidad / Sector' }),
                    el('th', { scope: 'col', text: 'Personas dentro' }),
                    el('th', { scope: 'col', text: 'Estado' }),
                    el('th', { scope: 'col', text: 'Acciones' })
                  )
                ),
                el(
                  'tbody',
                  {},
                  territorios.map((t) =>
                    el(
                      'tr',
                      {},
                      el(
                        'td',
                        {},
                        el(
                          'div',
                          { style: { display: 'flex', alignItems: 'center', gap: '8px' } },
                          el('span', { className: 'map-legend-dot', style: { background: t.color || '#2b5742' } }),
                          el('strong', { text: t.nombre })
                        ),
                        t.descripcion
                          ? el('div', {
                              className: 'activity-meta',
                              style: { maxWidth: '420px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
                              title: t.descripcion,
                              text: t.descripcion,
                            })
                          : null
                      ),
                      el(
                        'td',
                        {},
                        el('div', { text: t.localidad_nombre || '—' }),
                        t.sector ? el('div', { className: 'activity-meta', text: t.sector }) : null
                      ),
                      el('td', {}, createBadge(`${t.personas_en_poligono || 0} reg.`, 'badge-gold')),
                      el('td', {}, createBadge(t.activo ? 'Visible' : 'Oculta', t.activo ? 'badge-success' : 'badge-neutral')),
                      el(
                        'td',
                        {},
                        el(
                          'div',
                          { className: 'row-actions' },
                          el('button', {
                            type: 'button',
                            className: 'btn btn-outline btn-xs',
                            text: 'Ver en mapa',
                            onClick: () => {
                              state.mapActionPreset = { focusTerritorioId: t.id };
                              navigateTo('mapa');
                            },
                          }),
                          isAdmin
                            ? el('button', {
                                type: 'button',
                                className: 'btn btn-secondary btn-xs',
                                text: 'Editar',
                                onClick: () => openTerritorioFormModal({ territorio: t, onSaved: loadAll }),
                              })
                            : null,
                          isAdmin
                            ? el('button', {
                                type: 'button',
                                className: 'btn btn-outline btn-xs',
                                text: t.activo ? 'Ocultar' : 'Mostrar',
                                onClick: async () => {
                                  updateTerritorio(t.id, { activo: t.activo ? 0 : 1 });
                                  await refreshReferenceData(false);
                                  await loadAll();
                                },
                              })
                            : null
                        )
                      )
                    )
                  )
                )
              )
            )
          : renderEmptyState(
              'Sin límites territoriales cargados',
              isAdmin
                ? 'Puedes dibujar nuevas zonas territoriales directamente sobre el mapa o importar un archivo KML.'
                : 'Aún no hay polígonos territoriales configurados.'
            )
      );

      contentBox.appendChild(locCard);
      contentBox.appendChild(terrCard);
    } catch (err) {
      clearNode(contentBox);
      contentBox.appendChild(el('div', { className: 'alert alert-error', text: err.message }));
    }
  }

  await loadAll();
}
