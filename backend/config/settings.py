"""
Django settings for the WARETRACE platform (Supabase PostgreSQL + Channels WebSockets).
"""
from __future__ import annotations

import os
import secrets
import sys
from pathlib import Path

import dj_database_url
from django.core.exceptions import ImproperlyConfigured
from dotenv import load_dotenv

BASE_DIR = Path(__file__).resolve().parent.parent
REPO_ROOT = BASE_DIR.parent

# Match Vite convention: .env then .env.local override
load_dotenv(REPO_ROOT / ".env", override=False)
load_dotenv(REPO_ROOT / ".env.local", override=True)

DEBUG = os.environ.get("DJANGO_DEBUG", "true").strip().lower() in {"1", "true", "yes", "on"}
_running_tests = "pytest" in sys.modules or bool(os.environ.get("PYTEST_CURRENT_TEST"))

_raw_demo = os.environ.get("WARETRACE_DEMO_MODE", "").strip().lower()
if _raw_demo in {"1", "true", "yes", "on"}:
    WARETRACE_DEMO_MODE = True
elif _raw_demo in {"0", "false", "no", "off"}:
    WARETRACE_DEMO_MODE = False
else:
    WARETRACE_DEMO_MODE = DEBUG

if not DEBUG and not _running_tests and WARETRACE_DEMO_MODE:
    raise ImproperlyConfigured("WARETRACE_DEMO_MODE cannot be enabled when DJANGO_DEBUG=false.")

_env_django_secret = os.environ.get("DJANGO_SECRET_KEY", "").strip()
_env_session_secret = os.environ.get("WARETRACE_SESSION_SECRET", "").strip()

if not DEBUG and not _running_tests:
    if not _env_django_secret:
        raise ImproperlyConfigured("DJANGO_SECRET_KEY must be set when DJANGO_DEBUG=false.")
    if not _env_session_secret:
        raise ImproperlyConfigured("WARETRACE_SESSION_SECRET must be set when DJANGO_DEBUG=false.")
    SECRET_KEY = _env_django_secret
    WARETRACE_SESSION_SECRET = _env_session_secret
else:
    SECRET_KEY = _env_django_secret or _env_session_secret or secrets.token_urlsafe(48)
    WARETRACE_SESSION_SECRET = _env_session_secret or secrets.token_urlsafe(48)

_raw_hosts = os.environ.get("DJANGO_ALLOWED_HOSTS", "*").strip()
ALLOWED_HOSTS = [h.strip() for h in _raw_hosts.split(",") if h.strip()] or ["*"]

INSTALLED_APPS = [
    "django.contrib.admin",
    "django.contrib.contenttypes",
    "django.contrib.auth",
    "django.contrib.sessions",
    "django.contrib.messages",
    "django.contrib.staticfiles",
    "corsheaders",
    "rest_framework",
    "channels",
    "core",
    "warehouse",
    "audits",
    "robotics",
    "knowledge",
    "optimization",
]

MIDDLEWARE = [
    "corsheaders.middleware.CorsMiddleware",
    "django.middleware.security.SecurityMiddleware",
    "whitenoise.middleware.WhiteNoiseMiddleware",
    "django.contrib.sessions.middleware.SessionMiddleware",
    "django.middleware.common.CommonMiddleware",
    "django.middleware.csrf.CsrfViewMiddleware",
    "django.contrib.auth.middleware.AuthenticationMiddleware",
    "django.contrib.messages.middleware.MessageMiddleware",
]

ROOT_URLCONF = "config.urls"
APPEND_SLASH = False
ASGI_APPLICATION = "config.asgi.application"
WSGI_APPLICATION = "config.wsgi.application"

TEMPLATES = [
    {
        "BACKEND": "django.template.backends.django.DjangoTemplates",
        "DIRS": [REPO_ROOT / "dist"],
        "APP_DIRS": True,
        "OPTIONS": {
            "context_processors": [
                "django.template.context_processors.request",
                "django.contrib.auth.context_processors.auth",
                "django.contrib.messages.context_processors.messages",
            ],
        },
    },
]

# Database: Supabase PostgreSQL primary via SUPABASE_DB_URL / DATABASE_URL
# (or discrete SUPABASE_DB_HOST / SUPABASE_DB_PASSWORD), with explicit local
# SQLite fallback when no Postgres URL is configured.
# During pytest runs, isolate tests onto SQLite unless WARETRACE_TEST_DB_URL is set.
_running_pytest = _running_tests
if _running_pytest:
    _db_url = os.environ.get("WARETRACE_TEST_DB_URL", "").strip()
    _db_host = ""
    _db_password = ""
else:
    _db_url = (
        os.environ.get("SUPABASE_DB_URL", "").strip()
        or os.environ.get("DATABASE_URL", "").strip()
    )
    _db_host = os.environ.get("SUPABASE_DB_HOST", "").strip()
    _db_password = os.environ.get("SUPABASE_DB_PASSWORD", "")

if _db_url:
    if "[YOUR-PASSWORD]" in _db_url or "[YOUR_PASSWORD]" in _db_url:
        raise ImproperlyConfigured(
            "SUPABASE_DB_URL still contains the [YOUR-PASSWORD] placeholder. "
            "Replace it with your Supabase database password or clear SUPABASE_DB_URL to use local SQLite."
        )
    _is_pooler = (
        os.environ.get("SUPABASE_POOLER", "").strip().lower() in {"1", "true", "yes"}
        or ":6543" in _db_url
    )
    _is_local = "localhost" in _db_url or "127.0.0.1" in _db_url
    _db_cfg = dj_database_url.parse(
        _db_url,
        conn_max_age=0 if _is_pooler else 600,
        ssl_require=not _is_local,
    )
    if _db_password:
        _db_cfg["PASSWORD"] = _db_password
    if _is_pooler:
        _db_cfg["DISABLE_SERVER_SIDE_CURSORS"] = True
    _db_cfg.setdefault("OPTIONS", {})
    _db_cfg["OPTIONS"].setdefault("connect_timeout", 10)
    DATABASES = {"default": _db_cfg}
elif _db_host and _db_password:
    _db_port = os.environ.get("SUPABASE_DB_PORT", "5432").strip() or "5432"
    _is_pooler = (
        os.environ.get("SUPABASE_POOLER", "").strip().lower() in {"1", "true", "yes"}
        or _db_port == "6543"
    )
    _is_local = _db_host in {"localhost", "127.0.0.1"}
    _db_cfg = {
        "ENGINE": "django.db.backends.postgresql",
        "NAME": os.environ.get("SUPABASE_DB_NAME", "postgres").strip() or "postgres",
        "USER": os.environ.get("SUPABASE_DB_USER", "postgres").strip() or "postgres",
        "PASSWORD": _db_password,
        "HOST": _db_host,
        "PORT": _db_port,
        "CONN_MAX_AGE": 0 if _is_pooler else 600,
        "OPTIONS": {"connect_timeout": 10, **({} if _is_local else {"sslmode": "require"})},
    }
    if _is_pooler:
        _db_cfg["DISABLE_SERVER_SIDE_CURSORS"] = True
    DATABASES = {"default": _db_cfg}
else:
    _sqlite_raw = os.environ.get("WARETRACE_DB_PATH", "").strip()
    if _sqlite_raw == ":memory:":
        _sqlite_name = ":memory:"
    elif _sqlite_raw:
        _p = Path(_sqlite_raw)
        _sqlite_name = str(_p if _p.is_absolute() else (REPO_ROOT / _p).resolve())
    else:
        _sqlite_name = str((REPO_ROOT / "data" / "waretrace_django.sqlite").resolve())
    if _sqlite_name != ":memory:":
        Path(_sqlite_name).parent.mkdir(parents=True, exist_ok=True)
    DATABASES = {
        "default": {
            "ENGINE": "django.db.backends.sqlite3",
            "NAME": _sqlite_name,
        }
    }

# Channels layer: Redis when REDIS_URL is configured, InMemoryChannelLayer otherwise
_redis_url = os.environ.get("REDIS_URL", "").strip()
if _redis_url:
    CHANNEL_LAYERS = {
        "default": {
            "BACKEND": "channels_redis.core.RedisChannelLayer",
            "CONFIG": {"hosts": [_redis_url]},
        }
    }
else:
    CHANNEL_LAYERS = {
        "default": {
            "BACKEND": "channels.layers.InMemoryChannelLayer",
        }
    }

REST_FRAMEWORK = {
    "DEFAULT_AUTHENTICATION_CLASSES": [
        "core.auth.WaretraceBearerAuthentication",
    ],
    "DEFAULT_PERMISSION_CLASSES": [
        "rest_framework.permissions.AllowAny",
    ],
    "EXCEPTION_HANDLER": "core.exceptions.waretrace_exception_handler",
    "UNAUTHENTICATED_USER": None,
}

_app_url = os.environ.get("APP_URL", "").strip()
_extra_cors = [o.strip() for o in os.environ.get("CORS_ALLOWED_ORIGINS", "").split(",") if o.strip()]
CORS_ALLOWED_ORIGINS = list(
    dict.fromkeys(
        [
            "http://localhost:3000",
            "http://127.0.0.1:3000",
            "http://localhost:5173",
            "http://127.0.0.1:5173",
            *([_app_url] if _app_url.startswith(("http://", "https://")) else []),
            *_extra_cors,
        ]
    )
)
CORS_ALLOW_ALL_ORIGINS = DEBUG and not _extra_cors
CSRF_TRUSTED_ORIGINS = list(
    dict.fromkeys(
        [
            "http://127.0.0.1:8000",
            "http://localhost:8000",
            "http://localhost:3000",
            "http://127.0.0.1:3000",
            *([_app_url] if _app_url.startswith(("http://", "https://")) else []),
        ]
    )
)

LANGUAGE_CODE = "en-us"
TIME_ZONE = "UTC"
USE_I18N = True
USE_TZ = True

WARETRACE_SERVE_SPA = os.environ.get("WARETRACE_SERVE_SPA", "").strip().lower() in {"1", "true", "yes", "on"}

STATIC_URL = "/static/"
STATIC_ROOT = BASE_DIR / "staticfiles"
STATIC_ROOT.mkdir(parents=True, exist_ok=True)
WHITENOISE_USE_FINDERS = True
STATICFILES_DIRS = []
_dist_dir = REPO_ROOT / "dist"
if WARETRACE_SERVE_SPA and _dist_dir.exists():
    WHITENOISE_ROOT = _dist_dir

DEFAULT_AUTO_FIELD = "django.db.models.BigAutoField"

# WARETRACE platform settings
WARETRACE_LLM_MODEL = os.environ.get("WARETRACE_LLM_MODEL", "gemini-4-hydrogen").strip() or "gemini-4-hydrogen"
WARETRACE_SUPERVISOR_PASSCODE = os.environ.get("WARETRACE_SUPERVISOR_PASSCODE", "").strip()
WARETRACE_SESSION_TTL_SECONDS = int(os.environ.get("WARETRACE_SESSION_TTL_SECONDS", "43200") or "43200")
SUPABASE_URL = os.environ.get("SUPABASE_URL", "").strip()
SUPABASE_ANON_KEY = os.environ.get("SUPABASE_ANON_KEY", "").strip()
SUPABASE_SERVICE_ROLE_KEY = os.environ.get("SUPABASE_SERVICE_ROLE_KEY", "").strip()
SUPABASE_JWT_SECRET = os.environ.get("SUPABASE_JWT_SECRET", "").strip()
DATA_UPLOAD_MAX_MEMORY_SIZE = 4 * 1024 * 1024

# Security defaults
SESSION_COOKIE_HTTPONLY = True
CSRF_COOKIE_HTTPONLY = True
SECURE_CONTENT_TYPE_NOSNIFF = True
X_FRAME_OPTIONS = "DENY"
