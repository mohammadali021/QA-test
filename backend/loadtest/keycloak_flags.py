from __future__ import annotations

from typing import Any


def keycloak_auto_login_k6(config: dict[str, Any]) -> bool:
    kc = config.get("keycloak", {})
    if "auto_login_k6" in kc:
        return bool(kc["auto_login_k6"])
    return bool(kc.get("enabled", True))


def keycloak_auto_login_schemathesis(config: dict[str, Any]) -> bool:
    kc = config.get("keycloak", {})
    if "auto_login_schemathesis" in kc:
        return bool(kc["auto_login_schemathesis"])
    return bool(kc.get("enabled", True))
