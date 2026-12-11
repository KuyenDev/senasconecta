/**
 * Vista de Panel Principal (Dashboard) de SeñasConecta:
 * KPIs accionables, atajos rápidos de administración, atención prioritaria y gráficos territoriales.
 */

import {
  openLocalidadFormModal,
  openPersonFormModal,
  openPrintTerritorySheet,
  openQuickVisitModal,
} from '../adminModals.js';
import { apiFetch } from '../api.js';
import { renderHorizontalBarChart } from '../charts.js';
import {
  openPersonDetailModal,
  renderEmptyState,
  renderLoading,
} from '../components.js';
import { state } from '../state.js';
import {
  clearNode,
  createBadge,
  el,
  formatDate,
  formatDateTime,
  fullName,
  getCategoryLabel,
  getStatusBadgeClass,
} from '../utils.js';

export async function renderDashboardView(container, { navigateTo }) {
  const isAdmin = Boolean(state.auth?.isAdmin && !state.previewMode);
  clearNode(container);
  container.appendChild(renderLoading('Cargando resumen territorial…'));

  let data;
  try {
    data = await apiFetch('/api/dashboard');
  } catch (err) {
    clearNode(container);
    container.appendChild(
      el('div', { className: 'alert alert-error', role: 'alert', text: err.message })
    );
    return;
  }

  clearNode(container);
  const r = data.resumen || {};

  const pendientesTotal =
    Number(r.pendientes_actualizacion || 0) +
    Number(r.por_confirmar || 0) +
    Number(r.requieren_visita || 0);

  const rerender = () => renderDashboardView(container, { navigateTo });

  // Barra de acciones rápidas en Modo Administrador
  if (isAdmin) {
    container.appendChild(
      el(
        'section',
        { className: 'admin-quick-strip', ariaLabel: 'Acciones rápidas de administración' },
        el(
          'div',
          { className: 'admin-quick-strip-title' },
          el('strong', { text: 'Panel de gestión rápida' }),
          el('span', { className: 'activity-meta', text: 'Edita en borrador y publica todo junto en GitHub cuando termines' })
        ),
        el(
          'div',
          { className: 'row-actions' },
          el('button', {
            type: 'button',
            className: 'btn btn-primary btn-sm',
            text: '+ Nueva persona',
            onClick: () => openPersonFormModal({ onSaved: rerender }),
          }),
          el('button', {
            type: 'button',
            className: 'btn btn-secondary btn-sm',
            text: '+ Nueva localidad',
            onClick: () => openLocalidadFormModal({ onSaved: rerender }),
          }),
          el('button', {
            type: 'button',
            className: 'btn btn-outline btn-sm',
            text: 'Ubicar en mapa',
            onClick: () => navigateTo('mapa'),
          }),
          el('button', {
            type: 'button',
            className: 'btn btn-outline btn-sm',
            text: 'Territorios y manzanas',
            onClick: () => navigateTo('congregaciones'),
          }),
          el('button', {
            type: 'button',
            className: 'btn btn-outline btn-sm',
            text: 'Importar / Duplicados',
            onClick: () => navigateTo('respaldos'),
          }),
          el('button', {
            type: 'button',
            className: 'btn btn-outline btn-sm',
            text: 'Imprimir directorio',
            onClick: async () => {
              const all = await apiFetch('/api/personas?page=1&limit=1000&sort=localidad&order=asc');
              openPrintTerritorySheet({
                title: 'Directorio completo del territorio',
                subtitle: state.meta?.grupo || 'Grupo Señas Osorno',
                personas: all.items || [],
              });
            },
          })
        )
      )
    );
  }

  const statsGrid = el(
    'section',
    { className: 'stats-grid', ariaLabel: 'Indicadores principales' },
    el(
      'article',
      {
        className: 'stat-card accent-forest stat-clickable',
        onClick: () => navigateTo('personas'),
      },
      el('div', { className: 'stat-label', text: 'Personas registradas' }),
      el('div', { className: 'stat-value', text: String(r.total_personas || 0) }),
      el('div', { className: 'stat-detail', text: `${r.necesitan_interpretacion || 0} requieren interpretación` })
    ),
    el(
      'article',
      {
        className: 'stat-card accent-olive stat-clickable',
        onClick: () => navigateTo('territorio'),
      },
      el('div', { className: 'stat-label', text: 'Localidades y zonas' }),
      el('div', { className: 'stat-value', text: String(r.total_localidades || 0) }),
      el('div', {
        className: 'stat-detail',
        text: `${r.localidades_activas || 0} activas · ${r.total_territorios || 0} límite(s) en mapa`,
      })
    ),
    el(
      'article',
      {
        className: 'stat-card accent-olive stat-clickable',
        onClick: () => {
          state.personasFilterPreset = { usa_lsch: '1' };
          navigateTo('personas');
        },
      },
      el('div', { className: 'stat-label', text: 'Utilizan LSCh' }),
      el('div', { className: 'stat-value', text: String(r.usan_lsch || 0) }),
      el('div', {
        className: 'stat-detail',
        text: `${r.prefieren_escrita || 0} prefieren comunicación escrita`,
      })
    ),
    el(
      'article',
      {
        className: 'stat-card accent-forest stat-clickable',
        onClick: () => {
          state.personasFilterPreset = { estado: 'confirmado' };
          navigateTo('personas');
        },
      },
      el('div', { className: 'stat-label', text: 'Registros confirmados' }),
      el('div', { className: 'stat-value', text: String(r.confirmados || 0) }),
      el('div', { className: 'stat-detail', text: 'Información verificada al día' })
    ),
    el(
      'article',
      {
        className: 'stat-card accent-warn stat-clickable',
        onClick: () => {
          state.personasFilterPreset = { estado: r.requieren_visita ? 'requiere_visita' : 'por_confirmar' };
          navigateTo('personas');
        },
      },
      el('div', { className: 'stat-label', text: 'Pendientes / Seguimiento' }),
      el('div', { className: 'stat-value', text: String(pendientesTotal) }),
      el('div', {
        className: 'stat-detail',
        text: `${r.requieren_visita || 0} visita · ${r.por_confirmar || 0} por confirmar · ${r.pendientes_actualizacion || 0} actualizar`,
      })
    ),
    el(
      'article',
      {
        className: 'stat-card accent-gold stat-clickable',
        onClick: () => navigateTo('mapa'),
      },
      el('div', { className: 'stat-label', text: 'Con ubicación en mapa' }),
      el('div', { className: 'stat-value', text: String(r.con_ubicacion || 0) }),
      el('div', { className: 'stat-detail', text: `de ${r.total_personas || 0} (${r.sin_ubicacion || 0} sin GPS)` })
    )
  );

  container.appendChild(statsGrid);

  // Atención prioritaria compacta
  if (Number(r.total_personas || 0) > 0) {
    const priorityItems = [];
    if (r.requieren_visita > 0) {
      priorityItems.push({
        label: `${r.requieren_visita} ficha(s) marcadas "Requiere visita"`,
        cls: 'badge-info',
        action: () => {
          state.personasFilterPreset = { estado: 'requiere_visita' };
          navigateTo('personas');
        },
      });
    }
    if (r.sin_visita_90d > 0) {
      priorityItems.push({
        label: `${r.sin_visita_90d} sin visita registrada en los últimos 90 días`,
        cls: 'badge-warning',
        action: () => {
          state.personasFilterPreset = { sin_visita_dias: '90' };
          navigateTo('personas');
        },
      });
    }
    if (r.sin_ubicacion > 0) {
      priorityItems.push({
        label: `${r.sin_ubicacion} sin coordenadas GPS en el mapa`,
        cls: 'badge-neutral',
        action: () => {
          state.personasFilterPreset = { sin_gps: '1' };
          navigateTo('personas');
        },
      });
    }

    if (priorityItems.length) {
      container.appendChild(
        el(
          'section',
          { className: 'card', style: { marginBottom: '20px' } },
          el(
            'div',
            { className: 'card-header' },
            el('h2', { className: 'card-title', text: 'Atención territorial prioritaria' }),
            el('span', { className: 'card-subtitle', text: 'Toca un indicador para filtrar las fichas' })
          ),
          el(
            'div',
            { className: 'card-body' },
            el(
              'div',
              { className: 'chip-group' },
              priorityItems.map((item) =>
                el('button', {
                  type: 'button',
                  className: 'chip-btn',
                  text: item.label,
                  onClick: item.action,
                })
              )
            )
          )
        )
      );
    }
  } else {
    container.appendChild(
      el(
        'div',
        { className: 'card' },
        renderEmptyState(
          'Territorio sin personas registradas aún',
          isAdmin
            ? 'Ya puedes comenzar creando fichas directamente desde "+ Nueva persona" o importando un archivo.'
            : 'Aún no hay personas integradas en los datos JSON del Grupo Señas Osorno.',
          el(
            'div',
            { style: { display: 'flex', justifyContent: 'center', gap: '10px', flexWrap: 'wrap' } },
            isAdmin
              ? el('button', {
                  type: 'button',
                  className: 'btn btn-primary',
                  text: '+ Nueva persona',
                  onClick: () => openPersonFormModal({ onSaved: rerender }),
                })
              : null,
            el('button', {
              type: 'button',
              className: 'btn btn-outline',
              text: 'Ver localidades y sectores',
              onClick: () => navigateTo('territorio'),
            })
          )
        )
      )
    );
  }

  const chartsRow = el(
    'div',
    { className: 'grid-2' },
    el(
      'section',
      { className: 'card' },
      el(
        'div',
        { className: 'card-header' },
        el(
          'div',
          {},
          el('h2', { className: 'card-title', text: 'Distribución por localidad' }),
          el('p', { className: 'card-subtitle', text: 'Haz clic en una localidad para filtrar su registro' })
        )
      ),
      el(
        'div',
        { className: 'card-body' },
        renderHorizontalBarChart(data.distribucion_localidades, {
          labelKey: 'localidad_nombre',
          valueKey: 'total',
          emptyText: 'Aún no hay personas asignadas a localidades.',
          goldHighlight: true,
          onItemClick: (item) => {
            state.personasFilterPreset = {
              localidad_id: item.localidad_id === null ? 'none' : String(item.localidad_id),
            };
            navigateTo('personas');
          },
        })
      )
    ),
    el(
      'section',
      { className: 'card' },
      el(
        'div',
        { className: 'card-header' },
        el(
          'div',
          {},
          el('h2', { className: 'card-title', text: 'Estado de los registros' }),
          el('p', { className: 'card-subtitle', text: 'Distribución actual del estado de las fichas acumuladas' })
        )
      ),
      el(
        'div',
        { className: 'card-body' },
        renderHorizontalBarChart(
          (data.distribucion_estados || []).map((item) => ({
            ...item,
            estado_label: getCategoryLabel(state.categorias, 'estado_registro', item.estado, item.estado),
          })),
          {
            labelKey: 'estado_label',
            valueKey: 'total',
            emptyText: 'Aún no hay personas registradas para mostrar estados.',
            onItemClick: (item) => {
              state.personasFilterPreset = { estado: item.estado };
              navigateTo('personas');
            },
          }
        )
      )
    )
  );

  function renderActivityRow(p, metaText) {
    return el(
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
            style: { background: 'none', border: 0, padding: 0, cursor: 'pointer', textAlign: 'left' },
            onClick: () => openPersonDetailModal(p.id, rerender),
          },
          `${fullName(p)} (${p.codigo_interno})`
        ),
        el('div', { className: 'activity-meta', text: metaText })
      ),
      el(
        'div',
        { className: 'row-actions' },
        isAdmin
          ? el('button', {
              type: 'button',
              className: 'btn btn-outline btn-xs',
              text: 'Visita',
              onClick: () => openQuickVisitModal(p, { onSaved: rerender }),
            })
          : null,
        createBadge(
          getCategoryLabel(state.categorias, 'estado_registro', p.estado, p.estado),
          getStatusBadgeClass(p.estado)
        )
      )
    );
  }

  const recentAddedCard = el(
    'section',
    { className: 'card' },
    el(
      'div',
      { className: 'card-header' },
      el('h2', { className: 'card-title', text: 'Últimos registros agregados' }),
      el('button', {
        type: 'button',
        className: 'btn btn-outline btn-xs',
        text: 'Ver todos',
        onClick: () => navigateTo('personas'),
      })
    ),
    el(
      'div',
      { className: 'card-body' },
      data.ultimos_agregados?.length
        ? el(
            'ul',
            { className: 'activity-list' },
            data.ultimos_agregados.map((p) =>
              renderActivityRow(
                p,
                `${p.localidad_nombre || 'Sin localidad'}${p.sector ? ` · ${p.sector}` : ''} · ${formatDateTime(p.fecha_creacion)}`
              )
            )
          )
        : el('p', { className: 'field-hint', text: 'Todavía no se han agregado registros.' })
    )
  );

  const recentModifiedCard = el(
    'section',
    { className: 'card' },
    el(
      'div',
      { className: 'card-header' },
      el('h2', { className: 'card-title', text: 'Últimas modificaciones' })
    ),
    el(
      'div',
      { className: 'card-body' },
      data.ultimas_modificaciones?.length
        ? el(
            'ul',
            { className: 'activity-list' },
            data.ultimas_modificaciones
              .slice(0, 5)
              .map((p) =>
                renderActivityRow(
                  p,
                  `${p.localidad_nombre || 'Sin localidad'}${p.fecha_dato ? ` · Dato ${formatDate(p.fecha_dato)}` : ''} · Act. ${formatDateTime(p.fecha_actualizacion)}`
                )
              )
          )
        : el('p', { className: 'field-hint', text: 'Sin modificaciones recientes.' })
    )
  );

  container.appendChild(chartsRow);
  container.appendChild(el('div', { className: 'grid-2' }, recentAddedCard, recentModifiedCard));
}
