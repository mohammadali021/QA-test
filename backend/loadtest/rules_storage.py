from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from .user_paths import UserPaths


def _read_json(path: Path, default: Any) -> Any:
    if not path.exists():
        return default
    with path.open(encoding="utf-8") as f:
        return json.load(f)


def _write_json(path: Path, data: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)


def api_rules_path(paths: UserPaths) -> Path:
    return paths.root / "api-rules.json"


def k6_rules_path(paths: UserPaths) -> Path:
    return paths.root / "k6-rules.json"


def schedules_path(paths: UserPaths) -> Path:
    return paths.root / "schedules.json"


def load_api_rules(paths: UserPaths) -> list[dict[str, Any]]:
    data = _read_json(api_rules_path(paths), [])
    return data if isinstance(data, list) else []


def save_api_rules(paths: UserPaths, rules: list[dict[str, Any]]) -> None:
    _write_json(api_rules_path(paths), rules)


def load_k6_rules(paths: UserPaths) -> dict[str, Any]:
    default = {
        "global": {
            "http_req_failed_rate": 0.15,
            "http_req_duration_p95_ms": 3000,
            "vus": 10,
            "duration": "30s",
        },
        "endpoints": {},
    }
    data = _read_json(k6_rules_path(paths), default)
    if not isinstance(data, dict):
        return default
    data.setdefault("global", default["global"])
    data.setdefault("endpoints", {})
    return data


def save_k6_rules(paths: UserPaths, rules: dict[str, Any]) -> None:
    _write_json(k6_rules_path(paths), rules)


def load_schedules(paths: UserPaths) -> list[dict[str, Any]]:
    data = _read_json(schedules_path(paths), [])
    return data if isinstance(data, list) else []


def save_schedules(paths: UserPaths, schedules: list[dict[str, Any]]) -> None:
    _write_json(schedules_path(paths), schedules)


def scenarios_path(paths: UserPaths) -> Path:
    return paths.root / "scenarios.json"


def load_scenarios(paths: UserPaths) -> list[dict[str, Any]]:
    data = _read_json(scenarios_path(paths), [])
    return data if isinstance(data, list) else []


def save_scenarios(paths: UserPaths, scenarios: list[dict[str, Any]]) -> None:
    _write_json(scenarios_path(paths), scenarios)


def setups_path(paths: UserPaths) -> Path:
    return paths.root / "setups.json"


def load_setups(paths: UserPaths) -> list[dict[str, Any]]:
    data = _read_json(setups_path(paths), [])
    return data if isinstance(data, list) else []


def save_setups(paths: UserPaths, setups: list[dict[str, Any]]) -> None:
    _write_json(setups_path(paths), setups)


def tokens_path(paths: UserPaths) -> Path:
    return paths.root / "tokens.json"


def load_tokens(paths: UserPaths) -> list[dict[str, Any]]:
    data = _read_json(tokens_path(paths), [])
    return data if isinstance(data, list) else []


def save_tokens(paths: UserPaths, tokens: list[dict[str, Any]]) -> None:
    _write_json(tokens_path(paths), tokens)
