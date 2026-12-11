/**
 * Autenticación exclusiva de administrador (@KuyenDev) y publicación atómica
 * directa a GitHub (Git Data API) sin servidor intermedio.
 */

export const GITHUB_CONFIG = Object.freeze({
  owner: 'KuyenDev',
  repo: 'senasconecta',
  branch: 'main',
  allowedLogin: 'kuyendev',
  apiBase: 'https://api.github.com',
  repoHtmlUrl: 'https://github.com/KuyenDev/senasconecta',
  createTokenUrl: 'https://github.com/settings/personal-access-tokens/new',
});

const SESSION_KEY = 'senasconecta_gh_session_v1';

function getSafeStorage(kind) {
  try {
    if (typeof window === 'undefined') return null;
    const store = kind === 'local' ? window.localStorage : window.sessionStorage;
    return store || null;
  } catch {
    return null;
  }
}

export function loadStoredAuthSession() {
  for (const kind of ['session', 'local']) {
    const store = getSafeStorage(kind);
    if (!store) continue;
    try {
      const raw = store.getItem(SESSION_KEY);
      if (!raw) continue;
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed.token === 'string' && parsed.token.trim()) {
        return {
          token: parsed.token.trim(),
          remember: kind === 'local',
          cachedUser: parsed.user || null,
        };
      }
    } catch {
      // Ignorar sesión dañada
    }
  }
  return null;
}

export function saveAuthSession({ token, user, remember = false }) {
  clearStoredAuthSession();
  const target = getSafeStorage(remember ? 'local' : 'session');
  if (!target) return;
  try {
    target.setItem(
      SESSION_KEY,
      JSON.stringify({
        token: String(token || '').trim(),
        user: user || null,
        savedAt: new Date().toISOString(),
      })
    );
  } catch {
    // Storage lleno o bloqueado por privacidad
  }
}

export function clearStoredAuthSession() {
  for (const kind of ['session', 'local']) {
    const store = getSafeStorage(kind);
    if (!store) continue;
    try {
      store.removeItem(SESSION_KEY);
    } catch {
      // Ignorar
    }
  }
}

async function githubRequest(path, { token = '', method = 'GET', body = null } = {}) {
  const url = path.startsWith('https://') ? path : `${GITHUB_CONFIG.apiBase}${path}`;
  const headers = {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  if (body !== null) {
    headers['Content-Type'] = 'application/json';
  }

  let response;
  try {
    response = await fetch(url, {
      method,
      headers,
      body: body !== null ? JSON.stringify(body) : undefined,
      cache: 'no-store',
    });
  } catch (err) {
    const netErr = new Error(
      'No se pudo conectar con GitHub. Verifica tu conexión a internet e intenta nuevamente.'
    );
    netErr.cause = err;
    netErr.code = 'NETWORK_ERROR';
    throw netErr;
  }

  let data = null;
  const text = await response.text().catch(() => '');
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { message: text };
    }
  }

  if (!response.ok) {
    const apiMessage = data?.message || `HTTP ${response.status}`;
    let friendly = `GitHub respondió con error (${response.status}): ${apiMessage}`;
    if (response.status === 401) {
      friendly = 'Token de GitHub inválido, revocado o expirado. Genera uno nuevo e intenta otra vez.';
    } else if (response.status === 403) {
      friendly =
        'El token no tiene permisos suficientes. Asegúrate de otorgar "Contents: Read and write" en KuyenDev/senasconecta.';
    } else if (response.status === 404) {
      friendly =
        'No se encontró el repositorio KuyenDev/senasconecta o el token no tiene acceso a ese repositorio.';
    } else if (response.status === 409 || response.status === 422) {
      friendly = `Conflicto al actualizar la rama en GitHub: ${apiMessage}`;
    }
    const err = new Error(friendly);
    err.status = response.status;
    err.apiMessage = apiMessage;
    throw err;
  }

  return data;
}

export async function verifyGitHubAdminToken(rawToken) {
  const token = String(rawToken || '').trim();
  if (!token) {
    throw new Error('Ingresa tu token personal de GitHub para iniciar sesión.');
  }

  const user = await githubRequest('/user', { token });
  const login = String(user?.login || '').trim();
  if (!login) {
    throw new Error('No fue posible identificar el usuario asociado a ese token.');
  }

  if (login.toLowerCase() !== GITHUB_CONFIG.allowedLogin) {
    const authErr = new Error(
      `Acceso restringido: iniciaste como @${login}, pero solo la cuenta @${GITHUB_CONFIG.owner} está autorizada para administrar SeñasConecta.`
    );
    authErr.code = 'UNAUTHORIZED_USER';
    throw authErr;
  }

  const repoPath = `/repos/${GITHUB_CONFIG.owner}/${GITHUB_CONFIG.repo}`;
  const repo = await githubRequest(repoPath, { token });

  if (repo?.permissions && repo.permissions.push === false) {
    const permErr = new Error(
      'Tu cuenta @KuyenDev fue validada, pero este token es de solo lectura. Activa el permiso "Contents: Read and write" para poder guardar cambios.'
    );
    permErr.code = 'INSUFFICIENT_PERMISSIONS';
    throw permErr;
  }

  let headSha = null;
  try {
    const refData = await githubRequest(`${repoPath}/git/ref/heads/${GITHUB_CONFIG.branch}`, { token });
    headSha = refData?.object?.sha || null;
  } catch {
    headSha = null;
  }

  return {
    token,
    user: {
      login: user.login,
      name: user.name || user.login,
      avatar_url: user.avatar_url || '',
      html_url: user.html_url || `https://github.com/${user.login}`,
    },
    repo: {
      full_name: repo?.full_name || `${GITHUB_CONFIG.owner}/${GITHUB_CONFIG.repo}`,
      default_branch: repo?.default_branch || GITHUB_CONFIG.branch,
      html_url: repo?.html_url || GITHUB_CONFIG.repoHtmlUrl,
      private: Boolean(repo?.private),
    },
    headSha,
  };
}

export async function fetchLatestHeadSha(token = '') {
  const repoPath = `/repos/${GITHUB_CONFIG.owner}/${GITHUB_CONFIG.repo}`;
  const refData = await githubRequest(`${repoPath}/git/ref/heads/${GITHUB_CONFIG.branch}`, { token });
  return refData?.object?.sha || null;
}

export async function publishFilesToGitHub({
  token,
  files,
  message,
  expectedHeadSha = null,
  force = false,
}) {
  if (!token) {
    throw new Error('Debes iniciar sesión con tu cuenta GitHub (@KuyenDev) para publicar cambios.');
  }
  if (!Array.isArray(files) || !files.length) {
    throw new Error('No hay archivos modificados para publicar.');
  }

  const commitMessage =
    String(message || '').trim() ||
    `Actualizar datos territoriales desde SeñasConecta (${new Date().toISOString().slice(0, 10)})`;

  const repoPath = `/repos/${GITHUB_CONFIG.owner}/${GITHUB_CONFIG.repo}`;
  const refPath = `${repoPath}/git/ref/heads/${GITHUB_CONFIG.branch}`;

  // 1. Verificar HEAD actual en main
  const refData = await githubRequest(refPath, { token });
  const currentHeadSha = refData?.object?.sha;
  if (!currentHeadSha) {
    throw new Error('No se pudo obtener la referencia actual de la rama main.');
  }

  if (expectedHeadSha && currentHeadSha !== expectedHeadSha && !force) {
    const conflictErr = new Error(
      'GitHub recibió otros cambios mientras estabas editando. Puedes recargar los datos más recientes o confirmar la publicación sobre el estado actual.'
    );
    conflictErr.code = 'REMOTE_CONFLICT';
    conflictErr.remoteHeadSha = currentHeadSha;
    throw conflictErr;
  }

  // 2. Obtener árbol base del último commit
  const commitData = await githubRequest(`${repoPath}/git/commits/${currentHeadSha}`, { token });
  const baseTreeSha = commitData?.tree?.sha;
  if (!baseTreeSha) {
    throw new Error('No se pudo leer el árbol base del commit actual en GitHub.');
  }

  // 3. Crear blobs UTF-8 para todos los archivos en paralelo
  const blobEntries = await Promise.all(
    files.map(async (file) => {
      const blob = await githubRequest(`${repoPath}/git/blobs`, {
        token,
        method: 'POST',
        body: {
          content: String(file.content ?? ''),
          encoding: 'utf-8',
        },
      });
      return {
        path: file.path,
        mode: '100644',
        type: 'blob',
        sha: blob.sha,
      };
    })
  );

  // 4. Crear nuevo tree atómico
  const newTree = await githubRequest(`${repoPath}/git/trees`, {
    token,
    method: 'POST',
    body: {
      base_tree: baseTreeSha,
      tree: blobEntries,
    },
  });

  // 5. Crear commit único
  const newCommit = await githubRequest(`${repoPath}/git/commits`, {
    token,
    method: 'POST',
    body: {
      message: commitMessage,
      tree: newTree.sha,
      parents: [currentHeadSha],
    },
  });

  // 6. Mover la rama main al nuevo commit
  await githubRequest(refPath, {
    token,
    method: 'PATCH',
    body: {
      sha: newCommit.sha,
      force: false,
    },
  });

  return {
    commitSha: newCommit.sha,
    shortSha: String(newCommit.sha).slice(0, 7),
    commitUrl: `${GITHUB_CONFIG.repoHtmlUrl}/commit/${newCommit.sha}`,
    message: commitMessage,
    filesCount: files.length,
    publishedAt: new Date().toISOString(),
  };
}

export async function fetchRecentCommits(token = '', limit = 8) {
  const repoPath = `/repos/${GITHUB_CONFIG.owner}/${GITHUB_CONFIG.repo}`;
  const commits = await githubRequest(
    `${repoPath}/commits?sha=${encodeURIComponent(GITHUB_CONFIG.branch)}&per_page=${Math.min(20, Math.max(1, limit))}`,
    { token }
  );
  if (!Array.isArray(commits)) return [];
  return commits.map((c) => ({
    sha: c.sha || '',
    shortSha: String(c.sha || '').slice(0, 7),
    message: String(c.commit?.message || '').split('\n')[0],
    date: c.commit?.author?.date || c.commit?.committer?.date || '',
    author: c.author?.login || c.commit?.author?.name || 'GitHub',
    htmlUrl: c.html_url || '',
  }));
}

export async function fetchLatestDeployRun(token = '') {
  try {
    const repoPath = `/repos/${GITHUB_CONFIG.owner}/${GITHUB_CONFIG.repo}`;
    const data = await githubRequest(
      `${repoPath}/actions/runs?branch=${encodeURIComponent(GITHUB_CONFIG.branch)}&per_page=1`,
      { token }
    );
    const run = Array.isArray(data?.workflow_runs) ? data.workflow_runs[0] : null;
    if (!run) return null;
    return {
      id: run.id,
      name: run.name || 'GitHub Pages',
      status: run.status || '',
      conclusion: run.conclusion || '',
      htmlUrl: run.html_url || '',
      createdAt: run.created_at || '',
      updatedAt: run.updated_at || '',
    };
  } catch {
    return null;
  }
}

function decodeBase64Utf8(rawBase64) {
  const cleanB64 = String(rawBase64 || '').replace(/\s+/g, '');
  const binary = atob(cleanB64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder('utf-8').decode(bytes);
}

export async function fetchRawJsonFromGitHub(relPath, token = '') {
  const repoPath = `/repos/${GITHUB_CONFIG.owner}/${GITHUB_CONFIG.repo}`;
  const refParam = encodeURIComponent(GITHUB_CONFIG.branch);
  let fileData = null;

  try {
    fileData = await githubRequest(`${repoPath}/contents/${relPath}?ref=${refParam}`, { token });
  } catch (err) {
    // GitHub /contents/ rechaza archivos > 1 MB con 403 ("too_large"): usar Git Blobs API como respaldo
    if (err.status !== 403) throw err;
  }

  if (fileData && typeof fileData.content === 'string' && fileData.content.trim()) {
    return JSON.parse(decodeBase64Utf8(fileData.content));
  }

  let blobSha = fileData?.sha || '';
  if (!blobSha) {
    const slashIdx = relPath.lastIndexOf('/');
    const dirPath = slashIdx >= 0 ? relPath.slice(0, slashIdx) : '';
    const fileName = slashIdx >= 0 ? relPath.slice(slashIdx + 1) : relPath;
    const listing = await githubRequest(`${repoPath}/contents/${dirPath}?ref=${refParam}`, { token });
    const entry = Array.isArray(listing) ? listing.find((item) => item.name === fileName) : null;
    blobSha = entry?.sha || '';
  }
  if (!blobSha) return null;

  const blob = await githubRequest(`${repoPath}/git/blobs/${blobSha}`, { token });
  if (!blob || typeof blob.content !== 'string' || !blob.content.trim()) return null;
  return JSON.parse(decodeBase64Utf8(blob.content));
}
