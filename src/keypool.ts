// Weighted-random selection from the API key pool.
// "随机选择" requirement: every request picks a key at random, weighted by
// each key's optional `weight` (default 1). Randomness comes from
// crypto.getRandomValues for an unbiased distribution.

import type { ApiKey } from "./config";

/** Pick one key from the pool, proportional to weights. */
export function pickKey(keys: ApiKey[]): ApiKey {
  if (keys.length === 0) throw new Error("api key pool is empty");

  const weights = keys.map((k) => {
    const w = Number(k.weight);
    return Number.isFinite(w) && w > 0 ? w : 1;
  });
  const total = weights.reduce((sum, w) => sum + w, 0);
  if (total <= 0) throw new Error("no api keys with positive weight");

  let remaining = randomFloat() * total;
  for (let i = 0; i < keys.length; i++) {
    remaining -= weights[i];
    if (remaining < 0) return keys[i];
  }
  return keys[keys.length - 1];
}

/** Uniform float in [0, 1) drawn from crypto randomness. */
function randomFloat(): number {
  const buf = new Uint32Array(1);
  crypto.getRandomValues(buf);
  return buf[0] / 0x100000000;
}
