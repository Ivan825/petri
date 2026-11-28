// Thin, typed client for the Flagsmith Admin API (v1) and the SDK API.
// Works against self-hosted and Cloud; every call is a plain fetch so the
// extension has no runtime dependencies.

export interface Organisation { id: number; name: string }
export interface Project { id: number; name: string; organisation: number }
export interface Environment { id: number; name: string; api_key: string; project: number }

export interface MultivariateOption {
  id: number;
  type: string;
  string_value: string | null;
  integer_value: number | null;
  boolean_value: boolean | null;
  default_percentage_allocation: number;
  key: string | null;
}

export interface Feature {
  id: number;
  name: string;
  type: "STANDARD" | "MULTIVARIATE";
  initial_value: string | null;
  default_enabled: boolean;
  description: string | null;
  multivariate_options: MultivariateOption[];
  is_archived?: boolean;
  created_date?: string;
}

export interface FeatureState {
  id: number;
  feature: number;
  enabled: boolean;
  feature_state_value: string | number | boolean | null;
  feature_segment: number | null;
  identity: number | null;
  multivariate_feature_state_values: { multivariate_feature_option: number; percentage_allocation: number }[];
}

export type ExperimentStatus = "created" | "running" | "paused" | "completed";
export type ExpectedDirection = "increase" | "decrease" | "not_increase" | "not_decrease";

export interface ExperimentMetricLink {
  id: number;
  metric: number;
  metric_name: string;
  aggregation: Metric["aggregation"];
  direction: Metric["direction"];
  expected_direction: ExpectedDirection;
}

export interface Experiment {
  id: number;
  feature: number | Pick<Feature, "id" | "name" | "type" | "initial_value" | "multivariate_options">;
  name: string;
  hypothesis: string;
  status: ExperimentStatus;
  metrics?: ExperimentMetricLink[];
  experiment_rollout?: RolloutSpec & { audience?: { match: string; segments: unknown[] } };
  created_at: string;
  started_at: string | null;
  ended_at: string | null;
  rollout_decision: "control" | "variant" | "disable" | null;
  rollout_variant: number | null;
}

export interface Metric {
  id: number;
  name: string;
  description: string;
  aggregation: "count" | "sum" | "mean" | "occurrence";
  direction: "up" | "down" | "informational";
  definition: { version: 1; event: string };
}

export interface RolloutSpec {
  enabled: boolean;
  rollout_percentage: number;
  feature_state_value: { type: "string" | "integer" | "boolean"; value: string };
  multivariate_feature_state_values: { multivariate_feature_option: number; percentage_allocation: number }[];
}

export interface VariantTotals { n: number; sum: number; sum_squares: number }
export interface Inference { lift: number; ci_low: number; ci_high: number; chance_to_win: number }
export interface MetricResult {
  metric_id: number;
  variants: Record<string, VariantTotals>;
  inference: Record<string, Inference | null>;
  conversions_timeseries: { granularity: string; points: { bucket: string; converted_identities: Record<string, number> }[] } | null;
}
export interface ResultsPayload {
  metrics: MetricResult[];
  srm_p_value: number | null;
  exposures_timeseries: { granularity: string; points: { bucket: string; new_identities: Record<string, number> }[] } | null;
}
export interface Computation<T> {
  as_of: string | null;
  last_error_at: string | null;
  refresh_requested_at: string | null;
  payload: T | null;
  is_final: boolean;
}

export interface WarehouseConnection {
  id: number;
  warehouse_type: string;
  status: string;
  name: string;
  config: unknown;
  total_events_received: number | null;
  unique_events_count: number | null;
  last_event_received_at: string | null;
}

export interface SdkFlag {
  feature: { id: number; name: string; type: string };
  feature_state_value: string | number | boolean | null;
  enabled: boolean;
  variant?: string;
  reason?: string;
  metadata?: { experiment?: { id: number; name: string; in_experiment: boolean } };
}

export class FlagsmithError extends Error {
  constructor(public status: number, public body: string, public method: string, public path: string) {
    super(`${method} ${path} → ${status}: ${FlagsmithError.summarise(body)}`);
  }
  static summarise(body: string): string {
    try {
      const json = JSON.parse(body);
      if (typeof json.detail === "string") return json.detail;
      return JSON.stringify(json).slice(0, 300);
    } catch {
      return body.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 200);
    }
  }
}

/** Everything a mutating call will do, so callers can show it before sending. */
export interface PlannedRequest { method: string; path: string; body?: unknown }

export class FlagsmithClient {
  readonly apiUrl: string;
  private authHeader: string;

  constructor(apiUrl: string, credential: string) {
    this.apiUrl = normaliseApiUrl(apiUrl);
    // Organisation API keys contain a dot ("abc.def"); user tokens don't.
    this.authHeader = /^(Api-Key|Token|Bearer) /.test(credential)
      ? credential
      : credential.includes(".") ? `Api-Key ${credential}` : `Token ${credential}`;
  }

  /** The dashboard URL that matches this API (self-hosted serves both on one origin). */
  get dashboardUrl(): string {
    const u = new URL(this.apiUrl);
    if (u.hostname === "api.flagsmith.com") return "https://app.flagsmith.com";
    return `${u.protocol}//${u.host}`;
  }

  async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await fetch(this.apiUrl + path, {
      method,
      headers: {
        Authorization: this.authHeader,
        Accept: "application/json",
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    if (!res.ok) throw new FlagsmithError(res.status, text, method, path);
    return (text ? JSON.parse(text) : undefined) as T;
  }

  send<T>(req: PlannedRequest): Promise<T> {
    return this.request<T>(req.method, req.path, req.body);
  }

  private async list<T>(path: string): Promise<T[]> {
    const out: T[] = [];
    let next: string | null = path;
    while (next) {
      const page: T[] | { results: T[]; next: string | null } = await this.request("GET", next);
      if (Array.isArray(page)) return page;
      out.push(...page.results);
      next = page.next ? page.next.replace(this.apiUrl, "") : null;
      if (next && /^https?:/.test(next)) next = new URL(next).pathname.replace(/^\/api\/v1/, "") + new URL(next).search;
    }
    return out;
  }

  // ---- discovery
  organisations() { return this.list<Organisation>("/organisations/"); }
  projects(organisation?: number) {
    return this.list<Project>(`/projects/${organisation ? `?organisation=${organisation}` : ""}`);
  }
  environments(project: number) { return this.list<Environment>(`/environments/?project=${project}`); }
  features(project: number) { return this.list<Feature>(`/projects/${project}/features/?page_size=999`); }
  featureStates(envKey: string) {
    return this.list<FeatureState>(`/environments/${envKey}/featurestates/?page_size=999`);
  }

  // ---- experiments
  experiments(envKey: string) { return this.list<Experiment>(`/environments/${envKey}/experiments/?page_size=100`); }
  experiment(envKey: string, id: number) { return this.request<Experiment>("GET", `/environments/${envKey}/experiments/${id}/`); }
  metrics(envKey: string) { return this.list<Metric>(`/environments/${envKey}/experiment-metrics/?page_size=999`); }
  async results(envKey: string, id: number) {
    const r = await this.request<{ results: Computation<ResultsPayload> | null }>("GET", `/environments/${envKey}/experiments/${id}/results/`);
    return r.results;
  }
  warehouse(envKey: string) {
    return this.request<WarehouseConnection[]>("GET", `/environments/${envKey}/warehouse-connections/`).then((w) => w[0] ?? null);
  }

  // ---- planned mutations (built here, sent by whoever obtained approval)
  plan = {
    createFeature: (project: number, f: { name: string; description?: string; control: string; variants: { key: string; value: string }[] }): PlannedRequest => ({
      method: "POST",
      path: `/projects/${project}/features/`,
      body: {
        name: f.name,
        type: "MULTIVARIATE",
        description: f.description ?? "",
        initial_value: f.control,
        default_enabled: true,
        multivariate_options: f.variants.map((v) => ({ type: "unicode", string_value: v.value, key: v.key, default_percentage_allocation: 0 })),
      },
    }),
    createMetric: (envKey: string, m: Omit<Metric, "id" | "definition"> & { event: string }): PlannedRequest => ({
      method: "POST",
      path: `/environments/${envKey}/experiment-metrics/`,
      body: { name: m.name, description: m.description, aggregation: m.aggregation, direction: m.direction, definition: { version: 1, event: m.event } },
    }),
    createExperiment: (envKey: string, e: { feature: number; name: string; hypothesis: string; metrics: { metric: number; expected_direction: ExpectedDirection }[]; rollout: RolloutSpec }): PlannedRequest => ({
      method: "POST",
      path: `/environments/${envKey}/experiments/`,
      body: { feature: e.feature, name: e.name, hypothesis: e.hypothesis, metrics: e.metrics, experiment_rollout: e.rollout },
    }),
    start: (envKey: string, id: number): PlannedRequest => ({ method: "POST", path: `/environments/${envKey}/experiments/${id}/start/` }),
    pause: (envKey: string, id: number): PlannedRequest => ({ method: "POST", path: `/environments/${envKey}/experiments/${id}/pause/` }),
    complete: (envKey: string, id: number, decision: "control" | "variant" | "disable", variant?: number): PlannedRequest => ({
      method: "POST",
      path: `/environments/${envKey}/experiments/${id}/complete/`,
      body: decision === "variant" ? { rollout_decision: decision, rollout_variant: variant } : { rollout_decision: decision },
    }),
    refreshResults: (envKey: string, id: number): PlannedRequest => ({ method: "POST", path: `/environments/${envKey}/experiments/${id}/results/refresh/` }),
    refreshExposures: (envKey: string, id: number): PlannedRequest => ({ method: "POST", path: `/environments/${envKey}/experiments/${id}/exposures/refresh/` }),
    enableWarehouse: (envKey: string): PlannedRequest => ({
      method: "POST",
      path: `/environments/${envKey}/warehouse-connections/`,
      body: { warehouse_type: "postgres", name: "Flagsmith database", config: { source: "flagsmith_database" } },
    }),
    /** Works around PATCH mv-options returning 500 without `feature` (upstream bug). */
    setVariantKey: (project: number, feature: number, opt: MultivariateOption, key: string): PlannedRequest => ({
      method: "PUT",
      path: `/projects/${project}/features/${feature}/mv-options/${opt.id}/`,
      body: { feature, type: opt.type, string_value: opt.string_value, integer_value: opt.integer_value, boolean_value: opt.boolean_value, default_percentage_allocation: opt.default_percentage_allocation, key },
    }),
  };

  // ---- SDK API (environment key auth)
  async identityFlags(envKey: string, identifier: string): Promise<SdkFlag[]> {
    const res = await fetch(`${this.apiUrl}/identities/?identifier=${encodeURIComponent(identifier)}`, { headers: { "X-Environment-Key": envKey } });
    if (!res.ok) throw new FlagsmithError(res.status, await res.text(), "GET", "/identities/");
    return ((await res.json()) as { flags: SdkFlag[] }).flags;
  }
}

export function normaliseApiUrl(url: string): string {
  let u = url.trim().replace(/\/+$/, "");
  if (!/^https?:\/\//.test(u)) u = `http://${u}`;
  if (!/\/api\/v1$/.test(u)) u = u.replace(/\/api$/, "") + "/api/v1";
  return u;
}

export function featureOf(e: Experiment): number {
  return typeof e.feature === "number" ? e.feature : e.feature.id;
}

export function variantLabel(opt: MultivariateOption): string {
  return opt.key ?? String(opt.string_value ?? opt.integer_value ?? opt.boolean_value);
}
