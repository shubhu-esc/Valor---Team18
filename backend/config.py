"""Configuration from environment variables (see .env.example). No secrets are needed: every provider used is key-free."""
import os
from dataclasses import dataclass, field
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def _int(name, default, lo, hi):
    try:
        return max(lo, min(hi, int(os.environ.get(name, default))))
    except ValueError:
        return default


@dataclass(frozen=True)
class Settings:
    env: str = os.environ.get("WATCHOUT_ENV", "development").strip().lower()
    # Explicit allow-list. Same-origin use (frontend served by this backend) needs no CORS at all.
    allowed_origins: tuple = field(default_factory=lambda: tuple(o.strip() for o in os.environ.get(
        "WATCHOUT_ALLOWED_ORIGINS", "http://localhost:8000,http://127.0.0.1:8000").split(",") if o.strip()))
    offline: bool = os.environ.get("WATCHOUT_OFFLINE", "0") == "1"
    weather_ttl: int = _int("WATCHOUT_WEATHER_TTL", 900, 60, 21600)
    compare_ttl: int = _int("WATCHOUT_COMPARE_TTL", 1800, 60, 21600)
    upstream_per_min: int = _int("WATCHOUT_UPSTREAM_PER_MIN", 20, 1, 120)
    client_per_min: int = _int("WATCHOUT_CLIENT_PER_MIN", 120, 10, 6000)
    cache_db: Path = Path(os.environ.get("WATCHOUT_CACHE_DB", str(ROOT / "var" / "cache.sqlite3")))

    @property
    def production(self) -> bool:
        return self.env == "production"


settings = Settings()
