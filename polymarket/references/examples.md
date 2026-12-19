# Worked examples

Real output from the live APIs. Run everything from the skill directory or with
`polymarket` on `PATH`.

---

## 1. "What are the odds that Xi Jinping is out before 2027?"

```bash
polymarket search "xi jinping" --limit 1
```

Then price the market it returns:

```bash
polymarket price xi-jinping-out-before-2027
```

```json
{
  "question": "Xi Jinping out before 2027?",
  "slug": "xi-jinping-out-before-2027",
  "marketId": "559651",
  "conditionId": "0xa467b14d51f01b957109d9cbb1d6c124fab2a089d52ed8f471d23c2812e743b7",
  "outcome": "Yes",
  "tokenId": "32338220190071351435772801779725302244575775216413325951443816017994629993401",
  "bestBid": 0.025,
  "bestAsk": 0.026,
  "midpoint": 0.0255,
  "spread": 0.001,
  "lastTradePrice": 0.025,
  "lastTradeSide": "SELL",
  "tickSize": 0.001,
  "errors": {}
}
```

**Report it as:** ~2.6% implied probability (midpoint 0.0255), with a bid/ask of
2.5¢ / 2.6¢. Quote the bid/ask, not just the midpoint — a 0.001 spread on a
2.6% market is ~4% of the price.

Do **not** write "0.0255%" — Polymarket prices are already probabilities in 0–1.

---

## 2. An event URL with several markets

Pasting an event URL is common, and most events split into one market per
deadline or candidate. The CLI refuses to guess:

```bash
polymarket resolve "https://polymarket.com/event/will-the-us-confirm-that-aliens-exist-before-2027"
```

```json
{
  "input": "https://polymarket.com/event/will-the-us-confirm-that-aliens-exist-before-2027",
  "classified": { "kind": "event-slug", "slug": "will-the-us-confirm-that-aliens-exist-before-2027" },
  "event": { "id": "90177", "title": "Will the US confirm that aliens exist by...?" },
  "candidates": [
    { "index": 1, "id": "2009849", "question": "Will the US confirm that aliens exist by April 30?", "slug": "will-the-us-confirm-that-aliens-exist-by-april-30", "bestBid": null, "bestAsk": 0.001, "lastTradePrice": 0.001 },
    { "index": 2, "id": "2034723", "question": "Will the US confirm that aliens exist by June 30?", "slug": "will-the-us-confirm-that-aliens-exist-by-june-30-333", "bestBid": 0.001, "bestAsk": 0.002, "lastTradePrice": 0.001 }
  ],
  "hint": "re-run with --market <n|id|slug>, or fetch every market with `polymarket event <slug>`"
}
```

Pick one, or better, chart the whole term structure:

```bash
for i in 1 2 3 4 5 6 7; do
  polymarket price will-the-us-confirm-that-aliens-exist-before-2027 --market $i \
    | python3 -c "import sys,json; d=json.load(sys.stdin); print(d['question'], d['midpoint'])"
done
```

The shape across deadlines is usually the actual insight — a single market's
odds hides that the market expects an announcement in a specific window.

---

## 3. Order book

```bash
polymarket book xi-jinping-out-before-2027 --depth 3
```

```json
{
  "bestBid": 0.025,
  "bestAsk": 0.026,
  "spread": 0.001,
  "bidDepth": 24,
  "askDepth": 130,
  "bids": [
    { "price": 0.025, "size": 13105.9 },
    { "price": 0.024, "size": 8828 },
    { "price": 0.023, "size": 14538.73 }
  ],
  "asks": [
    { "price": 0.026, "size": 9778.06 },
    { "price": 0.027, "size": 4078.24 },
    { "price": 0.028, "size": 15223.57 }
  ]
}
```

`bids` and `asks` are sorted best-first by the CLI (the raw CLOB API returns
both worst-first). `bidDepth` / `askDepth` are the count of price levels, which
is a quick liquidity proxy: 24 bid levels vs 130 ask levels means the ask side is
far better supplied, i.e. selling pressure.

---

## 4. Price history

```bash
polymarket history xi-jinping-out-before-2027 --interval 1w --bucket 21600
```

```json
{
  "interval": "1w",
  "pointCount": 28,
  "first": { "timestamp": 1790445600, "price": 0.0375, "resolutionSeconds": 21600 },
  "last":  { "timestamp": 1791048435, "price": 0.0255, "resolutionSeconds": 0 },
  "points": [ "... 28 buckets ..." ]
}
```

`resolutionSeconds: 0` on the final point means it is an exact tick, not an
aggregate — do not treat it as a full interval when annualising or computing
volatility. Formatted: 3.75% a week ago → 2.55% now.

---

## 5. Who is on the other side

```bash
polymarket holders xi-jinping-out-before-2027 --limit 1
```

```json
{
  "question": "Xi Jinping out before 2027?",
  "slug": "xi-jinping-out-before-2027",
  "conditionId": "0xa467b14d51f01b957109d9cbb1d6c124fab2a089d52ed8f471d23c2812e743b7",
  "groups": [
    {
      "token": "32338220190071351435772801779725302244575775216413325951443816017994629993401",
      "holders": [
        { "proxyWallet": "0x6806d2ab8efb9c41baa28c72e44fdfc4b3293a05", "name": "Aurelian9", "pseudonym": "Icky-Puma", "amount": 728857.196092, "outcomeIndex": 0 }
      ]
    },
    {
      "token": "25659310674993675562345759665114759892400026242514633218387667107987341231962",
      "holders": [
        { "proxyWallet": "0xed107a85a4585a381e48c7f7ca4144909e7dd2e5", "name": "elmcap2", "pseudonym": "Flashy-Label", "amount": 553483.895905, "outcomeIndex": 1 }
      ]
    }
  ]
}
```

Here `outcomeIndex: 0` is Yes, `1` is No. `--limit 1` means **one per token**.
The v2 default is net shares, not gross inventory across both sides.

---

## 6. Assess a trader

```bash
wallet=0x2c649b504168c5414277f23135fb9ce36df72099
polymarket positions "$wallet" --limit 1 \
  --fields title,outcome,size,avgPrice,curPrice,currentValue,cashPnl,percentPnl,realizedPnl,totalPnl
```

```json
{
  "count": 1,
  "positions": [{
    "title": "Xi Jinping out before 2027?", "outcome": "Yes", "size": 685996.5037,
    "avgPrice": 0.0795, "curPrice": 0.0025, "currentValue": 1714.9912,
    "cashPnl": -52828.9874, "percentPnl": -96.8557,
    "realizedPnl": -14827.1223, "totalPnl": -67656.1097
  }]
}
```

This **open** position already has realised losses. `cashPnl` is just the
unrealised loss; `totalPnl` includes both. `percentPnl` means −96.8557%, not a
fraction. None of these is lifetime wallet PnL.

```bash
polymarket closed-positions "$wallet" --limit 1 --fields title,realizedPnl,status,timestamp
```

```json
{"count":1,"positions":[{"title":"Will Japan vs. Sweden end in a draw?","realizedPnl":2549.8321,"status":"CLOSED","timestamp":1782463762}]}
```

Closed positions use the same v2 route with `status=CLOSED`. The timestamp is
the last economic event in Unix seconds. To see individual actions:

```bash
polymarket activity "$wallet" --type TRADE --limit 1 --fields type,side,size,price,usdcSize,timestamp
```

```json
{"count":1,"activity":[{"type":"TRADE","side":"BUY","size":3365.065935,"price":0.0907292772,"usdcSize":316.41437,"timestamp":1789795029}]}
```

---

## 7. What is the crowd trading right now

```bash
polymarket trades --market xi-jinping-out-before-2027 --taker-only --limit 2 \
  --fields side,outcome,size,price,timestamp
```

```json
{"count":2,"trades":[
  {"side":"SELL","outcome":"No","size":0.91,"price":0.997,"timestamp":1797704133},
  {"side":"SELL","outcome":"No","size":187,"price":0.997,"timestamp":1797704128}
]}
```

Omit `--market` for the global feed. `--taker-only` avoids counting both sides.
Compare with the weekly **share** volume board:

```bash
polymarket leaderboard --period week --order vol --limit 1
```

```json
{"count":1,"leaderboard":[{"rank":1,"proxyWallet":"0x821dab0565ebf5b327f51db06223fdcfe01acf16","userName":"Flaznorp","vol":80820242.1362027,"pnl":301856.5521630436}]}
```

---

## 8. Live price watch

```bash
polymarket watch xi-jinping-out-before-2027 --duration 30 --changes-only --events price_change,last_trade_price
```

```json
{"type":"connected","url":"wss://ws-subscriptions-clob.polymarket.com/ws/market","assets":["32338220190071351435772801779725302244575775216413325951443816017994629993401"]}
{"market":"0xa467b1...","asset_id":"323382...","timestamp":"1791048560534","hash":"91cd14b2...","bids":[...],"asks":[...]}
```

Notes drawn from real use:

- Without `--changes-only` a liquid market emits a frame per book update — often
  several per second. Always filter when watching for a minute or more.
- The first frame is always the full snapshot, even with `--changes-only`.
- `--events price_change` drops the snapshot entirely if you only care about
  deltas — but then you never learn the book, so keep `book` in the list unless
  you already have it.
- `watch` exits cleanly on `--duration`/`--frames`; use `timeout 30 polymarket watch …`
  if you would rather not wait out an empty market.

---

## 9. Discover a topic area

```bash
polymarket tags --related politics --limit 5
```

```json
[
  { "slug": "trump", "label": "Trump", "activeEventsCount": 330 },
  { "slug": "midterms", "label": "Midterms", "activeEventsCount": 1194 },
  { "slug": "senate-midterms", "activeEventsCount": 116 },
  { "slug": "house-elections", "activeEventsCount": 874 },
  { "slug": "governor-midterms", "activeEventsCount": 92 }
]
```

Then drill in — note that `--tag` accepts the slug even though the underlying
endpoint demands a numeric id:

```bash
polymarket events --tag midterms --limit 20
```

---

## 10. Resolve before you fetch

`resolve` makes one discovery call and prints the canonical identifiers, which is
the cheapest way to check you are pointed at the right market:

```bash
polymarket resolve 559651
```

```json
{
  "classified": { "kind": "market", "id": "559651" },
  "market": {
    "id": "559651",
    "question": "Xi Jinping out before 2027?",
    "conditionId": "0xa467b1...",
    "outcomeTokens": [
      { "outcome": "Yes", "tokenId": "323382...", "price": 0.0255 },
      { "outcome": "No",  "tokenId": "256593...", "price": 0.9745 }
    ],
    "closed": false,
    "endDate": "2027-01-01T04:59:00Z"
  }
}
```

Use it whenever you need a `tokenId` (to hand to a raw CLOB call) or a
`conditionId` (for `/v2/holders` and `/v2/trades` via `condition`).

---

## 11. What's hot, with a small payload

Event-level 24-hour volume is only visible through the `events` listing. It
defaults to open events; add a filter and a field projection to keep the output
scannable:

```bash
polymarket events --open --order volume24hr --limit 3 \
  --exclude-tag sports --min-liquidity 100000 \
  --fields id,title,volume24hr,liquidity
```

```json
{
  "count": 3,
  "events": [
    { "id": "1103960", "title": "Indiana enacts data center moratorium by...?", "volume24hr": 2524815.6, "liquidity": 1756335.76 },
    { "id": "45915",   "title": "Brazil Presidential Election",          "volume24hr": 1518578.21, "liquidity": 26674851.04 },
    { "id": "1040303", "title": "Anthropic announces bankruptcy by...?",     "volume24hr": 1062168.23, "liquidity": 230993.12 }
  ]
}
```

`--fields`/`--brief` project each list item and keep `count`; `--exclude-tag`
and `--min-liquidity` filter locally while paginating, so `--limit` counts
matches. Without `--fields`, one full event is 60+ fields including a long
`description` (and every nested market) — expensive to scan.

An unknown `--order` field is rejected locally:

```bash
polymarket events --order nonexistentfield
# error: unknown --order field "nonexistentfield" for events. Supported: id, volume, ...
```

---

## 12. Multi-market events in one call

`price <event>` refuses to guess and now lists candidates with live bid/ask:

```bash
polymarket price https://polymarket.com/event/will-the-us-confirm-that-aliens-exist-before-2027
```

To get every market's odds in a single call, fetch the event instead of pricing
each market:

```bash
polymarket event will-the-us-confirm-that-aliens-exist-before-2027 \
  --fields id,title,markets
```

`event.markets[].outcomeTokens[]` carries `{outcome, tokenId, price}` for every
market, so a 20-market negRisk event needs one request, not twenty.
