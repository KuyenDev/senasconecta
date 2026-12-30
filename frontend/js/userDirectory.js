/**
 * Directorio de cuentas de usuario y componentes visuales reutilizables:
 * - Resuelve asignaciones por `usuario_id` o por coincidencia sin tildes/mayúsculas del nombre.
 * - Muestra foto de perfil real (o iniciales institucionales) junto al nombre actualizado de la cuenta.
 * - Provee un selector inteligente de usuarios con vista previa del avatar y opción de nombre manual.
 */

import { getUiMode } from './accessibility.js';
import { icon } from './icons.js';
import { state } from './state.js';
import { el } from './utils.js';

function normalizeLookupName(value) {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

export function normalizeUserGender(value) {
  const v = normalizeLookupName(value);
  if (v === 'f' || v === 'mujer' || v === 'femenino' || v === 'hermana') {
    return 'F';
  }
  return 'M';
}

export function getGenderLabel(genero) {
  return normalizeUserGender(genero) === 'F' ? 'Mujer' : 'Hombre';
}

const OPEN_TO_SISTERS_PART_RE =
  /\b(interpret\w*|comentar\w*|demostracion\w*|conversacion\w*|revisita\w*|discipul\w*|explica\w*|ayudante|senas|lsch)\b/i;

const BROTHER_ONLY_MEETING_RE =
  /\b(presiden\w*|oracion\w*|discurs\w*|orador\w*|conductor\w*|lector\w*|acomodador\w*|capitan\w*|superintendente|anuncios|necesidades)\b/i;

export function isBrotherOnlyMeetingPart(partText) {
  const clean = normalizeLookupName(partText);
  if (!clean) return false;
  if (OPEN_TO_SISTERS_PART_RE.test(clean)) return false;
  return BROTHER_ONLY_MEETING_RE.test(clean);
}

export const PRIVILEGE_DEFS = [
  {
    key: 'territorios',
    label: 'Encargado de territorios',
    shortLabel: 'Territorios',
    description: 'Reportar territorios completados, manzanas faltantes y abrir Control de territorios.',
    brotherOnly: true,
  },
  {
    key: 'reuniones',
    label: 'Organizar reuniones',
    shortLabel: 'Reuniones',
    description: 'Programar reuniones, asignaciones y subir planillas Excel.',
    brotherOnly: true,
  },
  {
    key: 'predicacion',
    label: 'Organizar predicación',
    shortLabel: 'Predicación',
    description: 'Crear, editar, cambiar modalidad o cancelar salidas de predicación.',
    brotherOnly: true,
  },
  {
    key: 'anuncios',
    label: 'Publicar en el mural',
    shortLabel: 'Mural',
    description: 'Publicar, editar o quitar avisos en el mural de Inicio.',
    brotherOnly: true,
  },
  {
    key: 'personas',
    label: 'Actualizar fichas sordas',
    shortLabel: 'Fichas',
    description: 'Proponer nuevas fichas, editar datos de personas sordas o registrar visitas.',
    brotherOnly: false,
  },
];

export function normalizeUserPermissions(raw, genero = 'M', role = 'member') {
  const isF = normalizeUserGender(genero) === 'F';
  const isAdm = role === 'admin';
  const obj = raw && typeof raw === 'object' ? raw : {};
  const out = {};
  for (const def of PRIVILEGE_DEFS) {
    if (isAdm) {
      out[def.key] = true;
    } else if (isF && def.brotherOnly) {
      out[def.key] = false;
    } else {
      out[def.key] = Boolean(obj[def.key]);
    }
  }
  return out;
}

export function getUserPrivilegeLabels(user, { short = false } = {}) {
  if (!user) return [];
  if (user.role === 'admin') return ['Administrador principal'];
  const perms = normalizeUserPermissions(user.permisos, user.genero, user.role);
  return PRIVILEGE_DEFS.filter((d) => perms[d.key]).map((d) => (short ? d.shortLabel : d.label));
}

export function getCurrentAccountUser() {
  if (!state.auth?.user || state.auth?.isGuest) return null;
  const list = Array.isArray(state.usuarios) ? state.usuarios : [];
  const fromDir = list.find((u) => Number(u.id) === Number(state.auth.user.id));
  const merged = fromDir
    ? {
        ...fromDir,
        ...state.auth.user,
        permisos: fromDir.permisos || state.auth.user.permisos,
      }
    : state.auth.user;
  const genero = normalizeUserGender(merged.genero);
  return {
    ...merged,
    genero,
    permisos: normalizeUserPermissions(merged.permisos, genero, merged.role),
  };
}

export function currentUserHasPrivilege(key) {
  if (state.previewMode) return false;
  if (state.auth?.isAdmin) return true;
  const me = getCurrentAccountUser();
  if (!me) return false;
  const def = PRIVILEGE_DEFS.find((d) => d.key === key);
  if (!def) return false;
  if (def.brotherOnly && me.genero !== 'M') return false;
  return Boolean(me.permisos?.[key]);
}

export function canCurrentUserManageTerritorios() {
  return currentUserHasPrivilege('territorios');
}

export function canCurrentUserManageReuniones() {
  return currentUserHasPrivilege('reuniones');
}

export function canCurrentUserManagePredicacion() {
  return currentUserHasPrivilege('predicacion');
}

export function canCurrentUserManageAnuncios() {
  return currentUserHasPrivilege('anuncios');
}

export function canCurrentUserManagePersonas() {
  return currentUserHasPrivilege('personas');
}

export function isCurrentUserAssigned({ usuarioId = null, name = '' } = {}) {
  if (state.previewMode) return false;
  const me = getCurrentAccountUser();
  if (!me || !me.id) return false;
  if (Number(usuarioId) === Number(me.id)) return true;
  const rawName = String(name ?? '').trim();
  if (!rawName) return false;
  const myKey = normalizeLookupName(me.fullName || `${me.nombre || ''} ${me.apellido || ''}`);
  return myKey !== '' && normalizeLookupName(rawName) === myKey;
}

export function isCurrentUserCaptainOfSalida(salida) {
  if (!salida) return false;
  return isCurrentUserAssigned({
    usuarioId: salida.encargado_usuario_id,
    name: salida.encargado,
  });
}

export function getRegisteredUsers({ gender = null } = {}) {
  const list = Array.isArray(state.usuarios) ? [...state.usuarios] : [];
  // Asegurar que el usuario autenticado actual esté reflejado con su última foto/nombre
  const current = state.auth?.user;
  if (current && current.id) {
    const idx = list.findIndex((u) => Number(u.id) === Number(current.id));
    if (idx !== -1) {
      list[idx] = { ...list[idx], ...current };
    } else {
      list.push(current);
    }
  }
  const normalized = list.map((u) => ({
    ...u,
    genero: normalizeUserGender(u.genero),
  }));
  const filterNorm = gender === 'M' || gender === 'F' ? gender : null;
  const filtered = filterNorm ? normalized.filter((u) => u.genero === filterNorm) : normalized;
  return filtered.sort((a, b) =>
    String(a.fullName || a.nombre || '').localeCompare(String(b.fullName || b.nombre || ''), 'es')
  );
}

export function syncUserInDirectory(updatedUser) {
  if (!updatedUser || !updatedUser.id) return;
  if (!Array.isArray(state.usuarios)) state.usuarios = [];
  const idx = state.usuarios.findIndex((u) => Number(u.id) === Number(updatedUser.id));
  if (idx !== -1) {
    state.usuarios[idx] = { ...state.usuarios[idx], ...updatedUser };
  } else {
    state.usuarios.push(updatedUser);
  }
}

export function resolveAssignedUser({ usuarioId = null, name = '' } = {}) {
  const users = getRegisteredUsers();
  let matched = null;

  const numId = Number(usuarioId);
  if (Number.isInteger(numId) && numId > 0) {
    matched = users.find((u) => Number(u.id) === numId) || null;
  }

  const rawName = String(name ?? '').trim();
  if (!matched && rawName) {
    const targetKey = normalizeLookupName(rawName);
    matched =
      users.find((u) => normalizeLookupName(u.fullName || `${u.nombre || ''} ${u.apellido || ''}`) === targetKey) ||
      null;
  }

  if (matched) {
    const displayName = matched.fullName || `${matched.nombre || ''} ${matched.apellido || ''}`.trim();
    return {
      user: matched,
      usuarioId: Number(matched.id),
      displayName,
      initials: matched.initials || computeFallbackInitials(displayName),
      avatarData: String(matched.avatar_data || ''),
      isLinked: true,
    };
  }

  return {
    user: null,
    usuarioId: null,
    displayName: rawName,
    initials: rawName ? computeFallbackInitials(rawName) : '',
    avatarData: '',
    isLinked: false,
  };
}

function computeFallbackInitials(name) {
  const parts = String(name || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (!parts.length) return 'SO';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

let activeAvatarZoomOverlay = null;

function isDeafVisualModeActive() {
  const mode = getUiMode();
  return mode === 'easy' || mode === 'visual';
}

export function closeUserAvatarZoomModal() {
  if (!activeAvatarZoomOverlay) return;
  const { overlay, onKeyDown } = activeAvatarZoomOverlay;
  activeAvatarZoomOverlay = null;
  document.removeEventListener('keydown', onKeyDown, true);
  overlay.remove();
}

export function openUserAvatarZoomModal(resolved, { prefix = '' } = {}) {
  if (!resolved?.avatarData || typeof document === 'undefined') return;
  closeUserAvatarZoomModal();

  const pureVisual = getUiMode() === 'visual';
  const displayName = String(resolved.displayName || '').trim();
  const cleanPrefix = String(prefix || '').replace(/[:·\s]+$/g, '').trim();

  const closeBtn = el(
    'button',
    {
      type: 'button',
      className: 'avatar-zoom-close',
      ariaLabel: 'Cerrar foto ampliada',
      onClick: (ev) => {
        ev.stopPropagation();
        closeUserAvatarZoomModal();
      },
    },
    el('span', { ariaHidden: 'true', text: '✕' })
  );

  const img = el('img', {
    className: 'avatar-zoom-img',
    src: resolved.avatarData,
    alt: pureVisual ? 'Foto de perfil ampliada' : displayName || 'Foto de perfil ampliada',
    draggable: 'false',
  });

  const caption = !pureVisual && displayName
    ? el(
        'div',
        { className: 'avatar-zoom-caption' },
        cleanPrefix ? el('span', { className: 'avatar-zoom-prefix', text: cleanPrefix }) : null,
        el('strong', { className: 'avatar-zoom-name', text: displayName })
      )
    : null;

  const card = el(
    'div',
    {
      className: `avatar-zoom-card ${pureVisual ? 'is-pure-visual' : ''}`.trim(),
      onClick: (ev) => ev.stopPropagation(),
    },
    closeBtn,
    img,
    caption
  );

  const overlay = el(
    'div',
    {
      id: 'avatar-zoom-overlay',
      className: 'avatar-zoom-backdrop',
      role: 'dialog',
      ariaModal: 'true',
      ariaLabel: pureVisual ? 'Foto ampliada' : `Foto de ${displayName || 'perfil'}`,
      onClick: () => closeUserAvatarZoomModal(),
    },
    card
  );

  const onKeyDown = (ev) => {
    if (ev.key === 'Escape') {
      ev.preventDefault();
      ev.stopPropagation();
      closeUserAvatarZoomModal();
    }
  };

  document.addEventListener('keydown', onKeyDown, true);
  document.body.appendChild(overlay);
  activeAvatarZoomOverlay = { overlay, onKeyDown };
  closeBtn.focus?.();
}

function attachAvatarDoubleTapZoom(node, resolved, { prefix = '' } = {}) {
  if (!node || !resolved?.avatarData) return;
  let lastTapAt = 0;
  let lastOpenedAt = 0;

  const triggerOpen = (ev) => {
    if (!isDeafVisualModeActive()) return false;
    const now = Date.now();
    if (now - lastOpenedAt < 450) return true;
    lastOpenedAt = now;
    lastTapAt = 0;
    ev?.preventDefault?.();
    ev?.stopPropagation?.();
    openUserAvatarZoomModal(resolved, { prefix });
    return true;
  };

  node.addEventListener('click', (ev) => {
    if (!isDeafVisualModeActive()) {
      lastTapAt = 0;
      return;
    }
    const now = Date.now();
    if (lastTapAt && now - lastTapAt <= 420) {
      triggerOpen(ev);
    } else {
      lastTapAt = now;
    }
  });

  node.addEventListener('dblclick', (ev) => {
    triggerOpen(ev);
  });
}

export function createUserAvatarNode(resolved, size = 'sm', { enableDoubleTapZoom = true } = {}) {
  const sizeClass = size === 'xs' ? 'is-xs' : size === 'md' ? 'is-md' : 'is-sm';
  if (resolved?.avatarData) {
    const img = el('img', {
      className: `user-chip-avatar ${sizeClass} has-avatar-photo`,
      src: resolved.avatarData,
      alt: '',
      draggable: 'false',
    });
    if (enableDoubleTapZoom) {
      attachAvatarDoubleTapZoom(img, resolved);
    }
    return img;
  }
  if (resolved?.isLinked || resolved?.displayName) {
    return el('span', {
      className: `user-chip-initials ${sizeClass}`,
      text: resolved.initials || computeFallbackInitials(resolved.displayName),
      ariaHidden: 'true',
    });
  }
  return el('span', { className: `user-chip-icon ${sizeClass}`, ariaHidden: 'true' }, icon('user', { size: size === 'xs' ? 12 : 14 }));
}

export function renderUserChip({
  usuarioId = null,
  name = '',
  size = 'sm',
  prefix = '',
  fallbackText = '',
  inline = false,
} = {}) {
  const resolved = resolveAssignedUser({ usuarioId, name });
  const text = resolved.displayName || fallbackText;
  if (!text) return null;

  const hasPhoto = Boolean(resolved.avatarData);
  const sizeClass = size === 'xs' ? 'is-xs' : size === 'md' ? 'is-md' : 'is-sm';
  const chip = el(
    'span',
    {
      className: `user-assign-chip ${sizeClass} ${resolved.isLinked ? 'is-linked' : ''} ${inline ? 'is-inline' : ''} ${hasPhoto ? 'has-avatar-photo' : ''}`.trim(),
      title: hasPhoto && isDeafVisualModeActive()
        ? `${resolved.displayName} (toca 2 veces la foto para ampliar)`
        : resolved.isLinked
          ? `Cuenta: ${resolved.displayName}`
          : resolved.displayName,
    },
    prefix ? el('span', { className: 'user-chip-prefix', text: prefix }) : null,
    createUserAvatarNode(resolved, size, { enableDoubleTapZoom: false }),
    el('span', { className: 'user-chip-name', text })
  );

  if (hasPhoto) {
    attachAvatarDoubleTapZoom(chip, resolved, { prefix });
  }
  return chip;
}

export function createUserPicker({
  id = '',
  initialUsuarioId = null,
  initialName = '',
  placeholder = 'Escribir nombre…',
  emptyLabel = 'Sin asignar',
  allowCustom = true,
  compact = false,
  genderFilter = null,
  groupByGender = false,
  onChange = null,
} = {}) {
  let activeGenderFilter = genderFilter === 'M' || genderFilter === 'F' ? genderFilter : null;
  const allUsers = getRegisteredUsers();

  const previewHost = el('span', { className: 'user-picker-preview' });
  const selectEl = el('select', {
    ...(id ? { id } : {}),
    className: `select ${compact ? 'input-sm' : ''} user-picker-select`.trim(),
    ariaLabel: emptyLabel,
  });

  const customInput = el('input', {
    type: 'text',
    className: `input ${compact ? 'input-sm' : ''} user-picker-custom hidden`.trim(),
    placeholder,
    value: '',
  });

  function getFilteredUsers() {
    if (!activeGenderFilter) return allUsers;
    return allUsers.filter((u) => normalizeUserGender(u.genero) === activeGenderFilter);
  }

  function rebuildOptions(preserveUserId = null) {
    const currentVal = selectEl.value;
    selectEl.textContent = '';
    selectEl.appendChild(el('option', { value: '', text: emptyLabel }));

    const filtered = getFilteredUsers();
    const filteredIds = new Set(filtered.map((u) => Number(u.id)));

    if (!activeGenderFilter && groupByGender) {
      const men = filtered.filter((u) => normalizeUserGender(u.genero) === 'M');
      const women = filtered.filter((u) => normalizeUserGender(u.genero) === 'F');
      if (men.length && women.length) {
        const gMen = el(
          'optgroup',
          { label: 'Hermanos (hombres)' },
          men.map((u) =>
            el('option', {
              value: `user:${u.id}`,
              text: u.fullName || `${u.nombre || ''} ${u.apellido || ''}`.trim(),
            })
          )
        );
        const gWomen = el(
          'optgroup',
          { label: 'Hermanas (mujeres)' },
          women.map((u) =>
            el('option', {
              value: `user:${u.id}`,
              text: u.fullName || `${u.nombre || ''} ${u.apellido || ''}`.trim(),
            })
          )
        );
        selectEl.appendChild(gMen);
        selectEl.appendChild(gWomen);
      } else {
        for (const u of filtered) {
          selectEl.appendChild(
            el('option', {
              value: `user:${u.id}`,
              text: u.fullName || `${u.nombre || ''} ${u.apellido || ''}`.trim(),
            })
          );
        }
      }
    } else {
      for (const u of filtered) {
        selectEl.appendChild(
          el('option', {
            value: `user:${u.id}`,
            text: u.fullName || `${u.nombre || ''} ${u.apellido || ''}`.trim(),
          })
        );
      }
      if (activeGenderFilter === 'M' && !filtered.length) {
        selectEl.appendChild(el('option', { value: '', text: 'Sin hermanos registrados', disabled: true }));
      }
    }

    // Conservar selección heredada si existía previamente fuera del filtro actual
    const keepId = Number(preserveUserId);
    if (Number.isInteger(keepId) && keepId > 0 && !filteredIds.has(keepId)) {
      const legacy = allUsers.find((u) => Number(u.id) === keepId);
      if (legacy) {
        selectEl.appendChild(
          el('option', {
            value: `user:${legacy.id}`,
            text: `${legacy.fullName || `${legacy.nombre || ''} ${legacy.apellido || ''}`.trim()} (actual)`,
          })
        );
      }
    }

    if (allowCustom) {
      selectEl.appendChild(el('option', { value: '__custom__', text: 'Otro nombre (escribir)…' }));
    }

    if (currentVal && Array.from(selectEl.options).some((opt) => opt.value === currentVal)) {
      selectEl.value = currentVal;
    }
  }

  function updatePreview() {
    previewHost.textContent = '';
    const val = selectEl.value;
    if (val.startsWith('user:')) {
      const uid = Number(val.slice(5));
      const resolved = resolveAssignedUser({ usuarioId: uid });
      previewHost.appendChild(createUserAvatarNode(resolved, compact ? 'xs' : 'sm'));
      previewHost.classList.remove('hidden');
    } else if (val === '__custom__' && customInput.value.trim()) {
      previewHost.appendChild(createUserAvatarNode({ isLinked: false, avatarData: '' }, compact ? 'xs' : 'sm'));
      previewHost.classList.remove('hidden');
    } else {
      previewHost.classList.add('hidden');
    }
  }

  function applyValue({ usuarioId = null, name = '' } = {}, notify = false) {
    const resolved = resolveAssignedUser({ usuarioId, name });
    rebuildOptions(resolved.isLinked ? resolved.usuarioId : null);
    if (resolved.isLinked && allUsers.some((u) => Number(u.id) === resolved.usuarioId)) {
      selectEl.value = `user:${resolved.usuarioId}`;
      customInput.value = '';
      customInput.classList.add('hidden');
    } else if (resolved.displayName && allowCustom) {
      selectEl.value = '__custom__';
      customInput.value = resolved.displayName;
      customInput.classList.remove('hidden');
    } else {
      selectEl.value = '';
      customInput.value = '';
      customInput.classList.add('hidden');
    }
    updatePreview();
    if (notify && typeof onChange === 'function') {
      onChange(getValue());
    }
  }

  function getValue() {
    const val = selectEl.value;
    if (val.startsWith('user:')) {
      const uid = Number(val.slice(5));
      const found = allUsers.find((u) => Number(u.id) === uid);
      return {
        usuario_id: found ? Number(found.id) : null,
        nombre: found ? found.fullName || `${found.nombre || ''} ${found.apellido || ''}`.trim() : '',
      };
    }
    if (val === '__custom__') {
      return {
        usuario_id: null,
        nombre: customInput.value.trim(),
      };
    }
    return { usuario_id: null, nombre: '' };
  }

  function setGenderFilter(nextFilter) {
    const normalized = nextFilter === 'M' || nextFilter === 'F' ? nextFilter : null;
    if (normalized === activeGenderFilter) return;
    const prev = getValue();
    activeGenderFilter = normalized;
    rebuildOptions(prev.usuario_id);
    if (prev.usuario_id) {
      const found = allUsers.find((u) => Number(u.id) === prev.usuario_id);
      if (found && activeGenderFilter && normalizeUserGender(found.genero) !== activeGenderFilter) {
        selectEl.value = '';
        updatePreview();
        if (typeof onChange === 'function') onChange(getValue());
        return;
      }
    }
    updatePreview();
  }

  selectEl.addEventListener('change', () => {
    const isCustom = selectEl.value === '__custom__';
    customInput.classList.toggle('hidden', !isCustom);
    if (isCustom) {
      setTimeout(() => customInput.focus(), 20);
    }
    updatePreview();
    if (typeof onChange === 'function') onChange(getValue());
  });

  customInput.addEventListener('input', () => {
    updatePreview();
    if (typeof onChange === 'function') onChange(getValue());
  });

  applyValue({ usuarioId: initialUsuarioId, name: initialName }, false);

  const node = el(
    'div',
    { className: `user-picker-wrap ${compact ? 'is-compact' : ''}`.trim() },
    el('div', { className: 'user-picker-row' }, previewHost, selectEl),
    customInput
  );

  return {
    node,
    getValue,
    setValue: (next) => applyValue(next, false),
    setGenderFilter,
  };
}
