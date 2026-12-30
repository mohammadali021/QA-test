from __future__ import annotations

import json
from functools import wraps
from typing import Any, Callable

from django.contrib.auth import authenticate, login, logout
from django.contrib.auth.models import User
from django.http import FileResponse, HttpRequest, JsonResponse
from django.views.decorators.csrf import csrf_exempt
from django.views.decorators.http import require_http_methods

from .config_loader import ROOT, load_defaults, load_config, save_config
from .cicd_report import build_cicd_report_payload, cicd_status_payload
from .keycloak_flags import keycloak_auto_login_k6, keycloak_auto_login_schemathesis
from .run_labels import schemathesis_batch_label, swagger_k6_batch_label, swagger_probe_batch_label
from .schemas import (
    AppConfig,
    ApiTestRuleSchema,
    EndpointApiConfig,
    IntegrationScenario,
    IntegrationSetup,
    IntegrationToken,
    LoginRequest,
    RunContractRequest,
    RunEndpointContractRequest,
    RunSelectedRequest,
    RunSingleRequest,
    RunSummary,
    ScheduleJob,
    SelectedEndpointItem,
    SyncSwaggerRequest,
    TestSwaggerRequest,
)
from .rules_storage import (
    load_api_rules,
    load_schedules,
    load_scenarios,
    load_setups,
    load_tokens,
    save_api_rules,
    save_schedules,
    save_scenarios,
    save_setups,
    save_tokens,
)
from .services.scheduler_service import build_schedule_status, execute_schedule_job, run_schedule_job, _now_iso
from .service_factory import ServiceContext
from .scenario_templates import build_scenario_template, build_starter_scenarios, list_scenario_templates
from .services.scenario_service import run_scenario, touch_scenario_last_run
from .services.setup_service import run_setup, touch_setup_last_run
from .services.token_service import run_token, touch_token_last_run, validate_token_definition
from .services.cache_service import (
    clear_session_artifacts,
    clear_swagger_cache,
    read_swagger_source_marker,
    session_source,
    swagger_source,
    write_swagger_source_marker,
)
from .services.probe_service import ProbeService
from .services.probe_batch_service import ProbeBatchService
from .services.api_keys_service import create_api_key, list_api_keys_public, revoke_api_key


def _json_error(message: str, status: int = 400) -> JsonResponse:
    return JsonResponse({"detail": message}, status=status)


def api_login_required(view: Callable) -> Callable:
    @wraps(view)
    def wrapper(request: HttpRequest, *args: Any, **kwargs: Any) -> JsonResponse:
        if not request.user.is_authenticated:
            return _json_error("ورود به سامانه الزامی است", 401)
        return view(request, *args, **kwargs)
    return wrapper


def api_staff_required(view: Callable) -> Callable:
    @wraps(view)
    def wrapper(request: HttpRequest, *args: Any, **kwargs: Any) -> JsonResponse:
        if not request.user.is_authenticated:
            return _json_error("ورود به سامانه الزامی است", 401)
        if not request.user.is_staff:
            return _json_error("دسترسی مدیریت کاربران فقط برای ادمین است", 403)
        return view(request, *args, **kwargs)
    return wrapper


def _ctx(request: HttpRequest) -> ServiceContext:
    return ServiceContext.for_user(request.user)


def _body(request: HttpRequest) -> dict:
    if not request.body:
        return {}
    return json.loads(request.body)


def _merge_scenario_update(existing: dict, data: dict, scenario_id: str) -> dict:
    merged = {**existing, **data, "id": scenario_id}
    if merged.get("run_mode") == "k6":
        for key in ("k6_vus", "k6_duration", "k6_run_mode", "k6_workload_model", "k6_max_elapsed_ms"):
            if key in data:
                merged[key] = data[key]
    return merged


@csrf_exempt
@require_http_methods(["POST"])
def auth_login(request: HttpRequest) -> JsonResponse:
    data = _body(request)
    username = (data.get("username") or "").strip()
    password = data.get("password") or ""
    if not username or not password:
        return _json_error("نام کاربری و رمز عبور الزامی است")
    user = authenticate(request, username=username, password=password)
    if user is None:
        return _json_error("نام کاربری یا رمز عبور اشتباه است", 401)
    login(request, user)
    request.session.save()
    return JsonResponse(
        {
            "status": "ok",
            "message": "ورود موفق",
            "session_key": request.session.session_key,
            "user": {"id": user.id, "username": user.username, "is_staff": user.is_staff},
        }
    )


@csrf_exempt
@require_http_methods(["POST"])
def auth_logout(request: HttpRequest) -> JsonResponse:
    logout(request)
    return JsonResponse({"status": "ok", "message": "خروج انجام شد"})


@csrf_exempt
@api_login_required
@require_http_methods(["GET"])
def auth_me(request: HttpRequest) -> JsonResponse:
    user = request.user
    return JsonResponse(
        {
            "id": user.id,
            "username": user.username,
            "is_staff": user.is_staff,
        }
    )


@csrf_exempt
@api_staff_required
@require_http_methods(["GET", "POST"])
def users_api(request: HttpRequest) -> JsonResponse:
    if request.method == "GET":
        users = User.objects.all().order_by("username")
        return JsonResponse(
            [{"id": u.id, "username": u.username, "date_joined": u.date_joined.isoformat()} for u in users],
            safe=False,
        )

    data = _body(request)
    username = (data.get("username") or "").strip()
    password = data.get("password") or ""
    if not username or not password:
        return _json_error("نام کاربری و رمز عبور الزامی است")
    if User.objects.filter(username=username).exists():
        return _json_error("این نام کاربری قبلاً ثبت شده")
    user = User.objects.create_user(username=username, password=password, is_staff=False)
    from .config_loader import init_user_config

    init_user_config(user)
    return JsonResponse({"id": user.id, "username": user.username, "message": "کاربر ایجاد شد"})


@csrf_exempt
@api_staff_required
@require_http_methods(["DELETE", "PATCH"])
def user_detail(request: HttpRequest, user_id: int) -> JsonResponse:
    try:
        user = User.objects.get(pk=user_id)
    except User.DoesNotExist:
        return _json_error("کاربر پیدا نشد", 404)

    if request.method == "DELETE":
        if request.user.id == user_id:
            return _json_error("نمی‌توانید خودتان را حذف کنید")
        user.delete()
        return JsonResponse({"status": "ok", "message": "کاربر حذف شد", "user_id": user_id})

    data = _body(request)
    password = data.get("password") or ""
    if not password:
        return _json_error("رمز عبور جدید الزامی است")
    user.set_password(password)
    user.save(update_fields=["password"])
    return JsonResponse(
        {
            "status": "ok",
            "message": f"رمز «{user.username}» به‌روز شد",
            "user_id": user_id,
        }
    )


@csrf_exempt
@api_login_required
@require_http_methods(["GET"])
def health(request: HttpRequest) -> JsonResponse:
    return JsonResponse({"status": "ok"})


USER_GUIDE_FILE = ROOT / "USER_GUIDE.md"


@csrf_exempt
@api_login_required
@require_http_methods(["GET"])
def user_guide(request: HttpRequest) -> JsonResponse:
    if not USER_GUIDE_FILE.is_file():
        return _json_error("فایل راهنما یافت نشد", status=404)
    content = USER_GUIDE_FILE.read_text(encoding="utf-8")
    return JsonResponse({"content": content})


@csrf_exempt
@api_login_required
@require_http_methods(["GET"])
def config_defaults(request: HttpRequest) -> JsonResponse:
    return JsonResponse(load_defaults())


@csrf_exempt
@api_login_required
@require_http_methods(["GET", "PUT"])
def config_api(request: HttpRequest) -> JsonResponse:
    ctx = _ctx(request)
    if request.method == "GET":
        return JsonResponse(load_config(request.user))

    data = _body(request)
    try:
        cfg = AppConfig(**data)
    except Exception as exc:
        return _json_error(str(exc))
    old = load_config(request.user)
    merged = save_config(request.user, cfg.model_dump())
    swagger_cleared = swagger_source(old) != swagger_source(merged)
    session_cleared = session_source(old) != session_source(merged)
    env_changed = swagger_cleared or session_cleared
    if env_changed:
        clear_swagger_cache(ctx.paths, merged)
    elif read_swagger_source_marker(ctx.paths) is None:
        write_swagger_source_marker(ctx.paths, merged)
    if swagger_cleared:
        message = "کش Swagger پاک شد — دوباره sync کنید"
    elif session_cleared:
        message = "سشن Keycloak پاک شد — دوباره لاگین کنید"
    else:
        message = "تنظیمات ذخیره شد"
    return JsonResponse(
        {
            **merged,
            "cache_cleared": env_changed,
            "session_cleared": session_cleared,
            "message": message,
        }
    )


@csrf_exempt
@api_login_required
@require_http_methods(["GET", "DELETE"])
def keycloak_session_api(request: HttpRequest) -> JsonResponse:
    ctx = _ctx(request)
    if request.method == "DELETE":
        clear_session_artifacts(ctx.paths)
        return JsonResponse({"status": "ok", "message": "سشن و فایل‌های موقت پاک شد"})
    session = ctx.auth().load_session()
    video_path = ctx.paths.sessions_dir / "playwright" / "last-video.webm"
    from .services.playwright_auth_service import PlaywrightAuthService

    playwright_log = PlaywrightAuthService.read_log(ctx.paths)
    return JsonResponse(
        {
            "keycloak_enabled": ctx.config.get("keycloak", {}).get("enabled", True),
            "auth_mode": str((ctx.config.get("auth") or {}).get("mode") or "keycloak"),
            "auto_login_k6": keycloak_auto_login_k6(ctx.config),
            "auto_login_schemathesis": keycloak_auto_login_schemathesis(ctx.config),
            "has_session": bool(session and session.get("cookie_header")),
            "session": session,
            "playwright_video": video_path.is_file(),
            "playwright_video_url": "/api/config/session/playwright-video" if video_path.is_file() else None,
            "playwright_log": playwright_log or None,
        }
    )


@csrf_exempt
@api_login_required
@require_http_methods(["GET"])
def playwright_session_video(request: HttpRequest) -> FileResponse | JsonResponse:
    ctx = _ctx(request)
    video_path = ctx.paths.sessions_dir / "playwright" / "last-video.webm"
    if not video_path.is_file():
        return _json_error("ویدیوی Playwright موجود نیست", 404)
    response = FileResponse(
        video_path.open("rb"),
        content_type="video/webm",
        as_attachment=False,
        filename="playwright-login.webm",
    )
    response["Accept-Ranges"] = "bytes"
    response["Cache-Control"] = "no-store"
    return response


@csrf_exempt
@api_login_required
@require_http_methods(["POST"])
def keycloak_login(request: HttpRequest) -> JsonResponse:
    """Start login in the background so the HTTP request does not stay open 30–120s
    (otherwise proxy/browser cuts it with NetworkError)."""
    from .services.login_job_service import start_login_job
    from .user_paths import UserPaths
    from .services.auth_service import AuthService
    from .services.playwright_auth_service import PlaywrightAuthService

    data = _body(request)
    body = LoginRequest(**data)
    user = request.user
    paths = UserPaths.for_user(user)
    if body.config:
        config = body.config.model_dump()
        auth = AuthService(config, paths)
    else:
        auth = _ctx(request).auth()
    force = body.force

    def worker() -> dict[str, Any]:
        return auth.login(force=force)

    def on_error(exc: BaseException) -> dict[str, Any]:
        payload: dict[str, Any] = {"detail": str(exc)}
        log = PlaywrightAuthService.read_log(paths)
        if log:
            payload["playwright_log"] = log
        video_path = PlaywrightAuthService.video_path_for(paths)
        if video_path.is_file():
            payload["playwright_video"] = True
            payload["playwright_video_url"] = "/api/config/session/playwright-video"
        return payload

    job_id = start_login_job(user.id, worker, on_error=on_error)
    return JsonResponse(
        {
            "status": "running",
            "job_id": job_id,
            "message": "لاگین Playwright شروع شد — منتظر نتیجه بمانید",
        }
    )


@csrf_exempt
@api_login_required
@require_http_methods(["GET"])
def keycloak_login_status(request: HttpRequest, job_id: str) -> JsonResponse:
    from .services.login_job_service import get_login_job

    job = get_login_job(job_id, request.user.id)
    if job is None:
        return _json_error("job لاگین پیدا نشد یا منقضی شده", 404)
    if job.status == "running":
        return JsonResponse({"status": "running", "job_id": job_id})
    if job.status == "error":
        return JsonResponse(job.error or {"detail": "خطای نامشخص لاگین"}, status=400)
    return JsonResponse(job.result or {"status": "ok", "message": "لاگین موفق"})


@csrf_exempt
@api_login_required
@require_http_methods(["POST"])
def swagger_sync(request: HttpRequest) -> JsonResponse:
    data = _body(request)
    body = SyncSwaggerRequest(**data)
    if body.config:
        from .user_paths import UserPaths
        from .services.swagger_service import SwaggerService

        config = body.config.model_dump()
        paths = UserPaths.for_user(request.user)
        service = SwaggerService(config, paths)
    else:
        service = _ctx(request).swagger()
    try:
        return JsonResponse(service.sync(refresh_session=body.refresh_session))
    except Exception as exc:
        return _json_error(str(exc))


@csrf_exempt
@api_login_required
@require_http_methods(["POST"])
def swagger_test(request: HttpRequest) -> JsonResponse:
    data = _body(request)
    body = TestSwaggerRequest(**data)
    if body.config:
        from .user_paths import UserPaths
        from .services.swagger_service import SwaggerService

        config = body.config.model_dump()
        paths = UserPaths.for_user(request.user)
        service = SwaggerService(config, paths)
    else:
        ctx = _ctx(request)
        service = ctx.swagger()
    try:
        result = service.test_connection(refresh_session=body.refresh_session)
        if result.get("status") == "error":
            return _json_error(result.get("message", "اتصال ناموفق"))
        return JsonResponse(result)
    except Exception as exc:
        return _json_error(str(exc))


@csrf_exempt
@api_login_required
@require_http_methods(["GET"])
def swagger_services(request: HttpRequest) -> JsonResponse:
    ctx = _ctx(request)
    return JsonResponse([s.model_dump() for s in ctx.swagger().list_services()], safe=False)


def _resolve_selected(ctx: ServiceContext, body: RunSelectedRequest) -> list:
    k6_cfg = ctx.config.get("k6", {})
    default_vus = k6_cfg.get("vus", 10)
    default_duration = k6_cfg.get("duration", "30s")
    swagger = ctx.swagger()
    resolved = []
    for item in body.endpoints:
        endpoint = swagger.get_endpoint(item.service_id, item.path, item.method)
        if not endpoint:
            raise ValueError(f"endpoint پیدا نشد: {item.service_id} {item.method} {item.path}")
        vus = item.vus or default_vus
        duration = item.duration or default_duration
        resolved.append((item.service_id, endpoint, vus, duration, item.api_config))
    return resolved


@csrf_exempt
@api_login_required
@require_http_methods(["POST"])
def tests_single(request: HttpRequest) -> JsonResponse:
    ctx = _ctx(request)
    data = _body(request)
    body = RunSingleRequest(**data)
    k6_cfg = ctx.config.get("k6", {})
    vus = body.vus or k6_cfg.get("vus", 10)
    duration = body.duration or k6_cfg.get("duration", "30s")
    endpoint = ctx.swagger().get_endpoint(body.service_id, body.path, body.method)
    if not endpoint:
        return _json_error("endpoint پیدا نشد", 404)
    try:
        result = ctx.k6().start_single(
            service_id=body.service_id,
            path=body.path,
            method=body.method,
            endpoint=endpoint,
            vus=vus,
            duration=duration,
            refresh_session=body.refresh_session,
            api_config=body.api_config,
        )
        return JsonResponse(result.model_dump())
    except Exception as exc:
        return _json_error(str(exc))


@csrf_exempt
@api_login_required
@require_http_methods(["POST"])
def tests_selected(request: HttpRequest) -> JsonResponse:
    ctx = _ctx(request)
    data = _body(request)
    body = RunSelectedRequest(**data)
    if not body.endpoints:
        return _json_error("حداقل یک API انتخاب کنید")
    try:
        resolved = _resolve_selected(ctx, body)
        result = ctx.k6().start_batch(
            endpoints=resolved,
            refresh_session=body.refresh_session,
            batch_label=swagger_k6_batch_label(len(resolved)),
        )
        return JsonResponse(result.model_dump())
    except ValueError as exc:
        return _json_error(str(exc), 404)
    except Exception as exc:
        return _json_error(str(exc))


@csrf_exempt
@api_login_required
@require_http_methods(["POST"])
def tests_probe(request: HttpRequest) -> JsonResponse:
    ctx = _ctx(request)
    data = _body(request)
    body = RunSingleRequest(**data)
    endpoint = ctx.swagger().get_endpoint(body.service_id, body.path, body.method)
    if not endpoint:
        return _json_error("endpoint پیدا نشد", 404)
    try:
        probe = ProbeService(ctx.config, ctx.paths)
        result = probe.probe(
            service_id=body.service_id,
            swagger_path=body.path,
            method=body.method,
            endpoint=endpoint,
            api_config=body.api_config,
            refresh_session=body.refresh_session,
        )
        return JsonResponse(result.model_dump())
    except Exception as exc:
        return _json_error(str(exc))


@csrf_exempt
@api_login_required
@require_http_methods(["POST"])
def tests_probe_selected(request: HttpRequest) -> JsonResponse:
    ctx = _ctx(request)
    data = _body(request)
    body = RunSelectedRequest(**data)
    if not body.endpoints:
        return _json_error("حداقل یک API انتخاب کنید")
    try:
        resolved = _resolve_selected(ctx, body)
        items = [(svc_id, ep, api_cfg) for svc_id, ep, _vus, _dur, api_cfg in resolved]
        total = len(items)
        label = swagger_probe_batch_label(total)
        batch = ProbeBatchService(ctx.config, ctx.paths, username=ctx.user.username)
        result = batch.start_batch(
            items=items,
            batch_label=label,
            refresh_session=body.refresh_session,
            parallel=True,
        )
        return JsonResponse(result.model_dump())
    except ValueError as exc:
        return _json_error(str(exc), 404)
    except Exception as exc:
        return _json_error(str(exc))


@csrf_exempt
@api_login_required
@require_http_methods(["POST"])
def tests_contract_endpoint(request: HttpRequest) -> JsonResponse:
    ctx = _ctx(request)
    data = _body(request)
    body = RunEndpointContractRequest(**data)
    svc = ctx.swagger().get_service(body.service_id)
    if not svc:
        return _json_error(f"سرویس پیدا نشد: {body.service_id}", 404)
    endpoint = ctx.swagger().get_endpoint(body.service_id, body.path, body.method)
    if not endpoint:
        return _json_error("endpoint پیدا نشد", 404)
    try:
        result = ctx.schemathesis().start_endpoint_contract(
            service_id=body.service_id,
            service_name=svc.name,
            path=body.path,
            method=body.method,
            operation_id=endpoint.operation_id,
            refresh_session=body.refresh_session,
        )
        return JsonResponse(result.model_dump())
    except Exception as exc:
        return _json_error(str(exc))


@csrf_exempt
@api_login_required
@require_http_methods(["POST"])
def tests_contract_selected(request: HttpRequest) -> JsonResponse:
    ctx = _ctx(request)
    data = _body(request)
    body = RunSelectedRequest(**data)
    if not body.endpoints:
        return _json_error("حداقل یک API انتخاب کنید")
    swagger = ctx.swagger()
    resolved: list[tuple[str, str, str, str, str]] = []
    try:
        for item in body.endpoints:
            svc = swagger.get_service(item.service_id)
            if not svc:
                return _json_error(f"سرویس پیدا نشد: {item.service_id}", 404)
            endpoint = swagger.get_endpoint(item.service_id, item.path, item.method)
            if not endpoint:
                return _json_error(
                    f"endpoint پیدا نشد: {item.service_id} {item.method} {item.path}",
                    404,
                )
            resolved.append(
                (
                    item.service_id,
                    svc.name,
                    item.path,
                    item.method.upper(),
                    endpoint.operation_id or "",
                )
            )
        total = len(resolved)
        label = schemathesis_batch_label(total)
        result = ctx.schemathesis().start_scheduled_endpoints_contract(
            endpoints=resolved,
            batch_label=label,
            refresh_session=body.refresh_session,
        )
        return JsonResponse(result.model_dump())
    except Exception as exc:
        return _json_error(str(exc))


@csrf_exempt
@api_login_required
@require_http_methods(["POST"])
def tests_contract(request: HttpRequest) -> JsonResponse:
    ctx = _ctx(request)
    data = _body(request)
    body = RunContractRequest(**data)
    all_services = ctx.swagger().list_services()
    if not all_services:
        return _json_error("ابتدا Swagger را sync کنید")
    if body.service_ids:
        wanted = set(body.service_ids)
        services = [(s.id, s.name) for s in all_services if s.id in wanted]
        missing = wanted - {s[0] for s in services}
        if missing:
            return _json_error(f"سرویس پیدا نشد: {', '.join(sorted(missing))}", 404)
    else:
        services = [(s.id, s.name) for s in all_services]
    try:
        result = ctx.schemathesis().start_contract(
            services=services, refresh_session=body.refresh_session
        )
        return JsonResponse(result.model_dump())
    except Exception as exc:
        return _json_error(str(exc))


@csrf_exempt
@api_login_required
@require_http_methods(["GET"])
def tests_list_runs(request: HttpRequest) -> JsonResponse:
    ctx = _ctx(request)
    return JsonResponse([r.model_dump() for r in ctx.k6().list_runs()], safe=False)


@csrf_exempt
@api_login_required
@require_http_methods(["GET", "DELETE"])
def tests_run_detail(request: HttpRequest, run_id: str) -> JsonResponse:
    ctx = _ctx(request)
    if request.method == "DELETE":
        if not ctx.k6().delete_run(run_id):
            return _json_error("گزارش پیدا نشد", 404)
        return JsonResponse({"status": "ok", "message": "گزارش حذف شد", "run_id": run_id})
    run = ctx.k6().get_run(run_id)
    if not run:
        return _json_error("run پیدا نشد", 404)
    return JsonResponse(run.model_dump())


@csrf_exempt
@api_login_required
@require_http_methods(["POST"])
def tests_cancel_run(request: HttpRequest, run_id: str) -> JsonResponse:
    ctx = _ctx(request)
    run = ctx.k6().cancel(run_id)
    if not run:
        return _json_error("run پیدا نشد", 404)
    return JsonResponse(run.model_dump())


@csrf_exempt
@api_login_required
@require_http_methods(["GET"])
def stack_status(request: HttpRequest) -> JsonResponse:
    ctx = _ctx(request)
    return JsonResponse(
        {
            "grafana_url": ctx.config.get("grafana_url"),
            "prometheus_url": ctx.config.get("prometheus_url"),
            "k6_dashboard_url": ctx.config.get("k6_dashboard_url"),
        }
    )


@csrf_exempt
@api_login_required
@require_http_methods(["GET", "PUT"])
def rules_api(request: HttpRequest) -> JsonResponse:
    ctx = _ctx(request)
    if request.method == "GET":
        return JsonResponse(load_api_rules(ctx.paths), safe=False)
    data = _body(request)
    rules_raw = data if isinstance(data, list) else data.get("rules", [])
    rules: list[dict] = []
    for item in rules_raw:
        if not isinstance(item, dict):
            continue
        rules.append(ApiTestRuleSchema(**item).model_dump())
    save_api_rules(ctx.paths, rules)
    return JsonResponse(rules, safe=False)


@csrf_exempt
@api_login_required
@require_http_methods(["GET"])
def schedules_status(request: HttpRequest) -> JsonResponse:
    ctx = _ctx(request)
    schedules = load_schedules(ctx.paths)
    payload = build_schedule_status(schedules)
    payload["jobs_meta"] = [
        {
            "id": job.get("id"),
            "last_run_at": job.get("last_run_at"),
            "last_status": job.get("last_status"),
        }
        for job in schedules
    ]
    return JsonResponse(payload)


@csrf_exempt
@api_login_required
@require_http_methods(["GET", "POST"])
def schedules_api(request: HttpRequest) -> JsonResponse:
    ctx = _ctx(request)
    if request.method == "GET":
        return JsonResponse(load_schedules(ctx.paths), safe=False)
    data = _body(request)
    job = ScheduleJob(**data)
    schedules = load_schedules(ctx.paths)
    if any(s.get("id") == job.id for s in schedules):
        return _json_error("شناسه زمان‌بندی تکراری است")
    schedules.append(job.model_dump())
    save_schedules(ctx.paths, schedules)
    return JsonResponse(job.model_dump())


@csrf_exempt
@api_login_required
@require_http_methods(["PUT", "DELETE", "POST"])
def schedule_detail(request: HttpRequest, schedule_id: str) -> JsonResponse:
    ctx = _ctx(request)
    schedules = load_schedules(ctx.paths)
    idx = next((i for i, s in enumerate(schedules) if s.get("id") == schedule_id), None)
    if idx is None:
        return _json_error("زمان‌بندی پیدا نشد", 404)

    if request.method == "DELETE":
        schedules.pop(idx)
        save_schedules(ctx.paths, schedules)
        return JsonResponse({"status": "ok", "id": schedule_id})

    if request.method == "POST":
        try:
            result = run_schedule_job(ctx.user, schedules[idx])
            schedules = load_schedules(ctx.paths)
            updated = next((s for s in schedules if s.get("id") == schedule_id), schedules[idx])
            return JsonResponse(
                {
                    "status": "ok",
                    "result": result,
                    "run_id": result.get("run_id"),
                    "run": result.get("run"),
                    "job": updated,
                }
            )
        except Exception as exc:
            return _json_error(str(exc))

    data = _body(request)
    job = ScheduleJob(**{**schedules[idx], **data, "id": schedule_id})
    schedules[idx] = job.model_dump()
    save_schedules(ctx.paths, schedules)
    return JsonResponse(schedules[idx])


def _resolve_schedule_job(ctx: ServiceContext, data: dict[str, Any]) -> tuple[ScheduleJob | None, JsonResponse | None]:
    job_id = str(data.get("id") or "").strip()
    schedules = load_schedules(ctx.paths)
    if job_id:
        stored = next((item for item in schedules if item.get("id") == job_id), None)
        if stored:
            try:
                return ScheduleJob(**{**stored, **data, "id": job_id}), None
            except Exception as exc:
                return None, _json_error(str(exc))
        if len(data) == 1 and "id" in data:
            return None, _json_error(f"وظیفه پیدا نشد: {job_id}", 404)
    try:
        return ScheduleJob(**data), None
    except Exception as exc:
        return None, _json_error(str(exc))


def _schedule_run_response(ctx: ServiceContext, job: ScheduleJob) -> JsonResponse:
    result = run_schedule_job(ctx.user, job.model_dump())
    schedules = load_schedules(ctx.paths)
    updated = next((item for item in schedules if item.get("id") == job.id), job.model_dump())
    return JsonResponse(
        {
            "status": "ok",
            "result": result,
            "run_id": result.get("run_id"),
            "run": result.get("run"),
            "job": updated,
        }
    )


@csrf_exempt
@api_login_required
@require_http_methods(["POST"])
def schedule_run_now(request: HttpRequest) -> JsonResponse:
    """Run job immediately — full body or just {"id": "..."}."""
    ctx = _ctx(request)
    data = _body(request)
    job, err = _resolve_schedule_job(ctx, data)
    if err:
        return err
    assert job is not None
    try:
        return _schedule_run_response(ctx, job)
    except Exception as exc:
        return _json_error(str(exc))


@csrf_exempt
@api_login_required
@require_http_methods(["POST"])
def schedule_run_by_id(request: HttpRequest, schedule_id: str) -> JsonResponse:
    """Run schedule by id — for CI/CD."""
    ctx = _ctx(request)
    schedules = load_schedules(ctx.paths)
    stored = next((item for item in schedules if item.get("id") == schedule_id), None)
    if not stored:
        return _json_error(f"وظیفه پیدا نشد: {schedule_id}", 404)
    try:
        return _schedule_run_response(ctx, ScheduleJob(**stored))
    except Exception as exc:
        return _json_error(str(exc))


@csrf_exempt
@api_login_required
@require_http_methods(["GET", "POST"])
def scenarios_api(request: HttpRequest) -> JsonResponse:
    ctx = _ctx(request)
    if request.method == "GET":
        return JsonResponse(load_scenarios(ctx.paths), safe=False)
    data = _body(request)
    scenario = IntegrationScenario(**data)
    scenarios = load_scenarios(ctx.paths)
    if any(s.get("id") == scenario.id for s in scenarios):
        return _json_error("شناسه سناریو تکراری است")
    scenarios.append(scenario.model_dump())
    save_scenarios(ctx.paths, scenarios)
    return JsonResponse(scenario.model_dump())


@csrf_exempt
@api_login_required
@require_http_methods(["GET"])
def scenarios_templates(request: HttpRequest) -> JsonResponse:
    ctx = _ctx(request)
    return JsonResponse(list_scenario_templates(ctx), safe=False)


@csrf_exempt
@api_login_required
@require_http_methods(["POST"])
def scenarios_example(request: HttpRequest) -> JsonResponse:
    ctx = _ctx(request)
    data = _body(request)
    template_id = (data.get("template_id") or "").strip()
    starter = bool(data.get("starter"))

    if starter:
        examples = build_starter_scenarios(ctx)
        if not examples:
            return _json_error("برای ساخت مثال‌ها ابتدا Swagger را sync کنید", 404)
        scenarios = load_scenarios(ctx.paths)
        for example in examples:
            scenarios.append(example.model_dump())
        save_scenarios(ctx.paths, scenarios)
        return JsonResponse([s.model_dump() for s in examples], safe=False)

    if template_id:
        example = build_scenario_template(ctx, template_id)
        if not example:
            return _json_error("الگوی سناریو پیدا نشد یا endpointهای لازم sync نشده‌اند", 404)
    else:
        example = build_scenario_template(ctx, "smoke-actions")
        if not example:
            examples = build_starter_scenarios(ctx)
            example = examples[0] if examples else None
        if not example:
            return _json_error("برای ساخت مثال ابتدا Swagger را sync کنید", 404)

    scenarios = load_scenarios(ctx.paths)
    scenarios.append(example.model_dump())
    save_scenarios(ctx.paths, scenarios)
    return JsonResponse(example.model_dump())


@csrf_exempt
@api_login_required
@require_http_methods(["PUT", "DELETE", "POST"])
def scenario_detail(request: HttpRequest, scenario_id: str) -> JsonResponse:
    ctx = _ctx(request)
    scenarios = load_scenarios(ctx.paths)
    idx = next((i for i, s in enumerate(scenarios) if s.get("id") == scenario_id), None)
    if idx is None:
        return _json_error("سناریو پیدا نشد", 404)

    if request.method == "DELETE":
        scenarios.pop(idx)
        save_scenarios(ctx.paths, scenarios)
        return JsonResponse({"status": "ok", "id": scenario_id})

    if request.method == "POST":
        try:
            scenario = IntegrationScenario(**scenarios[idx])
            result = run_scenario(ctx, scenario)
            touch_scenario_last_run(ctx.paths, scenario_id, str(result.get("run_id") or ""))
            updated = next((s for s in load_scenarios(ctx.paths) if s.get("id") == scenario_id), scenarios[idx])
            return JsonResponse(
                {
                    "status": "ok",
                    "run_id": result.get("run_id"),
                    "run": result.get("run"),
                    "scenario": updated,
                }
            )
        except Exception as exc:
            return _json_error(str(exc))

    data = _body(request)
    scenario = IntegrationScenario(**_merge_scenario_update(scenarios[idx], data, scenario_id))
    scenarios[idx] = scenario.model_dump()
    save_scenarios(ctx.paths, scenarios)
    return JsonResponse(scenarios[idx])


@csrf_exempt
@api_login_required
@require_http_methods(["GET", "POST"])
def setups_api(request: HttpRequest) -> JsonResponse:
    ctx = _ctx(request)
    if request.method == "GET":
        return JsonResponse(load_setups(ctx.paths), safe=False)

    data = _body(request)
    setup = IntegrationSetup(**data)
    setups = load_setups(ctx.paths)
    if any(s.get("id") == setup.id for s in setups):
        return _json_error("Setup با این شناسه وجود دارد")
    setups.append(setup.model_dump())
    save_setups(ctx.paths, setups)
    return JsonResponse(setup.model_dump())


@csrf_exempt
@api_login_required
@require_http_methods(["PUT", "DELETE", "POST"])
def setup_detail(request: HttpRequest, setup_id: str) -> JsonResponse:
    ctx = _ctx(request)
    setups = load_setups(ctx.paths)
    idx = next((i for i, s in enumerate(setups) if s.get("id") == setup_id), None)
    if idx is None:
        return _json_error("Setup پیدا نشد", 404)

    if request.method == "DELETE":
        setups.pop(idx)
        save_setups(ctx.paths, setups)
        return JsonResponse({"status": "ok", "id": setup_id})

    if request.method == "POST":
        try:
            setup = IntegrationSetup(**setups[idx])
            result = run_setup(ctx, setup)
            touch_setup_last_run(ctx.paths, setup_id, str(result.get("run_id") or ""))
            updated = next((s for s in load_setups(ctx.paths) if s.get("id") == setup_id), setups[idx])
            return JsonResponse(
                {
                    "status": "ok",
                    "run_id": result.get("run_id"),
                    "run": result.get("run"),
                    "setup": updated,
                }
            )
        except Exception as exc:
            return _json_error(str(exc))

    data = _body(request)
    merged = {**setups[idx], **data, "id": setup_id}
    setup = IntegrationSetup(**merged)
    setups[idx] = setup.model_dump()
    save_setups(ctx.paths, setups)
    return JsonResponse(setups[idx])


@csrf_exempt
@api_login_required
@require_http_methods(["GET", "POST"])
def tokens_api(request: HttpRequest) -> JsonResponse:
    ctx = _ctx(request)
    if request.method == "GET":
        return JsonResponse(load_tokens(ctx.paths), safe=False)

    data = _body(request)
    token = IntegrationToken(**data)
    tokens = load_tokens(ctx.paths)
    if any(t.get("id") == token.id for t in tokens):
        return _json_error("Token با این شناسه وجود دارد")
    tokens.append(token.model_dump())
    save_tokens(ctx.paths, tokens)
    return JsonResponse(token.model_dump())


@csrf_exempt
@api_login_required
@require_http_methods(["PUT", "DELETE", "POST"])
def token_detail(request: HttpRequest, token_id: str) -> JsonResponse:
    ctx = _ctx(request)
    tokens = load_tokens(ctx.paths)
    idx = next((i for i, t in enumerate(tokens) if t.get("id") == token_id), None)
    if idx is None:
        return _json_error("Token پیدا نشد", 404)

    if request.method == "DELETE":
        tokens.pop(idx)
        save_tokens(ctx.paths, tokens)
        return JsonResponse({"status": "ok", "id": token_id})

    if request.method == "POST":
        try:
            token = IntegrationToken(**tokens[idx])
            validate_token_definition(token)
            result = run_token(ctx, token)
            touch_token_last_run(ctx.paths, token_id, str(result.get("run_id") or ""))
            updated = next((t for t in load_tokens(ctx.paths) if t.get("id") == token_id), tokens[idx])
            return JsonResponse(
                {
                    "status": "ok",
                    "run_id": result.get("run_id"),
                    "run": result.get("run"),
                    "token": updated,
                }
            )
        except Exception as exc:
            return _json_error(str(exc))

    data = _body(request)
    merged = {**tokens[idx], **data, "id": token_id}
    token = IntegrationToken(**merged)
    try:
        validate_token_definition(token)
    except ValueError as exc:
        return _json_error(str(exc))
    tokens[idx] = token.model_dump()
    save_tokens(ctx.paths, tokens)
    return JsonResponse(tokens[idx])


@csrf_exempt
@api_login_required
@require_http_methods(["GET", "POST"])
def cicd_api_keys(request: HttpRequest) -> JsonResponse:
    ctx = _ctx(request)
    if request.method == "GET":
        return JsonResponse(list_api_keys_public(ctx.paths), safe=False)
    data = _body(request)
    raw, record = create_api_key(ctx.user, ctx.paths, label=str(data.get("label") or "CI/CD"))
    return JsonResponse({"key": raw, "record": record})


@csrf_exempt
@api_login_required
@require_http_methods(["DELETE"])
def cicd_api_key_detail(request: HttpRequest, key_id: str) -> JsonResponse:
    ctx = _ctx(request)
    if not revoke_api_key(ctx.user, ctx.paths, key_id):
        return _json_error("کلید API پیدا نشد", 404)
    return JsonResponse({"status": "ok", "id": key_id})


def _cicd_run_status_payload(run: RunSummary) -> dict[str, Any]:
    return cicd_status_payload(run)


@csrf_exempt
@api_login_required
@require_http_methods(["GET"])
def cicd_run_report(request: HttpRequest, run_id: str) -> JsonResponse:
    """Report text for CI/CD — pipeline print and SMS."""
    ctx = _ctx(request)
    run = ctx.k6().get_run(run_id)
    if not run:
        return _json_error("گزارش پیدا نشد", 404)
    report_format = str(request.GET.get("format") or "sms").strip().lower()
    if report_format not in {"sms", "full"}:
        report_format = "sms"
    report_url = str(request.GET.get("report_url") or request.GET.get("ui_url") or "").strip()
    payload = build_cicd_report_payload(
        run,
        report_format=report_format,  # type: ignore[arg-type]
        report_url=report_url,
    )
    return JsonResponse(payload)


@csrf_exempt
@api_login_required
@require_http_methods(["GET"])
def cicd_run_status(request: HttpRequest, run_id: str) -> JsonResponse:
    """Run status for CI/CD — running or pass/fail."""
    ctx = _ctx(request)
    run = ctx.k6().get_run(run_id)
    if not run:
        return _json_error("گزارش پیدا نشد", 404)
    return JsonResponse(_cicd_run_status_payload(run))
