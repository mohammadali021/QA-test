import type {
  AppConfig,
  AuthMode,
  PlaywrightAuthConfig,
  PlaywrightFunction,
  PlaywrightProfiles,
} from "../types";

export const DEFAULT_SSO_LOGIN_CODE = `import { expect, Page } from '@playwright/test';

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
}`;

export const DEFAULT_LOGIN_CODE = `import { Page } from '@playwright/test';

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

  const redirect = encodeURIComponent(baseUrl ? \`\${baseUrl}/\` : \`\${authUrl}/\`);
  return \`\${authUrl}/realms/\${realm}/protocol/openid-connect/auth?client_id=\${clientId}&redirect_uri=\${redirect}&response_type=code&scope=openid\`;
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
          ? \`لاگین Keycloak ناموفق — \${err}\`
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
}`;

export const DEFAULT_TEST_CODE = `import { test } from '@playwright/test';
import { login } from './login';

test('Login', async ({ page }) => {
  await login(
    page,
    process.env.AUTH_USERNAME!,
    process.env.AUTH_PASSWORD!
  );
});`;

export const DEFAULT_PLAYWRIGHT_IMAGE =
  "jfrog.balout.co/docker/qa/playwright:latest";

const LEGACY_PLAYWRIGHT_IMAGES = new Set([
  "mcr.microsoft.com/playwright:v1.53.2-jammy",
  "shahab-load/playwright:v1.53.2-jammy",
  "jfrog.balout.co/docker/qa/playwright:v1.53.2-jammy",
]);

export interface PlaywrightEnvVar {
  key: string;
  value: string;
}

export function defaultLoginCodeForMode(mode: "keycloak" | "sso"): string {
  return mode === "keycloak" ? DEFAULT_SSO_LOGIN_CODE : DEFAULT_LOGIN_CODE;
}

export function defaultTestCodeForMode(_mode: "keycloak" | "sso"): string {
  return DEFAULT_TEST_CODE;
}

export function buildDefaultLoginFunction(config: AppConfig): PlaywrightFunction {
  const mode = config.auth?.mode ?? "keycloak";
  return {
    id: "fn-login",
    name: "login",
    filename: "login.ts",
    export_name: "login",
    code: defaultLoginCodeForMode(mode),
    is_entry: true,
  };
}

const DEFAULT_LOGIN_FUNCTION: PlaywrightFunction = {
  id: "fn-login",
  name: "login",
  filename: "login.ts",
  export_name: "login",
  code: DEFAULT_LOGIN_CODE,
  is_entry: true,
};

const SSO_UI_ENV_KEYS = ["AUTH_USERNAME", "AUTH_PASSWORD"] as const;

const KEYCLOAK_UI_ENV_KEYS = [
  "KEYCLOAK_AUTH_URL",
  "KEYCLOAK_REALM",
  "KEYCLOAK_CLIENT_ID",
  "AUTH_USERNAME",
  "AUTH_PASSWORD",
  "BASE_URL",
  "SESSION_WAIT_MS",
  "SESSION_VERIFY_PATH",
  "SESSION_VERIFY_STRICT",
] as const;

const DEPRECATED_PLAYWRIGHT_ENV_KEYS = new Set([
  "SSO_URL",
  "SSO_APP_BUTTON",
  "SSL_PROCEED_LINK",
  "SSL_VERIFY",
]);

interface PlaywrightAuthConfigLegacy {
  sso_app_button?: string;
  ssl_proceed_link?: string;
  login_code?: string;
  extra_functions?: string;
  functions?: PlaywrightFunction[];
}

function normalizeUrl(url: string): string {
  const trimmed = url.trim();
  if (!trimmed) return trimmed;
  if (!/^https?:\/\//i.test(trimmed)) return `https://${trimmed}`;
  return trimmed;
}

export function buildKeycloakOidcLoginUrl(
  baseUrl: string,
  authUrl: string,
  realm: string,
  clientId: string,
): string {
  const base = baseUrl.replace(/\/$/, "");
  const auth = normalizeUrl(authUrl.replace(/\/$/, ""));
  if (!auth || !realm) return auth || base;
  const redirect = encodeURIComponent(base ? `${base}/` : `${auth}/`);
  return `${auth}/realms/${realm}/protocol/openid-connect/auth?client_id=${clientId}&redirect_uri=${redirect}&response_type=code&scope=openid`;
}

function keycloakEnvDefaults(config: AppConfig) {
  const kc = config.keycloak;
  const base = config.base_url.replace(/\/$/, "");
  const auth = normalizeUrl((kc.auth_url ?? "").replace(/\/$/, ""));
  const realm = kc.realm ?? "shahab";
  const clientId = kc.client_id ?? "shahab-gateway";
  const username = kc.username ?? "admin";
  const password = kc.password ?? "admin";
  return {
    KEYCLOAK_AUTH_URL: auth,
    KEYCLOAK_REALM: realm,
    KEYCLOAK_CLIENT_ID: clientId,
    AUTH_USERNAME: username,
    AUTH_PASSWORD: password,
    BASE_URL: base,
  };
}

export function newFunctionTemplate(exportName: string): string {
  const name = exportName.trim() || "helper";
  return `import { Page } from '@playwright/test';

export async function ${name}(page: Page) {
  // function body
}`;
}

export function createPlaywrightFunction(exportName: string): PlaywrightFunction {
  const safe = exportName.replace(/[^\w]/g, "") || "helper";
  return {
    id: `fn-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    name: safe,
    filename: `${safe}.ts`,
    export_name: safe,
    code: newFunctionTemplate(safe),
    is_entry: false,
  };
}

function normalizeCode(code: string): string {
  return code.replace(/\s+/g, " ").trim();
}

// Old Keycloak stock login (no goto BASE_URL) — only used to migrate SSO-mode leftovers
const LEGACY_KEYCLOAK_LOGIN = normalizeCode(`import { Page } from '@playwright/test';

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

  const redirect = encodeURIComponent(baseUrl ? \`\${baseUrl}/\` : \`\${authUrl}/\`);
  return \`\${authUrl}/realms/\${realm}/protocol/openid-connect/auth?client_id=\${clientId}&redirect_uri=\${redirect}&response_type=code&scope=openid\`;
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
          ? \`لاگین Keycloak ناموفق — \${err}\`
          : 'لاگین Keycloak ناموفق — هنوز روی صفحه Sign In هستید؛ AUTH_USERNAME و AUTH_PASSWORD را چک کنید'
      );
    }
    await waitReady(page);
  }
}`);
const LEGACY_SSO_STANDALONE_TEST = normalizeCode(`import { test, expect } from '@playwright/test';

test('User can login', async ({ page }) => {
  await page.goto('http://sso.com/login');

  await page.getByRole('textbox', { name: 'Username' }).fill('admin');
  await page.getByRole('textbox', { name: 'Password' }).fill('123456');

  await page.getByRole('button', { name: 'Login' }).click();

  await page.waitForTimeout(3000);
  await page.getByRole('button', { name: 'simorgh-101' }).click();

  if (await page.getByText('Your connection is not private').isVisible().catch(() => false)) {
    await page.getByRole('button', { name: 'Advanced' }).click();
    await page.getByRole('link', { name: 'Proceed to shahed.baloot.com' }).click();
  }

  await page.waitForTimeout(3000);
  await expect(page).toHaveURL(/shahed/);
});`);

// Prior stock SSO login templates — upgrade entry login() to current default only.
const LEGACY_SSO_LOGINS = new Set([
  normalizeCode(`import { expect, Page } from '@playwright/test';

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
}`),
  normalizeCode(`import { Page } from '@playwright/test';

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
}`),
]);

export function mergePlaywrightFunctions(
  config: AppConfig,
): PlaywrightFunction[] {
  const pw = config.auth?.playwright as PlaywrightAuthConfigLegacy | undefined;
  const mode = config.auth?.mode ?? "keycloak";
  const saved = pw?.functions;
  if (saved && saved.length > 0) {
    if (mode === "keycloak") {
      return saved.map((fn) => {
        if (!fn.is_entry) return { ...fn };
        const savedLogin = normalizeCode(fn.code);
        if (
          savedLogin === LEGACY_KEYCLOAK_LOGIN ||
          LEGACY_SSO_LOGINS.has(savedLogin)
        ) {
          return { ...fn, code: defaultLoginCodeForMode(mode) };
        }
        return { ...fn };
      });
    }
    return saved.map((fn) => ({ ...fn }));
  }

  const functions: PlaywrightFunction[] = [
    {
      ...DEFAULT_LOGIN_FUNCTION,
      code: pw?.login_code?.trim() ? pw.login_code : defaultLoginCodeForMode(mode),
    },
  ];

  const extra = pw?.extra_functions?.trim();
  if (extra) {
    functions.push({
      id: "fn-helpers",
      name: "helpers",
      filename: "helpers.ts",
      export_name: "helpers",
      code: extra,
      is_entry: false,
    });
  }

  return functions;
}

export function buildDefaultEnvVars(config: AppConfig): PlaywrightEnvVar[] {
  const kcEnv = keycloakEnvDefaults(config);
  const mode = config.auth?.mode ?? "keycloak";
  if (mode === "keycloak") {
    return [
      { key: "AUTH_USERNAME", value: kcEnv.AUTH_USERNAME },
      { key: "AUTH_PASSWORD", value: kcEnv.AUTH_PASSWORD },
    ];
  }
  return [
    { key: "KEYCLOAK_AUTH_URL", value: kcEnv.KEYCLOAK_AUTH_URL },
    { key: "KEYCLOAK_REALM", value: kcEnv.KEYCLOAK_REALM },
    { key: "KEYCLOAK_CLIENT_ID", value: kcEnv.KEYCLOAK_CLIENT_ID },
    { key: "AUTH_USERNAME", value: kcEnv.AUTH_USERNAME },
    { key: "AUTH_PASSWORD", value: kcEnv.AUTH_PASSWORD },
    { key: "BASE_URL", value: kcEnv.BASE_URL },
    { key: "SESSION_WAIT_MS", value: "120000" },
    { key: "SESSION_VERIFY_PATH", value: "none" },
    { key: "SESSION_VERIFY_STRICT", value: "0" },
  ];
}

function uiEnvKeysForMode(mode: "keycloak" | "sso") {
  return mode === "keycloak" ? SSO_UI_ENV_KEYS : KEYCLOAK_UI_ENV_KEYS;
}

export function mergePlaywrightEnvVars(config: AppConfig): PlaywrightEnvVar[] {
  const mode = config.auth?.mode ?? "keycloak";
  const keys = uiEnvKeysForMode(mode);
  const defaults = buildDefaultEnvVars(config);
  const defaultMap = new Map(defaults.map((row) => [row.key, row.value]));
  const saved = config.auth?.playwright?.env_vars;
  if (saved && saved.length > 0) {
    for (const row of saved) {
      const key = row.key.trim();
      if (
        key.length > 0 &&
        !DEPRECATED_PLAYWRIGHT_ENV_KEYS.has(key) &&
        (keys as readonly string[]).includes(key)
      ) {
        defaultMap.set(key, row.value);
      }
    }
  }
  return keys.map((key) => ({
    key,
    value: defaultMap.get(key) ?? "",
  }));
}

export function mergePlaywrightConfig(config: AppConfig) {
  const pw = config.auth?.playwright;
  const mode = config.auth?.mode ?? "keycloak";
  const savedTest = pw?.test_code?.trim() ?? "";
  const test_code = savedTest
    ? mode === "keycloak" && normalizeCode(savedTest) === LEGACY_SSO_STANDALONE_TEST
      ? DEFAULT_TEST_CODE
      : savedTest
    : defaultTestCodeForMode(mode);
  return {
    login_method: "playwright" as const,
    docker_image:
      // Map legacy mcr / shahab-load images to JFrog
      !pw?.docker_image || LEGACY_PLAYWRIGHT_IMAGES.has(pw.docker_image)
        ? DEFAULT_PLAYWRIGHT_IMAGE
        : pw.docker_image,
    env_vars: mergePlaywrightEnvVars(config),
    functions: mergePlaywrightFunctions(config),
    test_code,
  };
}

export type MergedPlaywrightConfig = ReturnType<typeof mergePlaywrightConfig>;

function snapshotPlaywright(pw: MergedPlaywrightConfig): PlaywrightAuthConfig {
  return {
    login_method: "playwright",
    docker_image: pw.docker_image,
    env_vars: pw.env_vars,
    functions: pw.functions,
    test_code: pw.test_code,
  };
}

function defaultsForMode(config: AppConfig, mode: AuthMode): PlaywrightAuthConfig {
  const provisional: AppConfig = {
    ...config,
    auth: {
      mode,
      sso_url: config.auth?.sso_url ?? "https://sso.com",
      username: config.auth?.username ?? "admin",
      password: config.auth?.password ?? "admin",
      playwright: config.auth?.playwright,
      playwright_profiles: config.auth?.playwright_profiles,
    },
  };
  return {
    login_method: "playwright",
    docker_image: DEFAULT_PLAYWRIGHT_IMAGE,
    env_vars: buildDefaultEnvVars(provisional),
    functions: [buildDefaultLoginFunction(provisional)],
    test_code: defaultTestCodeForMode(mode),
  };
}

/** Switch SSO/Keycloak while keeping each mode's last saved Playwright config. */
export function switchAuthMode(config: AppConfig, nextMode: AuthMode): AuthConfig {
  const currentMode: AuthMode = config.auth?.mode ?? "keycloak";
  const currentPw = snapshotPlaywright(mergePlaywrightConfig(config));
  const profiles: PlaywrightProfiles = { ...(config.auth?.playwright_profiles ?? {}) };

  profiles[currentMode] = currentPw;

  const nextPw = profiles[nextMode]
    ? { ...profiles[nextMode]!, login_method: "playwright" as const }
    : defaultsForMode(config, nextMode);

  profiles[nextMode] = nextPw;

  return {
    mode: nextMode,
    sso_url: config.auth?.sso_url ?? "https://sso.com",
    username: config.auth?.username ?? "admin",
    password: config.auth?.password ?? "admin",
    playwright: nextPw,
    playwright_profiles: profiles,
  };
}

/** Patch active Playwright config and keep the current mode profile in sync. */
export function patchPlaywrightAuth(
  config: AppConfig,
  patch: Partial<MergedPlaywrightConfig>,
): AuthConfig {
  const mode: AuthMode = config.auth?.mode ?? "keycloak";
  const merged = mergePlaywrightConfig(config);
  const nextPw = snapshotPlaywright({ ...merged, ...patch, login_method: "playwright" });
  return {
    mode,
    sso_url: config.auth?.sso_url ?? "https://sso.com",
    username: config.auth?.username ?? "admin",
    password: config.auth?.password ?? "admin",
    playwright: nextPw,
    playwright_profiles: {
      ...(config.auth?.playwright_profiles ?? {}),
      [mode]: nextPw,
    },
  };
}
