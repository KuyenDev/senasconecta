/**
 * Vista del módulo de Estadísticas territoriales, cobertura y comunicación (SeñasConecta).
 */

import { apiFetch } from '../api.js';
import { renderCommunicationMetricCard, renderHorizontalBarChart } from '../charts.js';
import { renderEmptyState, renderLoading } from '../components.js';
import { state } from '../state.js';
import { clearNode, el, getCategoryLabel } from '../utils.js';

export async function renderEstadisticasView(container, { navigateTo }) {
  clearNode(container);
  container.appendChild(renderLoading('Calculando estadísticas…'));

  let stats;
  try {
    stats = await apiFetch('/api/estadisticas');
  } catch (err) {
    clearNode(container);
    container.appendChild(el('div', { className: 'alert alert-error', text: err.message }));
    return;
  }

  clearNode(container);

  const total = Number(stats.total_personas || 0);
  const est = stats.estados_registro || {};
  const cob = stats.cobertura || {};
  const pendientesTotales =
    Number(est.pendientes_actualizacion || 0) +
    Number(est.por_confirmar || 0) +
    Number(est.requieren_visita || 0);

  if (total === 0) {
    container.appendChild(
      el(
        'section',
        { className: 'card' },
        renderEmptyState(
          'Aún no hay suficientes registros para generar estadísticas',
          'Cuando integres o agregues personas, aquí verás el desglose por localidad, sectores, cobertura GPS y necesidades de comunicación.',
          el('button', {
            type: 'button',
            className: 'btn btn-outline',
            text: 'Ver localidades y sectores',
            onClick: () => navigateTo('territorio'),
          })
        )
      )
    );
    return;
  }

  const pct = (part) => `${Math.round((Number(part || 0) / total) * 1000) / 10}%`;

  container.appendChild(
    el(
      'section',
      { className: 'stats-grid', ariaLabel: 'Resumen estadístico' },
      el(
        'article',
        { className: 'stat-card accent-forest' },
        el('div', { className: 'stat-label', text: 'Total de personas' }),
        el('div', { className: 'stat-value', text: String(total) }),
        el('div', { className: 'stat-detail', text: 'Base total de registros actuales' })
      ),
      el(
        'article',
        { className: 'stat-card accent-olive' },
        el('div', { className: 'stat-label', text: 'Registros confirmados' }),
        el('div', { className: 'stat-value', text: String(est.confirmados || 0) }),
        el('div', { className: 'stat-detail', text: `${pct(est.confirmados)} del total` })
      ),
      el(
        'article',
        { className: 'stat-card accent-warn' },
        el('div', { className: 'stat-label', text: 'Registros pendientes' }),
        el('div', { className: 'stat-value', text: String(pendientesTotales) }),
        el('div', {
          className: 'stat-detail',
          text: `${est.pendientes_actualizacion || 0} actualizar · ${est.por_confirmar || 0} confirmar · ${est.requieren_visita || 0} visita`,
        })
      ),
      el(
        'article',
        { className: 'stat-card accent-gold' },
        el('div', { className: 'stat-label', text: 'Necesitan interpretación' }),
        el('div', { className: 'stat-value', text: String(stats.comunicacion?.necesita_interpretacion?.si || 0) }),
        el('div', {
          className: 'stat-detail',
          text: `${stats.comunicacion?.necesita_interpretacion?.sin_dato || 0} registros sin dato informado`,
        })
      )
    )
  );

  // Cobertura territorial y calidad de fichas
  container.appendChild(
    el(
      'section',
      { className: 'card', style: { marginBottom: '20px' } },
      el(
        'div',
        { className: 'card-header' },
        el(
          'div',
          {},
          el('h2', { className: 'card-title', text: 'Cobertura territorial y calidad de fichas' }),
          el('p', { className: 'card-subtitle', text: 'Indicadores clave para mantener la base territorial completa y actualizada' })
        )
      ),
      el(
        'div',
        { className: 'card-body' },
        el(
          'div',
          { className: 'detail-grid' },
          el('div', { className: 'detail-item' }, el('span', { className: 'detail-label', text: 'Con ubicación GPS' }), el('span', { className: 'detail-val', text: `${cob.con_gps || 0} / ${total} (${pct(cob.con_gps)})` })),
          el('div', { className: 'detail-item' }, el('span', { className: 'detail-label', text: 'Con sector asignado' }), el('span', { className: 'detail-val', text: `${cob.con_sector || 0} / ${total} (${pct(cob.con_sector)})` })),
          el('div', { className: 'detail-item' }, el('span', { className: 'detail-label', text: 'Visitados (últimos 90 días)' }), el('span', { className: 'detail-val', text: `${cob.visitados_90d || 0} / ${total} (${pct(cob.visitados_90d)})` })),
          el('div', { className: 'detail-item' }, el('span', { className: 'detail-label', text: 'Con teléfono / WhatsApp' }), el('span', { className: 'detail-val', text: `${cob.con_telefono || 0} / ${total}` })),
          el('div', { className: 'detail-item' }, el('span', { className: 'detail-label', text: 'Límites territoriales en mapa' }), el('span', { className: 'detail-val', text: `${cob.territorios_activos || 0} zonas activas` }))
        )
      )
    )
  );

  // Bloque de comunicación
  const comm = stats.comunicacion || {};
  container.appendChild(
    el(
      'section',
      { className: 'card' },
      el(
        'div',
        { className: 'card-header' },
        el(
          'div',
          {},
          el('h2', { className: 'card-title', text: 'Preferencias de comunicación y necesidades de interpretación' }),
          el('p', {
            className: 'card-subtitle',
            text: 'Los porcentajes se muestran exclusivamente sobre los registros con dato informado para evitar interpretaciones erróneas.',
          })
        )
      ),
      el(
        'div',
        { className: 'card-body' },
        el(
          'div',
          { className: 'grid-3', style: { marginBottom: '20px' } },
          renderCommunicationMetricCard('Uso de Lengua de Señas Chilena (LSCh)', comm.usa_lsch),
          renderCommunicationMetricCard('Preferencia de comunicación escrita', comm.prefiere_escrita),
          renderCommunicationMetricCard('Necesidad de interpretación', comm.necesita_interpretacion)
        ),
        el(
          'div',
          { className: 'grid-2' },
          el(
            'div',
            {},
            el('h3', { className: 'card-title', style: { marginBottom: '10px' }, text: 'Medio de comunicación preferido' }),
            renderHorizontalBarChart(
              (comm.medios || []).map((m) => ({
                label:
                  m.clave === 'sin_especificar'
                    ? 'Sin especificar'
                    : getCategoryLabel(state.categorias, 'medio_comunicacion', m.clave, m.clave),
                total: m.total,
              })),
              { goldHighlight: true }
            )
          ),
          el(
            'div',
            {},
            el('h3', { className: 'card-title', style: { marginBottom: '10px' }, text: 'Nivel de LSCh (cuando corresponde)' }),
            renderHorizontalBarChart(
              (comm.niveles_lsch || []).map((n) => ({
                label:
                  n.clave === 'sin_especificar'
                    ? 'Sin especificar'
                    : getCategoryLabel(state.categorias, 'nivel_lsch', n.clave, n.clave),
                total: n.total,
              }))
            )
          )
        )
      )
    )
  );

  // Sectores principales y tabla detallada por localidad
  const locRows = (stats.por_localidad || []).filter((l) => Number(l.total) > 0);
  const topSectoresCard = el(
    'section',
    { className: 'card' },
    el(
      'div',
      { className: 'card-header' },
      el('h2', { className: 'card-title', text: 'Principales sectores registrados' })
    ),
    el(
      'div',
      { className: 'card-body' },
      renderHorizontalBarChart(
        (stats.por_sector || []).map((s) => ({ label: s.clave, total: s.total })),
        {
          emptyText: 'Aún no hay sectores registrados en las fichas.',
          goldHighlight: true,
        }
      )
    )
  );

  const locDetailCard = el(
    'section',
    { className: 'card' },
    el('div', { className: 'card-header' }, el('h2', { className: 'card-title', text: 'Detalle por localidad' })),
    el(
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
            el('th', { scope: 'col', text: 'Total' }),
            el('th', { scope: 'col', text: 'Confirmados' }),
            el('th', { scope: 'col', text: 'Pendientes' }),
            el('th', { scope: 'col', text: 'Con GPS' }),
            el('th', { scope: 'col', text: 'Req. interp.' })
          )
        ),
        el(
          'tbody',
          {},
          locRows.length
            ? locRows.map((l) =>
                el(
                  'tr',
                  {},
                  el('td', { text: l.nombre }),
                  el('td', {}, el('strong', { text: String(l.total) })),
                  el('td', { text: String(l.confirmados || 0) }),
                  el('td', { text: String(l.pendientes || 0) }),
                  el('td', { text: String(l.con_gps || 0) }),
                  el('td', { text: String(l.necesitan_interpretacion || 0) })
                )
              )
            : el('tr', {}, el('td', { colSpan: 6, className: 'field-hint', text: 'Aún no hay localidades con personas asociadas.' }))
        )
      )
    )
  );

  container.appendChild(el('div', { className: 'grid-2' }, topSectoresCard, locDetailCard));
}
