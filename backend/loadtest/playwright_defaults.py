"""Default Playwright code and env vars for SSO/Keycloak login."""

from __future__ import annotations

from typing import Any

from urllib.parse import quote

DEFAULT_SSO_LOGIN_CODE = """import { expect, Page } from '@playwright/test';

export async function login(
  page: Page,
  username: string,
  password: string
) {
  await page.goto('http://sso.com/login');

  await page.getByRole('textbox', { name: 'Username' }).fill(username);
  await page.getByRole('textbox', { name: 'Password' }).fill(password);

  await page.getByRole('button', { name: 'Login' }).click();
  await page.waitForTimeout(30000);
  await page.getByRole('button', { name: 'shahed-lab-api' }).click();
  await page.waitForTimeout(40000);
}
"""

DEFAULT_LOGIN_CODE = """import { Page } from '@playwright/test';

async function waitReady(page: Page) {
  await page.waitForLoadState('load');
}

function buildKeycloakLoginUrl(): string {
  const authUrl = (process.env.KEYCLOAK_AUTH_URL ?? '').replace(/\\/$/, '');
  const baseUrl = (process.env.BASE_URL ?? '').replace(/\\/$/, '');
  const realm = process.env.KEYCLOAK_REALM ?? '';
  const clientId = process.env.KEYCLOAK_CLIENT_ID ?? 'shahab-gateway';

  if (!authUrl || !realm) {
    throw new Error('KEYCLOAK_AUTH_URL و KEYCLOAK_REALM الزامی است');
  }

  const redirect = encodeURIComponent(baseUrl ? `${baseUrl}/` : `${authUrl}/`);
  return `${authUrl}/realms/${realm}/protocol/openid-connect/auth?client_id=${clientId}&redirect_uri=${redirect}&response_type=code&scope=openid`;
}

async function keycloakLoginError(page: Page): Promise<string> {
  const alert = page.locator(
    '.pf-v5-c-alert__title, .kc-feedback-text, #input-error, span[id*="input-error"]'
  ).first();
  const text = (await alert.textContent().catch(() => ''))?.trim();
  return text || '';
}

export async function login(
  page: Page,
  username: string,
  password: string
) {
  const baseUrl = (process.env.BASE_URL ?? '').replace(/\\/$/, '');
  const loginUrl = buildKeycloakLoginUrl();
  if (!loginUrl) {
    throw new Error('KEYCLOAK_AUTH_URL یا BASE_URL تنظیم نشده');
  }

  await page.goto(loginUrl);
  await waitReady(page);

  const userField = page.getByRole('textbox', { name: /username|email|user/i }).first();
  await userField.waitFor({ state: 'visible', timeout: 30_000 });
  await userField.fill(username);

  const passField = page.getByRole('textbox', { name: /password/i }).first();
  await passField.fill(password);

  const loginBtn = page.getByRole('button', { name: /^sign in$|login|ورود/i }).first();
  await loginBtn.click();

  const leftLogin = await page
    .waitForURL(
      (url) => {
        if (baseUrl && url.href.startsWith(baseUrl)) return true;
        return !url.pathname.includes('/protocol/openid-connect/auth');
      },
      { timeout: 30_000, waitUntil: 'load' }
    )
    .then(() => true)
    .catch(() => false);

  if (!leftLogin) {
    const stillOnLogin = await page
      .getByRole('heading', { name: /sign in to your account/i })
      .isVisible({ timeout: 2_000 })
      .catch(() => false);
    if (stillOnLogin) {
      const err = await keycloakLoginError(page);
      throw new Error(
        err
          ? `لاگین Keycloak ناموفق — ${err}`
          : 'لاگین Keycloak ناموفق — هنوز روی صفحه Sign In هستید؛ AUTH_USERNAME و AUTH_PASSWORD را چک کنید'
      );
    }
    await waitReady(page);
  }

  // Open the app if IdP did not redirect there (edit/remove if you handle this yourself)
  if (baseUrl && !page.url().startsWith(baseUrl)) {
    await page.goto(baseUrl, { waitUntil: 'load' });
    await waitReady(page);
  }
}
"""

DEFAULT_TEST_CODE = """import { test } from '@playwright/test';
import { login } from './login';

test('Login', async ({ page }) => {
  await login(
    page,
    process.env.AUTH_USERNAME!,
    process.env.AUTH_PASSWORD!
  );
});
"""

DEFAULT_EXTRA_FUNCTIONS = ""

# Playwright image — in prod from env (CI_PIPELINE_ID tag); not editable in UI
_DEFAULT_PLAYWRIGHT_IMAGE = "jfrog.balout.co/docker/qa/playwright:latest"


def get_playwright_image() -> str:
    import os

    return (os.environ.get("PLAYWRIGHT_IMAGE") or "").strip() or _DEFAULT_PLAYWRIGHT_IMAGE


# Compat with old imports — env is already set at container start
PLAYWRIGHT_IMAGE = get_playwright_image()
PLAYWRIGHT_TEST_VERSION = "1.53.2"
# Legacy names mapped to the registry image
PLAYWRIGHT_IMAGE_ALIASES = (
    "mcr.microsoft.com/playwright:v1.53.2-jammy",
    "shahab-load/playwright:v1.53.2-jammy",
    "jfrog.balout.co/docker/qa/playwright:v1.53.2-jammy",
)

DEFAULT_LOGIN_FUNCTION: dict[str, Any] = {
    "id": "fn-login",
    "name": "login",
    "filename": "login.ts",
    "export_name": "login",
    "code": DEFAULT_LOGIN_CODE,
    "is_entry": True,
}

SSO_UI_ENV_KEYS = ("AUTH_USERNAME", "AUTH_PASSWORD")

KEYCLOAK_UI_ENV_KEYS = DEFAULT_ENV_VAR_KEYS = (
    "KEYCLOAK_AUTH_URL",
    "KEYCLOAK_REALM",
    "KEYCLOAK_CLIENT_ID",
    "AUTH_USERNAME",
    "AUTH_PASSWORD",
    "BASE_URL",
    "SESSION_WAIT_MS",
    "SESSION_VERIFY_PATH",
    "SESSION_VERIFY_STRICT",
)

DEPRECATED_PLAYWRIGHT_ENV_KEYS = frozenset(
    {"SSO_URL", "SSO_APP_BUTTON", "SSL_PROCEED_LINK", "SSL_VERIFY"}
)


def _normalize_url(url: str) -> str:
    url = (url or "").strip()
    if not url:
        return url
    if not url.startswith(("http://", "https://")):
        return f"https://{url}"
    return url


def build_keycloak_oidc_login_url(
    *,
    base_url: str,
    auth_url: str,
    realm: str,
    client_id: str,
) -> str:
    base = str(base_url or "").rstrip("/")
    auth = _normalize_url(str(auth_url or "").rstrip("/"))
    if not auth or not realm:
        return auth or base
    redirect = quote(f"{base}/" if base else f"{auth}/", safe="")
    return (
        f"{auth}/realms/{realm}/protocol/openid-connect/auth"
        f"?client_id={client_id}&redirect_uri={redirect}&response_type=code&scope=openid"
    )


def _keycloak_env_defaults(config: dict[str, Any]) -> dict[str, str]:
    kc = config.get("keycloak") or {}
    base = str(config.get("base_url", "")).rstrip("/")
    auth = _normalize_url(str(kc.get("auth_url", "")).rstrip("/"))
    realm = str(kc.get("realm") or "shahab")
    client_id = str(kc.get("client_id") or "shahab-gateway")
    username = str(kc.get("username", "admin"))
    password = str(kc.get("password", "admin"))
    return {
        "KEYCLOAK_AUTH_URL": auth,
        "KEYCLOAK_REALM": realm,
        "KEYCLOAK_CLIENT_ID": client_id,
        "AUTH_USERNAME": username,
        "AUTH_PASSWORD": password,
        "BASE_URL": base,
    }


def keycloak_login_url_for_config(config: dict[str, Any]) -> str:
    kc_env = _keycloak_env_defaults(config)
    return build_keycloak_oidc_login_url(
        base_url=kc_env["BASE_URL"],
        auth_url=kc_env["KEYCLOAK_AUTH_URL"],
        realm=kc_env["KEYCLOAK_REALM"],
        client_id=kc_env["KEYCLOAK_CLIENT_ID"],
    )


def _ui_env_keys_for_mode(mode: str) -> tuple[str, ...]:
    return SSO_UI_ENV_KEYS if mode == "keycloak" else KEYCLOAK_UI_ENV_KEYS


def build_default_env_vars(config: dict[str, Any]) -> list[dict[str, str]]:
    kc_env = _keycloak_env_defaults(config)
    mode = str((config.get("auth") or {}).get("mode") or "keycloak")
    if mode == "keycloak":
        return [
            {"key": "AUTH_USERNAME", "value": kc_env["AUTH_USERNAME"]},
            {"key": "AUTH_PASSWORD", "value": kc_env["AUTH_PASSWORD"]},
        ]
    return [
        {"key": "KEYCLOAK_AUTH_URL", "value": kc_env["KEYCLOAK_AUTH_URL"]},
        {"key": "KEYCLOAK_REALM", "value": kc_env["KEYCLOAK_REALM"]},
        {"key": "KEYCLOAK_CLIENT_ID", "value": kc_env["KEYCLOAK_CLIENT_ID"]},
        {"key": "AUTH_USERNAME", "value": kc_env["AUTH_USERNAME"]},
        {"key": "AUTH_PASSWORD", "value": kc_env["AUTH_PASSWORD"]},
        {"key": "BASE_URL", "value": kc_env["BASE_URL"]},
        {"key": "SESSION_WAIT_MS", "value": "120000"},
        {"key": "SESSION_VERIFY_PATH", "value": "none"},
        {"key": "SESSION_VERIFY_STRICT", "value": "0"},
    ]


def _runtime_env_vars(config: dict[str, Any]) -> dict[str, str]:
    kc_env = _keycloak_env_defaults(config)
    mode = str((config.get("auth") or {}).get("mode") or "keycloak")
    runtime = {
        "BASE_URL": kc_env["BASE_URL"],
        "SESSION_WAIT_MS": "120000",
        "SESSION_VERIFY_PATH": "none",
        "SESSION_VERIFY_STRICT": "0",
    }
    if mode == "sso":
        runtime.update(
            {
                "KEYCLOAK_AUTH_URL": kc_env["KEYCLOAK_AUTH_URL"],
                "KEYCLOAK_REALM": kc_env["KEYCLOAK_REALM"],
                "KEYCLOAK_CLIENT_ID": kc_env["KEYCLOAK_CLIENT_ID"],
            }
        )
    return runtime


def _ui_env_vars(config: dict[str, Any]) -> list[dict[str, str]]:
    mode = str((config.get("auth") or {}).get("mode") or "keycloak")
    keys = _ui_env_keys_for_mode(mode)
    defaults = build_default_env_vars(config)
    default_map = {row["key"]: row["value"] for row in defaults}
    auth = config.get("auth") or {}
    pw = auth.get("playwright") or {}
    saved = pw.get("env_vars")
    if isinstance(saved, list) and saved:
        for item in saved:
            if not isinstance(item, dict):
                continue
            key = str(item.get("key", "")).strip()
            if not key or key in DEPRECATED_PLAYWRIGHT_ENV_KEYS:
                continue
            if key in keys:
                default_map[key] = str(item.get("value", ""))
    return [{"key": key, "value": default_map[key]} for key in keys]


def merge_env_vars(config: dict[str, Any]) -> list[dict[str, str]]:
    merged = {**_runtime_env_vars(config), **env_vars_to_dict(_ui_env_vars(config))}
    return [{"key": key, "value": value} for key, value in merged.items()]


def env_vars_to_dict(rows: list[dict[str, str]]) -> dict[str, str]:
    out: dict[str, str] = {}
    for row in rows:
        key = str(row.get("key", "")).strip()
        if not key:
            continue
        out[key] = str(row.get("value", ""))
    return out


def _file_stem(filename: str) -> str:
    name = str(filename).strip()
    if name.lower().endswith(".ts"):
        return name[:-3]
    return name


def default_login_code_for_mode(mode: str) -> str:
    return DEFAULT_SSO_LOGIN_CODE if mode == "keycloak" else DEFAULT_LOGIN_CODE


def default_test_code_for_mode(mode: str) -> str:
    return DEFAULT_TEST_CODE


def _normalize_code(code: str) -> str:
    return " ".join(str(code or "").split())


# Prior stock SSO login templates — upgrade entry login() to current default only.
_LEGACY_SSO_LOGINS = {
    _normalize_code(
        """import { expect, Page } from '@playwright/test';

export async function login(
  page: Page,
  username: string,
  password: string
) {
  await page.goto('http://sso.com/login');

  await page.getByRole('textbox', { name: 'Username' }).fill(username);
  await page.getByRole('textbox', { name: 'Password' }).fill(password);

  await page.getByRole('button', { name: 'Login' }).click();

  await page.waitForTimeout(3000);
  await page.getByRole('button', { name: 'simorgh-101' }).click();

  if (await page.getByText('Your connection is not private').isVisible().catch(() => false)) {
    await page.getByRole('button', { name: 'Advanced' }).click();
    await page.getByRole('link', { name: 'Proceed to shahed.baloot.com' }).click();
  }

  await page.waitForTimeout(3000);
  await expect(page).toHaveURL(/shahed/);
}
"""
    ),
    _normalize_code(
        """import { Page } from '@playwright/test';

export async function login(
  page: Page,
  username: string,
  password: string
) {
  const baseUrl = (process.env.BASE_URL ?? '').replace(/\\/$/, '');

  await page.goto('http://sso.com/login');

  await page.getByRole('textbox', { name: 'Username' }).fill(username);
  await page.getByRole('textbox', { name: 'Password' }).fill(password);

  await page.getByRole('button', { name: 'Login' }).click();

  await page.waitForTimeout(3000);
  await page.getByRole('button', { name: 'simorgh-101' }).click();

  if (await page.getByText('Your connection is not private').isVisible().catch(() => false)) {
    await page.getByRole('button', { name: 'Advanced' }).click();
    await page.getByRole('link', { name: 'Proceed to shahed.baloot.com' }).click();
  }

  await page.waitForTimeout(3000);

  // Open the app after portal login (edit/remove if your flow already lands on BASE_URL)
  if (baseUrl && !page.url().startsWith(baseUrl)) {
    await page.goto(baseUrl, { waitUntil: 'load' });
  }
}
"""
    ),
}


def _profile_snapshot(pw: dict[str, Any]) -> dict[str, Any]:
    return {
        "login_method": "playwright",
        "docker_image": get_playwright_image(),
        "env_vars": list(pw.get("env_vars") or []),
        "functions": list(pw.get("functions") or []),
        "test_code": str(pw.get("test_code") or ""),
    }


def build_playwright_for_mode(config: dict[str, Any], mode: str) -> dict[str, Any]:
    provisional = dict(config)
    auth = dict(provisional.get("auth") or {})
    auth["mode"] = mode
    provisional["auth"] = auth
    return {
        "login_method": "playwright",
        "docker_image": get_playwright_image(),
        "env_vars": build_default_env_vars(provisional),
        "functions": [
            {
                **DEFAULT_LOGIN_FUNCTION,
                "code": default_login_code_for_mode(mode),
            }
        ],
        "test_code": default_test_code_for_mode(mode),
    }


def ensure_playwright_config(config: dict[str, Any]) -> tuple[dict[str, Any], bool]:
    """Fill missing Playwright login defaults for new/legacy users. Returns (config, changed)."""
    changed = False
    auth = config.setdefault("auth", {})
    if not isinstance(auth, dict):
        auth = {}
        config["auth"] = auth
        changed = True

    mode = str(auth.get("mode") or "keycloak")
    if mode not in ("keycloak", "sso"):
        mode = "keycloak"
        auth["mode"] = mode
        changed = True

    pw = auth.setdefault("playwright", {})
    if not isinstance(pw, dict):
        pw = {}
        auth["playwright"] = pw
        changed = True

    image = get_playwright_image()
    if pw.get("docker_image") != image:
        pw["docker_image"] = image
        changed = True

    functions = pw.get("functions")
    if not isinstance(functions, list) or not functions:
        pw["functions"] = [
            {
                **DEFAULT_LOGIN_FUNCTION,
                "code": default_login_code_for_mode(mode),
            }
        ]
        changed = True
    else:
        upgraded: list[dict[str, Any]] = []
        for item in functions:
            if not isinstance(item, dict):
                continue
            row = dict(item)
            code = str(row.get("code") or "")
            if row.get("is_entry") and _normalize_code(code) in _LEGACY_SSO_LOGINS:
                row["code"] = default_login_code_for_mode(mode)
                changed = True
            upgraded.append(row)
        if upgraded:
            pw["functions"] = upgraded

    if not str(pw.get("test_code") or "").strip():
        pw["test_code"] = default_test_code_for_mode(mode)
        changed = True

    env_vars = pw.get("env_vars")
    if not isinstance(env_vars, list) or not env_vars:
        pw["env_vars"] = build_default_env_vars(config)
        changed = True

    profiles = auth.setdefault("playwright_profiles", {})
    if not isinstance(profiles, dict):
        profiles = {}
        auth["playwright_profiles"] = profiles
        changed = True

    if mode not in profiles or not isinstance(profiles.get(mode), dict) or not profiles[mode]:
        profiles[mode] = _profile_snapshot(pw)
        changed = True

    for profile_mode in ("keycloak", "sso"):
        profile = profiles.get(profile_mode)
        if not isinstance(profile, dict) or not profile.get("functions"):
            profiles[profile_mode] = build_playwright_for_mode(config, profile_mode)
            changed = True
        elif isinstance(profile, dict):
            profile["docker_image"] = image

    return config, changed


def merge_functions(pw: dict[str, Any], *, mode: str = "keycloak") -> list[dict[str, Any]]:
    saved = pw.get("functions")
    if isinstance(saved, list) and saved:
        rows: list[dict[str, Any]] = []
        for item in saved:
            if not isinstance(item, dict):
                continue
            code = str(item.get("code", "")).strip()
            if not code:
                continue
            rows.append(
                {
                    "id": str(item.get("id") or f"fn-{len(rows)}"),
                    "name": str(item.get("name") or item.get("export_name") or "helper"),
                    "filename": str(item.get("filename") or "helper.ts"),
                    "export_name": str(item.get("export_name") or item.get("name") or "helper"),
                    "code": code,
                    "is_entry": bool(item.get("is_entry")),
                }
            )
        if rows:
            if not any(row["is_entry"] for row in rows):
                rows[0]["is_entry"] = True
            return rows

    functions: list[dict[str, Any]] = [
        {
            **DEFAULT_LOGIN_FUNCTION,
            "code": str(pw.get("login_code") or default_login_code_for_mode(mode)),
        }
    ]
    extra = str(pw.get("extra_functions") or "").strip()
    if extra:
        functions.append(
            {
                "id": "fn-helpers",
                "name": "helpers",
                "filename": "helpers.ts",
                "export_name": "helpers",
                "code": extra,
                "is_entry": False,
            }
        )
    return functions


def entry_function(pw: dict[str, Any], *, mode: str = "keycloak") -> dict[str, Any]:
    functions = merge_functions(pw, mode=mode)
    for fn in functions:
        if fn.get("is_entry"):
            return fn
    return functions[0]


def build_run_session_spec(entry: dict[str, Any]) -> str:
    stem = _file_stem(str(entry.get("filename") or "login.ts"))
    export_name = str(entry.get("export_name") or entry.get("name") or "login")
    return f"""import {{ test, chromium, expect }} from '@playwright/test';
import {{ {export_name} }} from './{stem}';

const VIDEO_FILE = './videos/last-capture.webm';
const VERIFY_PATH = (process.env.SESSION_VERIFY_PATH || 'none').trim();
const VERIFY_STRICT = (process.env.SESSION_VERIFY_STRICT ?? '0') === '1';

async function verifyCapturedSession(
  page: import('@playwright/test').Page,
  context: import('@playwright/test').BrowserContext,
  baseUrl: string,
) {{
  const cookies = await context.cookies();
  const hasCookies = cookies.some((c) => Boolean(c.name && c.value));
  expect(hasCookies, 'هیچ کوکی سشن ذخیره نشد').toBeTruthy();

  const skipApi =
    !baseUrl ||
    !VERIFY_PATH ||
    VERIFY_PATH === 'none' ||
    VERIFY_PATH === 'off' ||
    VERIFY_PATH === '0';
  if (skipApi) return;

  const verifyUrl = `${{baseUrl}}${{VERIFY_PATH.startsWith('/') ? '' : '/'}}${{VERIFY_PATH}}`;
  const verifyResp = await page.request.get(verifyUrl);
  const status = verifyResp.status();

  if (verifyResp.ok()) {{
    const verifyBody = await verifyResp.text();
    expect(
      verifyBody.trim().startsWith('{{'),
      'پاسخ api-docs باید JSON باشد'
    ).toBeTruthy();
    return;
  }}

  if (!VERIFY_STRICT && status >= 500 && status < 600) {{
    console.warn(
      `تأیید API ناموفق (${{status}}) — اپ موقتاً در دسترس نیست؛ سشن بر اساس کوکی ذخیره می‌شود`
    );
    return;
  }}

  expect(
    verifyResp.ok(),
    `سشن نامعتبر — ${{VERIFY_PATH}} → ${{status}}`
  ).toBeTruthy();
}}

test('capture session', async () => {{
  const username = process.env.AUTH_USERNAME ?? 'admin';
  const password = process.env.AUTH_PASSWORD ?? 'admin';
  const baseUrl = (process.env.BASE_URL ?? '').replace(/\\/$/, '');

  const browser = await chromium.launch({{ headless: true }});
  const context = await browser.newContext({{
    ignoreHTTPSErrors: true,
    recordVideo: {{ dir: './videos', size: {{ width: 1280, height: 720 }} }},
  }});
  const page = await context.newPage();

  // Navigation to BASE_URL (if needed) belongs in login() — user-editable Playwright code.
  await {export_name}(page, username, password);

  await verifyCapturedSession(page, context, baseUrl);

  // Pause briefly so the final state is visible in the video
  await page.waitForTimeout(2_000);

  await context.storageState({{ path: './storage-state.json' }});

  const video = page.video();
  await page.close();
  await context.close();
  if (video) {{
    await video.saveAs(VIDEO_FILE);
  }}
  await browser.close();
}});
"""
