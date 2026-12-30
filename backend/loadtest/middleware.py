from __future__ import annotations

from django.contrib.auth.models import User
from django.contrib.sessions.models import Session

from .services.api_keys_service import authenticate_api_key


def _extract_api_key(request) -> str:
    auth = request.headers.get("Authorization", "").strip()
    if auth.lower().startswith("bearer "):
        return auth[7:].strip()
    return request.headers.get("X-API-Key", "").strip()


class PlatformSessionHeaderMiddleware:
    """If session cookie is missing, use X-Session-Key header (dev / Vite proxy)."""

    def __init__(self, get_response):
        self.get_response = get_response

    def __call__(self, request):
        if not request.user.is_authenticated:
            session_key = request.headers.get("X-Session-Key", "").strip()
            if not session_key:
                session_key = request.GET.get("session_key", "").strip()
            if session_key:
                try:
                    session = Session.objects.get(session_key=session_key)
                    user_id = session.get_decoded().get("_auth_user_id")
                    if user_id:
                        request.user = User.objects.get(pk=user_id)
                except (Session.DoesNotExist, User.DoesNotExist, ValueError, TypeError):
                    pass
        return self.get_response(request)


class ApiKeyAuthMiddleware:
    """If no session, resolve user via Authorization: Bearer or X-API-Key."""

    def __init__(self, get_response):
        self.get_response = get_response

    def __call__(self, request):
        if not request.user.is_authenticated:
            raw = _extract_api_key(request)
            if raw:
                user = authenticate_api_key(raw)
                if user is not None:
                    request.user = user
        return self.get_response(request)
