from pathlib import Path

from django.conf import settings
from django.http import FileResponse, HttpRequest
from django.urls import include, path, re_path


def spa_index(_request: HttpRequest) -> FileResponse:
    return FileResponse(Path(settings.FRONTEND_DIST) / "index.html")


urlpatterns = [
    path("", include("loadtest.urls")),
]

if settings.FRONTEND_DIST.exists():
    urlpatterns += [
        re_path(r"^(?!api/).*", spa_index),
    ]
