export interface ScenarioK6Rule {
  enabled: boolean;
  http_req_failed_rate?: number | null;
  http_req_duration_p95_ms?: number | null;
  vus?: number | null;
  duration?: string | null;
}

export function defaultScenarioK6Rule(partial?: Partial<ScenarioK6Rule>): ScenarioK6Rule {
  return {
    enabled: false,
    http_req_failed_rate: null,
    http_req_duration_p95_ms: null,
    vus: null,
    duration: null,
    ...partial,
  };
}
