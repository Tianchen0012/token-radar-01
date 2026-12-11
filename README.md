# Token Radar

[![make.fun bounty](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/Tianchen0012/token-radar-01/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard)
[![reward](https://make.fun/badge/token-radar-01/Tianchen0012/token-radar-01/reward.svg)](https://make.fun/bounty/token-radar-01)

A token launch radar for the make.fun bounty `token-radar-01`. It reads the sealed DefiLlama
snapshot (758 protocols at or above $5M TVL, 40 of them on the house watchlist) and accounts for
every protocol: 208 launch candidates with no token recorded, 134 structural products (wrapped,
staked, bridged, exchange), and 416 whose token already trades. Candidates are ranked by implied
value — what a token would be worth if the protocol's record stayed as it is — each with launch
odds, a confidence tier, a valuation breakdown, and a concrete farm plan. This is the v2 entry:
peer-multiple valuation with category shrinkage, calibrated launch odds, and all 758 protocols
accounted for on one board.

## The model

**Peer valuation.** The peer set is the snapshot's own token-trading protocols with a usable
market cap: 122 peers, with 22 recorded market caps excluded as artefacts (non-positive, or a
market-cap/TVL multiple outside 0.002x–20x, usually TVL that migrated to a newer version). On
those peers, ln(market cap) on ln(TVL) has slope 0.62 (R² 0.33): value grows with roughly the
square root of TVL, so the multiple falls as protocols grow. Each category gets its own
intercept, shrunk toward the global line by peer count (weight n/(n+6)), so a category with one
peer mostly inherits the global line instead of shouting. Three small stated factors sit on the
category line: damped 7-day growth, a maturity factor for time run with no token, and a capped
chain-count premium. Protocols whose token already trades with a recorded market cap carry that
observed value, never a model estimate.

Cross-validated on held-out peers, the typical miss is a factor of 3.4x and 48% of peers land
within 3x of the line. TVL alone explains only part of market cap, so implied values are orders
of magnitude with a stated method, not price targets.

**Launch odds.** A logistic regression over the 511 non-structural protocols, outcome "records a
token", features age, TVL, chain count and the category's leave-one-out token rate. Base rate
59%; cross-validated AUC 0.79, Brier 0.180 against 0.241 for always guessing the base rate. Odds
are a cross-sectional share — how many similar protocols already record a token — never a
timeline. Structural products get no odds: their token status is a design choice, not a launch
decision.

**Confidence and farm plans.** Confidence grades the estimate, not the protocol: category peer
count, TVL behind the number, whether growth and age are reported, and a cap when a protocol is
far larger than every peer (extrapolation is not confidence). Each of the 758 rows carries a
farm plan generated from its category, its own chains, a ticket sized at 0.005% of its TVL
(floored at $250, capped at $25K), its age and its token status — with cost budgets and exit
triggers, and no invented points programs.

## Layout

- `main.ts` — entry point (Node 22, standard library only): reads `/input/snapshot.json`, writes
  `board.json`, `data.js`, copies `dashboard/` and `screenshots/`, writes `dossier.json`.
- `lib/model.ts` — the whole model: peer fit, odds, confidence, farm plans, board assembly.
- `vendor/makefun-board.ts` — make.fun's dossier library, copied byte for byte from the kit.
- `dashboard/` — static page (index.html, app.css, app.js), no network; reads `../data.js`.
- `screenshots/` — the board, a protocol detail, and a filtered view.

Run it locally against the kit input:

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input <kit>/input/snapshot.json
```

Then open `out/dashboard/index.html`. The program is deterministic: two runs on the same
snapshot write byte-identical `board.json` and `dossier.json`, and it refuses to write a board
that breaks the gate's rules (watchlist coverage, ranks 1..N, values non-increasing, farm-plan
limits) — that check runs before anything is written. Implied value is this entry's model claim, not a prediction
that a token will launch and not financial advice. A protocol that records no token in the
snapshot may still have one its DefiLlama record does not carry.
