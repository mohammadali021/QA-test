from django.apps import AppConfig


class LoadtestConfig(AppConfig):
    default_auto_field = "django.db.models.BigAutoField"
    name = "loadtest"

    def ready(self) -> None:
        from .services.scheduler_service import start_scheduler

        start_scheduler()
