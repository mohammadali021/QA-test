# سامانه تست بلوط

پنل وب برای تست API پروژه‌های **بلوط**: دریافت Swagger، تست سریع HTTP، بار k6، قرارداد Schemathesis، سناریوهای integration، قوانین اعتبارسنجی، زمان‌بندی خودکار و گزارش‌گیری با Grafana.

📘 **راهنمای کاربری (UI):** [USER_GUIDE.md](./USER_GUIDE.md)

**Stack:** React (RTL) + Vite · Django · k6 · Schemathesis · Prometheus · Grafana

---

## شروع سریع

```bash
cd /home/mohsen/shahab-load-test
cp .env.example .env   # در صورت نیاز ADMIN_USERNAME / ADMIN_PASSWORD را ویرایش کنید
make up
```

| آدرس | سرویس |
|------|--------|
| https://127.0.0.1 | رابط کاربری (UI) — HTTPS self-signed |
| http://127.0.0.1:8888 | Backend API |
| http://127.0.0.1:3000 | Grafana |
| http://127.0.0.1:9090 | Prometheus |

**ورود پیش‌فرض:** `admin` / `admin`

---

## معماری

```
┌─────────────┐     proxy      ┌──────────────┐
│  Frontend   │ ─────────────► │ Django API   │
│  (Vite)     │                │  + scheduler │
└─────────────┘                └──────┬───────┘
                                      │
                    ┌─────────────────┼─────────────────┐
                    ▼                 ▼                 ▼
              OpenAPI/Swagger      k6 / curl        Schemathesis
              (sync + probe)    (load test)      (contract test)
                    │                 │                 │
                    └─────────────────┴─────────────────┘
                                      │
                              data/users/{id}/
                         (config, specs, runs, rules)
```

هر کاربر دادهٔ جدا دارد: `data/users/{id}/`

- `config.yaml` — تنظیمات اتصال
- `specs/` — OpenAPI sync‌شده
- `sessions/` — کوکی Keycloak
- `runs/` — گزارش‌های k6 / Schemathesis / تست API / زمان‌بندی
- `scenarios.json` — سناریوهای API و k6
- `api-rules.json` / `schedules.json`

---

## بخش‌های UI

| تب | کاربرد |
|----|--------|
| **تنظیمات** | آدرس API، Keycloak، پروکسی، k6، Schemathesis، **درجه موازی‌سازی تست API** |
| **APIها** | کاوش Swagger، انتخاب endpoint، تست تکی/گروهی |
| **قوانین تست API** | انتظارات پاسخ (status، body، JSON، زمان) |
| **سناریوهای تست API** | چند step ترتیبی، استخراج متغیر، قالب‌های آماده |
| **سناریوهای k6** | بار فشار per-scenario (VUS، مدت، docker/host) |
| **زمان‌بندی** | اجرای خودکار چند سناریo (ترتیبی) + گزارش یکپارche |
| **نتایج** | گزارش‌ها + لینک Grafana |
| **کاربران** | فقط ادمین — CRUD کاربر |

---

## جریان کار معمول

1. **ورود** به سامانه
2. **تنظیمات** — آدرس `base_url`، IP resolve (در صورت DNS داخلی)، ذخیره
3. **تست اتصال Swagger** — بررسی دسترسی به swagger-config
4. **لاگین Keycloak** — ذخیره سشن برای درخواست‌های بعدی
5. **دریافت Swagger** — sync همه سرویس‌ها
6. **سناریوها** — از قالب/nمونه بسازید یا دستی step اضافه کنید
7. **زمان‌بندی** (اختیاری) — چند سناریo را برای cron انتخاب کنید
8. **نتایج** — پیگیری و Grafana

---

## سناریوها

### تست API (probe)

- stepها **به ترتیب** اجرا می‌شوند
- **استخراج متغیر:** روی هر step می‌توانید `name` + `json_path` تعریف کنید (مثلاً `entities.0.id`)
- در step بعدی از `{{name}}` در path، query، header یا body استفاده کنید
- اعمال **قوانین تست API** روی هر step
- گزارش: `run_type: probe`

### k6

- پارامترهای k6 روی **خود سناریo** (VUS، مدت، docker/host)
- URL هر سرویس از OpenAPI spec (نه فقط `base_url` کلی)
- batch stepها به ترتیب
- متریک در Prometheus / Grafana

### Schemathesis

- از تب **APIها** (تکی / انتخاب‌شده / سرویس)
- هنوز به‌عنوان `run_mode` سناریo نیست — فقط از Swagger

---

## زمان‌بندی

- preset: هر N دقیقه/ساعت، روزانه، هفتگی، cron سفارشی
- هر job چند **سناریo** انتخاب می‌کند → **به ترتیب** اجرا می‌شوند
- یک **گزارش والد** (`run_type: schedule`) با جزئیates هر سناریo داخلش
- scheduler هر **۵ ثانیه** cron را بررسی می‌کند (با grace ۹۰ ثانیه)
- **اجرا الان** — منتظر پایان همه سناریoها می‌ماند

---

## تنظیمات مهم

| کلید | توضیح |
|------|--------|
| `base_url` | آدرس API هدف |
| `resolve_ip` | IP ثابت برای hostname داخلی (probe با curl) |
| `keycloak.*` | لاگین خودکار قبل از k6 / Schemathesis |
| `k6.vus` / `k6.duration` | پیش‌فرض سناریoهای k6 |
| `schemathesis.max_examples` | عمق تست قرارداد |
| `api_probe.parallel_workers` | موازی‌سازی batch از Swagger (نه سناریo) |

---

## APIهای Backend (خلاصه)

| Method | Path | توضیح |
|--------|------|--------|
| POST | `/api/auth/login` | ورود سامانه |
| GET/PUT | `/api/config` | تنظیمات کاربر |
| POST | `/api/swagger/sync` | دریافت OpenAPI |
| POST | `/api/tests/probe/selected` | تست API batch |
| POST | `/api/tests/selected` | k6 batch |
| GET/POST/PUT | `/api/scenarios` | CRUD سناریo |
| GET | `/api/scenarios/templates` | قالب‌های آماده |
| POST | `/api/scenarios/example` | ساخت از یک قالب |
| GET/POST/PUT | `/api/schedules` | زمان‌بندی |
| POST | `/api/schedules/run-now` | اجرای فوری job |
| GET/PUT | `/api/rules/api` | قوانین تست API |
| GET | `/api/tests/runs` | لیست گزارش‌ها |

---

## ساختار پروژه

```
shahab-load-test/
├── backend/           # Django (loadtest app)
├── frontend/          # React + Vite + Tailwind
├── config/            # defaults.yaml
├── data/users/        # داده per-user (gitignore)
├── grafana/
├── prometheus/
├── docker-compose.yml
├── scripts/           # اسکریپت‌های بیلد/ذخیره ایمیج Docker
├── Makefile
└── README.md
```

---

## ایمیج‌های Docker (بیلد و آفلاین)

برای انتقال پروژه به محیط بدون اینترنت، ایمیج‌ها را بیلد/دانلود و در پوشه `docker-images/` ذخیره کنید. این پوشه در gitignore است.

### ساختار

```
docker-images/
├── app/     # backend + frontend (بیلد پروژه)
└── deps/    # prometheus, grafana, k6, playwright, ...
```

### بیلد و ذخیره backend/frontend

```bash
./scripts/build-save-app-images.sh
# یا
make images-build-save
```

- `docker compose build backend frontend`
- تگ‌ها: `shahab-load/backend:latest` و `shahab-load/frontend:latest`
- خروجی: `docker-images/app/*.tar`

### دانلود و ذخیره سایر ایمیج‌ها

اگر ایمیج روی سیستم نباشد، ابتدا `docker pull` می‌شود:

```bash
./scripts/pull-save-deps-images.sh
# یا
make images-deps-save
```

ایمیج‌ها:

- `prom/prometheus:v2.47.0`
- `grafana/grafana:10.1.2`
- `grafana/k6:latest`
- `jfrog.balout.co/docker/qa/playwright:latest` (ایمیج Playwright با `@playwright/test` نصب‌شده — برای airgap ضروری است؛ همان تگ runtime)
- `python:3.12-slim` (پایه backend)
- `node:20-alpine` (پایه frontend)
- `docker:27-cli` (پایه backend)

خروجی: `docker-images/deps/*.tar`

### بارگذاری در محیط مقصد

```bash
./scripts/load-images.sh
# یا
make images-load
```

همه فایل‌های `.tar` از `docker-images/app` و `docker-images/deps` با `docker load` بارگذاری می‌شوند.

### اجرای Production روی سرور

روی سرور مقصد این ساختار کافی است:

```
docker-compose-prod.yml
grafana/
prometheus/
config/          # defaults.yaml (Playwright و بقیه پیش‌فرض‌ها)
.env             # از .env.prod.example (نه .env.example توسعه)
```

```bash
cp .env.prod.example .env   # SECRET و ADMIN_PASSWORD را عوض کنید
make images-load
make up-prod
```

تفاوت `.env` توسعه و production:

| کلید | Development | Production |
|------|-------------|------------|
| `DJANGO_DEBUG` | `1` | `0` |
| `DJANGO_SECRET_KEY` | مقدار dev | رشته تصادفی قوی |
| `ADMIN_PASSWORD` | `admin` | پسورد قوی |
| `GUNICORN_WORKERS` | `1` | `2+` |
| `GRAFANA_ROOT_URL` | — | آدرس سرور |

| آدرس | سرویس |
|------|--------|
| https://SERVER | UI — HTTPS self-signed |
| http://SERVER:8888 | Backend API |
| http://SERVER:3000 | Grafana |
| http://SERVER:9090 | Prometheus |

---

## دستورات Makefile

| دستور | کار |
|-------|-----|
| `make up` | build + اجرای همه سرویس‌ها |
| `make down` | توقف |
| `make dev` | stack + backend + frontend dev |
| `make logs` | دنبال کردن لاگ |
| `make build-ui` | build production frontend |
| `make images-build-save` | بیلد + ذخیره ایمیج backend/frontend |
| `make images-deps-save` | دانلود + ذخیره ایمیج‌های وابسته |
| `make images-load` | بارگذاری ایمیج‌ها از `docker-images/` |
| `make up-prod` | اجرای production با `docker-compose-prod.yml` |
| `make down-prod` | توقف stack production |

---

## عیب‌یابی

| مشکل | راه‌حل |
|------|--------|
| Backend بالا نمی‌آید | `docker logs shahab-load-backend` |
| Swagger sync خالی | `base_url`، `resolve_ip`، VPN/شبکه داخلی |
| 401 روی API هدف | Keycloak → «لاگین و ذخیره سشن» |
| k6 fail ولی probe OK | sync Swagger؛ k6 از URL سرویس در spec استفاده می‌کند |
| استخراج متغیر کار نمی‌کند | json_path را چک کنید؛ body نباید truncate شده باشد |
| Schemathesis کند است | `max_examples` را کم کنید |

```bash
make clean-cache   # پاک کردن specs/sessions/runs (دوباره sync و لاگین)
```
