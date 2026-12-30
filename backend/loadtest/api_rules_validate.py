from __future__ import annotations

import json
import time
from typing import Any, Callable


def _parse_json(text: str) -> Any | None:
    t = text.strip()
    if not t:
        return None
    try:
        return json.loads(t)
    except json.JSONDecodeError:
        return None


def _json_subset(actual: Any, expected: Any) -> bool:
    if expected is None:
        return True
    if type(expected) is not type(actual):
        return False
    if isinstance(expected, dict):
        if not isinstance(actual, dict):
            return False
        return all(_json_subset(actual.get(k), v) for k, v in expected.items())
    if isinstance(expected, list):
        if not isinstance(actual, list):
            return False
        return all(_json_subset(actual[i], item) for i, item in enumerate(expected))
    return actual == expected


def _retry_cfg(rule: dict[str, Any]) -> dict[str, Any]:
    raw = rule.get("retry")
    return raw if isinstance(raw, dict) else {}


def validate_probe(rule: dict[str, Any], probe: dict[str, Any]) -> list[str]:
    failures: list[str] = []
    status = int(probe.get("status_code") or 0)
    body = str(probe.get("body_preview") or "")
    elapsed = int(probe.get("elapsed_ms") or 0)

    expect_status = rule.get("expect_status") or []
    if expect_status and status not in expect_status:
        failures.append(f"وضعیت {status} — انتظار: {', '.join(map(str, expect_status))}")

    max_ms = rule.get("max_elapsed_ms")
    if max_ms is not None and elapsed > int(max_ms):
        failures.append(f"زمان {elapsed}ms بیشتر از {max_ms}ms")

    phrases = rule.get("expect_body_contains") or []
    if isinstance(phrases, str):
        phrases = [phrases] if phrases.strip() else []
    required = [str(p).strip() for p in phrases if str(p).strip()]
    consecutive = bool(rule.get("expect_body_contains_consecutive"))
    if required:
        body_norm = body.replace("\r\n", "\n")
        if consecutive:
            block = "\n".join(required)
            if block not in body_norm:
                failures.append(f"بلوک {len(required)} خط پشت‌سرهم در بدنه یافت نشد")
        else:
            missing = [p for p in required if p not in body_norm]
            if missing:
                failures.append(f"بدنه فاقد: {', '.join(missing[:3])}")

    expect_json = rule.get("expect_body_json") or ""
    if isinstance(expect_json, str) and expect_json.strip():
        exp = _parse_json(expect_json)
        act = _parse_json(body)
        if exp is None:
            failures.append("JSON مورد انتظار نامعتبر")
        elif act is None:
            failures.append("پاسخ JSON نامعتبر")
        elif not _json_subset(act, exp):
            failures.append("ساختار JSON مطابقت ندارد")

    return failures


def should_retry_probe(rule: dict[str, Any], probe: dict[str, Any], failures: list[str]) -> bool:
    """Should we retry?

    - If when_* is set and matches → retry (even if validation passed; for polling e.g. in_progress)
    - If validation failed and when_* is empty → retry
    - If validation failed and when_* is set but none match → stop (final failure)
    """
    retry = _retry_cfg(rule)
    if not retry.get("enabled"):
        return False

    body = str(probe.get("body_preview") or "")
    status = int(probe.get("status_code") or 0)

    when_contains = [p for p in (retry.get("when_body_contains") or []) if p]
    when_missing = [p for p in (retry.get("when_body_missing") or []) if p]
    when_status = list(retry.get("when_status") or [])
    has_when = bool(when_contains or when_missing or when_status)

    # polling / "not done yet" conditions
    if when_contains and any(p in body for p in when_contains):
        return True
    if when_missing and any(p not in body for p in when_missing):
        return True
    if when_status and status in when_status:
        return True

    # without when_*: only when validation failed
    if failures and not has_when:
        return True
    return False


def pick_retry_rule(rules: list[dict[str, Any]]) -> dict[str, Any] | None:
    for rule in rules:
        if _retry_cfg(rule).get("enabled"):
            return rule
    return None


def run_probe_with_retries(
    probe_fn: Callable[[], dict[str, Any]],
    rules: list[dict[str, Any]],
    *,
    fallback_retry: dict[str, Any] | None = None,
) -> tuple[dict[str, Any], list[str], int]:
    """Run probe with retry based on step rule or scenario fallback."""
    retry_rule = pick_retry_rule(rules)
    if retry_rule is None and fallback_retry and fallback_retry.get("enabled"):
        retry_rule = {"retry": fallback_retry}
    max_attempts = int(_retry_cfg(retry_rule).get("max_attempts") or 1) if retry_rule else 1
    interval_ms = int(_retry_cfg(retry_rule).get("interval_ms") or 0) if retry_rule else 0

    probe_dict: dict[str, Any] = {}
    failures: list[str] = []
    attempt = 0

    while attempt < max_attempts:
        attempt += 1
        probe_dict = probe_fn()
        failures = []
        for rule in rules:
            failures.extend(validate_probe(rule, probe_dict))
        # Continue only if retry rule says so — even when failures is empty (polling)
        if not retry_rule or attempt >= max_attempts:
            break
        if not should_retry_probe(retry_rule, probe_dict, failures):
            break
        if interval_ms > 0 and attempt < max_attempts:
            time.sleep(interval_ms / 1000.0)

    return probe_dict, failures, attempt
