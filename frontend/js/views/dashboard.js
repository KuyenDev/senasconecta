/**
 * Vista de Inicio (SeñasConecta — Grupo Señas Osorno):
 * Diseño ligero, visual e inmediato: buscador directo, tarjetas de acceso a módulos,
 * indicadores discretos clicables y resumen equilibrado sin saturación.
 */

import { apiFetch } from '../api.js';
import { renderHorizontalBarChart } from '../charts.js';
import {
  createStatusChip,
  openPersonDetailModal,
  renderEmptyState,
  renderLoading,
} from '../components.js';
import { getInitials, icon } from '../icons.js';
import { renderPendingProposalsBanner } from '../proposalsPanel.js';
import { state } from '../state.js';
import { renderUserChip } from '../userDirectory.js';
import {
  clearNode,
  el,
  formatDate,
  fullName,
} from '../utils.js';

let adminModalsPromise = null;
function loadAdminModals() {
  if (!adminModalsPromise) {
    adminModalsPromise = import('../adminModals.js').catch((err) => {
      adminModalsPromise = null;
      throw err;
    });
  }
  return adminModalsPromise;
}

export async function renderDashboardView(container, { navigateTo }) {
  const isAdmin = Boolean(state.auth?.isAdmin && !state.previewMode);
  clearNode(container);
  container.appendChild(renderLoading('Cargando inicio…'));

  let data;
  let congs = [];
  let salidasRes = { programadas: [], proxima: null };
  let reunionesRes = { programadas: [], proxima: null };
  try {
    const [dashRes, congRes, salRes, reuRes] = await Promise.all([
      apiFetch('/api/dashboard'),
      apiFetch('/api/congregaciones?resumen=1').catch(() => ({ items: [] })),
      apiFetch('/api/salidas').catch(() => ({ programadas: [], proxima: null })),
      apiFetch('/api/reuniones').catch(() => ({ programadas: [], proxima: null })),
    ]);
    data = dashRes;
    congs = congRes.items || [];
    salidasRes = salRes || { programadas: [], proxima: null };
    reunionesRes = reuRes || { programadas: [], proxima: null };
  } catch (err) {
    clearNode(container);
    container.appendChild(
      el('div', { className: 'alert alert-error', role: 'alert', text: err.message })
    );
    return;
  }

  clearNode(container);
  const r = data.resumen || {};
  const totalTerrCong = congs.reduce((acc, c) => acc + (c.resumen?.total_territorios || c.territorios?.length || 0), 0);
  const rerender = () => renderDashboardView(container, { navigateTo });

  // 1. Cabecera ligera: buscador directo + acciones esenciales
  const quickSearchInput = el('input', {
    type: 'search',
    className: 'home-search-input',
    placeholder: 'Buscar persona, calle o sector…',
    ariaLabel: 'Buscar persona, calle o sector',
  });

  const searchForm = el(
    'form',
    {
      className: 'home-search-form',
      onSubmit: (ev) => {
        ev.preventDefault();
        const q = quickSearchInput.value.trim();
        state.personasFilterPreset = q ? { q } : null;
        navigateTo('personas');
      },
    },
    icon('search', { size: 18, className: 'home-search-icon' }),
    quickSearchInput
  );

  const heroActions = el(
    'div',
    { className: 'home-hero-actions' },
    isAdmin
      ? el(
          'button',
          {
            type: 'button',
            className: 'btn btn-primary btn-sm',
            onClick: async () => {
              const { openPersonFormModal } = await loadAdminModals();
              openPersonFormModal({ onSaved: rerender });
            },
          },
          icon('plus', { size: 15 }),
          el('span', { text: 'Nueva persona' })
        )
      : el(
          'button',
          {
            type: 'button',
            className: 'btn btn-primary btn-sm',
            onClick: () => navigateTo('mapa'),
          },
          icon('map', { size: 15 }),
          el('span', { text: 'Ver mapa' })
        ),
    isAdmin
      ? el(
          'button',
          {
            type: 'button',
            className: 'btn btn-outline btn-sm',
            title: 'Agregar nueva localidad',
            onClick: async () => {
              const { openLocalidadFormModal } = await loadAdminModals();
              openLocalidadFormModal({ onSaved: rerender });
            },
          },
          icon('building', { size: 15 }),
          el('span', { className: 'hide-xs', text: 'Localidad' })
        )
      : null,
    isAdmin
      ? el(
          'button',
          {
            type: 'button',
            className: 'btn btn-outline btn-sm',
            title: 'Imprimir directorio completo',
            onClick: async () => {
              const [{ openPrintTerritorySheet }, all] = await Promise.all([
                loadAdminModals(),
                apiFetch('/api/personas?page=1&limit=1000&sort=localidad&order=asc'),
              ]);
              openPrintTerritorySheet({
                title: 'Directorio completo del territorio',
                subtitle: state.meta?.grupo || 'Grupo Señas Osorno',
                personas: all.items || [],
              });
            },
          },
          icon('printer', { size: 15 }),
          el('span', { className: 'hide-xs', text: 'Imprimir' })
        )
      : null,
    isAdmin
      ? el(
          'button',
          {
            type: 'button',
            className: 'btn btn-outline btn-sm',
            title: 'Importar datos o revisar duplicados',
            onClick: () => navigateTo('respaldos'),
          },
          icon('download', { size: 15 }),
          el('span', { className: 'hide-xs', text: 'Datos' })
        )
      : null
  );

  // 2. Tarjetas de acceso rápido a los 4 módulos principales de terreno
  const proxSalida = salidasRes.proxima || null;
  const programadasCount = (salidasRes.programadas || []).length;
  const proxReunion = reunionesRes.proxima || null;
  const reunionesCount = (reunionesRes.programadas || []).length;

  const nextOutingBanner = proxSalida
    ? el(
        'section',
        { className: 'home-next-outing', ariaLabel: 'Próxima salida de predicación' },
        el(
          'div',
          { className: 'home-next-outing-info' },
          el('span', { className: 'outing-featured-kicker', text: 'Próxima predicación' }),
          el(
            'div',
            { className: 'home-next-outing-main' },
            el('strong', { text: `${formatDate(proxSalida.fecha)} · ${proxSalida.hora}` }),
            proxSalida.encargado || proxSalida.encargado_usuario_id
              ? renderUserChip({ usuarioId: proxSalida.encargado_usuario_id, name: proxSalida.encargado, size: 'xs', inline: true })
              : null,
            el('span', {
              text: /^\s*(por definir|sin definir|pendiente|a confirmar|por confirmar)\s*$/i.test(proxSalida.punto_encuentro || '')
                ? ' · Punto de salida por definir'
                : ` · ${proxSalida.punto_encuentro}`,
            }),
            proxSalida.tipo === 'zoom_cartas'
              ? el('span', { className: 'text-muted', text: ' · Cartas / llamadas por Zoom' })
              : proxSalida.tipo === 'datos_sordos'
                ? el('span', {
                    className: 'text-muted',
                    text: (proxSalida.personas_visitar || []).length
                      ? ` · Lista de sordos (${proxSalida.personas_visitar.length} a visitar)`
                      : ' · Lista de sordos por definir',
                  })
                : proxSalida.territorio
                  ? el('span', { className: 'text-muted', text: ` · ${proxSalida.territorio.nombre} (${proxSalida.congregacion_nombre})` })
                  : el('span', {
                      className: 'text-muted',
                      text: proxSalida.congregacion_nombre
                        ? ` · ${proxSalida.congregacion_nombre} (territorio por definir)`
                        : ' · Territorio por definir',
                    }),
            proxSalida.notas && proxSalida.tipo !== 'zoom_cartas'
              ? el('span', {
                  className: 'text-muted',
                  text: ` · ${proxSalida.notas.length > 42 ? `${proxSalida.notas.slice(0, 41).trim()}…` : proxSalida.notas}`,
                })
              : null
          )
        ),
        el(
          'div',
          { className: 'row-actions' },
          proxSalida.territorio
            ? el(
                'button',
                {
                  type: 'button',
                  className: 'btn btn-primary btn-xs',
                  onClick: () => {
                    state.predicacionPreset = { salidaId: proxSalida.id };
                    navigateTo('predicacion');
                  },
                },
                icon('map', { size: 13 }),
                el('span', { text: 'Ver territorio' })
              )
            : null,
          el('button', {
            type: 'button',
            className: 'btn btn-outline btn-xs',
            text: 'Ver salidas',
            onClick: () => navigateTo('predicacion'),
          })
        )
      )
    : null;

  const nextReunionBanner = proxReunion
    ? el(
        'section',
        { className: 'home-next-outing', ariaLabel: 'Próxima reunión' },
        el(
          'div',
          { className: 'home-next-outing-info' },
          el('span', { className: 'outing-featured-kicker', text: 'Próxima reunión' }),
          el(
            'div',
            { className: 'home-next-outing-main' },
            el('strong', { text: `${formatDate(proxReunion.fecha)} · ${proxReunion.hora}` }),
            el('span', {
              text:
                proxReunion.modalidad === 'completa_senas'
                  ? ' · 100% en Señas'
                  : proxReunion.modalidad === 'interpretada_los_notros'
                    ? ' · Interpretada (Los Notros)'
                    : proxReunion.modalidad_detalle
                      ? ` · ${proxReunion.modalidad_detalle}`
                      : '',
            }),
            proxReunion.lugar ? el('span', { className: 'text-muted', text: ` · ${proxReunion.lugar}` }) : null
          )
        ),
        el(
          'div',
          { className: 'row-actions' },
          proxReunion.zoom_url
            ? el(
                'a',
                {
                  href: proxReunion.zoom_url,
                  target: '_blank',
                  rel: 'noopener noreferrer',
                  className: 'btn btn-primary btn-xs',
                },
                icon('video', { size: 13 }),
                el('span', { text: 'Zoom' })
              )
            : null,
          el('button', {
            type: 'button',
            className: 'btn btn-outline btn-xs',
            text: 'Ver programa',
            onClick: () => {
              state.predicacionPreset = { section: 'reuniones' };
              navigateTo('predicacion');
            },
          })
        )
      )
    : null;

  const programasSubParts = [];
  if (programadasCount) programasSubParts.push(`${programadasCount} salida${programadasCount > 1 ? 's' : ''}`);
  if (reunionesCount) programasSubParts.push(`${reunionesCount} reunión${reunionesCount > 1 ? 'es' : ''}`);

  const moduleCards = [
    {
      route: 'predicacion',
      iconName: 'compass',
      tone: 'tone-gold',
      count: String(programadasCount + reunionesCount),
      title: 'Programas',
      sub: programasSubParts.length ? programasSubParts.join(' · ') : 'Predicación y reuniones',
    },
    {
      route: 'personas',
      iconName: 'users',
      tone: 'tone-forest',
      count: String(r.total_personas || 0),
      title: 'Personas',
      sub: 'Fichas visuales LSCh',
    },
    {
      route: 'mapa',
      iconName: 'map',
      tone: 'tone-olive',
      count: String(r.con_ubicacion || 0),
      title: 'Mapa',
      sub: 'Pines y rutas GPS',
    },
    {
      route: 'congregaciones',
      iconName: 'grid',
      tone: '',
      count: String(totalTerrCong || congs.length),
      title: 'Manzanas',
      sub: `${congs.length} congregaciones`,
    },
  ];

  const modulesGrid = el(
    'section',
    { className: 'home-module-grid', ariaLabel: 'Accesos principales' },
    moduleCards.map((m) =>
      el(
        'button',
        {
          type: 'button',
          className: 'home-module-card',
          onClick: () => navigateTo(m.route),
        },
        el(
          'div',
          { className: 'home-module-top' },
          el('span', { className: `home-module-icon ${m.tone}`.trim() }, icon(m.iconName, { size: 20 })),
          el('span', { className: 'home-module-count', text: m.count })
        ),
        el(
          'div',
          {},
          el('div', { className: 'home-module-title', text: m.title }),
          el('div', { className: 'home-module-sub', text: m.sub })
        )
      )
    )
  );

  // 3. Cinta compacta de estados e indicadores accionables
  const statusPills = [];
  if (Number(r.confirmados || 0) > 0) {
    statusPills.push({
      dot: 'dot-success',
      count: r.confirmados,
      label: 'Confirmados',
      preset: { estado: 'confirmado' },
    });
  }
  if (Number(r.usan_lsch || 0) > 0) {
    statusPills.push({
      dot: 'dot-info',
      count: r.usan_lsch,
      label: 'Usan LSCh',
      preset: { usa_lsch: '1' },
    });
  }
  if (Number(r.requieren_visita || 0) > 0) {
    statusPills.push({
      dot: 'dot-danger',
      count: r.requieren_visita,
      label: 'Visitar',
      preset: { estado: 'requiere_visita' },
    });
  }
  if (Number(r.por_confirmar || 0) > 0) {
    statusPills.push({
      dot: 'dot-warn',
      count: r.por_confirmar,
      label: 'Por confirmar',
      preset: { estado: 'por_confirmar' },
    });
  }
  if (Number(r.sin_visita_90d || 0) > 0) {
    statusPills.push({
      dot: 'dot-warn',
      count: r.sin_visita_90d,
      label: '+90d sin visita',
      preset: { sin_visita_dias: '90' },
    });
  }
  if (Number(r.sin_ubicacion || 0) > 0) {
    statusPills.push({
      dot: 'dot-muted',
      count: r.sin_ubicacion,
      label: 'Sin GPS',
      preset: { sin_gps: '1' },
    });
  }

  const statusStrip = statusPills.length
    ? el(
        'section',
        { className: 'home-status-strip', ariaLabel: 'Filtros rápidos por estado' },
        statusPills.map((sp) =>
          el(
            'button',
            {
              type: 'button',
              className: 'status-pill-btn',
              onClick: () => {
                state.personasFilterPreset = sp.preset;
                navigateTo('personas');
              },
            },
            el('span', { className: `status-dot ${sp.dot}`, ariaHidden: 'true' }),
            el('strong', { text: String(sp.count) }),
            el('span', { text: sp.label })
          )
        )
      )
    : null;

  // 4. Cuerpo principal equilibrado (2 paneles ligeros)
  let mainBottomSection;
  if (Number(r.total_personas || 0) === 0) {
    mainBottomSection = el(
      'section',
      { className: 'home-panel' },
      renderEmptyState(
        'Sin personas registradas todavía',
        isAdmin ? 'Agrega la primera ficha o importa un archivo.' : 'Aún no hay fichas publicadas.',
        isAdmin
          ? el('button', {
              type: 'button',
              className: 'btn btn-primary btn-sm',
              text: '+ Nueva persona',
              onClick: async () => {
                const { openPersonFormModal } = await loadAdminModals();
                openPersonFormModal({ onSaved: rerender });
              },
            })
          : null
      )
    );
  } else {
    const locPanel = el(
      'section',
      { className: 'home-panel' },
      el(
        'div',
        { className: 'home-panel-head' },
        el('h2', { className: 'home-panel-title', text: 'Por localidad' }),
        el(
          'div',
          { className: 'row-actions' },
          el('button', {
            type: 'button',
            className: 'btn btn-outline btn-xs',
            text: 'Territorio',
            onClick: () => navigateTo('territorio'),
          }),
          el('button', {
            type: 'button',
            className: 'btn btn-outline btn-xs',
            text: 'Estadísticas',
            onClick: () => navigateTo('estadisticas'),
          })
        )
      ),
      renderHorizontalBarChart(data.distribucion_localidades, {
        labelKey: 'localidad_nombre',
        valueKey: 'total',
        emptyText: 'Sin localidades asignadas.',
        goldHighlight: true,
        onItemClick: (item) => {
          state.personasFilterPreset = {
            localidad_id: item.localidad_id === null ? 'none' : String(item.localidad_id),
          };
          navigateTo('personas');
        },
      })
    );

    // Panel de actividad unificado (toggle Actualizados / Agregados)
    let recentMode = 'updated';
    const recentListWrap = el('div');
    const btnTabUpdated = el('button', { type: 'button', className: 'segment-btn is-active', text: 'Actualizados' });
    const btnTabAdded = el('button', { type: 'button', className: 'segment-btn', text: 'Recientes' });

    function renderRecentList() {
      clearNode(recentListWrap);
      btnTabUpdated.classList.toggle('is-active', recentMode === 'updated');
      btnTabAdded.classList.toggle('is-active', recentMode === 'added');

      const items =
        recentMode === 'updated'
          ? data.ultimas_modificaciones || []
          : data.ultimos_agregados || [];

      if (!items.length) {
        recentListWrap.appendChild(el('p', { className: 'field-hint', text: 'Sin movimientos recientes.' }));
        return;
      }

      recentListWrap.appendChild(
        el(
          'ul',
          { className: 'activity-list' },
          items.map((p) => {
            const locText = [p.sector || p.localidad_nombre, p.fecha_dato ? formatDate(p.fecha_dato) : '']
              .filter(Boolean)
              .join(' · ');
            return el(
              'li',
              { className: 'activity-item' },
              el(
                'button',
                {
                  type: 'button',
                  style: {
                    display: 'flex',
                    alignItems: 'center',
                    gap: '10px',
                    background: 'none',
                    border: 0,
                    padding: 0,
                    cursor: 'pointer',
                    textAlign: 'left',
                    minWidth: 0,
                    flex: '1',
                  },
                  onClick: () => openPersonDetailModal(p.id, rerender),
                },
                el('span', {
                  className: `person-avatar tone-${p.estado || 'por_confirmar'}`,
                  style: { width: '34px', height: '34px', fontSize: '0.8rem', borderRadius: '10px' },
                  text: getInitials(p.nombre, p.apellido),
                }),
                el(
                  'div',
                  { style: { minWidth: 0 } },
                  el('div', { className: 'person-card-name', style: { fontSize: '0.92rem' }, text: fullName(p) }),
                  el('div', { className: 'activity-meta', text: locText || p.codigo_interno })
                )
              ),
              el(
                'div',
                { className: 'row-actions' },
                isAdmin
                  ? el(
                      'button',
                      {
                        type: 'button',
                        className: 'icon-action-btn',
                        title: 'Registrar visita',
                        ariaLabel: `Registrar visita para ${fullName(p)}`,
                        onClick: async () => {
                          const { openQuickVisitModal } = await loadAdminModals();
                          openQuickVisitModal(p, { onSaved: rerender });
                        },
                      },
                      icon('calendar', { size: 15 })
                    )
                  : null,
                createStatusChip(p.estado, state.categorias, { compact: true })
              )
            );
          })
        )
      );
    }

    btnTabUpdated.addEventListener('click', () => {
      recentMode = 'updated';
      renderRecentList();
    });
    btnTabAdded.addEventListener('click', () => {
      recentMode = 'added';
      renderRecentList();
    });
    renderRecentList();

    const recentPanel = el(
      'section',
      { className: 'home-panel' },
      el(
        'div',
        { className: 'home-panel-head' },
        el('h2', { className: 'home-panel-title', text: 'Actividad' }),
        el('div', { className: 'segment-control' }, btnTabUpdated, btnTabAdded)
      ),
      recentListWrap
    );

    mainBottomSection = el('div', { className: 'home-section-grid' }, locPanel, recentPanel);
  }

  const pendingProposalsBanner = renderPendingProposalsBanner({ onResolved: rerender });

  container.appendChild(
    el(
      'div',
      { className: 'home-stack' },
      el(
        'div',
        { className: 'home-brand-kicker' },
        el('span', { className: 'home-brand-dot', ariaHidden: 'true' }),
        el('span', { text: 'Señas Osorno · Territorio · Comunicación · Predicación' })
      ),
      el('div', { className: 'home-hero' }, searchForm, heroActions),
      pendingProposalsBanner,
      nextOutingBanner,
      nextReunionBanner,
      modulesGrid,
      statusStrip,
      mainBottomSection
    )
  );
}
