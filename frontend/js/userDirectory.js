/**
 * Directorio de cuentas de usuario y componentes visuales reutilizables:
 * - Resuelve asignaciones por `usuario_id` o por coincidencia sin tildes/mayúsculas del nombre.
 * - Muestra foto de perfil real (o iniciales institucionales) junto al nombre actualizado de la cuenta.
 * - Provee un selector inteligente de usuarios con vista previa del avatar y opción de nombre manual.
 */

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

export function getRegisteredUsers() {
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
  return list.sort((a, b) =>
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

export function createUserAvatarNode(resolved, size = 'sm') {
  const sizeClass = size === 'xs' ? 'is-xs' : size === 'md' ? 'is-md' : 'is-sm';
  if (resolved?.avatarData) {
    return el('img', {
      className: `user-chip-avatar ${sizeClass}`,
      src: resolved.avatarData,
      alt: '',
      draggable: 'false',
    });
  }
  if (resolved?.isLinked) {
    return el('span', {
      className: `user-chip-initials ${sizeClass}`,
      text: resolved.initials || 'SO',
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

  const sizeClass = size === 'xs' ? 'is-xs' : size === 'md' ? 'is-md' : 'is-sm';
  return el(
    'span',
    {
      className: `user-assign-chip ${sizeClass} ${resolved.isLinked ? 'is-linked' : ''} ${inline ? 'is-inline' : ''}`.trim(),
      title: resolved.isLinked ? `Cuenta: ${resolved.displayName}` : resolved.displayName,
    },
    prefix ? el('span', { className: 'user-chip-prefix', text: prefix }) : null,
    createUserAvatarNode(resolved, size),
    el('span', { className: 'user-chip-name', text })
  );
}

export function createUserPicker({
  id = '',
  initialUsuarioId = null,
  initialName = '',
  placeholder = 'Escribir nombre…',
  emptyLabel = 'Sin asignar',
  allowCustom = true,
  compact = false,
  onChange = null,
} = {}) {
  const users = getRegisteredUsers();
  const initialResolved = resolveAssignedUser({ usuarioId: initialUsuarioId, name: initialName });

  const previewHost = el('span', { className: 'user-picker-preview' });
  const selectEl = el(
    'select',
    {
      ...(id ? { id } : {}),
      className: `select ${compact ? 'input-sm' : ''} user-picker-select`.trim(),
      ariaLabel: emptyLabel,
    },
    el('option', { value: '', text: emptyLabel }),
    users.map((u) =>
      el('option', {
        value: `user:${u.id}`,
        text: u.fullName || `${u.nombre || ''} ${u.apellido || ''}`.trim(),
      })
    ),
    allowCustom ? el('option', { value: '__custom__', text: 'Otro nombre (escribir)…' }) : null
  );

  const customInput = el('input', {
    type: 'text',
    className: `input ${compact ? 'input-sm' : ''} user-picker-custom hidden`.trim(),
    placeholder,
    value: !initialResolved.isLinked ? initialResolved.displayName : '',
  });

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
    if (resolved.isLinked && users.some((u) => Number(u.id) === resolved.usuarioId)) {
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
      const found = users.find((u) => Number(u.id) === uid);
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
  };
}
