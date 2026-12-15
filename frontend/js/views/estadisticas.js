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
      { className: 'cong-summary-ribbon', ariaLabel: 'Resumen estadístico' },
      el(
        'div',
        { className: 'cong-metrics-inline' },
        el('span', {}, el('strong', { text: String(total) }), ' personas'),
        el('span', {}, el('strong', { text: `${est.confirmados || 0}` }), ` confirmados (${pct(est.confirmados)})`),
        el('span', {}, el('strong', { text: String(pendientesTotales) }), ' pendientes'),
        el('span', {}, el('strong', { text: `${cob.con_gps || 0}` }), ` con GPS (${pct(cob.con_gps)})`),
        el('span', {}, el('strong', { text: String(cob.visitados_90d || 0) }), ' visitados 90d'),
        el('span', {}, el('strong', { text: String(cob.con_sector || 0) }), ' con sector'),
        el('span', {}, el('strong', { text: String(cob.con_telefono || 0) }), ' con teléfono'),
        el('span', {}, el('strong', { text: String(cob.territorios_activos || 0) }), ' zonas en mapa')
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
          el('h2', { className: 'card-title', text: 'Comunicación y LSCh' }),
          el('p', {
            className: 'card-subtitle',
            text: 'Porcentajes calculados solo sobre fichas con dato informado.',
          })
        )
      ),
      el(
        'div',
        { className: 'card-body' },
        el(
          'div',
          { className: 'grid-3', style: { marginBottom: '20px' } },
          renderCommunicationMetricCard('Utiliza LSCh', comm.usa_lsch),
          renderCommunicationMetricCard('Prefiere escrita', comm.prefiere_escrita),
          renderCommunicationMetricCard('Requiere intérprete', comm.necesita_interpretacion)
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
