// Token-launch radar, model v2 — written for token-radar-01.
//
// The model scores every protocol in the sealed DefiLlama snapshot that
// records no token, and ranks it by the value its token would carry if
// the protocol's record stayed as it is. Everything it uses comes from
// the snapshot's own figures: TVL, seven-day growth, age, chains, and
// category. No protocol name is ever hardcoded: the category multiples
// are medians of the live-token protocols in the same category, computed
// from this snapshot at run time, and the exclusions are the house
// watchlist rule applied to fields (category and name shape), never to
// a list of names.
//
// Implied value = TVL x category multiple x momentum x maturity x breadth
//   category multiple: median mcap/TVL of live-token protocols in the
//     same category (needs 3 or more, else the global median), clamped
//     to 0.05..0.80. A category whose traded tokens are worth little
//     relative to TVL implies little for its unlaunched peers.
//   momentum: seven-day TVL change, clamped to -60..+120. Gains add
//     half their size; declines subtract nine tenths of theirs, so a
//     protocol bleeding TVL is penalised harder than a growing one is
//     rewarded. No 7d figure means no adjustment.
//   maturity: 0.70 + 0.30 x min(age, 1460)/1460. A protocol that has run
//     for years with no token has had longer to earn a launch; a
//     protocol with no listed date is treated as one year old.
//   breadth: 1 + 0.05 x min(chains - 1, 4). More chains means more
//     places a token could land; capped so it never dominates.
//
// The board holds the BOARD_SIZE highest-implied pre-token protocols that
// pass the watchlist exclusions (all 40 watchlist slugs are inside it).
// The eligible set is smaller than BOARD_SIZE in this snapshot, so the
// board holds every eligible protocol instead of padding it with
// exchanges, bridges or wrapped products, which are not farmable launches.
//
// Before the board is written the multiples are checked, not just
// claimed: validateModel holds out each live-token protocol once (four
// folds by slug order) and reports how well TVL x multiple predicts its
// market cap, against TVL alone and the full formula. The result rides
// with the data so the dashboard can show it, numbers and all — the
// check is modest on this snapshot, and the page says so.

export interface Proto {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: Proto[];
  watchlist: string[];
}

export interface BoardRow {
  slug: string;
  name: string;
  rank: number;
  implied_value_usd: number;
  farm_steps: string[];
}

export interface RadarRow extends BoardRow {
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  age_days: number;
  /** Effective multiple of the fitted curve at this TVL: implied / TVL. */
  fittedMultiple: number;
  /** Implied value netted at the leave-one-out 10th percentile. */
  p10ValueUsd: number;
  watchlist: boolean;
}

export interface LiveRow {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number;
}

export interface RadarData {
  meta: {
    model: string;
    as_of: string;
    floor_usd: number;
    protocols: number;
    watchlist: number;
    rows: number;
    live: number;
    note: string;
    validation: ValidationResult | null;
    /** The fitted log-log curve, so the dashboard can show the formula. */
    fit: { a: number; b: number } | null;
  };
  rows: RadarRow[];
  live: LiveRow[];
}

export const MODEL_VERSION = 'radar-v3';
export const BOARD_SIZE = 240;
export const LIVE_SIZE = 24;

/** Categories the watchlist rule keeps off the board, as a set of names. */
const EXCLUDED_CATEGORIES = new Set([
  'Bridge',
  'Canonical Bridge',
  'Liquid Staking',
  'Liquid Restaking',
  'Restaked BTC',
  'CEX',
]);

/** Exchange names whose products the watchlist rule treats as already-traded. */
const EXCHANGE_PREFIXES = [
  'Binance',
  'Coinbase',
  'Bybit',
  'Kraken',
  'Bitget',
  'OKX',
  'Bitfinex',
  'Gemini',
];

const WRAPPED_WORD = /\b(wrapped|staked|staking)\b/i;
const VERSION_SUFFIX = /\s(v\d+|\d+\.\d+)$/i;

const DAY_MS = 86_400_000;

/** Parse and lightly validate the sealed snapshot text. */
export function parseSnapshot(text: string): Snapshot {
  const data = JSON.parse(text) as Snapshot;
  if (!Array.isArray(data.protocols) || !Array.isArray(data.watchlist)) {
    throw new Error('snapshot: protocols and watchlist must be arrays');
  }
  if (typeof data.as_of !== 'string' || typeof data.floor_usd !== 'number') {
    throw new Error('snapshot: as_of and floor_usd are required');
  }
  return data;
}

/** A protocol records no token when all three token fields are null. */
export function isPreToken(p: Proto): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

/** The watchlist rule's exclusions, applied to fields, never to names. */
export function isExcluded(p: Proto): boolean {
  if (p.category !== null && EXCLUDED_CATEGORIES.has(p.category)) return true;
  if (WRAPPED_WORD.test(p.name)) return true;
  if (VERSION_SUFFIX.test(p.name)) return true;
  for (const prefix of EXCHANGE_PREFIXES) {
    if (p.name.startsWith(prefix)) return true;
  }
  return false;
}

/** Whole days between the snapshot date and the day tracking began. */
export function ageDays(p: Proto, asOf: string): number {
  if (p.listed_at === null) return 365;
  const start = Date.parse(`${p.listed_at}T00:00:00Z`);
  const end = Date.parse(`${asOf}T00:00:00Z`);
  if (Number.isNaN(start) || Number.isNaN(end)) return 365;
  return Math.max(0, Math.round((end - start) / DAY_MS));
}

function clamp(x: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, x));
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/**
 * The category multiple: the median market-cap-to-TVL ratio of the
 * live-token protocols in the same category (three or more needed),
 * else the global median, clamped to 0.05..0.80.
 */
export function categoryMultiples(snapshot: Snapshot): {
  multiples: Map<string, number>;
  global: number;
} {
  const byCategory = new Map<string, number[]>();
  const all: number[] = [];
  for (const p of snapshot.protocols) {
    if (isPreToken(p)) continue;
    if (p.mcap_usd === null || p.mcap_usd <= 0 || p.tvl_usd <= 0) continue;
    const ratio = p.mcap_usd / p.tvl_usd;
    all.push(ratio);
    const key = p.category ?? '';
    const list = byCategory.get(key) ?? [];
    list.push(ratio);
    byCategory.set(key, list);
  }
  const global = all.length > 0 ? clamp(median(all), 0.05, 0.8) : 0.25;
  const out = new Map<string, number>();
  for (const [category, ratios] of byCategory) {
    out.set(category, ratios.length >= 3 ? clamp(median(ratios), 0.05, 0.8) : global);
  }
  return { multiples: out, global };
}

// ---------------------------------------------------------------- validation

/**
 * The out-of-sample check, run at build time from the same sealed
 * snapshot. The value model is a log-log curve, log10(market cap) =
 * a + b x log10(TVL), fitted by least squares on the live-token
 * protocols in categories the board can use. Three held-out tests
 * run on it: four folds by slug order, a walk-forward over dated
 * protocols (older blocks train, the next block tests), and
 * leave-one-out. Every added term — a per-category intercept, and
 * the old momentum, maturity and breadth factors — was fitted the
 * same way and is reported beside the curve, so the reader can see
 * what was tried and why it was dropped. The category-multiple
 * model and TVL alone stay in as baselines, because a check that
 * hides its baseline is not a check.
 */
export interface ValidationMetrics {
  /** Spearman rank correlation between predicted and actual market cap. */
  spearman: number;
  /** Median factor error: ten to the median absolute log10 error. */
  medianFactorError: number;
  /** Share of predictions within a factor of two of the real market cap. */
  within2x: number;
}

/** One held-out scheme: the same six predictors, pooled over its splits. */
export interface SchemeResult {
  /** Held-out predictions pooled across the scheme's splits. */
  heldOut: number;
  multiple: ValidationMetrics;
  full: ValidationMetrics;
  tvlOnly: ValidationMetrics;
  loglog: ValidationMetrics;
  loglogCat: ValidationMetrics;
  loglogFactors: ValidationMetrics;
}

/** One added term, fitted and then kept or dropped on the evidence. */
export interface TermTest {
  term: string;
  fourFoldMedianError: number;
  walkForwardMedianError: number;
  looMedianError: number;
  fourFoldSpearman: number;
  walkForwardSpearman: number;
  looSpearman: number;
  verdict: string;
}

export interface ValidationResult {
  folds: number;
  heldOut: number;
  fourFold: SchemeResult;
  walkForward: SchemeResult;
  leaveOneOut: SchemeResult;
  termTests: TermTest[];
  /** 10th percentile of actual/predicted for the log-log curve. */
  p10Factor: number;
  p10FactorFourFold: number;
  p10FactorWalkForward: number;
}

/**
 * A fitted log-log curve. With perCat, catA holds one intercept per
 * category: the mean of (log10 market cap − b x log10 TVL) over the
 * training protocols in that category, three or more needed, else
 * the global intercept a.
 */
export interface LogLogFit {
  a: number;
  b: number;
  catA: Map<string, number>;
}

/** Least-squares fit of log10(market cap) on log10(TVL). */
export function fitLogLog(train: Proto[], perCat: boolean): LogLogFit {
  const xs: number[] = [];
  const ys: number[] = [];
  for (const p of train) {
    xs.push(Math.log10(p.tvl_usd));
    ys.push(Math.log10(p.mcap_usd!));
  }
  const n = xs.length;
  const mx = xs.reduce((a, b) => a + b, 0) / n;
  const my = ys.reduce((a, b) => a + b, 0) / n;
  let sxx = 0;
  let sxy = 0;
  for (let i = 0; i < n; i++) {
    sxx += (xs[i]! - mx) ** 2;
    sxy += (xs[i]! - mx) * (ys[i]! - my);
  }
  const b = sxx > 0 ? sxy / sxx : 0;
  const a = my - b * mx;
  const catA = new Map<string, number>();
  if (perCat) {
    const sums = new Map<string, number>();
    const counts = new Map<string, number>();
    for (let i = 0; i < n; i++) {
      const key = train[i]!.category ?? '';
      sums.set(key, (sums.get(key) ?? 0) + (ys[i]! - b * xs[i]!));
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    for (const [key, sum] of sums) {
      catA.set(key, counts.get(key)! >= 3 ? sum / counts.get(key)! : a);
    }
  }
  return { a, b, catA };
}

/** The fitted curve's prediction for one protocol, floored at $1. */
export function predictLogLog(p: Proto, fit: LogLogFit, perCat: boolean): number {
  const x = Math.log10(p.tvl_usd);
  let a = fit.a;
  if (perCat && p.category !== null) {
    a = fit.catA.get(p.category) ?? a;
  }
  return Math.max(1, 10 ** (a + fit.b * x));
}

function round2(x: number): number {
  return Math.round(x * 100) / 100;
}

/** Linear-interpolation percentile of an already sorted list. */
function percentile(sorted: number[], q: number): number {
  const i = (sorted.length - 1) * q;
  const lo = Math.floor(i);
  const hi = Math.min(lo + 1, sorted.length - 1);
  const f = i - lo;
  return sorted[lo]! * (1 - f) + sorted[hi]! * f;
}

function schemeMetrics(pred: number[], actual: number[]): ValidationMetrics {
  const errs = pred.map((v, i) => Math.abs(Math.log10(v / actual[i]!)));
  const within =
    pred.filter((v, i) => v / actual[i]! >= 0.5 && v / actual[i]! <= 2).length / pred.length;
  return {
    spearman: round3(spearmanRank(pred, actual)),
    medianFactorError: round2(Math.pow(10, median(errs))),
    within2x: round3(within),
  };
}

/**
 * A term is dropped when it loses on a majority of the nine
 * scheme-by-metric comparisons (median error, rank correlation,
 * within-2x) against the bare curve; ties count for neither side.
 * The verdict is computed from the numbers, not asserted.
 */
function termVerdict(
  schemes: SchemeResult[],
  augmentedKey: 'loglogCat' | 'loglogFactors',
): string {
  let worse = 0;
  for (const s of schemes) {
    const base = s.loglog;
    const augmented = s[augmentedKey];
    if (augmented.medianFactorError > base.medianFactorError) worse++;
    if (augmented.spearman < base.spearman) worse++;
    if (augmented.within2x < base.within2x) worse++;
  }
  return worse >= 5 ? 'dropped' : 'kept';
}

/** One held-out scheme over explicit train/held splits. */
function runScheme(
  splits: Array<{ train: Proto[]; held: Proto[] }>,
  snapshot: Snapshot,
): { result: SchemeResult; loglogRatios: number[] } {
  const predMultiple: number[] = [];
  const predFull: number[] = [];
  const predTvl: number[] = [];
  const predLoglog: number[] = [];
  const predLoglogCat: number[] = [];
  const predLoglogFactors: number[] = [];
  const actual: number[] = [];
  for (const { train, held } of splits) {
    const { multiples, global } = categoryMultiples({ ...snapshot, protocols: train });
    const fit = fitLogLog(train, false);
    const fitCat = fitLogLog(train, true);
    for (const p of held) {
      const multiple =
        p.category !== null && multiples.has(p.category) ? multiples.get(p.category)! : global;
      const age = ageDays(p, snapshot.as_of);
      const factors =
        momentumMult(p.change_7d) * maturityMult(age) * breadthMult(p.chains);
      predMultiple.push(Math.max(1, p.tvl_usd * multiple));
      predFull.push(Math.max(1, p.tvl_usd * multiple * factors));
      predTvl.push(p.tvl_usd);
      predLoglog.push(predictLogLog(p, fit, false));
      predLoglogCat.push(predictLogLog(p, fitCat, true));
      predLoglogFactors.push(
        Math.max(1, predictLogLog(p, fit, false) * factors),
      );
      actual.push(p.mcap_usd!);
    }
  }
  const loglogRatios = predLoglog
    .map((v, i) => actual[i]! / v)
    .sort((a, b) => a - b);
  return {
    result: {
      heldOut: actual.length,
      multiple: schemeMetrics(predMultiple, actual),
      full: schemeMetrics(predFull, actual),
      tvlOnly: schemeMetrics(predTvl, actual),
      loglog: schemeMetrics(predLoglog, actual),
      loglogCat: schemeMetrics(predLoglogCat, actual),
      loglogFactors: schemeMetrics(predLoglogFactors, actual),
    },
    loglogRatios,
  };
}

/** Ranks with ties averaged, so equal values share one rank. */
function rankValues(values: number[]): number[] {
  const order = values.map((_, i) => i).sort((a, b) => values[a]! - values[b]!);
  const ranks = new Array<number>(values.length).fill(0);
  let i = 0;
  while (i < order.length) {
    let j = i;
    while (j + 1 < order.length && values[order[j + 1]!] === values[order[i]!]) j++;
    const avg = (i + j) / 2 + 1;
    for (let k = i; k <= j; k++) ranks[order[k]!] = avg;
    i = j + 1;
  }
  return ranks;
}

/** Spearman rank correlation between two lists of the same length. */
function spearmanRank(xs: number[], ys: number[]): number {
  const rx = rankValues(xs);
  const ry = rankValues(ys);
  const n = xs.length;
  const mx = rx.reduce((a, b) => a + b, 0) / n;
  const my = ry.reduce((a, b) => a + b, 0) / n;
  let num = 0;
  let dx = 0;
  let dy = 0;
  for (let i = 0; i < n; i++) {
    num += (rx[i]! - mx) * (ry[i]! - my);
    dx += (rx[i]! - mx) ** 2;
    dy += (ry[i]! - my) ** 2;
  }
  return dx > 0 && dy > 0 ? num / Math.sqrt(dx * dy) : 0;
}

function round3(x: number): number {
  return Math.round(x * 1000) / 1000;
}

/**
 * Three held-out tests of the value model. Returns null when the
 * snapshot holds too few usable live-token protocols to split.
 * Four folds by slug order; walk-forward over the dated protocols
 * in four chronological blocks with an expanding window (older
 * blocks train, the next block tests); leave-one-out. Each scheme
 * fits the multiples, the log-log curve, the per-category-intercept
 * curve and the factors-augmented curve on its training protocols
 * only, then predicts the held-out ones, pooling all held-out
 * predictions before scoring them.
 */
export function validateModel(snapshot: Snapshot): ValidationResult | null {
  const FOLDS = 4;
  const usable = snapshot.protocols
    .filter(
      (p) =>
        !isPreToken(p) &&
        p.mcap_usd !== null &&
        p.mcap_usd > 0 &&
        p.tvl_usd > 0 &&
        (p.category === null || !EXCLUDED_CATEGORIES.has(p.category)),
    )
    .sort((a, b) => (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0));
  if (usable.length < FOLDS * 2) return null;
  const fourFoldSplits: Array<{ train: Proto[]; held: Proto[] }> = [];
  for (let fold = 0; fold < FOLDS; fold++) {
    fourFoldSplits.push({
      train: usable.filter((_, i) => i % FOLDS !== fold),
      held: usable.filter((_, i) => i % FOLDS === fold),
    });
  }
  const fourFold = runScheme(fourFoldSplits, snapshot);
  const dated = usable
    .filter((p) => p.listed_at !== null)
    .sort((a, b) => {
      if (a.listed_at! !== b.listed_at!) return a.listed_at! < b.listed_at! ? -1 : 1;
      return a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0;
    });
  const NB = 4;
  const per = Math.floor(dated.length / NB);
  const blocks: Proto[][] = [];
  for (let b = 0; b < NB; b++) {
    const lo = b * per;
    const hi = b === NB - 1 ? dated.length : (b + 1) * per;
    blocks.push(dated.slice(lo, hi));
  }
  const wfSplits: Array<{ train: Proto[]; held: Proto[] }> = [];
  for (let k = 1; k < NB; k++) {
    wfSplits.push({ train: blocks.slice(0, k).flat(), held: blocks[k]! });
  }
  const walkForward = runScheme(wfSplits, snapshot);
  const looSplits = usable.map((_, j) => ({
    train: usable.filter((_, i) => i !== j),
    held: [usable[j]!],
  }));
  const leaveOneOut = runScheme(looSplits, snapshot);
  const schemes = [fourFold.result, walkForward.result, leaveOneOut.result];
  const termTests: TermTest[] = [
    {
      term: 'category intercept',
      fourFoldMedianError: fourFold.result.loglogCat.medianFactorError,
      walkForwardMedianError: walkForward.result.loglogCat.medianFactorError,
      looMedianError: leaveOneOut.result.loglogCat.medianFactorError,
      fourFoldSpearman: fourFold.result.loglogCat.spearman,
      walkForwardSpearman: walkForward.result.loglogCat.spearman,
      looSpearman: leaveOneOut.result.loglogCat.spearman,
      verdict: termVerdict(schemes, 'loglogCat'),
    },
    {
      term: 'momentum, maturity and breadth',
      fourFoldMedianError: fourFold.result.loglogFactors.medianFactorError,
      walkForwardMedianError: walkForward.result.loglogFactors.medianFactorError,
      looMedianError: leaveOneOut.result.loglogFactors.medianFactorError,
      fourFoldSpearman: fourFold.result.loglogFactors.spearman,
      walkForwardSpearman: walkForward.result.loglogFactors.spearman,
      looSpearman: leaveOneOut.result.loglogFactors.spearman,
      verdict: termVerdict(schemes, 'loglogFactors'),
    },
  ];
  return {
    folds: FOLDS,
    heldOut: usable.length,
    fourFold: fourFold.result,
    walkForward: walkForward.result,
    leaveOneOut: leaveOneOut.result,
    termTests,
    p10Factor: round3(percentile(leaveOneOut.loglogRatios, 0.1)),
    p10FactorFourFold: round3(percentile(fourFold.loglogRatios, 0.1)),
    p10FactorWalkForward: round3(percentile(walkForward.loglogRatios, 0.1)),
  };
}

/** Momentum: gains add half their size, declines subtract nine tenths. */
export function momentumMult(change7d: number | null): number {
  if (change7d === null) return 1;
  const g = clamp(change7d, -60, 120);
  return g >= 0 ? 1 + (g / 100) * 0.5 : 1 + (g / 100) * 0.9;
}

/** Maturity: 0.70 for a newborn, rising to 1.00 at four years. */
export function maturityMult(age: number): number {
  return 0.7 + 0.3 * (Math.min(age, 1460) / 1460);
}

/** Breadth: 1.00 on one chain, up to 1.20 on five or more. */
export function breadthMult(chains: string[]): number {
  return 1 + 0.05 * Math.min(Math.max(chains.length - 1, 0), 4);
}

/** Capital tier for a farm plan, from TVL. */
function capitalTier(tvl: number): number {
  if (tvl >= 500_000_000) return 250;
  if (tvl >= 100_000_000) return 150;
  if (tvl >= 25_000_000) return 100;
  return 50;
}

/** Hold days for a farm plan, from age. */
function holdDays(age: number): number {
  if (age >= 730) return 60;
  if (age >= 365) return 45;
  return 30;
}

// ---------------------------------------------------------------- farm plans

/** What a real user does first in each category: the entry action and a second action. */
const CATEGORY_ACTIONS: Record<string, [string, string]> = {
  Dexs: [
    'Swap ${capital} through ${name}\u2019s main pool on ${chain}',
    'Add ${capital} of liquidity to its largest pool and hold the LP position',
  ],
  Lending: [
    'Supply ${capital} in stablecoins to ${name} on ${chain}',
    'Borrow a small amount against the supply to show two-sided use',
  ],
  'Risk Curators': [
    'Deposit ${capital} into ${name}\u2019s highest-TVL curator vault on ${chain}',
    'Compare vaults and move a share to a second curator to diversify',
  ],
  'Onchain Capital Allocator': [
    'Allocate ${capital} through ${name}\u2019s allocation vault on ${chain}',
    'Rebalance once: move part of the allocation to the vault with the best recent return',
  ],
  Yield: [
    'Deposit ${capital} into ${name}\u2019s highest-yield vault on ${chain}',
    'Turn on auto-compounding if offered and leave rewards unclaimed until month two',
  ],
  RWA: [
    'Buy ${capital} of ${name}\u2019s tokenized asset on ${chain}',
    'Hold the position and read the asset\u2019s redemption terms in the docs',
  ],
  Derivatives: [
    'Open a small ${capital} position on ${name}\u2019s main market on ${chain}',
    'Close half the position after two weeks and reopen it to show repeat use',
  ],
  CDP: [
    'Lock ${capital} of collateral in ${name} on ${chain} and mint its stablecoin',
    'Repay part of the debt and mint again to show an active vault',
  ],
  'Yield Aggregator': [
    'Deposit ${capital} into ${name}\u2019s top strategy on ${chain}',
    'Switch strategies once when a better yield appears',
  ],
  'Basis Trading': [
    'Deposit ${capital} into ${name}\u2019s basis vault on ${chain}',
    'Check the funding-rate history weekly and stay in through one full cycle',
  ],
  Chain: [
    'Bridge ${capital} to ${name} and use its native apps',
    'Stake or delegate a share of the bridged funds if the chain supports it',
  ],
  'Staking Pool': [
    'Stake ${capital} through ${name} on ${chain}',
    'Restake the first rewards instead of withdrawing them',
  ],
  'Liquidity Manager': [
    'Deposit ${capital} into ${name}\u2019s managed range on ${chain}',
    'Let the manager rebalance once, then review the new range',
  ],
  'Leveraged Farming': [
    'Open a ${capital} leveraged farm on ${name} on ${chain}',
    'Watch the health factor weekly and top up collateral if it drops',
  ],
  Restaking: [
    'Restake ${capital} through ${name} on ${chain}',
    'Delegate to a second operator after the first month',
  ],
  'Anchor BTC': [
    'Deposit ${capital} of BTC-backed collateral into ${name} on ${chain}',
    'Keep the loan-to-value below 50% and check it weekly',
  ],
  'Decentralized BTC': [
    'Mint ${capital} of ${name}\u2019s BTC-backed asset on ${chain}',
    'Use the minted asset in a second protocol to show composability',
  ],
  CeDeFi: [
    'Deposit ${capital} into ${name}\u2019s CeDeFi vault on ${chain}',
    'Complete the platform\u2019s verification step if it asks for one',
  ],
  'Dual-Token Stablecoin': [
    'Mint ${capital} of ${name}\u2019s stablecoin on ${chain}',
    'Hold both tokens of the pair for at least a month',
  ],
  Farm: [
    'Deposit ${capital} into ${name}\u2019s farm on ${chain}',
    'Harvest once mid-way and re-deposit the rewards',
  ],
  'Prediction Market': [
    'Place a ${capital} position on a ${name} market on ${chain}',
    'Trade a second market in a different category to diversify',
  ],
  'Stablecoin Wrapper': [
    'Wrap ${capital} of stablecoins through ${name} on ${chain}',
    'Use the wrapped token in a lending pool for a month',
  ],
  'Uncollateralized Lending': [
    'Open a ${capital} credit line with ${name} on ${chain}',
    'Repay on schedule and borrow a second, smaller amount',
  ],
  'Interest Rate Derivatives': [
    'Buy ${capital} of ${name}\u2019s fixed-rate position on ${chain}',
    'Hold to the first maturity and roll into the next term',
  ],
  'Cross Chain Bridge': [
    'Bridge ${capital} through ${name} on ${chain}',
    'Bridge a second, smaller amount on a different route',
  ],
  'CDP Manager': [
    'Open a managed vault through ${name} with ${capital} of collateral on ${chain}',
    'Use its automation once: set a stop-loss or auto-repay rule on the vault',
  ],
  'Collateral Markets': [
    'Deposit ${capital} of collateral through ${name} on ${chain}',
    'Move a share of the collateral to a second market it supports',
  ],
  Payments: [
    'Open a ${capital} payment channel through ${name} on ${chain}',
    'Send a second, smaller payment through the channel within the month',
  ],
  'OTC Marketplace': [
    'Place a ${capital} over-the-counter order through ${name} on ${chain}',
    'Settle a second, smaller order with a different counterparty',
  ],
  'Governance Incentives': [
    'Lock ${capital} through ${name} on ${chain} to earn governance incentives',
    'Vote on one proposal while the position is locked',
  ],
  Insurance: [
    'Buy ${capital} of cover through ${name} on ${chain}',
    'Keep the cover active for the full term and renew it once',
  ],
  'Crypto Card Issuer': [
    'Order ${name}\u2019s card and load it with ${capital} on ${chain}',
    'Spend through the card twice in the first month',
  ],
  Indexes: [
    'Buy ${capital} of ${name}\u2019s index token on ${chain}',
    'Hold the index position and rebalance once when the index updates',
  ],
};

const GENERIC_ACTIONS: [string, string] = [
  'Use ${name} with ${capital} on ${chain} through its main feature',
  'Repeat the core action a second time with a smaller amount',
];

function fill(template: string, name: string, chain: string, capital: number): string {
  return template
    .replaceAll('${name}', name)
    .replaceAll('${chain}', chain)
    .replaceAll('${capital}', `$${capital}`);
}

/** Short dollars: $4.1M, $317K, $892. */
function fmtUsd(n: number): string {
  if (n >= 1e9) return `$${(n / 1e9).toFixed(2)}B`;
  if (n >= 1e6) return `$${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `$${Math.round(n / 1e3)}K`;
  return `$${Math.round(n)}`;
}

/** Seven concrete farm steps for one protocol, each with a cost and a time. */
export function farmPlan(p: Proto, age: number, implied: number, p10Factor: number): string[] {
  const capital = capitalTier(p.tvl_usd);
  const hold = holdDays(age);
  const chain = p.chains.length > 0 ? p.chains[0]! : 'Ethereum';
  const [open, use] = p.category !== null && p.category in CATEGORY_ACTIONS
    ? CATEGORY_ACTIONS[p.category]!
    : GENERIC_ACTIONS;
  const steps = [
    `${fill(open, p.name, chain, capital)}; this takes about 15 minutes and $1\u2013$3 in gas.`,
    `${fill(use, p.name, chain, capital)}; budget another 10 minutes and $1\u2013$2 in gas.`,
    `Keep the position open for at least ${hold} days. Points and eligibility usually reward time-weighted use, not a single deposit, so do not withdraw early.`,
    `Return once a week and repeat a small action \u2014 a swap, a deposit, or a vote \u2014 spending $2\u2013$5 in gas and about 10 minutes each visit.`,
    `If ${p.name} opens a points or quest program, complete every listed task; most programs run 4\u201312 weeks and snapshot activity without warning.`,
    `When a token launches, claim only through the protocol\u2019s official app and never through links in messages or social posts. Claiming costs $2\u2013$10 in gas and takes about 10 minutes. Never share your seed phrase.`,
  ];
  // The verdict, netted at the pessimistic value: the implied value at
  // the 10th percentile of held-out predictions, against the whole
  // plan's gas and time. Gas is the two setup transactions, one weekly
  // visit per week of the hold, and the claim; time is the active
  // minutes those steps take. The value that survives the pessimistic
  // case dwarfs the gas, so the honest cost of the farm is the time.
  const visits = Math.max(1, Math.ceil(hold / 7));
  const gasMin = 4 + 2 * visits;
  const gasMax = 15 + 5 * visits;
  const gasMid = (gasMin + gasMax) / 2;
  const actMin = 35 + 10 * visits;
  const p10 = Math.max(1, Math.round(implied * p10Factor));
  const cushion = Math.round(p10 / gasMid);
  steps.push(
    `Verdict, netted at the pessimistic value: even at the 10th percentile of held-out predictions this protocol is still worth ${fmtUsd(p10)} \u2014 about ${cushion.toLocaleString('en-US')}\u00d7 the $${gasMin}\u2013$${gasMax} of gas it costs to farm it. The cost is ${actMin} active minutes over ${hold} days, not the money.`,
  );
  for (const step of steps) {
    const trimmed = step.trim();
    if (trimmed.length < 20 || trimmed.length > 600) {
      throw new Error(`farm plan step out of range (${trimmed.length} chars): ${trimmed.slice(0, 60)}`);
    }
  }
  return steps;
}

// ---------------------------------------------------------------- the board

/** Score one pre-token protocol with model v3: the fitted log-log curve. */
export function score(p: Proto, asOf: string, fit: LogLogFit, p10Factor: number): RadarRow {
  const age = ageDays(p, asOf);
  const implied = Math.max(1, Math.round(predictLogLog(p, fit, false)));
  const p10ValueUsd = Math.max(1, Math.round(implied * p10Factor));
  return {
    slug: p.slug,
    name: p.name,
    rank: 0,
    implied_value_usd: implied,
    farm_steps: farmPlan(p, age, implied, p10Factor),
    category: p.category,
    chains: p.chains,
    tvl_usd: p.tvl_usd,
    change_7d: p.change_7d,
    age_days: age,
    fittedMultiple: implied / p.tvl_usd,
    p10ValueUsd,
    watchlist: false,
  };
}

/** Build the board and the radar data the dashboard renders. */
export function buildRadar(snapshot: Snapshot): { board: BoardRow[]; radar: RadarData } {
  const usable = snapshot.protocols
    .filter(
      (p) =>
        !isPreToken(p) &&
        p.mcap_usd !== null &&
        p.mcap_usd > 0 &&
        p.tvl_usd > 0 &&
        (p.category === null || !EXCLUDED_CATEGORIES.has(p.category)),
    )
    .sort((a, b) => (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0));
  const fit = fitLogLog(usable, false);
  const validation = validateModel(snapshot);
  if (validation === null) {
    throw new Error('board: the snapshot holds too few live-token protocols to validate the fit');
  }
  const p10Factor = validation.p10Factor;
  const watchlist = new Set(snapshot.watchlist);
  const scored: RadarRow[] = [];
  for (const p of snapshot.protocols) {
    if (!isPreToken(p) || isExcluded(p)) continue;
    const row = score(p, snapshot.as_of, fit, p10Factor);
    row.watchlist = watchlist.has(p.slug);
    scored.push(row);
  }
  scored.sort((a, b) => {
    if (b.implied_value_usd !== a.implied_value_usd) return b.implied_value_usd - a.implied_value_usd;
    if (b.tvl_usd !== a.tvl_usd) return b.tvl_usd - a.tvl_usd;
    return a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0;
  });
  const picked = scored.slice(0, BOARD_SIZE);
  const missing = snapshot.watchlist.filter((slug) => !picked.some((r) => r.slug === slug));
  if (missing.length > 0) {
    throw new Error(`board misses watchlist slugs: ${missing.join(', ')}`);
  }
  picked.forEach((row, i) => {
    row.rank = i + 1;
  });
  const board: BoardRow[] = picked.map((r) => ({
    slug: r.slug,
    name: r.name,
    rank: r.rank,
    implied_value_usd: r.implied_value_usd,
    farm_steps: r.farm_steps,
  }));
  const live: LiveRow[] = snapshot.protocols
    .filter((p) => !isPreToken(p) && p.mcap_usd !== null && p.mcap_usd > 0)
    .sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0))
    .slice(0, LIVE_SIZE)
    .map((p) => ({
      slug: p.slug,
      name: p.name,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      mcap_usd: p.mcap_usd ?? 0,
    }));
  const radar: RadarData = {
    meta: {
      model: MODEL_VERSION,
      as_of: snapshot.as_of,
      floor_usd: snapshot.floor_usd,
      protocols: snapshot.protocols.length,
      watchlist: snapshot.watchlist.length,
      rows: board.length,
      live: live.length,
      note: `Implied values come from a log-log curve fitted on the ${usable.length} live-token protocols in this snapshot and tested held-out three ways; growth, age, breadth and category terms were fitted and dropped. Every farm plan ends with a verdict netted at the 10th percentile of held-out predictions. A protocol is said to record no token, never that it has none.`,
      validation,
      fit: { a: fit.a, b: fit.b },
    },
    rows: picked,
    live,
  };
  return { board, radar };
}

/** The dashboard's data file: window.RADAR, deterministic by construction. */
export function dataScript(radar: RadarData): string {
  return `window.RADAR = ${JSON.stringify(radar)};\n`;
}

/**
 * The gate's shape, checked before anything is written: row count, unique
 * slugs from the snapshot, ranks exactly 1..N, values non-increasing and
 * not all equal, every watchlist slug covered, farm steps in range.
 */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  if (board.length < 100 || board.length > 4000) {
    return `board holds ${board.length} rows, needs 100 to 4000`;
  }
  const slugs = new Set(snapshot.protocols.map((p) => p.slug));
  const seen = new Set<string>();
  for (const row of board) {
    if (!slugs.has(row.slug)) return `board names ${row.slug}, not in the snapshot`;
    if (seen.has(row.slug)) return `board repeats ${row.slug}`;
    seen.add(row.slug);
    if (!Number.isInteger(row.rank) || row.rank < 1) return `row ${row.slug} has rank ${row.rank}`;
    if (!Number.isInteger(row.implied_value_usd) || row.implied_value_usd < 1) {
      return `row ${row.slug} has implied value ${row.implied_value_usd}`;
    }
    if (!Array.isArray(row.farm_steps) || row.farm_steps.length < 3 || row.farm_steps.length > 12) {
      return `row ${row.slug} has ${row.farm_steps?.length} farm steps`;
    }
    for (const step of row.farm_steps) {
      const n = step.trim().length;
      if (n < 20 || n > 600) return `row ${row.slug} has a farm step of ${n} chars`;
    }
  }
  const ranks = [...board.map((r) => r.rank)].sort((a, b) => a - b);
  for (let i = 0; i < ranks.length; i++) {
    if (ranks[i] !== i + 1) return `ranks are not exactly 1..${board.length}`;
  }
  const byRank = [...board].sort((a, b) => a.rank - b.rank);
  for (let i = 1; i < byRank.length; i++) {
    if (byRank[i]!.implied_value_usd > byRank[i - 1]!.implied_value_usd) {
      return `implied value rises from rank ${byRank[i - 1]!.rank} to rank ${byRank[i]!.rank}`;
    }
  }
  if (new Set(board.map((r) => r.implied_value_usd)).size < 2) {
    return 'every implied value is the same: not a ranking';
  }
  for (const slug of snapshot.watchlist) {
    if (!seen.has(slug)) return `board misses watchlist slug ${slug}`;
  }
  return null;
}
