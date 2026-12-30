from __future__ import annotations

import copy
import json
import re
from typing import Any

from ..schemas import EndpointApiConfig, ScenarioExtractVar

_VAR_PATTERN = re.compile(r"\{\{\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*\}\}")
_ARRAY_FILTER = re.compile(r"^@([^=]+)=(.*)$")


def extract_source(rule: dict[str, Any] | ScenarioExtractVar) -> str:
    if isinstance(rule, dict):
        source = str(rule.get("source") or "body").strip().lower()
    else:
        source = str(getattr(rule, "source", None) or "body").strip().lower()
    return "header" if source == "header" else "body"


def extract_rule_ready(rule: dict[str, Any] | ScenarioExtractVar) -> bool:
    if isinstance(rule, dict):
        name = str(rule.get("name") or "").strip()
        if not name:
            return False
        if extract_source(rule) == "header":
            return bool(str(rule.get("header") or rule.get("json_path") or "").strip())
        return bool(str(rule.get("json_path") or "").strip())
    name = str(getattr(rule, "name", "") or "").strip()
    if not name:
        return False
    if extract_source(rule) == "header":
        return bool(str(getattr(rule, "header", "") or getattr(rule, "json_path", "") or "").strip())
    return bool(str(getattr(rule, "json_path", "") or "").strip())


def _describe_value(value: Any) -> str:
    if isinstance(value, list):
        return f"آرایه ({len(value)} آیتم)"
    if value is None:
        return "null"
    if isinstance(value, dict):
        return "آبجکت"
    return type(value).__name__


def _hint_object_keys(value: dict[str, Any], missing: str) -> str:
    keys = list(value.keys())
    if not keys:
        return ""
    lower = missing.lower()
    close = [k for k in keys if lower in k.lower() or k.lower() in lower]
    sample = (close or keys)[:6]
    suffix = ", …" if len(keys) > len(sample) else ""
    return f" — کلیدهای موجود: {', '.join(sample)}{suffix}"


def _find_array_item_by_field(items: list[Any], field: str, expected: str) -> Any:
    for item in items:
        if not isinstance(item, dict):
            continue
        if field not in item:
            continue
        if str(item[field]) == expected:
            return item
    raise KeyError(f"در آرایه آیتمی با {field}={expected!r} پیدا نشد ({len(items)} آیتم)")


def _resolve_json_path(data: Any, path: str) -> Any:
    text = str(path or "").strip()
    if not text:
        raise ValueError("json_path خالی است")
    if text.startswith("$."):
        text = text[2:]
    current = data
    for part in text.split("."):
        if part == "":
            continue

        filter_match = _ARRAY_FILTER.match(part)
        if filter_match:
            if not isinstance(current, list):
                raise KeyError(f"فیلتر آرایه «{part}» روی {_describe_value(current)} قابل استفاده نیست")
            current = _find_array_item_by_field(current, filter_match.group(1), filter_match.group(2))
            continue

        if isinstance(current, list):
            if not part.isdigit():
                raise KeyError(
                    f"برای آرایه باید اندیس عددی (مثل 0) یا فیلتر @field=value باشد، نه «{part}»"
                )
            index = int(part)
            if index >= len(current):
                raise IndexError(f"اندیس {index} خارج از آرایه است (طول: {len(current)})")
            current = current[index]
            continue

        if not isinstance(current, dict):
            raise KeyError(f"بخش «{part}» روی {_describe_value(current)} قابل دسترسی نیست")

        if part not in current:
            raise KeyError(f"کلید «{part}» پیدا نشد{_hint_object_keys(current, part)}")

        current = current[part]
    return current


def _header_lookup(headers: dict[str, str], name: str) -> str | None:
    target = str(name or "").strip()
    if not target:
        return None
    if target in headers:
        return headers[target]
    lower = target.lower()
    for key, value in headers.items():
        if key.lower() == lower:
            return value
    return None


def _stringify_extracted(value: Any) -> str:
    if value is None:
        return ""
    if isinstance(value, (dict, list)):
        return json.dumps(value, ensure_ascii=False)
    return str(value)


def extract_vars_from_body(body: Any, rules: list[dict[str, Any]]) -> dict[str, str]:
    extracted: dict[str, str] = {}
    for rule in rules:
        if extract_source(rule) == "header":
            continue
        name = str(rule.get("name") or "").strip()
        json_path = str(rule.get("json_path") or "").strip()
        if not name or not json_path:
            continue
        value = _resolve_json_path(body, json_path)
        extracted[name] = _stringify_extracted(value)
    return extracted


def extract_vars_from_headers(headers: dict[str, str], rules: list[dict[str, Any]]) -> dict[str, str]:
    extracted: dict[str, str] = {}
    for rule in rules:
        if extract_source(rule) != "header":
            continue
        name = str(rule.get("name") or "").strip()
        header_name = str(rule.get("header") or rule.get("json_path") or "").strip()
        if not name or not header_name:
            continue
        value = _header_lookup(headers, header_name)
        if value is None:
            raise KeyError(f"هدر «{header_name}» پیدا نشد")
        extracted[name] = value
    return extracted


def apply_vars_to_string(text: str, variables: dict[str, str]) -> str:
    def repl(match: re.Match[str]) -> str:
        key = match.group(1)
        if key not in variables:
            raise KeyError(key)
        return variables[key]

    return _VAR_PATTERN.sub(repl, text)


def apply_vars_to_value(value: Any, variables: dict[str, str]) -> Any:
    if isinstance(value, str):
        if "{{" in value:
            return apply_vars_to_string(value, variables)
        return value
    if isinstance(value, list):
        return [apply_vars_to_value(item, variables) for item in value]
    if isinstance(value, dict):
        return {key: apply_vars_to_value(item, variables) for key, item in value.items()}
    return value


TOKEN_VAR_NAME = "token"
TOKEN_HEADER_NAME = "Authorization"


def format_bearer_token(value: str) -> str:
    text = str(value or "").strip()
    if not text:
        return ""
    if text.lower().startswith("bearer "):
        return text
    return f"Bearer {text}"


def apply_auth_token_header(
    api_config: EndpointApiConfig | None,
    token_value: str,
    *,
    header_name: str = TOKEN_HEADER_NAME,
) -> EndpointApiConfig | None:
    if not str(token_value or "").strip() or api_config is None:
        return api_config
    raw = api_config.model_dump()
    headers = dict(raw.get("headers") or {})
    headers[header_name] = format_bearer_token(token_value)
    raw["headers"] = headers
    return EndpointApiConfig(**raw)


def merge_token_header_map(token_value: str, headers: dict[str, str] | None = None) -> dict[str, str]:
    merged = dict(headers or {})
    formatted = format_bearer_token(token_value)
    if formatted:
        merged[TOKEN_HEADER_NAME] = formatted
    return merged


def apply_vars_to_api_config(
    api_config: EndpointApiConfig | None,
    variables: dict[str, str],
) -> EndpointApiConfig | None:
    if api_config is None or not variables:
        return api_config
    raw = api_config.model_dump()
    merged = apply_vars_to_value(raw, variables)
    return EndpointApiConfig(**merged)


def parse_probe_body_json(probe_dict: dict[str, Any]) -> Any | None:
    if probe_dict.get("body_truncated"):
        return None
    preview = probe_dict.get("body_preview")
    if not preview:
        return None
    try:
        return json.loads(str(preview))
    except json.JSONDecodeError:
        return None


def parse_probe_headers(probe_dict: dict[str, Any]) -> dict[str, str]:
    raw = probe_dict.get("headers")
    if not isinstance(raw, dict):
        return {}
    out: dict[str, str] = {}
    for key, value in raw.items():
        name = str(key or "").strip()
        if not name:
            continue
        out[name] = "" if value is None else str(value)
    return out


def merge_extracted_vars(
    context: dict[str, str],
    body: Any,
    rules: list[dict[str, Any]],
    headers: dict[str, str] | None = None,
) -> tuple[dict[str, str], list[str]]:
    errors: list[str] = []
    next_context = copy.copy(context)
    header_map = headers or {}

    for rule in rules:
        name = str(rule.get("name") or "").strip()
        if not name:
            continue
        try:
            if extract_source(rule) == "header":
                header_name = str(rule.get("header") or rule.get("json_path") or "").strip()
                if not header_name:
                    errors.append(f"متغیر «{name}»: نام هدر خالی است")
                    continue
                value = _header_lookup(header_map, header_name)
                if value is None:
                    available = ", ".join(list(header_map.keys())[:8])
                    suffix = f" — هدرهای موجود: {available}" if available else ""
                    errors.append(f"متغیر «{name}»: هدر «{header_name}» پیدا نشد{suffix}")
                    continue
                next_context[name] = value
            else:
                json_path = str(rule.get("json_path") or "").strip()
                if not json_path:
                    errors.append(f"متغیر «{name}»: json_path خالی است")
                    continue
                if body is None:
                    errors.append(f"متغیر «{name}»: body JSON در دسترس نیست")
                    continue
                value = _resolve_json_path(body, json_path)
                next_context[name] = _stringify_extracted(value)
        except (KeyError, ValueError, IndexError, TypeError) as exc:
            errors.append(f"متغیر «{name}»: {exc}")

    return next_context, errors
