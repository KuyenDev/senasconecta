/**
 * Panel y modal de Confirmaciones Pendientes (Propuestas de cambio):
 * - Los capitanes de salida y encargados de reuniones envían sus cambios como propuestas.
 * - El administrador revisa cada propuesta visualmente y decide Confirmar y aplicar o Rechazar.
 * - Quienes envían propuestas pueden consultar el estado de sus envíos (Pendiente / Confirmado / Rechazado).
 */

import { syncRemoteDataFromCloud } from './api.js';
import {
  approveProposal,
  fetchProposals,
  isCloudBackendEnabled,
  rejectProposal,
} from './cloudApi.js';
import { closeModal, openModal, showToast } from './components.js';
import { icon } from './icons.js';
import { createNotifyAssignedToggle } from './notifications.js';
import { state } from './state.js';
import { renderUserChip } from './userDirectory.js';
import { clearNode, createBadge, el, formatDate, formatDateTime } from './utils.js';

const TIPO_META = {
  reporte_territorio: { label: 'Territorio', iconName: 'map', badgeClass: 'badge-info' },
  reunion_crear: { label: 'Nueva reunión', iconName: 'calendar', badgeClass: 'badge-info' },
  reunion_editar: { label: 'Editar reunión', iconName: 'edit', badgeClass: 'badge-warning' },
  reunion_eliminar: { label: 'Eliminar reunión', iconName: 'trash', badgeClass: 'badge-danger' },
  reuniones_lote: { label: 'Planilla de reuniones', iconName: 'upload', badgeClass: 'badge-info' },
  salida_crear: { label: 'Nueva predicación', iconName: 'compass', badgeClass: 'badge-info' },
  salida_editar: { label: 'Editar predicación', iconName: 'edit', badgeClass: 'badge-warning' },
  salida_eliminar: { label: 'Eliminar predicación', iconName: 'trash', badgeClass: 'badge-danger' },
  evento_crear: { label: 'Nuevo evento', iconName: 'sparkles', badgeClass: 'badge-info' },
  evento_editar: { label: 'Editar evento', iconName: 'edit', badgeClass: 'badge-warning' },
  evento_eliminar: { label: 'Eliminar evento', iconName: 'trash', badgeClass: 'badge-danger' },
  anuncio_crear: { label: 'Nuevo anuncio', iconName: 'megaphone', badgeClass: 'badge-info' },
  anuncio_editar: { label: 'Editar anuncio', iconName: 'edit', badgeClass: 'badge-warning' },
  anuncio_eliminar: { label: 'Eliminar anuncio', iconName: 'trash', badgeClass: 'badge-danger' },
  persona_crear: { label: 'Nueva ficha sorda', iconName: 'user', badgeClass: 'badge-info' },
  persona_editar: { label: 'Actualizar ficha', iconName: 'edit', badgeClass: 'badge-warning' },
  persona_visita: { label: 'Registrar visita', iconName: 'calendar', badgeClass: 'badge-success' },
};

const ESTADO_META = {
  pendiente: { label: 'Por confirmar', badgeClass: 'badge-warning' },
  aprobada: { label: 'Confirmado ✓', badgeClass: 'badge-success' },
  rechazada: { label: 'Rechazado', badgeClass: 'badge-neutral' },
};

function renderProposalDetails(proposal) {
  const p = proposal.payload || {};

  if (proposal.tipo === 'reporte_territorio') {
    const done = Array.isArray(p.manzanas_completadas) ? p.manzanas_completadas : [];
    const pending = Array.isArray(p.manzanas_pendientes) ? p.manzanas_pendientes : [];
    const isReopen = p.accion === 'reabrir';
    const isFinal = !isReopen && p.estado_territorio === 'completado';

    return el(
      'div',
      { style: { display: 'grid', gap: '8px', marginTop: '8px' } },
      el(
        'div',
        { className: 'outing-pills' },
        createBadge(
          isReopen ? 'Iniciar nueva vuelta' : isFinal ? 'Territorio finalizado' : 'Quedaron manzanas pendientes',
          isReopen ? 'badge-info' : isFinal ? 'badge-success' : 'badge-warning'
        ),
        p.marcar_salida_realizada ? createBadge('También marca salida realizada', 'badge-info') : null,
        p.fecha ? createBadge(`Fecha: ${formatDate(p.fecha)}`, 'badge-neutral') : null
      ),
      done.length
        ? el(
            'div',
            { style: { display: 'flex', flexWrap: 'wrap', gap: '5px', alignItems: 'center' } },
            el('span', { className: 'field-hint', style: { margin: 0, fontWeight: 600 }, text: `Hechas (${done.length}):` }),
            ...done.map((num) => el('span', { className: 'badge badge-success', text: `Mz ${num}` }))
          )
        : null,
      pending.length
        ? el(
            'div',
            { style: { display: 'flex', flexWrap: 'wrap', gap: '5px', alignItems: 'center' } },
            el('span', { className: 'field-hint', style: { margin: 0, fontWeight: 600 }, text: `Faltaron (${pending.length}):` }),
            ...pending.map((num) => el('span', { className: 'badge badge-warning', text: `Mz ${num}` }))
          )
        : null,
      p.notas
        ? el('div', { className: 'detail-note-callout', style: { marginTop: '2px' } }, el('span', { text: p.notas }))
        : null,
      p.foto_grupo_data
        ? el('img', {
            src: p.foto_grupo_data,
            alt: 'Foto del grupo adjunta',
            className: 'outing-group-photo-thumb',
            style: { maxHeight: '180px' },
            draggable: 'false',
          })
        : null
    );
  }

  if (proposal.tipo === 'reunion_crear' || proposal.tipo === 'reunion_editar') {
    const r = p.reunion || {};
    const eq = r.equipo_tecnico || {};
    const rows = [];
    if (r.discurso_orador || r.discurso_tipo) {
      rows.push(`Discurso: ${[r.discurso_tipo, r.discurso_orador, r.discurso_titulo].filter(Boolean).join(' · ')}`);
    }
    if (Array.isArray(r.asignaciones) && r.asignaciones.length) {
      rows.push(
        `Asignaciones: ${r.asignaciones
          .map((a) => `${a.parte}: ${[a.persona, a.ayudante].filter(Boolean).join(' y ')}`)
          .join(', ')}`
      );
    }
    if (Array.isArray(r.interpretes) && r.interpretes.length) {
      rows.push(`Intérpretes: ${r.interpretes.map((i) => `${i.parte}: ${i.persona}`).join(', ')}`);
    }
    const videoZoomName = eq.video || eq.audio_zoom || '';
    const tech = [eq.acomodador ? `Apoyo: ${eq.acomodador}` : '', videoZoomName ? `Video / Zoom: ${videoZoomName}` : ''].filter(Boolean);
    if (tech.length) rows.push(tech.join(' · '));
    if (r.notas) rows.push(`Notas: ${r.notas}`);

    return el(
      'div',
      { style: { display: 'grid', gap: '4px', marginTop: '6px' } },
      el('p', { className: 'field-hint', style: { margin: 0 }, text: proposal.resumen }),
      ...rows.map((txt) => el('div', { className: 'activity-meta', text: txt }))
    );
  }

  if (proposal.tipo === 'reuniones_lote') {
    const list = Array.isArray(p.reuniones) ? p.reuniones : [];
    return el(
      'div',
      { style: { display: 'grid', gap: '6px', marginTop: '6px' } },
      el('p', { className: 'field-hint', style: { margin: 0 }, text: proposal.resumen }),
      el(
        'details',
        { className: 'helper-details' },
        el('summary', { text: `Ver las ${list.length} reuniones incluidas en la planilla` }),
        el(
          'ul',
          { className: 'activity-list', style: { marginTop: '8px' } },
          list.map((r) =>
            el(
              'li',
              { className: 'activity-item' },
              el(
                'div',
                {},
                el('strong', { style: { fontSize: '0.84rem' }, text: `${formatDate(r.fecha)} · ${r.hora || '—'}` }),
                el('div', {
                  className: 'activity-meta',
                  text: [
                    r.modalidad === 'completa_senas' ? '100% en Señas' : 'Interpretada Los Notros',
                    r.discurso_orador ? `Orador: ${r.discurso_orador}` : '',
                    (r.interpretes || []).length ? `${r.interpretes.length} intérprete(s)` : '',
                    (r.asignaciones || []).length ? `${r.asignaciones.length} asignación(es)` : '',
                  ]
                    .filter(Boolean)
                    .join(' · '),
                })
              )
            )
          )
        )
      )
    );
  }

  if (proposal.tipo === 'salida_crear' || proposal.tipo === 'salida_editar') {
    const s = p.salida || {};
    const modeLabel =
      s.tipo === 'zoom_cartas' ? 'Cartas / llamadas Zoom' : s.tipo === 'datos_sordos' ? 'Datos sordos' : 'Censo en auto';
    const estadoBadge = p.solo_foto
      ? createBadge('Foto del grupo', 'badge-info')
      : s.estado === 'realizada'
        ? createBadge('Marcar como realizada', 'badge-success')
        : s.estado === 'cancelada'
          ? createBadge('Cancelada', 'badge-danger')
          : createBadge('Programada', 'badge-info');
    return el(
      'div',
      { style: { display: 'grid', gap: '6px', marginTop: '6px' } },
      el(
        'div',
        { className: 'outing-pills' },
        estadoBadge,
        createBadge(modeLabel, 'badge-neutral'),
        s.punto_encuentro ? createBadge(s.punto_encuentro, 'badge-neutral') : null
      ),
      s.foto_grupo_data
        ? el('img', {
            src: s.foto_grupo_data,
            alt: 'Foto del grupo adjunta',
            className: 'outing-group-photo-thumb',
            style: { maxHeight: '180px' },
            draggable: 'false',
          })
        : null,
      p.notas_reporte
        ? el('div', { className: 'detail-note-callout', style: { margin: 0 } }, el('span', { text: p.notas_reporte }))
        : s.notas
          ? el('div', { className: 'activity-meta', text: s.notas })
          : null
    );
  }

  if (proposal.tipo === 'evento_crear' || proposal.tipo === 'evento_editar') {
    const ev = p.evento || {};
    const tipoLabels = {
      asamblea: 'Asamblea',
      broadcasting: 'Broadcasting',
      conmemoracion: 'Conmemoración',
      reunion_especial: 'Reunión especial',
      convivencia: 'Actividad del grupo',
      otro: 'Evento especial',
    };
    const rows = [];
    if (ev.nombre_asamblea) rows.push(`Asamblea: ${ev.nombre_asamblea}`);
    if (ev.anfitrion_nombre) rows.push(`Casa de: ${ev.anfitrion_nombre}`);
    if (ev.lugar) rows.push(`Lugar: ${ev.lugar}`);
    if (ev.direccion) rows.push(`Dirección: ${ev.direccion}`);
    if (ev.notas) rows.push(`Notas: ${ev.notas}`);
    return el(
      'div',
      { style: { display: 'grid', gap: '6px', marginTop: '6px' } },
      el(
        'div',
        { className: 'outing-pills' },
        createBadge(tipoLabels[ev.tipo] || 'Evento especial', 'badge-info'),
        ev.fecha ? createBadge(ev.fecha_fin ? `${formatDate(ev.fecha)} al ${formatDate(ev.fecha_fin)}` : formatDate(ev.fecha), 'badge-neutral') : null,
        ev.hora ? createBadge(ev.hora, 'badge-neutral') : null
      ),
      ...rows.map((txt) => el('div', { className: 'activity-meta', text: txt }))
    );
  }

  if (proposal.tipo === 'anuncio_crear' || proposal.tipo === 'anuncio_editar') {
    const a = p.anuncio || {};
    return el(
      'div',
      { style: { display: 'grid', gap: '6px', marginTop: '6px' } },
      el(
        'div',
        { className: 'outing-pills' },
        createBadge(a.prioridad === 'urgente' ? 'Urgente' : a.prioridad === 'importante' ? 'Importante' : 'Aviso', a.prioridad === 'urgente' ? 'badge-danger' : a.prioridad === 'importante' ? 'badge-warning' : 'badge-info'),
        a.fijado ? createBadge('Fijado arriba', 'badge-neutral') : null,
        a.expira_en ? createBadge(`Hasta ${formatDate(a.expira_en)}`, 'badge-neutral') : null
      ),
      a.mensaje ? el('div', { className: 'detail-note-callout', style: { margin: 0, whiteSpace: 'pre-line' } }, el('span', { text: a.mensaje })) : null
    );
  }

  if (proposal.tipo === 'persona_crear' || proposal.tipo === 'persona_editar') {
    const per = p.persona || {};
    const lines = [
      per.sector ? `Sector: ${per.sector}` : '',
      per.direccion ? `Dirección: ${per.direccion}` : '',
      per.telefono ? `Teléfono: ${per.telefono}` : '',
      per.disponibilidad ? `Disponibilidad: ${per.disponibilidad}` : '',
      per.observaciones ? `Notas: ${per.observaciones}` : '',
    ].filter(Boolean);
    return el(
      'div',
      { style: { display: 'grid', gap: '4px', marginTop: '6px' } },
      ...lines.map((txt) => el('div', { className: 'activity-meta', text: txt }))
    );
  }

  if (proposal.tipo === 'persona_visita') {
    return el(
      'div',
      { style: { display: 'grid', gap: '4px', marginTop: '6px' } },
      el('div', { className: 'activity-meta', text: `Fecha: ${formatDate(p.fecha_visita)}` }),
      p.nota ? el('div', { className: 'detail-note-callout', style: { margin: 0 } }, el('span', { text: p.nota })) : null,
      p.proxima_accion ? el('div', { className: 'activity-meta', text: `Próxima acción: ${p.proxima_accion}` }) : null
    );
  }

  return proposal.resumen
    ? el('p', { className: 'field-hint', style: { margin: '6px 0 0' }, text: proposal.resumen })
    : null;
}

export async function openProposalsInboxModal({ onResolved = null } = {}) {
  if (!isCloudBackendEnabled() || !state.auth?.token || state.auth?.isGuest) {
    showToast('Inicia sesión con tu cuenta personal para ver propuestas.', 'info');
    return;
  }

  const isAdmin = Boolean(state.auth?.isAdmin && !state.previewMode);
  const bodyHost = el('div', { style: { display: 'grid', gap: '12px' } });
  bodyHost.appendChild(el('p', { className: 'field-hint', style: { margin: 0 }, text: 'Cargando cambios…' }));

  async function renderList() {
    clearNode(bodyHost);
    bodyHost.appendChild(el('p', { className: 'field-hint', style: { margin: 0 }, text: 'Cargando…' }));
    try {
      const { items, pendingCount } = await fetchProposals(state.auth.token);
      if (state.meta) state.meta.pending_proposals = pendingCount;
      clearNode(bodyHost);

      const pending = items.filter((i) => i.estado === 'pendiente');
      const reviewed = items.filter((i) => i.estado !== 'pendiente');

      if (!pending.length) {
        bodyHost.appendChild(
          el('div', {
            className: 'alert alert-info',
            text: isAdmin
              ? 'No hay cambios pendientes de confirmación por ahora.'
              : 'No tienes envíos pendientes de confirmación.',
          })
        );
      } else {
        for (const prop of pending) {
          const meta = TIPO_META[prop.tipo] || { label: prop.tipo, badgeClass: 'badge-neutral' };
          const supportsNotifyToggle =
            ['reunion_crear', 'reunion_editar', 'reuniones_lote', 'salida_crear', 'salida_editar'].includes(prop.tipo) &&
            !prop.payload?.solo_foto;
          const notifyToggle =
            isAdmin && supportsNotifyToggle
              ? createNotifyAssignedToggle({
                  id: `prop-notify-${prop.id}`,
                  checked: prop.payload?.notificar_asignados !== false,
                  label: 'Informar ahora a los involucrados al confirmar',
                  compact: true,
                })
              : null;
          const commentInput = isAdmin
            ? el('input', {
                type: 'text',
                className: 'input input-sm',
                placeholder: 'Nota opcional al confirmar o rechazar…',
              })
            : null;
          const btnApprove = isAdmin
            ? el(
                'button',
                {
                  type: 'button',
                  className: 'btn btn-primary btn-xs',
                  onClick: async () => {
                    btnApprove.disabled = true;
                    btnApprove.textContent = 'Aplicando…';
                    try {
                      const notifyNow = notifyToggle ? notifyToggle.isChecked() : true;
                      await approveProposal({
                        token: state.auth.token,
                        proposalId: prop.id,
                        comentario: commentInput.value.trim(),
                        notifyAssigned: notifyNow,
                      });
                      await syncRemoteDataFromCloud({ forceReload: true });
                      showToast(
                        notifyNow
                          ? `Confirmado y aplicado: ${prop.titulo}`
                          : `Confirmado sin aviso inmediato: ${prop.titulo}`,
                        'success'
                      );
                      await renderList();
                      if (typeof onResolved === 'function') await onResolved();
                    } catch (err) {
                      showToast(err.message || 'No se pudo confirmar el cambio.', 'error');
                      btnApprove.disabled = false;
                      btnApprove.textContent = 'Confirmar y aplicar';
                    }
                  },
                },
                icon('checkCircle', { size: 13 }),
                el('span', { text: 'Confirmar y aplicar' })
              )
            : null;
          const btnReject = isAdmin
            ? el('button', {
                type: 'button',
                className: 'btn btn-outline btn-xs',
                text: 'Rechazar',
                onClick: async () => {
                  btnReject.disabled = true;
                  btnReject.textContent = 'Rechazando…';
                  try {
                    await rejectProposal({
                      token: state.auth.token,
                      proposalId: prop.id,
                      comentario: commentInput.value.trim(),
                    });
                    await syncRemoteDataFromCloud({ forceReload: true }).catch(() => {});
                    showToast(`Propuesta rechazada: ${prop.titulo}`, 'info');
                    await renderList();
                    if (typeof onResolved === 'function') await onResolved();
                  } catch (err) {
                    showToast(err.message || 'No se pudo rechazar.', 'error');
                    btnReject.disabled = false;
                    btnReject.textContent = 'Rechazar';
                  }
                },
              })
            : null;

          bodyHost.appendChild(
            el(
              'article',
              { className: 'form-section', style: { margin: 0, display: 'grid', gap: '8px' } },
              el(
                'div',
                { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '8px', flexWrap: 'wrap' } },
                el(
                  'div',
                  { style: { display: 'grid', gap: '4px' } },
                  el('div', { style: { display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'center' } }, createBadge(meta.label, meta.badgeClass), createBadge('Por confirmar', 'badge-warning')),
                  el('strong', { style: { fontSize: '0.94rem' }, text: prop.titulo })
                ),
                el('span', { className: 'activity-meta', text: formatDateTime(prop.created_at) })
              ),
              el(
                'div',
                { style: { display: 'flex', alignItems: 'center', gap: '6px' } },
                el('span', { className: 'activity-meta', text: 'Enviado por:' }),
                renderUserChip({ usuarioId: prop.autor_usuario_id, name: prop.autor_nombre, size: 'xs' })
              ),
              renderProposalDetails(prop),
              isAdmin
                ? el(
                    'div',
                    { style: { display: 'grid', gap: '8px', marginTop: '4px', paddingTop: '8px', borderTop: '1px solid var(--border-subtle)' } },
                    notifyToggle ? notifyToggle.node : null,
                    commentInput,
                    el('div', { className: 'row-actions', style: { justifyContent: 'flex-end' } }, btnReject, btnApprove)
                  )
                : null
            )
          );
        }
      }

      if (reviewed.length) {
        bodyHost.appendChild(
          el(
            'details',
            { className: 'helper-details' },
            el('summary', { text: `Historial reciente (${reviewed.length})` }),
            el(
              'ul',
              { className: 'activity-list', style: { marginTop: '8px' } },
              reviewed.map((prop) => {
                const st = ESTADO_META[prop.estado] || ESTADO_META.pendiente;
                return el(
                  'li',
                  { className: 'activity-item' },
                  el(
                    'div',
                    {},
                    el('strong', { style: { fontSize: '0.86rem' }, text: prop.titulo }),
                    el('div', {
                      className: 'activity-meta',
                      text: [
                        prop.autor_nombre,
                        prop.reviewed_at ? formatDateTime(prop.reviewed_at) : formatDateTime(prop.created_at),
                        prop.comentario_admin ? `Nota: ${prop.comentario_admin}` : '',
                      ]
                        .filter(Boolean)
                        .join(' · '),
                    })
                  ),
                  createBadge(st.label, st.badgeClass)
                );
              })
            )
          )
        );
      }
    } catch (err) {
      clearNode(bodyHost);
      bodyHost.appendChild(el('div', { className: 'alert alert-error', text: err.message || 'Error al cargar propuestas.' }));
    }
  }

  openModal({
    title: isAdmin ? 'Cambios por confirmar' : 'Mis envíos y confirmaciones',
    size: 'lg',
    body: bodyHost,
    footer: el('button', { type: 'button', className: 'btn btn-outline', text: 'Cerrar', onClick: () => closeModal() }),
  });
  await renderList();
}

/**
 * Renderiza un aviso compacto de cambios pendientes si corresponde (para Inicio y Programas).
 * Para admin aparece si hay > 0 pendientes; para usuarios con cuenta aparece si tienen envíos pendientes.
 */
export function renderPendingProposalsBanner({ onResolved = null, showAlwaysForAdmin = false } = {}) {
  if (!isCloudBackendEnabled() || !state.auth?.token || state.auth?.isGuest || state.previewMode) {
    return null;
  }
  const isAdmin = Boolean(state.auth?.isAdmin);
  const count = Number(state.meta?.pending_proposals || 0);
  if (!count && !showAlwaysForAdmin) {
    return null;
  }

  return el(
    'div',
    {
      className: `alert ${count > 0 ? 'alert-warning' : 'alert-info'}`,
      style: {
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'center',
        gap: '10px',
        flexWrap: 'wrap',
        margin: 0,
      },
    },
    el(
      'div',
      { style: { display: 'flex', alignItems: 'center', gap: '8px' } },
      icon('clock', { size: 16 }),
      el('span', {
        text: isAdmin
          ? count > 0
            ? `Tienes ${count} cambio${count > 1 ? 's' : ''} enviado${count > 1 ? 's' : ''} por hermanos esperando tu confirmación.`
            : 'Sin cambios pendientes de confirmación.'
          : `Tienes ${count} envío${count > 1 ? 's' : ''} esperando confirmación del administrador.`,
      })
    ),
    el('button', {
      type: 'button',
      className: `btn ${count > 0 ? 'btn-primary' : 'btn-outline'} btn-xs`,
      text: isAdmin ? `Revisar (${count})` : 'Ver estado',
      onClick: () => openProposalsInboxModal({ onResolved }),
    })
  );
}
