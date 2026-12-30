from __future__ import annotations

from typing import Any

from .schemas import IntegrationScenario
from .service_factory import ServiceContext


TEMPLATES: list[Any] = []


def list_scenario_templates(ctx: ServiceContext) -> list[dict[str, Any]]:
    del ctx
    return []


def build_scenario_template(ctx: ServiceContext, template_id: str) -> IntegrationScenario | None:
    del ctx, template_id
    return None


def build_starter_scenarios(ctx: ServiceContext) -> list[IntegrationScenario]:
    del ctx
    return []
