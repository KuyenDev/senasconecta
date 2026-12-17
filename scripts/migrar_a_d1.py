#!/usr/bin/env python3
"""
Migra el dataset actual de frontend/data/*.json a Cloudflare D1 a través de
https://api.senasosorno.cl usando el token local de `gh auth token` (@KuyenDev),
y verifica de extremo a extremo la seguridad y los conteos resultantes.
"""

from __future__ import annotations

import json
import os
import pathlib
import shutil
import subprocess
import sys

API_BASE = os.environ.get("SENAS_API_BASE", "https://api.senasosorno.cl").rstrip("/")
ROOT = pathlib.Path(__file__).resolve().parent.parent
DATA_DIR = ROOT / "frontend" / "data"
BACKUP_DIR = pathlib.Path.home() / ".config" / "senas-osorno" / "backup-pre-d1"


def get_resolve_args() -> list[str]:
    """Si la caché DNS local aún guarda NXDOMAIN recién creado, resuelve contra 1.1.1.1."""
    try:
        host = API_BASE.split("://", 1)[1].split("/", 1)[0]
        test = subprocess.run(["getent", "hosts", host], capture_output=True, text=True, timeout=5)
        if test.returncode == 0 and test.stdout.strip():
            return []
        dig = subprocess.run(["dig", "@1.1.1.1", "+short", "A", host], capture_output=True, text=True, timeout=5)
        ips = [line.strip() for line in dig.stdout.splitlines() if line.strip() and line.strip()[0].isdigit()]
        if ips:
            return ["--resolve", f"{host}:443:{ips[0]}"]
    except Exception:
        pass
    return []


def curl_json(
    method: str,
    path: str,
    *,
    token: str | None = None,
    payload: dict | None = None,
    extra_headers: dict[str, str] | None = None,
    resolve_args: list[str] | None = None,
) -> tuple[int, dict, dict[str, str]]:
    cmd = ["curl", "-sS", "-D", "-", "-X", method]
    if resolve_args:
        cmd.extend(resolve_args)
    headers = {"Origin": "https://senasosorno.cl"}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    if payload is not None:
        headers["Content-Type"] = "application/json"
    if extra_headers:
        headers.update(extra_headers)
    for k, v in headers.items():
        cmd.extend(["-H", f"{k}: {v}"])
    stdin_bytes = None
    if payload is not None:
        cmd.extend(["--data-binary", "@-"])
        stdin_bytes = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    cmd.append(f"{API_BASE}{path}")
    proc = subprocess.run(cmd, input=stdin_bytes, capture_output=True, timeout=60)
    if proc.returncode != 0:
        raise RuntimeError(f"curl fallo ({proc.returncode}): {proc.stderr.decode('utf-8', 'replace')}")
    raw = proc.stdout
    sep = b"\r\n\r\n"
    idx = raw.find(sep)
    if idx == -1:
        sep = b"\n\n"
        idx = raw.find(sep)
    head_raw = raw[:idx].decode("latin1")
    body_raw = raw[idx + len(sep) :]
    # Si hubo 100 Continue, saltar al siguiente bloque de headers
    while head_raw.startswith("HTTP/") and " 100 " in head_raw.splitlines()[0]:
        idx2 = body_raw.find(sep)
        head_raw = body_raw[:idx2].decode("latin1")
        body_raw = body_raw[idx2 + len(sep) :]
    lines = head_raw.splitlines()
    status = int(lines[0].split()[1])
    resp_headers = {}
    for line in lines[1:]:
        if ":" in line:
            hk, hv = line.split(":", 1)
            resp_headers[hk.strip().lower()] = hv.strip()
    body_text = body_raw.decode("utf-8", "replace").strip()
    body_obj = json.loads(body_text) if body_text else {}
    return status, body_obj, resp_headers


def backup_original_json() -> None:
    BACKUP_DIR.mkdir(parents=True, exist_ok=True)
    os.chmod(BACKUP_DIR, 0o700)
    for src in sorted(DATA_DIR.glob("*.json")):
        dst = BACKUP_DIR / src.name
        shutil.copy2(src, dst)
        os.chmod(dst, 0o600)
    print(f"[backup] Respaldo privado guardado en {BACKUP_DIR}")


def load_local_dataset() -> dict:
    def read_json(name: str, default):
        p = DATA_DIR / name
        if not p.exists():
            return default
        return json.loads(p.read_text(encoding="utf-8"))

    return {
        "categorias": read_json("categorias.json", {}),
        "localidades": read_json("localidades.json", []),
        "personas": read_json("personas.json", []),
        "territorios": read_json("territorios.json", []),
        "congregaciones": read_json("congregaciones_territorios.json", []),
        "salidas": read_json("salidas.json", []),
        "reuniones": read_json("reuniones.json", []),
        "meta": read_json("meta.json", {}),
    }


def main() -> int:
    resolve_args = get_resolve_args()
    if resolve_args:
        print(f"[dns] Usando resolución directa contra 1.1.1.1: {' '.join(resolve_args)}")

    backup_original_json()
    dataset = load_local_dataset()
    expected_personas = len(dataset["personas"])
    expected_congs = len(dataset["congregaciones"])
    expected_cong_terrs = sum(len(c.get("territorios", [])) for c in dataset["congregaciones"])
    expected_manzanas = sum(
        len(t.get("manzanas", []))
        for c in dataset["congregaciones"]
        for t in c.get("territorios", [])
    )
    print(
        f"[local] personas={expected_personas}, localidades={len(dataset['localidades'])}, "
        f"territorios={len(dataset['territorios'])}, congregaciones={expected_congs} "
        f"({expected_cong_terrs} terr., {expected_manzanas} manzanas), "
        f"salidas={len(dataset['salidas'])}, reuniones={len(dataset['reuniones'])}"
    )

    nombre = os.environ.get("SENAS_USER_NOMBRE", "").strip()
    apellido = os.environ.get("SENAS_USER_APELLIDO", "").strip()
    password = os.environ.get("SENAS_USER_PASSWORD", "")
    if not nombre or not apellido or not password:
        raise RuntimeError(
            "Define SENAS_USER_NOMBRE, SENAS_USER_APELLIDO y SENAS_USER_PASSWORD en el entorno para autenticar."
        )

    # 1. Login admin
    st, admin_auth, _ = curl_json(
        "POST",
        "/api/auth/signin",
        payload={"nombre": nombre, "apellido": apellido, "password": password, "remember": False},
        resolve_args=resolve_args,
    )
    assert st == 200 and admin_auth.get("role") == "admin", f"Login admin falló: {st} {admin_auth}"
    admin_token = admin_auth["token"]
    print(f"[auth] Admin autenticado: {admin_auth['user']['fullName']}")

    # 2. Subir dataset completo a D1
    st, save_res, _ = curl_json(
        "PUT",
        "/api/dataset",
        token=admin_token,
        payload={
            "data": dataset,
            "changedCollections": [
                "categorias",
                "localidades",
                "personas",
                "territorios",
                "congregaciones",
                "salidas",
                "reuniones",
                "meta",
            ],
            "message": "Migración inicial completa a Cloudflare D1",
        },
        resolve_args=resolve_args,
    )
    assert st == 200 and save_res.get("ok") is True, f"Migración falló: {st} {save_res}"
    print(f"[d1] Migración completada: revision={save_res['revision']}")

    # 3. Pruebas de seguridad E2E en vivo
    st, _, _ = curl_json("GET", "/api/dataset", resolve_args=resolve_args)
    assert st == 401, f"GET /api/dataset sin token debería ser 401, fue {st}"
    print("[sec] GET /api/dataset sin sesión -> 401 OK")

    st, _, _ = curl_json("POST", "/api/auth/unlock", payload={"code": "0000"}, resolve_args=resolve_args)
    assert st == 401, f"Código incorrecto debería ser 401, fue {st}"
    print("[sec] Código incorrecto -> 401 OK")

    group_code = os.environ.get("SENAS_GROUP_CODE", "").strip()
    if group_code:
        st, member_auth, _ = curl_json("POST", "/api/auth/unlock", payload={"code": group_code}, resolve_args=resolve_args)
        assert st == 200 and member_auth.get("role") == "member", f"Unlock falló: {st} {member_auth}"
        verify_token = member_auth["token"]
        print("[sec] Desbloqueo con código del grupo -> 200 member OK")
    else:
        verify_token = admin_token
        print("[sec] SENAS_GROUP_CODE no definido; verificando dataset con sesión admin.")

    st, remote_ds, hdrs = curl_json("GET", "/api/dataset", token=verify_token, resolve_args=resolve_args)
    assert st == 200, f"GET /api/dataset miembro falló: {st}"
    assert len(remote_ds.get("personas", [])) == expected_personas
    assert len(remote_ds.get("localidades", [])) == len(dataset["localidades"])
    assert len(remote_ds.get("territorios", [])) == len(dataset["territorios"])
    assert len(remote_ds.get("congregaciones", [])) == expected_congs
    got_cong_terrs = sum(len(c.get("territorios", [])) for c in remote_ds.get("congregaciones", []))
    got_manzanas = sum(
        len(t.get("manzanas", []))
        for c in remote_ds.get("congregaciones", [])
        for t in c.get("territorios", [])
    )
    assert got_cong_terrs == expected_cong_terrs
    assert got_manzanas == expected_manzanas
    assert len(remote_ds.get("salidas", [])) == len(dataset["salidas"])
    assert len(remote_ds.get("reuniones", [])) == len(dataset["reuniones"])
    print(
        f"[verify] D1 coincide 100%: {expected_personas} personas, {expected_congs} congregaciones "
        f"({got_cong_terrs} terr., {got_manzanas} manzanas), {len(dataset['salidas'])} salidas."
    )

    etag = hdrs.get("etag")
    assert etag, "Falta ETag en GET /api/dataset"
    st304, _, _ = curl_json(
        "GET",
        "/api/dataset",
        token=verify_token,
        extra_headers={"If-None-Match": etag},
        resolve_args=resolve_args,
    )
    assert st304 == 304, f"Expected 304 for matching ETag {etag}, got {st304}"
    print(f"[perf] Caché ETag ({etag}) -> 304 Not Modified OK")

    if group_code:
        st_put, _, _ = curl_json(
            "PUT", "/api/dataset", token=verify_token, payload={"data": {}}, resolve_args=resolve_args
        )
        assert st_put == 403, f"Miembro no debe poder hacer PUT, fue {st_put}"
        print("[sec] PUT /api/dataset como miembro -> 403 bloqueado OK")

        st_code, _, _ = curl_json(
            "POST",
            "/api/admin/group-code",
            token=verify_token,
            payload={"newCode": "9999"},
            resolve_args=resolve_args,
        )
        assert st_code == 403, f"Miembro no debe poder cambiar código, fue {st_code}"
        print("[sec] POST /api/admin/group-code como miembro -> 403 bloqueado OK")

    st_aud, aud_res, _ = curl_json("GET", "/api/admin/audit", token=admin_token, resolve_args=resolve_args)
    assert st_aud == 200 and len(aud_res.get("items", [])) >= 2, f"Audit falló: {st_aud} {aud_res}"
    print(f"[audit] Bitácora admin OK ({len(aud_res['items'])} registros)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
