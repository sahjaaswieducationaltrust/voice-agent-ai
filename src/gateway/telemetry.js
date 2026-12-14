// Gateway telemetry: per-stage timings and counters for every call, exposed in
// Prometheus text format at /metrics so production shows the same numbers the
// evaluation measures. No dependencies; any Prometheus-compatible scraper
// (Prometheus, Grafana Agent, CloudWatch agent, Azure Monitor) can read it.

const BUCKETS = [0.05, 0.1, 0.2, 0.3, 0.5, 0.75, 1, 1.5, 2, 3, 5, 10, 30];
const histograms = new Map(); // name -> Map(labelKey -> { labels, counts, sum, count })
const counters = new Map(); // name -> Map(labelKey -> { labels, value })
const gauges = new Map(); // name -> () => number
const help = new Map();

const labelKey = (labels) => JSON.stringify(Object.entries(labels).sort());
const fmtLabels = (labels, extra = {}) => {
  const all = { ...labels, ...extra };
  const parts = Object.entries(all).map(([k, v]) => `${k}="${String(v).replace(/["\\\n]/g, '_')}"`);
  return parts.length ? `{${parts.join(',')}}` : '';
};

function series(store, name, labels, init) {
  if (!store.has(name)) store.set(name, new Map());
  const m = store.get(name);
  const key = labelKey(labels);
  if (!m.has(key)) m.set(key, init(labels));
  return m.get(key);
}

export function describe(name, text) {
  help.set(name, text);
}

// Record a duration in seconds.
export function observe(name, labels, seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return;
  const s = series(histograms, name, labels, (l) => ({ labels: l, counts: new Array(BUCKETS.length).fill(0), sum: 0, count: 0 }));
  for (let i = 0; i < BUCKETS.length; i++) if (seconds <= BUCKETS[i]) s.counts[i]++;
  s.sum += seconds;
  s.count++;
}

export function count(name, labels = {}, n = 1) {
  series(counters, name, labels, (l) => ({ labels: l, value: 0 })).value += n;
}

export function gauge(name, read) {
  gauges.set(name, read);
}

// Starts a timer; call the returned function to record the elapsed time.
export function timer(name, labels) {
  const t0 = performance.now();
  return (extra = {}) => observe(name, { ...labels, ...extra }, (performance.now() - t0) / 1000);
}

export function metricsText() {
  const out = [];
  const head = (name, type) => {
    if (help.has(name)) out.push(`# HELP ${name} ${help.get(name)}`);
    out.push(`# TYPE ${name} ${type}`);
  };
  for (const [name, read] of gauges) {
    head(name, 'gauge');
    out.push(`${name} ${read()}`);
  }
  for (const [name, m] of counters) {
    head(name, 'counter');
    for (const s of m.values()) out.push(`${name}${fmtLabels(s.labels)} ${s.value}`);
  }
  for (const [name, m] of histograms) {
    head(name, 'histogram');
    for (const s of m.values()) {
      BUCKETS.forEach((b, i) => out.push(`${name}_bucket${fmtLabels(s.labels, { le: b })} ${s.counts[i]}`));
      out.push(`${name}_bucket${fmtLabels(s.labels, { le: '+Inf' })} ${s.count}`);
      out.push(`${name}_sum${fmtLabels(s.labels)} ${s.sum.toFixed(6)}`);
      out.push(`${name}_count${fmtLabels(s.labels)} ${s.count}`);
    }
  }
  return `${out.join('\n')}\n`;
}

describe('voice_stage_seconds', 'Time per stage of a conversational turn, by stage and provider');
describe('voice_provider_requests_total', 'Model calls through the gateway, by kind, provider and outcome');
describe('voice_guardrail_events_total', 'Guardrail decisions, by stage and action');
describe('voice_pii_masked_total', 'Personal data replaced in call transcripts, by kind and speaker');
describe('voice_clone_guard_total', 'Voice cloning guardrail decisions, by rule and outcome');
describe('voice_calls_total', 'Calls started, by engine');
