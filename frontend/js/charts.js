/**
 * Visualizaciones estadísticas ligeras y accesibles en SVG/HTML puro para SeñasConecta.
 */

import { el } from './utils.js';

export function renderHorizontalBarChart(items, options = {}) {
  const {
    labelKey = 'label',
    valueKey = 'total',
    emptyText = 'No hay datos registrados todavía.',
    goldHighlight = false,
    onItemClick = null,
  } = options;

  const valid = (items || []).filter((item) => Number(item[valueKey] || 0) > 0);
  if (!valid.length) {
    return el('p', { className: 'field-hint', text: emptyText });
  }

  const maxValue = Math.max(...valid.map((item) => Number(item[valueKey] || 0)), 1);

  return el(
    'div',
    { className: 'chart-bar-list', role: 'list' },
    valid.map((item, idx) => {
      const value = Number(item[valueKey] || 0);
      const pct = Math.max(4, Math.round((value / maxValue) * 100));
      const label = item[labelKey] || 'Sin especificar';

      const labelNode = onItemClick
        ? el(
            'button',
            {
              type: 'button',
              className: 'chart-bar-label',
              style: {
                background: 'transparent',
                border: '0',
                padding: '0',
                textAlign: 'left',
                cursor: 'pointer',
                textDecoration: 'underline',
              },
              onClick: () => onItemClick(item),
            },
            label
          )
        : el('span', { className: 'chart-bar-label', title: label, text: label });

      return el(
        'div',
        { className: 'chart-bar-row', role: 'listitem' },
        labelNode,
        el(
          'div',
          { className: 'chart-bar-track', ariaHidden: 'true' },
          el('div', {
            className: `chart-bar-fill${goldHighlight && idx === 0 ? ' gold' : ''}`,
            style: { width: `${pct}%` },
          })
        ),
        el('span', { className: 'chart-bar-value', text: String(value) })
      );
    })
  );
}

/**
 * Tarjeta visual de proporción con barra gráfica (evita porcentajes engañosos cuando faltan datos).
 */
export function renderCommunicationMetricCard(title, metric) {
  const si = Number(metric?.si || 0);
  const no = Number(metric?.no || 0);
  const sinDato = Number(metric?.sin_dato || 0);
  const conDato = Number(metric?.con_dato || 0);
  const total = Number(metric?.total || 0);

  const hasEnoughData = conDato > 0;
  const pctSi = hasEnoughData ? metric.porcentaje_si_informado : null;
  const wSi = total > 0 ? Math.round((si / total) * 1000) / 10 : 0;
  const wNo = total > 0 ? Math.round((no / total) * 1000) / 10 : 0;
  const wEmpty = Math.max(0, Math.round((100 - wSi - wNo) * 10) / 10);

  return el(
    'div',
    { className: 'territory-card' },
    el(
      'div',
      { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: '8px' } },
      el('h3', { className: 'card-title', style: { fontSize: '0.96rem' }, text: title }),
      hasEnoughData
        ? el('strong', { style: { fontFamily: 'var(--font-serif)', fontSize: '1.12rem', color: 'var(--forest-900)' }, text: `${pctSi}%` })
        : el('span', { className: 'field-hint', text: 'Sin dato' })
    ),
    total === 0
      ? el('p', { className: 'field-hint', text: 'Sin registros.' })
      : [
          el(
            'div',
            { className: 'comm-ratio-bar', ariaHidden: 'true' },
            wSi > 0 ? el('div', { className: 'comm-ratio-si', style: { width: `${wSi}%` } }) : null,
            wNo > 0 ? el('div', { className: 'comm-ratio-no', style: { width: `${wNo}%` } }) : null,
            wEmpty > 0 ? el('div', { className: 'comm-ratio-empty', style: { width: `${wEmpty}%` } }) : null
          ),
          el(
            'div',
            { className: 'comm-ratio-legend' },
            el('span', {}, el('strong', { style: { color: 'var(--forest-900)' }, text: String(si) }), ' Sí'),
            el('span', {}, el('strong', { style: { color: 'var(--gold-700)' }, text: String(no) }), ' No'),
            el('span', {}, el('strong', { text: String(sinDato) }), ' Sin dato')
          ),
        ]
  );
}

