import type { EndpointApiConfig } from "./apiConfig";

export type { EndpointApiConfig };

export function endpointKey(serviceId: string, method: string, path: string): string {
  return `${serviceId}:${method.toUpperCase()}:${path}`;
}

export interface EndpointK6Params {
  vus: number;
  duration: string;
}

export interface SelectedEndpointRun extends EndpointK6Params {
  service_id: string;
  path: string;
  method: string;
  api_config?: EndpointApiConfig;
}
