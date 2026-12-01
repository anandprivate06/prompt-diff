import { parse as parseYaml } from "yaml";
import type { Usage } from "./types.js";

/**
 * Pricing is user-supplied data. prompt-diff ships no prices because they
 * change often; copy current values from your vendor's pricing page and record
 * where and when you got them.
 *
 * ```yaml
 * source: https://vendor.example/pricing
 * as_of: 2026-12-01
 * currency: USD
 * models:
 *   my-model: { input_per_mtok: 0.5, output_per_mtok: 1.5 }   # per 1M tokens
 * ```
 */
export interface Pricing {
  source: string;
  as_of: string;
  currency: string;
  models: Record<string, { input_per_mtok: number; output_per_mtok: number }>;
}

export class PricingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PricingError";
  }
}

export function parsePricing(text: string, where = "pricing"): Pricing {
  let doc: unknown;
  try {
    doc = where.endsWith(".json") ? JSON.parse(text) : parseYaml(text);
  } catch (err) {
    throw new PricingError(`${where}: ${(err as Error).message}`);
  }
  if (typeof doc !== "object" || doc === null) throw new PricingError(`${where}: must be a mapping`);
  const d = doc as Record<string, unknown>;
  for (const k of ["source", "as_of"]) {
    if (d[k] === undefined || d[k] === null || String(d[k]).length === 0) {
      throw new PricingError(`${where}: "${k}" is required so readers know where prices came from`);
    }
  }
  if (typeof d.models !== "object" || d.models === null) throw new PricingError(`${where}: "models" must be a mapping`);
  const models: Pricing["models"] = {};
  for (const [name, m] of Object.entries(d.models as Record<string, unknown>)) {
    const mm = m as Record<string, unknown> | null;
    const i = mm?.input_per_mtok;
    const o = mm?.output_per_mtok;
    if (typeof i !== "number" || typeof o !== "number" || i < 0 || o < 0) {
      throw new PricingError(`${where}: models.${name} needs non-negative input_per_mtok and output_per_mtok`);
    }
    models[name] = { input_per_mtok: i, output_per_mtok: o };
  }
  return {
    source: String(d.source),
    // YAML parses bare dates as strings with the default schema; normalise anyway.
    as_of: d.as_of instanceof Date ? d.as_of.toISOString().slice(0, 10) : String(d.as_of),
    currency: typeof d.currency === "string" ? d.currency : "USD",
    models,
  };
}

/** Cost for a usage, or `undefined` when the model is not in the pricing table. */
export function costOf(pricing: Pricing | undefined, model: string, usage: Usage): number | undefined {
  const m = pricing?.models[model];
  if (!m) return undefined;
  return (usage.inputTokens * m.input_per_mtok + usage.outputTokens * m.output_per_mtok) / 1_000_000;
}
