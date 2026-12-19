#!/usr/bin/env bash
# Smoke test for the polymarket CLI — hits the live public APIs.
# Read-only; safe to run repeatedly. Exits non-zero if any command fails.
set -uo pipefail
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CLI="$DIR/bin/polymarket"

# Stable, long-lived references used to keep the test deterministic.
MARKET_SLUG="xi-jinping-out-before-2027"
EVENT_ID="30828"
WALLET="0x2c649b504168c5414277f23135fb9ce36df72099"

pass=0
fail=0

run() {
  local desc="$1"; shift
  local out
  if ! out="$("$CLI" "$@" 2>&1)"; then
    echo "FAIL  $desc"
    echo "      $out" | head -3
    fail=$((fail + 1))
    return
  fi
  if ! printf '%s' "$out" | python3 -c '
import sys, json, math, re
data = json.load(sys.stdin)
command, *args = sys.argv[1:]
def flag(key, default=None):
    return args[args.index(key) + 1] if key in args else default

def wallet(value):
    return re.fullmatch(r"0x[0-9a-fA-F]{40}", value)

def number(value):
    return type(value) in (int, float) and math.isfinite(value)

if command in ("trades", "positions", "closed-positions", "activity", "leaderboard"):
    rows = data["positions" if command == "closed-positions" else command]
    assert isinstance(rows, list) and data["count"] == len(rows) == int(flag("--limit"))
    for row in rows:
        assert wallet(row["proxyWallet"])
        if command in ("positions", "closed-positions", "activity"):
            assert data["user"] == args[0] == row["proxyWallet"]
        if command in ("trades", "activity"):
            assert type(row["timestamp"]) is int and 1_500_000_000 < row["timestamp"] < 10_000_000_000
            assert number(row["size"]) and number(row["price"])
        if command == "trades":
            assert row["asset"].isdigit() and re.fullmatch(r"0x[0-9a-fA-F]{64}", row["conditionId"])
            assert 0 <= row["price"] <= 1 and row["size"] > 0 and row["side"] in ("BUY", "SELL")
            if "--market" in args: assert row["slug"] == flag("--market")
            if "--user" in args: assert row["proxyWallet"] == flag("--user")
            if "--side" in args: assert row["side"] == flag("--side")
        if command == "activity":
            assert row["type"] and number(row["usdcSize"])
            if "--type" in args: assert row["type"] == flag("--type")
        if command in ("positions", "closed-positions"):
            for field in ("size", "avgPrice", "curPrice", "currentValue", "initialValue", "cashPnl",
                          "percentPnl", "realizedPnl", "unrealizedPnl", "totalPnl"):
                assert number(row[field]), field
            assert 0 <= row["curPrice"] <= 1 and row["currentValue"] >= 0
            assert row["cashPnl"] == row["unrealizedPnl"]
            assert math.isclose(row["totalPnl"], row["realizedPnl"] + row["cashPnl"], abs_tol=0.001)
            if command == "positions":
                assert row["status"] in ("OPEN", "REDEEMABLE") and row["size"] > 0
                assert math.isclose(row["cashPnl"], row["currentValue"] - row["initialValue"], abs_tol=0.001)
            else:
                assert row["status"] == "CLOSED" and row["timestamp"] == row["lastEventAt"] > 0
        if command == "leaderboard":
            assert type(row["rank"]) is int and row["rank"] > 0
            assert number(row["pnl"]) and number(row["vol"]) and row["vol"] >= 0
    if command == "leaderboard":
        order = flag("--order", "pnl")
        assert rows[0]["rank"] == 1
        assert all(a["rank"] <= b["rank"] and a[order] >= b[order] for a, b in zip(rows, rows[1:]))
if command == "holders":
    assert data["slug"] == args[0] and len(data["groups"]) == 2
    assert len({g["token"] for g in data["groups"]}) == 2
    for group in data["groups"]:
        assert group["token"].isdigit() and len(group["holders"]) == int(flag("--limit"))
        for holder in group["holders"]:
            assert wallet(holder["proxyWallet"]) and holder["outcomeIndex"] in (0, 1)
            assert number(holder["amount"]) and holder["amount"] > 0
if command == "history":
    assert data["pointCount"] == len(data["points"]) > 0
    assert all(number(p["price"]) and 0 <= p["price"] <= 1 for p in data["points"])
if command in ("search", "events") and ("--fields" in args or "--brief" in args):
    events = data["events"]
    assert isinstance(events, list) and len(events) == 2
    if command == "events":
        assert data["count"] == len(events)
    for event in events:
        assert event["id"] and event["title"]
        if "--fields" in args:
            assert set(event) == {"id", "title"}
        else:
            assert event["slug"] and "markets" not in event
' "$@"; then
    echo "FAIL  $desc (invalid JSON or unexpected content)"
    echo "      $(printf '%s' "$out" | head -c 200)"
    fail=$((fail + 1))
    return
  fi
  echo "ok    $desc"
  pass=$((pass + 1))
}

run_fail() {
  local desc="$1"; shift
  local out
  if out="$("$CLI" "$@" 2>&1)"; then
    echo "FAIL  $desc (expected non-zero exit)"
    echo "      $out" | head -3
    fail=$((fail + 1))
    return
  fi
  echo "ok    $desc"
  pass=$((pass + 1))
}

echo "== discovery =="
run "search"                  search fed --limit 1
run "search --fields"         search bitcoin --limit 2 --fields id,title
run "search --brief"          search bitcoin --limit 2 --brief
run "events"                  events --limit 2
run "events --tag"            events --tag politics --limit 2
run "events --open --order"   events --open --order volume24hr --limit 2
run "events --fields"         events --limit 2 --fields id,title
run "events --brief"          events --limit 2 --brief
run "events --exclude-tag"    events --exclude-tag sports --limit 2
run "events --min-liquidity"  events --min-liquidity 1000 --limit 2
run_fail "events bad --order" events --order bogusfield --limit 2
run "event by slug"           event "$MARKET_SLUG"
run "event by id"             event "$EVENT_ID"
run "markets"                 markets --limit 2
run "markets --order"         markets --order volume24hr --limit 2
run "market by slug"          market "$MARKET_SLUG"
run "tags --search"           tags --search politics
run "tags --related"          tags --related politics --limit 2
run "comments"                comments "$MARKET_SLUG" --limit 1

echo "== pricing =="
run "price"                   price "$MARKET_SLUG"
run "price --outcome"         price "$MARKET_SLUG" --outcome No
run_fail "price extra arg"   price "$MARKET_SLUG" extra
run "book --depth"            book "$MARKET_SLUG" --depth 2
run "history"                 history "$MARKET_SLUG" --interval 1w
run "clock"                   clock

echo "== activity =="
run "trades"                  trades --limit 2
run "trades --market"         trades --market "$MARKET_SLUG" --limit 2
run "trades --user --side"    trades --user "$WALLET" --side BUY --taker-only --limit 2
run "holders"                 holders "$MARKET_SLUG" --limit 1
run "positions"               positions "$WALLET" --limit 2
run "closed-positions"        closed-positions "$WALLET" --limit 2
run "activity"                activity "$WALLET" --limit 2
run "activity --type"         activity "$WALLET" --type TRADE --limit 2
run "leaderboard"             leaderboard --limit 2
run "leaderboard --period"    leaderboard --period week --order vol --limit 2

echo "== resolution =="
run "resolve slug"            resolve "$MARKET_SLUG"
run "resolve URL"             resolve "https://polymarket.com/event/will-the-us-confirm-that-aliens-exist-before-2027"
run "resolve address"         resolve "0x56687bf447db6ffa42ffe2204a05edaa20f55839"

echo "== real time =="
# Avoid piping `watch` into `head`: the early close sends SIGPIPE, which
# pipefail would report as a failure even though the stream worked.
watch_out="$(mktemp)"
"$CLI" watch "$MARKET_SLUG" --duration 8 >"$watch_out" 2>&1 || true
if head -1 "$watch_out" | grep -q '"type":"connected"'; then
  echo "ok    watch"
  pass=$((pass + 1))
else
  echo "FAIL  watch"
  head -2 "$watch_out"
  fail=$((fail + 1))
fi
rm -f "$watch_out"

echo
echo "passed: $pass  failed: $fail"
[ "$fail" -eq 0 ]
