// Token Radar model: every number on the board is derived here from the sealed snapshot alone.
//
// Valuation. The peer set is the snapshot's own token-trading protocols with a usable market cap
// (mcap_usd > 0 and mcap/TVL inside [0.002, 20]; outside that band the record is an artefact, e.g.
// TVL that migrated to a newer version). On those peers we fit ln(mcap) = alpha + beta * ln(TVL)
// by least squares: beta comes out near 0.62, so value grows with roughly the square root of TVL
// and the mcap/TVL multiple falls as protocols grow. Each category gets its own intercept, shrunk
// toward the global intercept by peer count (weight n/(n+6)), which is the category-median idea in
// regression form: a category with one peer mostly inherits the global line. A pre-token protocol's
// implied value is exp(alpha_category + beta * ln(TVL)) times three small, stated adjustments:
// damped 7-day growth, a maturity factor for time run with no token, and a capped chain-count
// premium. Protocols whose token already trades with a recorded market cap carry that observed
// value, never a model estimate, so the board separates trading from still-to-come.
//
// Launch odds. A logistic regression on the non-structural protocols (wrapped, staked, bridge and
// CEX products excluded: their token status is structural, not a launch decision) with outcome
// "records a token" and features log TVL, age, age-missing, chain count and the category's
// leave-one-out token rate. It is a cross-sectional base rate -- the share of similar protocols in
// this snapshot that already record a token -- not a timeline forecast, and the dashboard says so.
// Both models report cross-validated error computed here, never hardcoded.

export interface Protocol {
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
  protocols: Protocol[];
  watchlist: string[];
}

export type Status = 'watchlist' | 'candidate' | 'structural' | 'trading';
export type Tier = 'High' | 'Medium' | 'Low' | 'Observed';

export interface Row {
  slug: string;
  name: string;
  category: string;
  chains: string[];
  tvl: number;
  change7d: number | null;
  ageDays: number | null;
  listedAt: string | null;
  symbol: string | null;
  status: Status;
  watchlist: boolean;
  rank: number;
  implied: number;
  multiple: number;
  odds: number | null;
  tier: Tier;
  tierScore: number;
  peers: number;
  catMultipleRef: number;
  sizeFactor: number;
  growthFactor: number;
  ageFactor: number;
  chainFactor: number;
  steps: string[];
}

export interface CategoryStat {
  category: string;
  protocols: number;
  preToken: number;
  peers: number;
  medianMultiple: number | null;
  multipleAtRef: number;
  tokenRate: number;
}

export interface Method {
  asOf: string;
  floorUsd: number;
  total: number;
  preToken: number;
  candidates: number;
  structural: number;
  trading: number;
  watchlist: number;
  peers: number;
  peersExcluded: number;
  beta: number;
  r2: number;
  medianMultiple: number;
  peerMedianTvl: number;
  cvMedianLogErr: number;
  cvWithin3x: number;
  oddsUniverse: number;
  oddsBaseRate: number;
  oddsAuc: number;
  oddsBrier: number;
  oddsBaseBrier: number;
  categories: CategoryStat[];
  chainCounts: { chain: string; protocols: number }[];
}

export interface Radar {
  method: Method;
  rows: Row[];
}

// ------------------------------------------------------------------ snapshot

export function parseSnapshot(text: string): Snapshot {
  const raw = JSON.parse(text) as Snapshot;
  if (!Array.isArray(raw.protocols) || !Array.isArray(raw.watchlist)) {
    throw new Error('snapshot: protocols and watchlist must be arrays');
  }
  return raw;
}

const DAY_MS = 86_400_000;
const YEAR_MS = 365.25 * DAY_MS;

/** Whole days from listed_at to the snapshot date, or null when DefiLlama reports no date. */
function ageDays(p: Protocol, asOfMs: number): number | null {
  if (p.listed_at === null) return null;
  const listed = Date.parse(`${p.listed_at}T00:00:00Z`);
  if (!Number.isFinite(listed)) return null;
  return Math.max(0, Math.floor((asOfMs - listed) / DAY_MS));
}

/** Records a token in the snapshot. Absence is a record gap, never proof no token exists. */
export const recordsToken = (p: Protocol): boolean => p.gecko_id !== null || p.symbol !== null;

// Categories the house watchlist rule treats as wrapped, staked, bridged or exchange products of a
// token that already trades, plus Cross Chain Bridge, which is the same shape. A protocol in one
// of these, or named like one, is structural: it may be huge, but a fresh launch is not the bet.
const STRUCTURAL_CATEGORIES = new Set([
  'Bridge',
  'Canonical Bridge',
  'Cross Chain Bridge',
  'Liquid Staking',
  'Liquid Restaking',
  'Restaked BTC',
  'CEX',
]);
const STRUCTURAL_NAME = /\b(wrapped|staked|staking)\b/i;
const EXCHANGE_PREFIX = /^(Binance|Coinbase|Bybit|Kraken|Bitget|OKX|Bitfinex|Gemini)\b/;

export function isStructural(p: Protocol): boolean {
  return (
    (p.category !== null && STRUCTURAL_CATEGORIES.has(p.category)) ||
    STRUCTURAL_NAME.test(p.name) ||
    EXCHANGE_PREFIX.test(p.name)
  );
}

function statusOf(p: Protocol, watchlist: Set<string>): Status {
  if (recordsToken(p)) return 'trading';
  if (isStructural(p)) return 'structural';
  return watchlist.has(p.slug) ? 'watchlist' : 'candidate';
}

// ------------------------------------------------------------------ small stats

const median = (xs: number[]): number => {
  const sorted = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
};

const clamp = (x: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, x));

/** Round to 3 significant figures: a model estimate should not pretend to dollar precision. */
function sig3(x: number): number {
  if (x <= 0) return 1;
  const scale = 10 ** (Math.floor(Math.log10(x)) - 2);
  return Math.max(1, Math.round(x / scale) * scale);
}

const round = (x: number, places: number): number => {
  const f = 10 ** places;
  return Math.round(x * f) / f;
};

// ------------------------------------------------------------------ peer valuation fit

interface PeerFit {
  beta: number;
  alphaGlobal: number;
  alphaByCategory: Map<string, number>;
  peersByCategory: Map<string, number>;
  medianMultipleByCategory: Map<string, number>;
  peerCount: number;
  excludedCount: number;
  r2: number;
  medianMultiple: number;
  peerMedianTvl: number;
  peerMaxTvl: number;
}

/** Peers: token recorded, usable market cap, multiple inside the artefact band. */
function peerSet(protocols: Protocol[]): { peers: Protocol[]; excluded: number } {
  const peers: Protocol[] = [];
  let excluded = 0;
  for (const p of protocols) {
    if (p.mcap_usd === null) continue;
    const multiple = p.mcap_usd / p.tvl_usd;
    if (p.mcap_usd > 0 && multiple >= 0.002 && multiple <= 20) peers.push(p);
    else excluded++;
  }
  return { peers, excluded };
}

const SHRINK_K = 6;

function fitPeers(peers: Protocol[]): Omit<PeerFit, 'excludedCount'> {
  const xs = peers.map((p) => Math.log(p.tvl_usd));
  const ys = peers.map((p) => Math.log(p.mcap_usd!));
  const n = peers.length;
  const meanX = xs.reduce((a, b) => a + b, 0) / n;
  const meanY = ys.reduce((a, b) => a + b, 0) / n;
  let sxy = 0;
  let sxx = 0;
  for (let i = 0; i < n; i++) {
    sxy += (xs[i]! - meanX) * (ys[i]! - meanY);
    sxx += (xs[i]! - meanX) ** 2;
  }
  const beta = sxy / sxx;
  const alphaGlobal = meanY - beta * meanX;
  let ssRes = 0;
  let ssTot = 0;
  for (let i = 0; i < n; i++) {
    ssRes += (ys[i]! - alphaGlobal - beta * xs[i]!) ** 2;
    ssTot += (ys[i]! - meanY) ** 2;
  }

  // Category intercepts: mean residual per category, shrunk toward the global line by peer count.
  const residuals = new Map<string, number[]>();
  const multiples = new Map<string, number[]>();
  for (const p of peers) {
    const category = p.category ?? 'Uncategorized';
    const list = residuals.get(category) ?? [];
    list.push(Math.log(p.mcap_usd!) - beta * Math.log(p.tvl_usd));
    residuals.set(category, list);
    const mults = multiples.get(category) ?? [];
    mults.push(p.mcap_usd! / p.tvl_usd);
    multiples.set(category, mults);
  }
  const alphaByCategory = new Map<string, number>();
  const peersByCategory = new Map<string, number>();
  const medianMultipleByCategory = new Map<string, number>();
  for (const [category, list] of residuals) {
    const mean = list.reduce((a, b) => a + b, 0) / list.length;
    alphaByCategory.set(category, (list.length * mean + SHRINK_K * alphaGlobal) / (list.length + SHRINK_K));
    peersByCategory.set(category, list.length);
    medianMultipleByCategory.set(category, median(multiples.get(category)!));
  }

  return {
    beta,
    alphaGlobal,
    alphaByCategory,
    peersByCategory,
    medianMultipleByCategory,
    peerCount: n,
    r2: 1 - ssRes / ssTot,
    medianMultiple: median(peers.map((p) => p.mcap_usd! / p.tvl_usd)),
    peerMedianTvl: median(peers.map((p) => p.tvl_usd)),
    peerMaxTvl: Math.max(...peers.map((p) => p.tvl_usd)),
  };
}

/** Model value before adjustments: category line at this TVL. */
function baseValue(fit: PeerFit, category: string, tvl: number): number {
  const alpha = fit.alphaByCategory.get(category) ?? fit.alphaGlobal;
  return Math.exp(alpha + fit.beta * Math.log(tvl));
}

/** The category's multiple at the peer-median TVL: the number a reader can compare across rows. */
function multipleAtRef(fit: PeerFit, category: string): number {
  return baseValue(fit, category, fit.peerMedianTvl) / fit.peerMedianTvl;
}

/**
 * Honest error bar: 5-fold cross-validation over the peers (folds by slug order, deterministic).
 * Each fold refits beta and the shrunk category intercepts, then predicts the held-out peers.
 */
function valuationCv(peers: Protocol[]): { medianLogErr: number; within3x: number } {
  const sorted = [...peers].sort((a, b) => (a.slug < b.slug ? -1 : 1));
  const errors: number[] = [];
  for (let fold = 0; fold < 5; fold++) {
    const train = sorted.filter((_, i) => i % 5 !== fold);
    const test = sorted.filter((_, i) => i % 5 === fold);
    const fit = fitPeers(train);
    for (const p of test) {
      const predicted = baseValue({ ...fit, excludedCount: 0 }, p.category ?? 'Uncategorized', p.tvl_usd);
      errors.push(Math.abs(Math.log(p.mcap_usd!) - Math.log(predicted)));
    }
  }
  return {
    medianLogErr: median(errors),
    within3x: errors.filter((e) => e < Math.log(3)).length / errors.length,
  };
}

// Adjustments, each small and stated on the dashboard. Growth is damped hard: one week is noisy,
// and the peer fit's raw momentum coefficient would whipsaw the board. Age rewards time run at
// size with no token (the peer fit puts roughly +8% a year on it). Chains earn a capped premium
// for distribution; the peer fit finds near zero, so it stays tiny.
function growthFactor(change7d: number | null): number {
  if (change7d === null) return 1;
  return 1 + (0.3 * clamp(change7d, -30, 30)) / 100;
}

function ageFactor(days: number | null): number {
  if (days === null) return 1;
  const years = days / 365.25;
  return 0.88 + 0.24 * (1 - Math.exp(-years / 1.5));
}

function chainFactor(chains: number): number {
  return 1 + 0.01 * Math.min(Math.max(chains - 1, 0), 8);
}

// ------------------------------------------------------------------ launch odds

interface OddsModel {
  weights: number[];
  bias: number;
  mean: number[];
  sd: number[];
  medianAgeYears: number;
  baseRate: number;
  categoryTotals: Map<string, number>;
  categoryTokens: Map<string, number>;
  universe: number;
}

/**
 * Features for the odds model. The category token rate is leave-one-out while training so a
 * protocol never predicts itself; at scoring time the full category rate is used, shrunk toward
 * the base rate with 4 pseudo-observations so a one-protocol category cannot claim 0% or 100%.
 */
function oddsFeatures(model: OddsModel, p: Protocol, days: number | null, leaveOneOut: boolean): number[] {
  const category = p.category ?? 'Uncategorized';
  const total = model.categoryTotals.get(category) ?? 0;
  const tokens = model.categoryTokens.get(category) ?? 0;
  const y = recordsToken(p) ? 1 : 0;
  const rate = leaveOneOut
    ? (tokens - y + 4 * model.baseRate) / Math.max(total - 1 + 4, 1)
    : (tokens + 4 * model.baseRate) / (total + 4);
  const years = days === null ? model.medianAgeYears : Math.min(days / 365.25, 6);
  return [
    Math.log10(p.tvl_usd),
    years,
    days === null ? 1 : 0,
    Math.log1p(Math.min(p.chains.length, 30)),
    rate,
  ];
}

function trainOdds(universe: Protocol[], ages: Map<string, number | null>): OddsModel {
  const knownAges = universe
    .map((p) => ages.get(p.slug))
    .filter((d): d is number => d !== null && d !== undefined)
    .map((d) => d / 365.25);
  const categoryTotals = new Map<string, number>();
  const categoryTokens = new Map<string, number>();
  for (const p of universe) {
    const category = p.category ?? 'Uncategorized';
    categoryTotals.set(category, (categoryTotals.get(category) ?? 0) + 1);
    if (recordsToken(p)) categoryTokens.set(category, (categoryTokens.get(category) ?? 0) + 1);
  }
  const baseRate = universe.filter(recordsToken).length / universe.length;
  const model: OddsModel = {
    weights: [0, 0, 0, 0, 0],
    bias: Math.log(baseRate / (1 - baseRate)),
    mean: [0, 0, 0, 0, 0],
    sd: [1, 1, 1, 1, 1],
    medianAgeYears: median(knownAges),
    baseRate,
    categoryTotals,
    categoryTokens,
    universe: universe.length,
  };

  const features = universe.map((p) => oddsFeatures(model, p, ages.get(p.slug) ?? null, true));
  const outcomes = universe.map((p) => (recordsToken(p) ? 1 : 0));
  const dims = features[0]!.length;
  for (let j = 0; j < dims; j++) {
    model.mean[j] = features.reduce((a, x) => a + x[j]!, 0) / features.length;
    const variance = features.reduce((a, x) => a + (x[j]! - model.mean[j]!) ** 2, 0) / features.length;
    model.sd[j] = Math.sqrt(variance) || 1;
  }
  const z = features.map((x) => x.map((v, j) => (v - model.mean[j]!) / model.sd[j]!));

  // Full-batch gradient descent, fixed schedule: same snapshot in, same weights out, every run.
  const iterations = 600;
  const learningRate = 0.5;
  const l2 = 0.01;
  for (let step = 0; step < iterations; step++) {
    const gradW = [0, 0, 0, 0, 0];
    let gradB = 0;
    for (let i = 0; i < z.length; i++) {
      let score = model.bias;
      for (let j = 0; j < dims; j++) score += model.weights[j]! * z[i]![j]!;
      const error = 1 / (1 + Math.exp(-score)) - outcomes[i]!;
      gradB += error;
      for (let j = 0; j < dims; j++) gradW[j] = gradW[j]! + error * z[i]![j]!;
    }
    model.bias -= (learningRate * gradB) / z.length;
    for (let j = 0; j < dims; j++) {
      model.weights[j] = model.weights[j]! - learningRate * (gradW[j]! / z.length + l2 * model.weights[j]!);
    }
  }
  return model;
}

function oddsOf(model: OddsModel, p: Protocol, days: number | null): number {
  const x = oddsFeatures(model, p, days, false);
  let score = model.bias;
  for (let j = 0; j < x.length; j++) score += (model.weights[j]! * (x[j]! - model.mean[j]!)) / model.sd[j]!;
  return 1 / (1 + Math.exp(-score));
}

/** Cross-validated AUC and Brier score for the odds model, folds by slug order. */
function oddsCv(universe: Protocol[], ages: Map<string, number | null>): { auc: number; brier: number } {
  const sorted = [...universe].sort((a, b) => (a.slug < b.slug ? -1 : 1));
  const scored: { p: number; y: number }[] = [];
  for (let fold = 0; fold < 5; fold++) {
    const train = sorted.filter((_, i) => i % 5 !== fold);
    const test = sorted.filter((_, i) => i % 5 === fold);
    const model = trainOdds(train, ages);
    for (const p of test) scored.push({ p: oddsOf(model, p, ages.get(p.slug) ?? null), y: recordsToken(p) ? 1 : 0 });
  }
  const positives = scored.filter((s) => s.y === 1).map((s) => s.p);
  const negatives = scored.filter((s) => s.y === 0).map((s) => s.p);
  let wins = 0;
  for (const a of positives) for (const b of negatives) wins += a > b ? 1 : a === b ? 0.5 : 0;
  return {
    auc: wins / (positives.length * negatives.length),
    brier: scored.reduce((a, s) => a + (s.p - s.y) ** 2, 0) / scored.length,
  };
}

// ------------------------------------------------------------------ confidence

/**
 * Confidence is about the estimate, not the protocol: how many peers anchor its category, how
 * much TVL backs the number, and whether the snapshot reports its growth and age. Observed
 * market caps are not estimates at all and say so.
 */
function confidence(
  p: Protocol,
  peers: number,
  days: number | null,
  observed: boolean,
  peerMaxTvl: number,
): { tier: Tier; score: number } {
  if (observed) return { tier: 'Observed', score: 6 };
  let score = 0;
  if (peers >= 8) score += 2;
  else if (peers >= 3) score += 1;
  if (p.tvl_usd >= 100_000_000) score += 2;
  else if (p.tvl_usd >= 25_000_000) score += 1;
  if (p.change_7d !== null) score += 1;
  if (days !== null) score += 1;
  // Extrapolation is not confidence: a protocol far larger than every peer is off the fitted
  // line's evidence, however complete its record, so its tier is capped.
  if (p.tvl_usd > peerMaxTvl) score = Math.min(score, 4);
  if (p.tvl_usd > 4 * peerMaxTvl) score = Math.min(score, 2);
  return { tier: score >= 5 ? 'High' : score >= 3 ? 'Medium' : 'Low', score };
}

// ------------------------------------------------------------------ farm plans
//
// A plan is generated per protocol from its category family, its own chains, a ticket size scaled
// to its TVL, its age and growth, and whether its token already trades. Costs are planning
// budgets, stated as such; nothing here claims a points program exists -- the step is to check.

type Family =
  | 'dex' | 'lending' | 'yield' | 'vault' | 'staking' | 'restaking' | 'bridge' | 'cex'
  | 'rwa' | 'cdp' | 'derivs' | 'basis' | 'chain' | 'index' | 'launchpad' | 'btc'
  | 'privacy' | 'payments' | 'prediction' | 'card' | 'insurance' | 'governance' | 'ai'
  | 'nft' | 'otc' | 'locker' | 'generic';

const FAMILY: Record<string, Family> = {
  Dexs: 'dex', 'Liquidity Manager': 'dex',
  Lending: 'lending', 'Uncollateralized Lending': 'lending',
  Yield: 'yield', 'Yield Aggregator': 'yield', 'Leveraged Farming': 'yield', Farm: 'yield',
  'Options Vault': 'yield',
  'Risk Curators': 'vault', 'Onchain Capital Allocator': 'vault', 'Collateral Markets': 'vault',
  'Collateral Management': 'vault',
  'Liquid Staking': 'staking', 'Staking Pool': 'staking',
  Restaking: 'restaking', 'Liquid Restaking': 'restaking',
  Bridge: 'bridge', 'Canonical Bridge': 'bridge', 'Cross Chain Bridge': 'bridge',
  CEX: 'cex', CeDeFi: 'cex',
  RWA: 'rwa',
  CDP: 'cdp', 'CDP Manager': 'cdp', 'Dual-Token Stablecoin': 'cdp', 'Algo-Stables': 'cdp',
  'Stablecoin Issuer': 'cdp', 'Stablecoin Wrapper': 'cdp',
  Derivatives: 'derivs', Synthetics: 'derivs', Options: 'derivs',
  'Interest Rate Derivatives': 'derivs',
  'Basis Trading': 'basis',
  Chain: 'chain',
  Indexes: 'index', 'Reserve Currency': 'index',
  Launchpad: 'launchpad',
  'Anchor BTC': 'btc', 'Decentralized BTC': 'btc', 'Restaked BTC': 'btc',
  Privacy: 'privacy',
  Payments: 'payments',
  'Prediction Market': 'prediction',
  'Crypto Card Issuer': 'card',
  Insurance: 'insurance',
  'Governance Incentives': 'governance',
  'AI Agents': 'ai', 'Decentralized AI': 'ai',
  'NFT Marketplace': 'nft',
  'OTC Marketplace': 'otc',
  'Token Locker': 'locker',
};

function fmtUsd(n: number): string {
  if (n >= 1e9) return `$${(n / 1e9).toFixed(2)}B`;
  if (n >= 1e6) {
    const millions = Math.round((n / 1e6) * 10) / 10;
    return `$${millions >= 100 || Number.isInteger(millions) ? Math.round(millions) : millions.toFixed(1)}M`;
  }
  if (n >= 1e3) return `$${Math.round(n / 1e3)}K`;
  return `$${Math.round(n)}`;
}

/** Suggested farming ticket: 0.005% of TVL, floored and capped, rounded to two significant figures. */
function ticketUsd(tvl: number): number {
  const raw = clamp(tvl * 0.00005, 250, 25_000);
  const scale = 10 ** (Math.floor(Math.log10(raw)) - 1);
  return Math.round(raw / scale) * scale;
}

/** Deterministic per-slug variant pick, so neighbouring rows do not read as one template. */
function variant(slug: string, options: string[]): string {
  let hash = 0;
  for (let i = 0; i < slug.length; i++) hash = (hash * 31 + slug.charCodeAt(i)) >>> 0;
  return options[hash % options.length]!;
}

function chainList(chains: string[]): string {
  if (chains.length === 0) return 'its home chain';
  if (chains.length <= 3) return chains.join(', ');
  return `${chains.slice(0, 3).join(', ')} and ${chains.length - 3} more`;
}

function gasBudget(chains: string[]): string {
  if (chains.includes('Ethereum') || chains.includes('Bitcoin')) {
    return 'batch moves and budget $25-100 of gas per mainnet transaction in busy weeks';
  }
  if (chains.some((c) => ['Base', 'Arbitrum', 'Optimism', 'Solana', 'Polygon', 'BNB Chain'].includes(c))) {
    return 'gas is cheap here: budget $1-5 per transaction and favour frequent small actions';
  }
  return 'budget $2-15 of gas per transaction';
}

interface PlanContext {
  p: Protocol;
  status: Status;
  days: number | null;
  odds: number | null;
  multiple: number;
  floorUsd: number;
}

function coreSteps(ctx: PlanContext, family: Family, ticket: string, primary: string): [string, string] {
  const { p } = ctx;
  const name = p.name;
  switch (family) {
    case 'dex':
      return [
        `Provide liquidity on ${name} (${primary}): start with ${ticket} split across its two deepest pools, favouring stable pairs first so impermanent loss stays small while you learn its fee tiers.`,
        `Add weekly swap volume through ${name} instead of a rival venue, and place limit orders where supported; volume plus LP time is what DEX points programs usually count.`,
      ];
    case 'lending':
      return [
        `Supply ${ticket} of a major asset (ETH or a top stablecoin) to ${name} on ${primary} and leave it earning; supplied balance over time is the metric lending launches reward.`,
        `Borrow a small amount against the supply (keep health factor above 1.6) and re-supply it once; a two-sided position usually counts more than supply alone, and the loop costs only the rate spread.`,
      ];
    case 'yield':
      return [
        `Deposit ${ticket} into ${name}'s largest vault on ${primary}; check what the vault actually holds before depositing, and prefer the plainest strategy over the highest headline APY.`,
        `Split a second, smaller deposit into a different ${name} strategy so your activity is not one position; harvest and re-deposit weekly rather than daily to keep gas under the yield.`,
      ];
    case 'vault':
      return [
        `Allocate ${ticket} to ${name}'s flagship vault or market on ${primary}; as a curator/allocator its record is the product, so read which markets the vault lends into before sizing up.`,
        `Spread across two or three ${name} vaults with different risk settings, and keep the receipts; curator launches tend to reward depositors who stayed through a full market move, not tourists.`,
      ];
    case 'staking':
      return [
        `Stake ${ticket} through ${name} on ${primary} and hold the liquid receipt token rather than selling it; receipt balance and holding time are the usual eligibility inputs.`,
        `Use the receipt token once in a lending market or DEX pool so the position shows up as active capital, but keep leverage at zero: a liquidation would erase the farming record with it.`,
      ];
    case 'restaking':
      return [
        `Restake ${ticket} via ${name} on ${primary}, choosing operators/AVSs with a public track record; restaking points accrue per dollar-day, so start the clock early and size modestly.`,
        `Delegate to a second operator with a smaller amount to diversify slashing exposure, and note the withdrawal delay now, not when you want to exit: queues can run to weeks.`,
      ];
    case 'bridge':
      return [
        `Bridge ${ticket} through ${name} on its busiest route into ${primary}, then bridge a portion back a week later; bridges reward distinct routes and repeat use, not one whale transfer.`,
        `Repeat smaller transfers ($250-1,000) across two or three ${name} routes monthly; total fees should stay under 0.5% of volume or the farming maths stops working.`,
      ];
    case 'cex':
      return [
        `Open and verify an account, then route real spot volume through ${name}: ${ticket} of monthly volume in major pairs is a sane starting pace; check regional eligibility first.`,
        `Park a working balance in its earn product and join launchpad or points campaigns when offered; exchange rewards follow balances plus volume, and both are cheap to maintain.`,
      ];
    case 'rwa':
      return [
        `Complete KYC if ${name} requires it, then hold ${ticket} of its tokenized asset on ${primary}; RWA launches reward holders of record, so the holding period matters more than trading.`,
        `Reinvest distributions back into the position instead of withdrawing, and keep the paperwork: tokenized-asset airdrops, if any, will be compliance-gated like the product itself.`,
      ];
    case 'cdp':
      return [
        `Mint ${ticket} of ${name}'s stablecoin against over-collateralized ETH or BTC on ${primary} (150%+ collateral ratio), then put the minted stablecoin to work in its stability or savings module.`,
        `Keep the position through one volatility spike without topping up late: set alerts at 130% collateral ratio. CDP launches reward minters who stayed solvent, not mint-and-dump wallets.`,
      ];
    case 'derivs':
      return [
        `Trade perps on ${name} (${primary}) with ${ticket} of margin, small size and tight stops: cumulative volume and open-interest days are what derivatives points count, not PnL.`,
        `Add maker volume with resting limit orders near mid-price on its most liquid market; maker flow is usually weighted higher and costs less in fees than taker flow.`,
      ];
    case 'basis':
      return [
        `Deposit ${ticket} into ${name}'s basis or delta-neutral vault on ${primary}; understand the hedge before depositing, because the yield is funding-rate income and can go negative.`,
        `Stay through a full funding cycle (at least 4-6 weeks) and track the vault's drawdown weekly; basis products reward sticky capital, and early exits forfeit the record you are building.`,
      ];
    case 'chain':
      return [
        `Bridge ${ticket} onto ${name} and use its native DEX, lending market and bridge in the first week; chain launches reward wallets that touched several native apps, not one.`,
        `Keep a balance on-chain and transact monthly (swaps, a mint, a vote) so the wallet reads as a resident, and check whether a validator or node program is open to retail.`,
      ];
    case 'index':
      return [
        `Buy and hold ${ticket} of ${name}'s index token on ${primary}; index products reward holders, and rebalancing is the protocol's job, not yours.`,
        `Add on a fixed monthly schedule rather than timing entries, and stake the index token if a staking module exists; duration-weighted balance is the metric that matters.`,
      ];
    case 'launchpad':
      return [
        `Register and complete ${name}'s eligibility steps on ${primary}, then hold the required balance or stake (${ticket} is a reasonable working size) before the next sale window opens.`,
        `Take part in sales you would want anyway and keep allocations rather than flipping instantly; launchpads track participation quality when they design their own token distribution.`,
      ];
    case 'btc':
      return [
        `Bridge or mint ${ticket} of BTC exposure through ${name} on ${primary} and hold the receipt; BTCFi points accrue per BTC-day, so time in position beats transaction count.`,
        `Put the receipt to work once (lending supply or a BTC pool) to show active use, but avoid leverage on a wrapped asset: bridge and custody risk is already the position's main risk.`,
      ];
    case 'privacy':
      return [
        `Deposit ${ticket} into ${name}'s shielded pool on ${primary} in standard denominations and leave it shielded for weeks; privacy sets reward depositors who thicken the anonymity set.`,
        `Withdraw to a fresh address only when needed, and keep amounts round: sloppy withdrawal patterns undo the privacy you paid gas for, and may flag the wallet for compliance screens.`,
      ];
    case 'payments':
      return [
        `Route real payments through ${name} on ${primary}: ${ticket} of monthly volume in genuine transfers reads better than wash volume, which payment protocols are good at detecting.`,
        `Hold a working float in its account or card product and use it weekly; payments launches reward habitual users, and the float is also your eligibility balance.`,
      ];
    case 'prediction':
      return [
        `Trade ${name} markets on ${primary} with ${ticket} split across several liquid questions, favouring markets you actually have a view on; volume and distinct markets are the usual inputs.`,
        `Provide liquidity on one mid-priced market instead of only taking sides: makers earn spread while building the same activity record, with less directional risk.`,
      ];
    case 'card':
      return [
        `Order the ${name} card, complete KYC, and route everyday spend through it; card programs reward spend volume and balance held, and both are nearly free to maintain.`,
        `Keep ${ticket} as the working balance and top up monthly; if tiers exist, sit one tier above your natural spend only when the perks already pay for the lock-up.`,
      ];
    case 'insurance':
      return [
        `Buy cover or stake ${ticket} in ${name}'s underwriting pool on ${primary} for protocols you already use; underwriting capital at risk is what insurance launches reward.`,
        `Diversify across two cover pools and read the claims history before sizing: a pool that never pays claims is not cheap cover, it is a donation with extra steps.`,
      ];
    case 'governance':
      return [
        `Deposit ${ticket} into ${name}'s incentivized markets on ${primary} and claim incentives weekly; this category exists to rent liquidity, so take the rent while it is offered.`,
        `Track when incentive epochs end and be ready to rotate: governance-incentive TVL leaves fast, and being early out beats being last in a drained pool.`,
      ];
    case 'ai':
      return [
        `Use ${name}'s product on ${primary} with ${ticket} of working balance (credits, stake or fees as it requires); AI protocols reward usage and data contribution over passive holding.`,
        `Contribute something measurable weekly (queries, compute, labelled data, an agent) and keep records; contribution-weighted distributions need a trail, not just a balance.`,
      ];
    case 'nft':
      return [
        `Trade on ${name} (${primary}) with ${ticket}: buy and list in liquid collections at fair prices, since marketplaces detect and exclude wash volume when they design rewards.`,
        `List with the marketplace's own tools, accept offers occasionally, and keep royalties on; creator- and trader-friendly behaviour is what NFT venues have historically rewarded.`,
      ];
    case 'otc':
      return [
        `Register with ${name} and route a genuine block trade (${ticket} is a sensible first size) through its desk or RFQ flow on ${primary}; OTC venues reward settled flow, not quotes.`,
        `Repeat monthly and keep settlement records; if a points or fee-rebate program exists, documented volume is what converts, and undocumented volume converts to nothing.`,
      ];
    case 'locker':
      return [
        `Lock ${ticket} through ${name} on ${primary} for the longest term you can genuinely afford; locker launches reward lock duration multiplied by amount, and early exit usually forfeits both.`,
        `Claim and re-lock rewards rather than selling them, and calendar the unlock date now: the position only counts while it is locked, and a missed re-lock resets the clock.`,
      ];
    default:
      return [
        `Use ${name} on ${primary} with ${ticket} in its core product (deposit, trade or stake as the category implies) and keep the position rather than cycling it daily.`,
        `Add a second, smaller action in a different part of ${name} so the wallet shows breadth, and repeat monthly: consistent use over quarters is the pattern launches reward.`,
      ];
  }
}

function farmSteps(ctx: PlanContext): string[] {
  const { p, status, days, odds } = ctx;
  const family = FAMILY[p.category ?? ''] ?? 'generic';
  const ticket = fmtUsd(ticketUsd(p.tvl_usd));
  const primary = p.chains[0] ?? 'its home chain';
  const ageText =
    days === null
      ? 'the snapshot records no listing date for it'
      : `it has been tracked since ${p.listed_at} (${(days / 365.25).toFixed(1)} years)`;
  const growthText =
    p.change_7d === null
      ? 'its 7-day TVL change is unreported'
      : `TVL moved ${p.change_7d >= 0 ? '+' : ''}${p.change_7d.toFixed(1)}% in the last 7 days`;

  const setup = variant(p.slug, [
    `Set up a dedicated farming wallet, fund it on ${chainList(p.chains)}, and ${gasBudget(p.chains)}. ${p.name} holds ${fmtUsd(p.tvl_usd)} of TVL; ${ageText} and ${growthText}.`,
    `Use one clean wallet for ${p.name} (no mixer history, no sybil siblings) across ${chainList(p.chains)}; ${gasBudget(p.chains)}. Snapshot record: ${fmtUsd(p.tvl_usd)} TVL, ${ageText}.`,
    `Fund a fresh wallet on ${primary} first (${chainList(p.chains)} supported) and ${gasBudget(p.chains)}. Size against its ${fmtUsd(p.tvl_usd)} TVL: ${ageText}, ${growthText}.`,
  ]);

  const [core, breadth] = coreSteps(ctx, family, ticket, primary);

  let program: string;
  if (status === 'trading') {
    const symbol = p.symbol ? ` (${p.symbol})` : '';
    program = `${p.name}'s token${symbol} already trades at about ${ctx.multiple.toFixed(2)}x TVL, so this is not a launch bet: stake or lock the token if a module exists, vote in governance, and farm for future seasons or fee share instead.`;
  } else if (status === 'structural') {
    program = `${p.name} records no token, but as a ${p.category ?? 'structural'} product a fresh launch is unlikely; only farm it if it runs an explicit points or rebate program, and treat any reward as a bonus, not the thesis.`;
  } else {
    const oddsText = odds === null ? '' : ` The base-rate model puts similar protocols at ${(odds * 100).toFixed(0)}% recorded-token share.`;
    const floorText =
      status === 'watchlist'
        ? ` It sits above the ${fmtUsd(ctx.floorUsd)} watchlist floor, so competition for any allocation will be real.`
        : ` It sits below the ${fmtUsd(ctx.floorUsd)} watchlist floor, which usually means fewer farmers per dollar of TVL.`;
    program = variant(p.slug, [
      `Check ${p.name}'s own channels for a points, quest or early-user program and register the wallet if one exists; the snapshot records no token, which is not proof none is planned.${oddsText}${floorText}`,
      `Look for an official points or loyalty program and enrol the farming wallet; if none exists yet, on-chain activity is the record a future snapshot would read.${oddsText}${floorText}`,
    ]);
  }

  const horizon =
    status === 'trading'
      ? `Review monthly: keep the position while yield plus incentives beat plain staking, and exit if TVL falls 30% from the snapshot's ${fmtUsd(p.tvl_usd)} or governance turns extractive.`
      : variant(p.slug, [
          `Hold the position 8-12 weeks minimum and review monthly; airdrop snapshots reward duration, and churning in and out resets the clock most programs measure.`,
          `Commit for a quarter, topping up after dips rather than chasing pumps; if TVL halves from ${fmtUsd(p.tvl_usd)} or the team goes silent for a month, cut the position and move on.`,
        ]);

  const risk = variant(p.slug, [
    `Budget the all-in cost before starting: gas, spreads and lock-up opportunity cost should stay under 2% of the ${ticket} ticket per quarter. Main risks are contract exploits and a launch that never comes; never farm with money you cannot leave untouched.`,
    `Keep total farming costs (gas, fees, slippage) under 2% of the ${ticket} ticket per quarter, and write down exit triggers now: exploit, depeg, TVL down 40%, or a token announcement that excludes your activity.`,
  ]);

  return [setup, core, breadth, program, horizon, risk];
}

// ------------------------------------------------------------------ assembly

export function buildRadar(snapshot: Snapshot): Radar {
  const asOfMs = Date.parse(`${snapshot.as_of}T00:00:00Z`);
  const watchlist = new Set(snapshot.watchlist);
  const ages = new Map(snapshot.protocols.map((p) => [p.slug, ageDays(p, asOfMs)]));

  const { peers, excluded } = peerSet(snapshot.protocols);
  const fit: PeerFit = { ...fitPeers(peers), excludedCount: excluded };
  const cv = valuationCv(peers);

  const universe = snapshot.protocols.filter((p) => !isStructural(p));
  const oddsModel = trainOdds(universe, ages);
  const oddsValidation = oddsCv(universe, ages);

  const rows: Row[] = snapshot.protocols.map((p) => {
    const category = p.category ?? 'Uncategorized';
    const days = ages.get(p.slug) ?? null;
    const status = statusOf(p, watchlist);
    const observed = p.mcap_usd !== null && p.mcap_usd > 0;
    const growth = growthFactor(p.change_7d);
    const age = ageFactor(days);
    const chain = chainFactor(p.chains.length);
    const base = baseValue(fit, category, p.tvl_usd);
    const implied = observed ? p.mcap_usd! : sig3(base * growth * age * chain);
    const peerCount = fit.peersByCategory.get(category) ?? 0;
    const { tier, score } = confidence(p, peerCount, days, observed, fit.peerMaxTvl);
    // Odds only where the model was trained to speak: non-structural protocols with no token yet.
    const odds = status === 'candidate' || status === 'watchlist' ? oddsOf(oddsModel, p, days) : null;
    return {
      slug: p.slug,
      name: p.name,
      category,
      chains: p.chains,
      tvl: p.tvl_usd,
      change7d: p.change_7d,
      ageDays: days,
      listedAt: p.listed_at,
      symbol: p.symbol,
      status,
      watchlist: watchlist.has(p.slug),
      rank: 0,
      implied,
      multiple: round(implied / p.tvl_usd, 4),
      odds: odds === null ? null : round(odds, 4),
      tier,
      tierScore: score,
      peers: peerCount,
      catMultipleRef: round(multipleAtRef(fit, category), 4),
      sizeFactor: round(base / (multipleAtRef(fit, category) * p.tvl_usd), 4),
      growthFactor: round(growth, 4),
      ageFactor: round(age, 4),
      chainFactor: round(chain, 4),
      steps: farmSteps({ p, status, days, odds, multiple: implied / p.tvl_usd, floorUsd: snapshot.floor_usd }),
    };
  });

  // Rank by implied value; ties break on TVL then slug so two runs write identical bytes.
  rows.sort((a, b) => b.implied - a.implied || b.tvl - a.tvl || (a.slug < b.slug ? -1 : 1));
  rows.forEach((row, i) => {
    row.rank = i + 1;
  });

  const categories = new Map<string, CategoryStat>();
  for (const p of snapshot.protocols) {
    const category = p.category ?? 'Uncategorized';
    const stat = categories.get(category) ?? {
      category,
      protocols: 0,
      preToken: 0,
      peers: fit.peersByCategory.get(category) ?? 0,
      medianMultiple: fit.medianMultipleByCategory.has(category)
        ? round(fit.medianMultipleByCategory.get(category)!, 4)
        : null,
      multipleAtRef: round(multipleAtRef(fit, category), 4),
      tokenRate: 0,
    };
    stat.protocols++;
    if (!recordsToken(p)) stat.preToken++;
    categories.set(category, stat);
  }
  for (const stat of categories.values()) {
    const members = snapshot.protocols.filter((p) => (p.category ?? 'Uncategorized') === stat.category);
    stat.tokenRate = round(members.filter(recordsToken).length / members.length, 4);
  }

  const chainTotals = new Map<string, number>();
  for (const p of snapshot.protocols) {
    for (const chain of p.chains) chainTotals.set(chain, (chainTotals.get(chain) ?? 0) + 1);
  }

  const count = (status: Status): number => rows.filter((r) => r.status === status).length;
  const method: Method = {
    asOf: snapshot.as_of,
    floorUsd: snapshot.floor_usd,
    total: rows.length,
    preToken: rows.filter((r) => r.status !== 'trading').length,
    candidates: count('candidate') + count('watchlist'),
    structural: count('structural'),
    trading: count('trading'),
    watchlist: snapshot.watchlist.length,
    peers: fit.peerCount,
    peersExcluded: fit.excludedCount,
    beta: round(fit.beta, 4),
    r2: round(fit.r2, 4),
    medianMultiple: round(fit.medianMultiple, 4),
    peerMedianTvl: Math.round(fit.peerMedianTvl),
    cvMedianLogErr: round(cv.medianLogErr, 4),
    cvWithin3x: round(cv.within3x, 4),
    oddsUniverse: oddsModel.universe,
    oddsBaseRate: round(oddsModel.baseRate, 4),
    oddsAuc: round(oddsValidation.auc, 4),
    oddsBrier: round(oddsValidation.brier, 4),
    oddsBaseBrier: round(oddsModel.baseRate * (1 - oddsModel.baseRate), 4),
    categories: [...categories.values()].sort((a, b) => b.protocols - a.protocols || (a.category < b.category ? -1 : 1)),
    chainCounts: [...chainTotals.entries()]
      .map(([chain, protocols]) => ({ chain, protocols }))
      .sort((a, b) => b.protocols - a.protocols || (a.chain < b.chain ? -1 : 1)),
  };

  return { method, rows };
}

/** The board.json rows: gate fields plus the few extras a reader needs to audit the ranking. */
export function boardRows(radar: Radar): Record<string, unknown>[] {
  return radar.rows.map((r) => ({
    slug: r.slug,
    name: r.name,
    rank: r.rank,
    implied_value_usd: r.implied,
    farm_steps: r.steps,
    status: r.status,
    category: r.category,
    tvl_usd: r.tvl,
    odds: r.odds,
    confidence: r.tier,
  }));
}

/** data.js beside the dashboard: the whole radar as one global, no network needed. */
export function dataScript(radar: Radar): string {
  return `window.RADAR = ${JSON.stringify(radar)};\n`;
}

/**
 * The gate's board rules, checked before anything is written: row count, slugs from the snapshot
 * once each, watchlist covered, ranks exactly 1..N, values non-increasing and not all equal, and
 * every farm plan inside its count and length limits. Returns the first issue, or null.
 */
export function boardIssue(radar: Radar, snapshot: Snapshot): string | null {
  const rows = radar.rows;
  if (rows.length < 100 || rows.length > 4000) return `board holds ${rows.length} rows, outside 100-4000`;
  const known = new Set(snapshot.protocols.map((p) => p.slug));
  const seen = new Set<string>();
  for (const row of rows) {
    if (!known.has(row.slug)) return `slug ${row.slug} is not in the snapshot`;
    if (seen.has(row.slug)) return `slug ${row.slug} appears twice`;
    seen.add(row.slug);
    if (!row.name.trim()) return `row ${row.slug} has an empty name`;
    if (!Number.isInteger(row.implied) || row.implied <= 0 || row.implied > 100_000_000_000_000) {
      return `row ${row.slug} implied value ${row.implied} is not a positive whole dollar amount in range`;
    }
    if (row.steps.length < 3 || row.steps.length > 12) {
      return `row ${row.slug} holds ${row.steps.length} farm steps, outside 3-12`;
    }
    for (const step of row.steps) {
      const length = step.trim().length;
      if (length < 20 || length > 600) return `row ${row.slug} has a farm step of ${length} characters, outside 20-600`;
    }
  }
  for (const slug of snapshot.watchlist) {
    if (!seen.has(slug)) return `watchlist slug ${slug} is missing from the board`;
  }
  const byRank = [...rows].sort((a, b) => a.rank - b.rank);
  for (let i = 0; i < byRank.length; i++) {
    if (byRank[i]!.rank !== i + 1) return `ranks are not exactly 1..${rows.length}`;
    if (i > 0 && byRank[i]!.implied > byRank[i - 1]!.implied) {
      return `implied value rises at rank ${i + 1}`;
    }
  }
  if (rows.every((r) => r.implied === rows[0]!.implied)) return 'every implied value is the same';
  return null;
}
