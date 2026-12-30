from __future__ import annotations

from dataclasses import dataclass

from django.contrib.auth.models import User

from .config_loader import load_config
from .services.auth_service import AuthService
from .services.k6_service import K6Service
from .services.schemathesis_service import SchemathesisService
from .services.swagger_service import SwaggerService
from .user_paths import UserPaths


@dataclass
class ServiceContext:
    user: User
    paths: UserPaths
    config: dict

    @classmethod
    def for_user(cls, user: User) -> ServiceContext:
        paths = UserPaths.for_user(user)
        config = load_config(user)
        return cls(user=user, paths=paths, config=config)

    def auth(self) -> AuthService:
        return AuthService(self.config, self.paths)

    def swagger(self) -> SwaggerService:
        return SwaggerService(self.config, self.paths)

    def k6(self) -> K6Service:
        return K6Service(self.config, self.paths, username=self.user.username)

    def schemathesis(self) -> SchemathesisService:
        return SchemathesisService(self.config, self.paths, username=self.user.username)
