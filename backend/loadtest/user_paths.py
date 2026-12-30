from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

from django.contrib.auth.models import User

from .config_loader import DATA_DIR


@dataclass(frozen=True)
class UserPaths:
    user_id: int
    username: str
    root: Path

    @classmethod
    def for_user(cls, user: User) -> UserPaths:
        root = DATA_DIR / "users" / str(user.id)
        root.mkdir(parents=True, exist_ok=True)
        return cls(user_id=user.id, username=user.username, root=root)

    @property
    def config_file(self) -> Path:
        return self.root / "config.json"

    @property
    def specs_dir(self) -> Path:
        p = self.root / "specs"
        p.mkdir(parents=True, exist_ok=True)
        return p

    @property
    def specs_index(self) -> Path:
        return self.specs_dir / "index.json"

    @property
    def specs_source_marker(self) -> Path:
        return self.specs_dir / ".source"

    @property
    def sessions_dir(self) -> Path:
        p = self.root / "sessions"
        p.mkdir(parents=True, exist_ok=True)
        return p

    @property
    def session_file(self) -> Path:
        return self.sessions_dir / "session.json"

    @property
    def cookie_jar(self) -> Path:
        return self.sessions_dir / "cookies.txt"

    @property
    def runs_dir(self) -> Path:
        p = self.root / "runs"
        p.mkdir(parents=True, exist_ok=True)
        return p

    @property
    def scripts_dir(self) -> Path:
        p = self.root / "scripts"
        p.mkdir(parents=True, exist_ok=True)
        return p
