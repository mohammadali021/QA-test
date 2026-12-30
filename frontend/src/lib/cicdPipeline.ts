function defaultUiUrl(apiUrl: string): string {
  const trimmed = apiUrl.trim().replace(/\/$/, "");
  if (!trimmed) return "https://qa.example.com";
  try {
    const parsed = new URL(trimmed);
    if (parsed.port === "8888") {
      parsed.protocol = "https:";
      parsed.port = "";
      return parsed.origin;
    }
    return parsed.origin;
  } catch {
    /* ignore */
  }
  return trimmed;
}

/**
 * Bash CI script — key and URL come from env/GitLab Variables.
 * UI values appear only as hint comments; the real key is never embedded.
 */
export function buildPipelineSample(
  baseUrl: string,
  _apiKey: string,
  jobId: string,
  uiUrl?: string,
): string {
  const urlHint = (baseUrl.trim() || "https://qa.example.com").replace(/\/$/, "");
  const uiHint = (uiUrl?.trim() || defaultUiUrl(urlHint)).replace(/\/$/, "");
  const jobHint = jobId.trim() || "sched-your-job-id";

  return `#!/usr/bin/env bash
set -euo pipefail

# ═══════════════════════════════════════════════════════════
# Variables — GitLab: Settings → CI/CD → Variables
#
# Required (Masked / Protected recommended):
#   BLOOT_API_KEY   Boloot API key
#   BLOOT_API_URL   e.g. ${urlHint}
#   JOB_ID          e.g. ${jobHint}
#
# Optional:
#   BLOOT_UI_URL           e.g. ${uiHint}  (default = BLOOT_API_URL)
#   BLOOT_CURL_INSECURE=1  for self-signed certificates
# ═══════════════════════════════════════════════════════════

: "\${BLOOT_API_KEY:?BLOOT_API_KEY را در GitLab CI/CD Variables تنظیم کنید}"
: "\${BLOOT_API_URL:?BLOOT_API_URL را در GitLab CI/CD Variables تنظیم کنید}"
: "\${JOB_ID:?JOB_ID را در variables فایل .gitlab-ci.yml یا GitLab Variables بگذارید}"

BLOOT_UI_URL="\${BLOOT_UI_URL:-\$BLOOT_API_URL}"
BLOOT_CURL_INSECURE="\${BLOOT_CURL_INSECURE:-1}"

BLOOT_API_URL="\${BLOOT_API_URL%/}"
BLOOT_UI_URL="\${BLOOT_UI_URL%/}"

CURL_OPTS=(-sS --connect-timeout 15 --max-time 120)
if [ "\$BLOOT_CURL_INSECURE" = "1" ] || [ "\$BLOOT_CURL_INSECURE" = "true" ]; then
  CURL_OPTS+=(-k)
  echo "⚠️  BLOOT_CURL_INSECURE=1 — بررسی گواهی SSL غیرفعال است" >&2
fi

curl_explain() {
  case "\$1" in
    6)  echo "DNS / resolve ناموفق" ;;
    7)  echo "اتصال به سرور برقرار نشد" ;;
    22) echo "HTTP خطا (۴xx/۵xx)" ;;
    28) echo "تایم‌اوت درخواست" ;;
    35) echo "خطای SSL/TLS handshake" ;;
    60) echo "گواهی SSL نامعتبر/self-signed — BLOOT_CURL_INSECURE=1 بگذارید" ;;
    *)  echo "خطای curl (کد \$1)" ;;
  esac
}

# JSON on stdout only; errors on stderr so they are not lost in \$(...).
bloot_curl() {
  local tmp http_code rc
  tmp="\$(mktemp)"
  set +e
  http_code=\$(curl "\${CURL_OPTS[@]}" -w "%{http_code}" -o "\$tmp" "\$@")
  rc=\$?
  set -e
  if [ "\$rc" -ne 0 ]; then
    echo "❌ درخواست شبکه ناموفق (curl exit=\$rc)" >&2
    curl_explain "\$rc" >&2
    echo "URL: \${*: -1}" >&2
    if [ -s "\$tmp" ]; then
      echo "--- body ---" >&2
      cat "\$tmp" >&2
      echo >&2
    fi
    rm -f "\$tmp"
    return "\$rc"
  fi
  if [ "\$http_code" -lt 200 ] || [ "\$http_code" -ge 300 ]; then
    echo "❌ HTTP \$http_code" >&2
    echo "URL: \${*: -1}" >&2
    echo "--- body ---" >&2
    cat "\$tmp" >&2
    echo >&2
    rm -f "\$tmp"
    return 22
  fi
  cat "\$tmp"
  rm -f "\$tmp"
}

AUTH_HEADER="Authorization: Bearer \$BLOOT_API_KEY"

echo "API=\$BLOOT_API_URL"
echo "UI=\$BLOOT_UI_URL"
echo "JOB_ID=\$JOB_ID"
echo "API_KEY_PREFIX=\${BLOOT_API_KEY:0:12}..."
echo ""

echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
echo "Preflight — اتصال و اعتبار API key"
echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"

HEALTH_JSON=\$(bloot_curl -H "\$AUTH_HEADER" "\$BLOOT_API_URL/api/health") || {
  echo "" >&2
  echo "💡 اگر 401 می‌بینید: BLOOT_API_KEY در GitLab Variables را با کلید فعال در پنل بلوط هم‌خوان کنید." >&2
  echo "💡 اگر 502/504 می‌بینید: backend یا پروکسی Vite روی \$BLOOT_API_URL در دسترس نیست." >&2
  exit 22
}
echo "health=\$(echo "\$HEALTH_JSON" | jq -c . 2>/dev/null || echo "\$HEALTH_JSON")"

SCHEDULES_JSON=\$(bloot_curl -H "\$AUTH_HEADER" "\$BLOOT_API_URL/api/schedules") || exit 22

if ! echo "\$SCHEDULES_JSON" | jq -e --arg id "\$JOB_ID" '.[] | select(.id == \$id)' >/dev/null 2>&1; then
  echo "❌ JOB_ID=\$JOB_ID برای این API key پیدا نشد" >&2
  echo "وظایف موجود برای این کلید:" >&2
  echo "\$SCHEDULES_JSON" | jq -r '.[].id // empty' 2>/dev/null | sed 's/^/  - /' >&2 || echo "\$SCHEDULES_JSON" >&2
  echo "" >&2
  echo "💡 JOB_ID را از پنل بلوط (همان کاربری که این API key را ساخته) بردارید." >&2
  exit 2
fi

echo "schedule ok: \$JOB_ID"
echo ""

echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
echo "Step 1/3 — اجرای وظیفه: \$JOB_ID"
echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"

RUN_RESPONSE=\$(bloot_curl -X POST \\
  -H "\$AUTH_HEADER" \\
  -H "Content-Type: application/json" \\
  "\$BLOOT_API_URL/api/schedules/\$JOB_ID/run-now") || exit 22

RUN_ID=\$(echo "\$RUN_RESPONSE" | jq -r '.run_id // .run.run_id // .result.run_id // empty')

if [ -z "\$RUN_ID" ] || [ "\$RUN_ID" = "null" ]; then
  echo "❌ run_id دریافت نشد" >&2
  echo "\$RUN_RESPONSE" | jq . 2>/dev/null >&2 || echo "\$RUN_RESPONSE" >&2
  exit 2
fi

echo "run_id=\$RUN_ID"

echo ""
echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
echo "Step 2/3 — انتظار تا پایان job (هر ۵ ثانیه)"
echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"

POLL=0
while true; do
  POLL=\$((POLL + 1))
  STATUS_JSON=\$(bloot_curl \\
    -H "\$AUTH_HEADER" \\
    "\$BLOOT_API_URL/api/cicd/runs/\$RUN_ID/status") || exit 22

  ACTIVE=\$(echo "\$STATUS_JSON" | jq -r '.active')
  STATUS=\$(echo "\$STATUS_JSON" | jq -r '.status')
  OUTCOME=\$(echo "\$STATUS_JSON" | jq -r '.outcome')

  echo "[poll \$POLL] status=\$STATUS outcome=\$OUTCOME active=\$ACTIVE"

  if [ "\$ACTIVE" = "false" ]; then
    break
  fi

  sleep 5
done

REPORT_URL="\$BLOOT_UI_URL/?tab=results&id=\$RUN_ID"

REPORT_JSON=\$(bloot_curl \\
  -H "\$AUTH_HEADER" \\
  "\$BLOOT_API_URL/api/cicd/runs/\$RUN_ID/report?format=full&report_url=\$(printf '%s' "\$REPORT_URL" | jq -sRr @uri)") || exit 22

REPORT_TEXT=\$(echo "\$REPORT_JSON" | jq -r '.report_text // .report_text_full // empty')
REPORT_SMS=\$(echo "\$REPORT_JSON" | jq -r '.report_text_sms // .report_text // empty')

echo ""
echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
echo "Step 3/3 — job تمام شد"
echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
echo "status=\$STATUS"
echo "outcome=\$OUTCOME"
echo "run_id=\$RUN_ID"
echo "REPORT_URL=\$REPORT_URL"
echo ""
echo "📋 لینک گزارش:"
echo "\$REPORT_URL"
echo ""
echo "📨 متن گزارش (برای پیامک / لاگ):"
if [ -n "\$REPORT_TEXT" ]; then
  echo "\$REPORT_TEXT"
else
  echo "\$REPORT_JSON" | jq . 2>/dev/null || echo "\$REPORT_JSON"
fi
echo ""
echo "SMS_TEXT=\$REPORT_SMS"

# For the next CI job (e.g. SMS-test)
printf '%s\\n' "\$REPORT_SMS" > boloot-sms.txt

if [ "\$OUTCOME" = "pass" ]; then
  echo "✅ تست موفق"
  exit 0
fi

echo "❌ تست ناموفق (outcome=\$OUTCOME, status=\$STATUS)"
exit 1
`;
}

/**
 * Sample .gitlab-ci.yml
 * — JOB_ID in yaml (editable)
 * — BLOOT_API_KEY / BLOOT_API_URL / BLOOT_UI_URL only from GitLab Variables
 */
export function buildGitLabCiSnippet(jobId: string, uiUrl?: string, apiUrl?: string): string {
  const job = jobId.trim() || "sched-your-job-id";
  const apiHint = (apiUrl?.trim() || "https://qa.example.com").replace(/\/$/, "");
  const uiHint = (uiUrl?.trim() || defaultUiUrl(apiHint)).replace(/\/$/, "");

  return `# .gitlab-ci.yml — sample Boloot integration
#
# Define in GitLab → Settings → CI/CD → Variables:
#   BLOOT_API_KEY   (Masked + Protected)  API key
#   BLOOT_API_URL   e.g. ${apiHint}
#   BLOOT_UI_URL    e.g. ${uiHint}   (optional; if empty the script uses the API URL)

variables:
  JOB_ID: "${job}"
  BLOOT_CURL_INSECURE: "1"
  # Do not put BLOOT_API_KEY / BLOOT_API_URL / BLOOT_UI_URL here — read from CI/CD Variables

balout-test:
  stage: test
  image: jfrog.balout.co/docker/alpine:3.22
  variables:
    BLOOT_API_URL: "${apiHint}"
    BLOOT_UI_URL: "${uiHint}"
    JOB_ID: "${job}"
    BLOOT_CURL_INSECURE: "1"
  before_script:
    - apk add --no-cache bash curl jq
  script:
    - bash run-boloot-test.sh
  artifacts:
    when: always
    paths:
      - boloot-sms.txt
    expire_in: 1 day
  rules:
    - if: \$CI_PIPELINE_SOURCE == "schedule"
    - when: never

SMS-test:
  stage: test
  image: jfrog.balout.co/docker/alpine:3.22
  needs:
    - job: balout-test
      artifacts: true
  rules:
    - if: \$CI_PIPELINE_SOURCE == "schedule"
    - when: never
  script:
    - |
      if [ ! -s boloot-sms.txt ]; then
        echo "❌ فایل boloot-sms.txt از balout-test یافت نشد یا خالی است"
        exit 1
      fi
      echo "📨 متن پیامک (از balout-test):"
      cat boloot-sms.txt
`;
}
