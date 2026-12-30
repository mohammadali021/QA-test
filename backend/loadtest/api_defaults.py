from __future__ import annotations

from typing import Any


def _resolve_schema(spec: dict[str, Any], schema: dict[str, Any] | None) -> dict[str, Any] | None:
    if not schema or not isinstance(schema, dict):
        return None
    ref = schema.get("$ref")
    if not ref or not isinstance(ref, str):
        return schema
    if not ref.startswith("#/"):
        return schema
    node: Any = spec
    for part in ref[2:].split("/"):
        if not isinstance(node, dict):
            return schema
        node = node.get(part)
    if not isinstance(node, dict):
        return schema
    return _resolve_schema(spec, node)


def _type_fallback(schema: dict[str, Any]) -> Any:
    schema_type = schema.get("type")
    if schema_type == "string":
        if schema.get("default") is not None:
            return schema["default"]
        return ""
    if schema_type == "integer":
        return schema.get("default", 0)
    if schema_type == "number":
        return schema.get("default", 0)
    if schema_type == "boolean":
        return schema.get("default", False)
    if schema_type == "array":
        return schema.get("default", [])
    if schema_type == "object":
        return schema.get("default", {})
    return None


def sample_from_schema(spec: dict[str, Any], schema: dict[str, Any] | None, *, depth: int = 0) -> Any:
    if depth > 24 or not schema:
        return None

    resolved = _resolve_schema(spec, schema)
    if not resolved:
        return None

    if "example" in resolved:
        return resolved["example"]
    if "default" in resolved:
        return resolved["default"]

    if "allOf" in resolved and isinstance(resolved["allOf"], list):
        merged: dict[str, Any] = {}
        for part in resolved["allOf"]:
            if not isinstance(part, dict):
                continue
            sampled = sample_from_schema(spec, part, depth=depth + 1)
            if isinstance(sampled, dict):
                merged.update(sampled)
        if merged:
            return merged

    schema_type = resolved.get("type")
    if schema_type == "object" or "properties" in resolved:
        props = resolved.get("properties") or {}
        if not isinstance(props, dict):
            return {}
        required = set(resolved.get("required") or [])
        out: dict[str, Any] = {}
        for key, prop in props.items():
            if not isinstance(prop, dict):
                continue
            if prop.get("readOnly"):
                continue
            value = sample_from_schema(spec, prop, depth=depth + 1)
            if value is None:
                value = _type_fallback(prop)
            if value is not None or key in required:
                out[key] = value
        return out

    if schema_type == "array":
        items = resolved.get("items")
        if isinstance(items, dict):
            item = sample_from_schema(spec, items, depth=depth + 1)
            return [item] if item is not None else []
        return []

    return _type_fallback(resolved)


def default_path(path: str, parameters: list[dict[str, Any]]) -> str:
    """Keep OpenAPI path template unless Swagger defines an explicit path param example."""
    result = path
    for raw in parameters:
        if not isinstance(raw, dict) or raw.get("in") != "path":
            continue
        name = raw.get("name")
        if not name:
            continue
        if "example" not in raw:
            continue
        val = raw["example"]
        if val is None:
            continue
        result = result.replace("{" + str(name) + "}", str(val))
    return result


def default_query_params(parameters: list[dict[str, Any]]) -> dict[str, str]:
    out: dict[str, str] = {}
    for raw in parameters:
        if not isinstance(raw, dict):
            continue
        if raw.get("in") != "query":
            continue
        name = raw.get("name")
        if not name:
            continue
        schema = raw.get("schema") if isinstance(raw.get("schema"), dict) else {}
        val = raw.get("example", schema.get("default", ""))
        out[str(name)] = "" if val is None else str(val)
    return out


def default_body(spec: dict[str, Any], request_body: dict[str, Any] | None) -> Any | None:
    if not request_body or not isinstance(request_body, dict):
        return None
    content = request_body.get("content")
    if not isinstance(content, dict) or not content:
        return None
    media = (
        content.get("application/json")
        or content.get("*/*")
        or next(iter(content.values()), None)
    )
    if not isinstance(media, dict):
        return None
    if "example" in media:
        return media["example"]
    schema = media.get("schema")
    if isinstance(schema, dict):
        return sample_from_schema(spec, schema)
    return None


def build_default_api_config(
    spec: dict[str, Any],
    *,
    path: str,
    method: str,
    parameters: list[dict[str, Any]],
    request_body: dict[str, Any] | None,
) -> dict[str, Any]:
    body = default_body(spec, request_body)
    return {
        "path": path,
        "query_params": default_query_params(parameters),
        "headers": {},
        "body": body if body is not None else {},
    }
