// Polymarket Trade Tracker for @scottilicious
// Sends Telegram notifications when new trades are detected

const POLYMARKET_USER = "0x000d257d2dc7616feaef4ae0f14600fdf50a758e";
const USERNAME = "scottilicious";
const API_URL = `https://data-api.polymarket.com/activity?user=${POLYMARKET_USER}&limit=50&type=TRADE`;

// ─── CONFIGURATION ──────────────────────────────────────────────
const TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const TELEGRAM_CHAT_ID = process.env.TELEGRAM_CHAT_ID;
const POLL_INTERVAL_SECONDS = parseInt(process.env.POLL_INTERVAL_SECONDS || "30", 10);

// ─── STATE ──────────────────────────────────────────────────────
const knownHashes = new Set();
let isFirstRun = true;

// ─── HELPERS ────────────────────────────────────────────────────
function formatUSD(val) {
  if (!val && val !== 0) return "$0.00";
  const n = Number(val);
  if (n >= 1000) return `$${(n / 1000).toFixed(1)}k`;
  return `$${n.toFixed(2)}`;
}

function formatPrice(val) {
  if (!val && val !== 0) return "0¢";
  return `${(Number(val) * 100).toFixed(1)}¢`;
}

function formatSize(val) {
  if (!val) return "0";
  const n = Number(val);
  if (n >= 1000000) return `${(n / 1000000).toFixed(1)}M`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return n.toFixed(1);
}

function timestamp() {
  return new Date().toISOString().replace("T", " ").slice(0, 19);
}

// ─── TELEGRAM ───────────────────────────────────────────────────
async function sendTelegram(message) {
  if (!TELEGRAM_BOT_TOKEN || !TELEGRAM_CHAT_ID) {
    console.log("[ALERT] Telegram not configured. Message:");
    console.log(message);
    console.log("---");
    return;
  }

  try {
    const url = `https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`;
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: TELEGRAM_CHAT_ID,
        text: message,
        parse_mode: "HTML",
        disable_web_page_preview: true,
      }),
    });

    if (!res.ok) {
      const err = await res.text();
      console.error(`[ERROR] Telegram API error: ${res.status} ${err}`);
    }
  } catch (err) {
    console.error(`[ERROR] Failed to send Telegram message: ${err.message}`);
  }
}

function buildTradeMessage(trade) {
  const side = trade.side === "BUY" ? "🟢 BUY" : "🔴 SELL";
  const emoji = trade.side === "BUY" ? "📈" : "📉";

  return [
    `${emoji} <b>${USERNAME}</b> — New Trade`,
    ``,
    `${side}`,
    `<b>${trade.title || "Unknown Market"}</b>`,
    trade.outcome ? `Outcome: ${trade.outcome}` : null,
    `Shares: ${formatSize(trade.size)} @ ${formatPrice(trade.price)}`,
    `Value: <b>${formatUSD(trade.usdcSize)}</b>`,
    ``,
    `<a href="https://polymarket.com/@${USERNAME}">View Profile</a>`,
    trade.slug
      ? `<a href="https://polymarket.com/event/${trade.eventSlug || trade.slug}">View Market</a>`
      : null,
  ]
    .filter(Boolean)
    .join("\n");
}

// ─── POLLING ────────────────────────────────────────────────────
async function poll() {
  try {
    const res = await fetch(API_URL);
    if (!res.ok) throw new Error(`API returned ${res.status}`);
    const trades = await res.json();

    if (!Array.isArray(trades)) throw new Error("Unexpected response format");

    if (isFirstRun) {
      trades.forEach((t) => knownHashes.add(t.transactionHash));
      isFirstRun = false;
      console.log(
        `[${timestamp()}] Initial load: ${trades.length} trades cached. Monitoring...`
      );
      return;
    }

    const newTrades = trades.filter((t) => !knownHashes.has(t.transactionHash));

    if (newTrades.length > 0) {
      console.log(
        `[${timestamp()}] 🚨 ${newTrades.length} new trade(s) detected!`
      );

      for (const trade of newTrades.reverse()) {
        knownHashes.add(trade.transactionHash);
        const msg = buildTradeMessage(trade);
        console.log(
          `  → ${trade.side} ${formatSize(trade.size)} shares of "${trade.title}" @ ${formatPrice(trade.price)} (${formatUSD(trade.usdcSize)})`
        );
        await sendTelegram(msg);
        await new Promise((r) => setTimeout(r, 500));
      }
    } else {
      console.log(`[${timestamp()}] No new trades.`);
    }
  } catch (err) {
    console.error(`[${timestamp()}] [ERROR] ${err.message}`);
  }
}

// ─── STARTUP ────────────────────────────────────────────────────
async function main() {
  console.log("╔══════════════════════════════════════════════╗");
  console.log("║   Polymarket Trade Tracker                   ║");
  console.log(`║   Watching: @${USERNAME.padEnd(30)}║`);
  console.log(`║   Polling every ${String(POLL_INTERVAL_SECONDS).padEnd(3)}seconds                  ║`);
  console.log(
    `║   Telegram: ${TELEGRAM_BOT_TOKEN ? "✓ configured" : "✗ not set (console only)"}            ║`
  );
  console.log("╚══════════════════════════════════════════════╝");
  console.log("");

  await poll();
  setInterval(poll, POLL_INTERVAL_SECONDS * 1000);
}

main();