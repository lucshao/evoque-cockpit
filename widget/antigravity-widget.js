// Variables used by Scriptable.
// These must be at the very top of the file. Do not edit.
// icon-color: deep-blue; icon-glyph: rocket;

/*
 * Google Antigravity — iPhone 橫條式桌面小工具 (Scriptable)
 * 建議尺寸：Medium（中，橫條 2×4）
 *
 * 使用方式：
 * 1. 在 App Store 免費下載「Scriptable」App
 * 2. 開啟 Scriptable → 右上角「+」→ 貼上這整段程式碼
 * 3. 左下角播放鍵試跑一次，可先輸入你目前看到的剩餘用量 %
 * 4. 回到 iPhone 桌面長按 → 左上角「編輯 → 加入小工具」→ 搜尋 Scriptable
 * 5. 選「中（Medium 橫條）」→ 長按小工具「編輯小工具」→ Script 選擇這個腳本
 */

// ===== 可自訂設定 =====
const PLAN_LABEL = "PRO · 5h 刷新";
const QUICK_PROMPT = "請幫我整理今天要處理的待辦與優先順序";
const CUSTOM_LINK_TITLE = "駕艙";
const CUSTOM_LINK_ICON = "🚗";
const CUSTOM_LINK_URL = "https://lucshao.github.io/evoque-cockpit/";

// 進階選填：如果你未來有電腦用 `agy usage --json` 把結果上傳到私人網址，填在這裡即可自動更新
const USAGE_JSON_URL = "";

// ===== 本機狀態存取 =====
const fm = FileManager.local();
const statePath = fm.joinPath(fm.documentsDirectory(), "antigravity_widget_state.json");

function loadState() {
  try {
    if (fm.fileExists(statePath)) {
      return JSON.parse(fm.readString(statePath));
    }
  } catch (_) {}
  return { remainingPct: null, resetTime: "", updatedAt: "" };
}

function saveState(st) {
  fm.writeString(statePath, JSON.stringify(st));
}

async function fetchRemoteUsageIfConfigured(st) {
  if (!USAGE_JSON_URL) return st;
  try {
    const req = new Request(USAGE_JSON_URL);
    req.timeoutInterval = 8;
    const data = await req.loadJSON();
    // 支援簡易 { remainingPct: 82, resetTime: "3h 10m" } 格式
    if (typeof data.remainingPct === "number") {
      st.remainingPct = Math.max(0, Math.min(100, Math.round(data.remainingPct)));
      st.resetTime = data.resetTime || st.resetTime || "";
      const now = new Date();
      st.updatedAt = formatHHMM(now);
      saveState(st);
    }
  } catch (_) {}
  return st;
}

function formatHHMM(d) {
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

function drawProgressBar(width, height, pct) {
  const ctx = new DrawContext();
  ctx.size = new Size(width, height);
  ctx.opaque = false;
  ctx.respectScreenScale = true;

  // 背景軌道
  const bgPath = new Path();
  bgPath.addRoundedRect(new Rect(0, 0, width, height), height / 2, height / 2);
  ctx.addPath(bgPath);
  ctx.setFillColor(new Color("#253042"));
  ctx.fillPath();

  // 進度填充
  if (typeof pct === "number" && pct > 0) {
    const fillW = Math.max(height, (width * Math.min(100, pct)) / 100);
    const barColor = pct >= 45 ? "#38BDF8" : pct >= 20 ? "#FBBF24" : "#F87171";
    const fillPath = new Path();
    fillPath.addRoundedRect(new Rect(0, 0, fillW, height), height / 2, height / 2);
    ctx.addPath(fillPath);
    ctx.setFillColor(new Color(barColor));
    ctx.fillPath();
  }
  return ctx.getImage();
}

function buildActionTile(row, icon, title, subtitle, url, accentHex) {
  const tile = row.addStack();
  tile.layoutVertically();
  tile.centerAlignContent();
  tile.setPadding(8, 6, 8, 6);
  tile.cornerRadius = 12;
  tile.backgroundColor = new Color("#1A2332", 0.92);
  tile.borderColor = new Color(accentHex, 0.35);
  tile.borderWidth = 1;
  tile.url = url;
  tile.size = new Size(0, 56);

  const iconRow = tile.addStack();
  iconRow.addSpacer();
  const iTxt = iconRow.addText(icon);
  iTxt.font = Font.systemFont(17);
  iconRow.addSpacer();

  tile.addSpacer(2);

  const tRow = tile.addStack();
  tRow.addSpacer();
  const tTxt = tRow.addText(title);
  tTxt.font = Font.boldSystemFont(11.5);
  tTxt.textColor = new Color("#F1F5F9");
  tRow.addSpacer();

  if (subtitle) {
    const sRow = tile.addStack();
    sRow.addSpacer();
    const sTxt = sRow.addText(subtitle);
    sTxt.font = Font.systemFont(8.5);
    sTxt.textColor = new Color("#94A3B8");
    sRow.addSpacer();
  }
  return tile;
}

async function createWidget(st) {
  const w = new ListWidget();
  w.setPadding(12, 14, 12, 14);
  w.refreshAfterDate = new Date(Date.now() + 15 * 60 * 1000);

  const grad = new LinearGradient();
  grad.colors = [new Color("#0B1018"), new Color("#141D2B")];
  grad.locations = [0, 1];
  w.backgroundGradient = grad;

  // 第一列：標題、方案標籤、更新時間
  const header = w.addStack();
  header.centerAlignContent();

  const dot = header.addText("●");
  dot.font = Font.systemFont(9);
  dot.textColor = new Color("#22D37A");
  header.addSpacer(5);

  const brand = header.addText("ANTIGRAVITY");
  brand.font = Font.boldSystemFont(12);
  brand.textColor = new Color("#F8FAFC");

  header.addSpacer(6);

  const badge = header.addStack();
  badge.setPadding(2, 6, 2, 6);
  badge.cornerRadius = 6;
  badge.backgroundColor = new Color("#38BDF8", 0.16);
  const badgeTxt = badge.addText(PLAN_LABEL);
  badgeTxt.font = Font.boldSystemFont(8.5);
  badgeTxt.textColor = new Color("#7DD3FC");

  header.addSpacer();

  const timeTxt = header.addText(st.updatedAt ? `更新 ${st.updatedAt}` : "點用量條設定%");
  timeTxt.font = Font.systemFont(9);
  timeTxt.textColor = new Color("#94A3B8");

  w.addSpacer(8);

  // 第二列：用量進度條（點一下直接更新剩餘 %）
  const usageBox = w.addStack();
  usageBox.layoutVertically();
  usageBox.setPadding(7, 10, 7, 10);
  usageBox.cornerRadius = 11;
  usageBox.backgroundColor = new Color("#162030", 0.9);
  usageBox.borderColor = new Color("#334155", 0.65);
  usageBox.borderWidth = 1;
  usageBox.url = URLScheme.forRunningScript();

  const uTop = usageBox.addStack();
  uTop.centerAlignContent();
  const uTitle = uTop.addText("剩餘用量");
  uTitle.font = Font.mediumSystemFont(10.5);
  uTitle.textColor = new Color("#CBD5E1");
  uTop.addSpacer(6);
  if (st.resetTime) {
    const rTxt = uTop.addText(`↻ ${st.resetTime}`);
    rTxt.font = Font.systemFont(9);
    rTxt.textColor = new Color("#FBBF24");
  }
  uTop.addSpacer();

  const pctLabel = typeof st.remainingPct === "number" ? `${st.remainingPct}%` : "--%";
  const pctTxt = uTop.addText(pctLabel);
  pctTxt.font = Font.boldSystemFont(13);
  pctTxt.textColor =
    typeof st.remainingPct !== "number"
      ? new Color("#94A3B8")
      : st.remainingPct >= 45
        ? new Color("#7DD3FC")
        : st.remainingPct >= 20
          ? new Color("#FCD34D")
          : new Color("#FCA5A5");

  usageBox.addSpacer(5);

  const barImg = usageBox.addImage(drawProgressBar(300, 8, st.remainingPct));
  barImg.imageSize = new Size(300, 8);
  barImg.cornerRadius = 4;

  w.addSpacer(8);

  // 第三列：橫排 4 個常用快捷鍵
  const actions = w.addStack();
  actions.spacing = 7;

  const promptUrl = `antigravity://open?prompt=${encodeURIComponent(QUICK_PROMPT)}`;

  buildActionTile(actions, "💬", "進入對話", "App", "antigravity://open", "#38BDF8");
  buildActionTile(actions, "⚡", "快速提問", "預填", promptUrl, "#A78BFA");
  buildActionTile(actions, "📊", "查用量", "Settings", "https://antigravity.google.com", "#FBBF24");
  buildActionTile(actions, CUSTOM_LINK_ICON, CUSTOM_LINK_TITLE, "快捷", CUSTOM_LINK_URL, "#34D399");

  return w;
}

async function promptUpdateUsage(st) {
  const alert = new Alert();
  alert.title = "更新 Antigravity 剩餘用量";
  alert.message = "官方目前未開放個人即時用量 API。\n你可以在 App 的 Settings > Usage 查看後記錄在這裡：";
  alert.addTextField("剩餘百分比（0-100，例如 82）", st.remainingPct !== null ? String(st.remainingPct) : "");
  alert.addTextField("重置時間（選填，例如 3h 20m）", st.resetTime || "");
  alert.addAction("儲存並更新桌面");
  alert.addAction("開啟 Antigravity 查用量");
  alert.addAction("直接進入對話");
  alert.addCancelAction("取消");

  const idx = await alert.presentAlert();
  if (idx === 0) {
    const raw = alert.textFieldValue(0).trim();
    const num = parseInt(raw, 10);
    if (!Number.isNaN(num)) {
      st.remainingPct = Math.max(0, Math.min(100, num));
    }
    st.resetTime = alert.textFieldValue(1).trim();
    st.updatedAt = formatHHMM(new Date());
    saveState(st);
  } else if (idx === 1) {
    Safari.open("https://antigravity.google.com");
  } else if (idx === 2) {
    Safari.open("antigravity://open");
  }
  return st;
}

// ===== 主程式 =====
let st = loadState();
st = await fetchRemoteUsageIfConfigured(st);

if (config.runsInWidget) {
  const widget = await createWidget(st);
  Script.setWidget(widget);
} else {
  st = await promptUpdateUsage(st);
  const widget = await createWidget(st);
  Script.setWidget(widget);
  await widget.presentMedium();
}
Script.complete();
