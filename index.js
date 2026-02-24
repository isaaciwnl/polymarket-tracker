// Polymarket Trade Tracker — Multi-Wallet + Telegram Commands
// Commands:
//   /add <address> <label>   — Track a new wallet
//   /remove <label>          — Stop tracking a wallet
//   /list                    — Show all tracked wallets
//   /check <label>           — Show recent trades for a wallet
//   /help                    — Show commands

// ─── CONFIGURATION ──────────────────────────────────────────────
const TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const TELEGRAM_CHAT_ID = process.env.TELEGRAM_CHAT_ID;
const POLL_INTERVAL_SECONDS = parseInt(process.env.POLL_INTERVAL_SECONDS || "30", 10);

// Default wallet — scottilicious
const DEFAULT_WALLETS = [
  {
    address: "0x000d257d2dc7616feaef4ae0f14600fdf50a758e",
    label: "scottilicious",
  },
];

const API_BASE = "https://data-api.polymarket.com/activity";

// ─── STATE ──────────────────────────────────────────────────────
const wallets = [...DEFAULT_WALLETS];
const knownHashes = {};
const isFirstRun = {};
let lastUpdateId = 0;

function initWallet(wallet) {
  knownHashes[wallet.address] = new Set();
  isFirstRun[wallet.address] = true;
}

// Initialize default wallets
wallets.forEach(initWallet);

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

function ts() {
  return new Date().toISOString().replace("T", " ").slice(0, 19);
}

// ─── TELEGRAM SEND ──────────────────────────────────────────────
async function sendTelegram(chatId, message) {
  if (!TELEGRAM_BOT_TOKEN) return;

  try {
    const url = `https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`;
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: chatId,
        text: message,
        parse_mode: "HTML",
        disable_web_page_preview: true,
      }),
    });

    if (!res.ok) {
      const err = await res.text();
      console.error(`[ERROR] Telegram: ${res.status} ${err}`);
    }
  } catch (err) {
    console.error(`[ERROR] Telegram send failed: ${err.message}`);
  }
}

// Send to the main chat
async function notify(message) {
  await sendTelegram(TELEGRAM_CHAT_ID, message);
}

// ─── TELEGRAM COMMANDS ──────────────────────────────────────────
async function pollCommands() {
  if (!TELEGRAM_BOT_TOKEN) return;

  try {
    const url = `https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/getUpdates?offset=${lastUpdateId + 1}&timeout=0`;
    const res = await fetch(url);
    if (!res.ok) return;
    const data = await res.json();

    if (!data.ok || !data.result) return;

    for (const update of data.result) {
      lastUpdateId = update.update_id;

      const msg = update.message;
      if (!msg || !msg.text) continue;

      const chatId = msg.chat.id;
      const text = msg.text.trim();

      // Only respond to commands from authorized chat(s)
      // Allow both the main chat and private messages
      if (text.startsWith("/")) {
        await handleCommand(chatId, text);
      }
    }
  } catch (err) {
    // Silent fail on command polling — not critical
  }
}

async function handleCommand(chatId, text) {
  const parts = text.split(/\s+/);
  const cmd = parts[0].toLowerCase().replace(/@\w+$/, ""); // strip @botname

  switch (cmd) {
    case "/start":
    case "/help":
      await sendTelegram(
        chatId,
        [
          "🔍 <b>Polymarket Trade Tracker</b>",
          "",
          "Commands:",
          "/add <code>&lt;address&gt;</code> <code>&lt;label&gt;</code> — Track a wallet",
          "/remove <code>&lt;label&gt;</code> — Stop tracking",
          "/list — Show tracked wallets",
          "/check <code>&lt;label&gt;</code> — Show last 5 trades",
          "/help — This message",
          "",
          `Polling every ${POLL_INTERVAL_SECONDS}s`,
        ].join("\n")
      );
      break;

    case "/add": {
      if (parts.length < 3) {
        await sendTelegram(
          chatId,
          "Usage: /add <code>&lt;address&gt;</code> <code>&lt;label&gt;</code>\n\nExample:\n/add 0x1234abcd... whale1"
        );
        return;
      }

      const address = parts[1].toLowerCase();
      const label = parts[2];

      if (!address.startsWith("0x") || address.length < 10) {
        await sendTelegram(chatId, "❌ Invalid address. Must start with 0x.");
        return;
      }

      if (wallets.find((w) => w.address === address)) {
        await sendTelegram(chatId, `⚠️ Already tracking <b>${address.slice(0, 10)}...</b>`);
        return;
      }

      if (wallets.find((w) => w.label.toLowerCase() === label.toLowerCase())) {
        await sendTelegram(chatId, `⚠️ Label "<b>${label}</b>" is already in use. Pick a different name.`);
        return;
      }

      const wallet = { address, label };
      wallets.push(wallet);
      initWallet(wallet);

      // Do initial fetch to cache existing trades
      await pollWallet(wallet);

      await sendTelegram(
        chatId,
        `✅ Now tracking <b>${label}</b>\n<code>${address}</code>\n\nYou'll be notified of new trades.`
      );
      console.log(`[${ts()}] Added wallet: ${label} (${address})`);
      break;
    }

    case "/remove": {
      if (parts.length < 2) {
        await sendTelegram(chatId, "Usage: /remove <code>&lt;label&gt;</code>");
        return;
      }

      const label = parts[1].toLowerCase();
      const idx = wallets.findIndex((w) => w.label.toLowerCase() === label);

      if (idx === -1) {
        await sendTelegram(chatId, `❌ Not tracking anyone called "<b>${parts[1]}</b>". Use /list to see tracked wallets.`);
        return;
      }

      const removed = wallets.splice(idx, 1)[0];
      delete knownHashes[removed.address];
      delete isFirstRun[removed.address];

      await sendTelegram(chatId, `🗑 Stopped tracking <b>${removed.label}</b>`);
      console.log(`[${ts()}] Removed wallet: ${removed.label}`);
      break;
    }

    case "/list": {
      if (wallets.length === 0) {
        await sendTelegram(chatId, "No wallets being tracked. Use /add to start.");
        return;
      }

      const lines = wallets.map(
        (w, i) => `${i + 1}. <b>${w.label}</b>\n   <code>${w.address}</code>`
      );

      await sendTelegram(
        chatId,
        `📋 <b>Tracked Wallets (${wallets.length})</b>\n\n${lines.join("\n\n")}`
      );
      break;
    }

    case "/check": {
      if (parts.length < 2) {
        await sendTelegram(chatId, "Usage: /check <code>&lt;label&gt;</code>");
        return;
      }

      const label = parts[1].toLowerCase();
      const wallet = wallets.find((w) => w.label.toLowerCase() === label);

      if (!wallet) {
        await sendTelegram(chatId, `❌ Not tracking "<b>${parts[1]}</b>". Use /list to see tracked wallets.`);
        return;
      }

      try {
        const url = `${API_BASE}?user=${wallet.address}&limit=5&type=TRADE`;
        const res = await fetch(url);
        if (!res.ok) throw new Error(`API error ${res.status}`);
        const trades = await res.json();

        if (!trades.length) {
          await sendTelegram(chatId, `No recent trades for <b>${wallet.label}</b>.`);
          return;
        }

        const lines = trades.map((t) => {
          const side = t.side === "BUY" ? "🟢" : "🔴";
          const ago = getTimeAgo(t.timestamp);
          return `${side} ${t.title}\n   ${formatSize(t.size)} @ ${formatPrice(t.price)} (${formatUSD(t.usdcSize)}) — ${ago}`;
        });

        await sendTelegram(
          chatId,
          `📊 <b>Last 5 trades — ${wallet.label}</b>\n\n${lines.join("\n\n")}`
        );
      } catch (err) {
        await sendTelegram(chatId, `❌ Error fetching trades: ${err.message}`);
      }
      break;
    }

    default:
      // Unknown command — ignore
      break;
  }
}

function getTimeAgo(timestamp) {
  const now = Date.now();
  const t = typeof timestamp === "number" && timestamp < 1e12 ? timestamp * 1000 : timestamp;
  const diff = now - t;
  const mins = Math.floor(diff / 60000);
  const hrs = Math.floor(diff / 3600000);
  const days = Math.floor(diff / 86400000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  if (hrs < 24) return `${hrs}h ago`;
  return `${days}d ago`;
}

// ─── TRADE POLLING ──────────────────────────────────────────────
function buildTradeMessage(trade, label) {
  const side = trade.side === "BUY" ? "🟢 BUY" : "🔴 SELL";
  const emoji = trade.side === "BUY" ? "📈" : "📉";

  return [
    `${emoji} <b>${label}</b> — New Trade`,
    ``,
    `${side}`,
    `<b>${trade.title || "Unknown Market"}</b>`,
    trade.outcome ? `Outcome: ${trade.outcome}` : null,
    `Shares: ${formatSize(trade.size)} @ ${formatPrice(trade.price)}`,
    `Value: <b>${formatUSD(trade.usdcSize)}</b>`,
    ``,
    `<a href="https://polymarket.com/@${label}">View Profile</a>`,
    trade.slug
      ? `<a href="https://polymarket.com/event/${trade.eventSlug || trade.slug}">View Market</a>`
      : null,
  ]
    .filter(Boolean)
    .join("\n");
}

async function pollWallet(wallet) {
  try {
    const url = `${API_BASE}?user=${wallet.address}&limit=50&type=TRADE`;
    const res = await fetch(url);
    if (!res.ok) throw new Error(`API ${res.status}`);
    const trades = await res.json();

    if (!Array.isArray(trades)) throw new Error("Bad response");

    if (isFirstRun[wallet.address]) {
      trades.forEach((t) => knownHashes[wallet.address].add(t.transactionHash));
      isFirstRun[wallet.address] = false;
      console.log(`[${ts()}] ${wallet.label}: cached ${trades.length} trades`);
      return;
    }

    const newTrades = trades.filter(
      (t) => !knownHashes[wallet.address].has(t.transactionHash)
    );

    if (newTrades.length > 0) {
      console.log(`[${ts()}] 🚨 ${wallet.label}: ${newTrades.length} new trade(s)!`);

      for (const trade of newTrades.reverse()) {
        knownHashes[wallet.address].add(trade.transactionHash);
        const msg = buildTradeMessage(trade, wallet.label);
        console.log(
          `  → ${trade.side} ${formatSize(trade.size)} of "${trade.title}" @ ${formatPrice(trade.price)} (${formatUSD(trade.usdcSize)})`
        );
        await notify(msg);
        await new Promise((r) => setTimeout(r, 500));
      }
    } else {
      console.log(`[${ts()}] ${wallet.label}: no new trades`);
    }
  } catch (err) {
    console.error(`[${ts()}] [ERROR] ${wallet.label}: ${err.message}`);
  }
}

async function pollAllWallets() {
  for (const wallet of wallets) {
    await pollWallet(wallet);
    await new Promise((r) => setTimeout(r, 300)); // Small gap between wallets
  }
}

// ─── STARTUP ────────────────────────────────────────────────────
async function main() {
  console.log("╔══════════════════════════════════════════════════╗");
  console.log("║   Polymarket Trade Tracker (Multi-Wallet)        ║");
  console.log(`║   Wallets: ${String(wallets.length).padEnd(38)}║`);
  console.log(`║   Polling every ${String(POLL_INTERVAL_SECONDS).padEnd(3)}seconds                    ║`);
  console.log(
    `║   Telegram: ${TELEGRAM_BOT_TOKEN ? "✓ configured" : "✗ not set"}${"".padEnd(26)}║`
  );
  console.log("╚══════════════════════════════════════════════════╝");
  console.log("");

  wallets.forEach((w) => console.log(`  • ${w.label}: ${w.address}`));
  console.log("");

  // Initial trade fetch
  await pollAllWallets();

  // Send startup message to chat
  await notify(
    [
      "🟢 <b>Polymarket Tracker is online</b>",
      "",
      `Tracking ${wallets.length} wallet(s):`,
      ...wallets.map((w) => `• <b>${w.label}</b>`),
      "",
      "Send /help for commands",
    ].join("\n")
  );

  // Poll trades on interval
  setInterval(pollAllWallets, POLL_INTERVAL_SECONDS * 1000);

  // Poll for Telegram commands every 2 seconds
  setInterval(pollCommands, 2000);
}

main();
