from __future__ import annotations

import hashlib
import json
import secrets
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from django.contrib.auth.models import User

from ..config_loader import DATA_DIR
from ..user_paths import UserPaths

INDEX_PATH = DATA_DIR / "api-key-index.json"


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _hash_key(raw: str) -> str:
    return hashlib.sha256(raw.strip().encode("utf-8")).hexdigest()


def _api_keys_path(paths: UserPaths) -> Path:
    return paths.root / "api-keys.json"


def _read_json(path: Path, default: Any) -> Any:
    if not path.exists():
        return default
    with path.open(encoding="utf-8") as handle:
        return json.load(handle)


def _write_json(path: Path, data: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8") as handle:
        json.dump(data, handle, ensure_ascii=False, indent=2)


def _load_index() -> dict[str, dict[str, Any]]:
    data = _read_json(INDEX_PATH, {})
    return data if isinstance(data, dict) else {}


def _save_index(index: dict[str, dict[str, Any]]) -> None:
    INDEX_PATH.parent.mkdir(parents=True, exist_ok=True)
    with INDEX_PATH.open("w", encoding="utf-8") as handle:
        json.dump(index, handle, ensure_ascii=False, indent=2)


def load_api_keys(paths: UserPaths) -> list[dict[str, Any]]:
    data = _read_json(_api_keys_path(paths), [])
    return data if isinstance(data, list) else []


def save_api_keys(paths: UserPaths, keys: list[dict[str, Any]]) -> None:
    _write_json(_api_keys_path(paths), keys)


def public_key_record(record: dict[str, Any]) -> dict[str, Any]:
    out: dict[str, Any] = {
        "id": record.get("id"),
        "label": record.get("label") or "CI/CD",
        "prefix": record.get("prefix") or "",
        "created_at": record.get("created_at"),
        "last_used_at": record.get("last_used_at"),
    }
    key = record.get("key")
    if isinstance(key, str) and key.strip():
        out["key"] = key.strip()
    return out


def list_api_keys_public(paths: UserPaths) -> list[dict[str, Any]]:
    return [public_key_record(item) for item in load_api_keys(paths)]


def create_api_key(user: User, paths: UserPaths, *, label: str = "CI/CD") -> tuple[str, dict[str, Any]]:
    key_id = f"key-{uuid.uuid4().hex[:8]}"
    secret = secrets.token_urlsafe(24)
    raw = f"blt_{user.pk}_{secret}"
    record = {
        "id": key_id,
        "label": (label or "CI/CD").strip() or "CI/CD",
        "prefix": raw[:16],
        "key": raw,
        "hash": _hash_key(raw),
        "created_at": _now_iso(),
        "last_used_at": None,
    }
    keys = load_api_keys(paths)
    keys.append(record)
    save_api_keys(paths, keys)

    index = _load_index()
    index[record["hash"]] = {"user_id": user.pk, "key_id": key_id}
    _save_index(index)
    return raw, public_key_record(record)


def revoke_api_key(user: User, paths: UserPaths, key_id: str) -> bool:
    keys = load_api_keys(paths)
    target = next((item for item in keys if item.get("id") == key_id), None)
    if target is None:
        return False
    keys = [item for item in keys if item.get("id") != key_id]
    save_api_keys(paths, keys)

    index = _load_index()
    key_hash = str(target.get("hash") or "")
    if key_hash in index and index[key_hash].get("user_id") == user.pk:
        del index[key_hash]
        _save_index(index)
    return True


def authenticate_api_key(raw: str) -> User | None:
    token = (raw or "").strip()
    if not token:
        return None
    key_hash = _hash_key(token)
    index = _load_index()
    entry = index.get(key_hash)
    if not entry:
        return None
    user_id = entry.get("user_id")
    key_id = entry.get("key_id")
    if not user_id or not key_id:
        return None
    try:
        user = User.objects.get(pk=int(user_id))
    except (User.DoesNotExist, ValueError, TypeError):
        return None

    paths = UserPaths.for_user(user)
    keys = load_api_keys(paths)
    record = next((item for item in keys if item.get("id") == key_id), None)
    if record is None or record.get("hash") != key_hash:
        return None

    record["last_used_at"] = _now_iso()
    save_api_keys(paths, keys)
    return user
