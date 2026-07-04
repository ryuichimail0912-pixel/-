const CONFIG = {
  regionName: "熊本県菊陽町",
  kikuyoCode: "4340400",
  jmaWarningUrl: "https://www.jma.go.jp/bosai/warning/data/warning/430000.json",
  storagePrefix: "kikuyo-production-v1"
};

const riskOrder = { low: 0, medium: 1, high: 2, emergency: 3 };
const riskLabels = { low: "低", medium: "中", high: "高", emergency: "緊急" };

const defaultSettings = {
  intervalMinutes: 60,
  shortenWhenRisky: true,
  notifyWarnings: true,
  notifyEvacuation: true
};

const state = {
  risk: "low",
  events: [],
  history: load("history", []),
  notifiedIds: new Set(load("notifiedIds", [])),
  settings: load("settings", defaultSettings),
  lastCheckedAt: load("lastCheckedAt", null),
  timerId: null,
  error: null
};

const warningRules = [
  {
    match: name => name.includes("大雨特別警報"),
    risk: "emergency",
    category: "大雨",
    summary: "大雨特別警報が発表されています",
    preparation: "受付体制と安全確保手順を直ちに確認してください"
  },
  {
    match: name => name.includes("大雨警報"),
    risk: "medium",
    category: "大雨",
    summary: "大雨警報が発表されています",
    preparation: "避難所開設の可能性に備え、受付物品と連絡手段を確認してください"
  },
  {
    match: name => name.includes("洪水警報"),
    risk: "medium",
    category: "洪水",
    summary: "洪水警報が発表されています",
    preparation: "浸水想定と避難者受け入れ導線を確認してください"
  },
  {
    match: name => name.includes("土砂災害警戒情報"),
    risk: "high",
    category: "土砂災害",
    summary: "土砂災害警戒情報が発表されています",
    preparation: "受付担当者間で待機状況と移動可否を確認してください"
  }
];

const outlooks = {
  low: [
    ["次の6時間", "低", "通常監視を継続します"],
    ["6〜12時間", "低", "警報級の可能性は低い状態です"],
    ["受付担当", "待機", "通常の連絡先と受付物品を確認してください"]
  ],
  medium: [
    ["次の6時間", "中", "警報級の大雨または洪水への注意が必要です"],
    ["6〜12時間", "中", "避難所開設の事前連絡が入る可能性があります"],
    ["受付担当", "準備確認", "名簿、筆記具、充電、連絡網を確認してください"]
  ],
  high: [
    ["次の6時間", "高", "避難情報につながる危険度上昇を想定します"],
    ["6〜12時間", "高", "避難所開設の可能性が高い状態として待機してください"],
    ["受付担当", "待機強化", "集合可否、移動経路、安全な受付場所を確認してください"]
  ],
  emergency: [
    ["次の6時間", "緊急", "警戒レベル4以上と同等の即応段階です"],
    ["6〜12時間", "緊急", "状況継続や避難者増加に備えてください"],
    ["受付担当", "即応", "受付開始手順、安全確保、自治体連絡を優先してください"]
  ]
};

function load(key, fallback) {
  try {
    const raw = localStorage.getItem(`${CONFIG.storagePrefix}:${key}`);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function save(key, value) {
  localStorage.setItem(`${CONFIG.storagePrefix}:${key}`, JSON.stringify(value));
}

function formatTime(value) {
  if (!value) return "未確認";
  return new Intl.DateTimeFormat("ja-JP", { dateStyle: "short", timeStyle: "medium" }).format(new Date(value));
}

function currentIntervalMinutes() {
  if (state.risk !== "low" && state.settings.shortenWhenRisky) {
    return Math.min(Number(state.settings.intervalMinutes), 30);
  }
  return Number(state.settings.intervalMinutes);
}

async function refresh() {
  const previousRisk = state.risk;
  state.error = null;
  try {
    const reports = await fetchJMAWarnings();
    state.events = extractKikuyoEvents(reports);
    state.risk = state.events.reduce((risk, event) => (
      riskOrder[event.risk] > riskOrder[risk] ? event.risk : risk
    ), "low");
    state.lastCheckedAt = new Date().toISOString();
    save("lastCheckedAt", state.lastCheckedAt);
    recordHistoryAndNotify(previousRisk);
  } catch (error) {
    state.error = error.message || "取得に失敗しました";
    state.lastCheckedAt = new Date().toISOString();
  }
  render();
  scheduleNextRefresh();
}

async function fetchJMAWarnings() {
  const response = await fetch(CONFIG.jmaWarningUrl, { cache: "no-store" });
  if (!response.ok) {
    throw new Error(`気象庁データ取得失敗: HTTP ${response.status}`);
  }
  return response.json();
}

function extractKikuyoEvents(reports) {
  const events = [];
  const reportList = Array.isArray(reports) ? reports : [reports].filter(Boolean);
  for (const report of reportList) {
    for (const areaType of report.areaTypes || []) {
      for (const area of areaType.areas || []) {
        if (area.code !== CONFIG.kikuyoCode) continue;
        for (const warning of area.warnings || []) {
          const event = makeEvent(report, warning);
          if (event) events.push(event);
        }
      }
    }
  }
  return events;
}

function makeEvent(report, warning) {
  if (warning.status === "解除" || warning.status === "発表警報・注意報はなし") return null;
  const name = warning.name || warningNameByCode[warning.code] || warning.code || "気象警報";
  const rule = warningRules.find(item => item.match(name));
  if (!rule) return null;

  const announcedAt = report.reportDatetime || report.targetDatetime || new Date().toISOString();
  return {
    id: ["jma", CONFIG.kikuyoCode, warning.code, warning.status, announcedAt].join(":"),
    risk: rule.risk,
    riskLabel: riskLabels[rule.risk],
    title: name,
    category: rule.category,
    summary: rule.summary,
    preparation: rule.preparation,
    announcedAt,
    source: "気象庁",
    url: CONFIG.jmaWarningUrl
  };
}

const warningNameByCode = {
  "03": "大雨特別警報",
  "04": "暴風特別警報",
  "05": "暴風雪特別警報",
  "06": "大雪特別警報",
  "07": "波浪特別警報",
  "08": "高潮特別警報",
  "10": "大雨注意報",
  "12": "大雪注意報",
  "13": "風雪注意報",
  "14": "雷注意報",
  "15": "強風注意報",
  "16": "波浪注意報",
  "17": "融雪注意報",
  "18": "洪水注意報",
  "19": "高潮注意報",
  "20": "解除",
  "21": "濃霧注意報",
  "22": "乾燥注意報",
  "23": "なだれ注意報",
  "24": "低温注意報",
  "25": "霜注意報",
  "26": "着氷注意報",
  "27": "着雪注意報",
  "32": "暴風警報",
  "33": "大雨警報",
  "35": "大雪警報",
  "36": "洪水警報",
  "37": "暴風雪警報",
  "38": "波浪警報",
  "39": "高潮警報"
};

function recordHistoryAndNotify(previousRisk) {
  for (const event of state.events) {
    if (!state.history.some(item => item.id === event.id)) {
      state.history.unshift({ ...event, observedAt: new Date().toISOString() });
    }
    const isNew = !state.notifiedIds.has(event.id);
    const escalated = riskOrder[state.risk] > riskOrder[previousRisk] && event.risk === state.risk;
    if (riskOrder[event.risk] >= riskOrder.medium && (isNew || escalated)) {
      maybeNotify(event);
      state.notifiedIds.add(event.id);
    }
  }
  state.history = state.history.slice(0, 100);
  save("history", state.history);
  save("notifiedIds", [...state.notifiedIds]);
}

async function maybeNotify(event) {
  if (!state.settings.notifyWarnings) return;
  if (!("Notification" in window)) return;
  if (Notification.permission === "default") {
    await Notification.requestPermission();
  }
  if (Notification.permission !== "granted") return;

  new Notification(`【${event.riskLabel}】${CONFIG.regionName}`, {
    body: `${event.summary}。${event.preparation}`,
    tag: event.id
  });
}

function render() {
  renderSettings();
  renderNotificationStatus();
  renderStatus();
  renderOutlook();
  renderReasons();
  renderEvents("activeEvents", state.events);
  renderEvents("history", state.history);
}

function renderNotificationStatus() {
  const target = document.getElementById("notificationStatus");
  const isStandalone = window.matchMedia("(display-mode: standalone)").matches || window.navigator.standalone === true;
  const isSecure = window.isSecureContext;
  const permission = "Notification" in window ? Notification.permission : "unsupported";

  if (!("Notification" in window)) {
    target.textContent = "通知状態：このブラウザはWeb通知に対応していません。";
    return;
  }
  if (!isSecure) {
    target.textContent = "通知状態：HTTPS公開URLで開く必要があります。ローカルHTTPではiPhone通知を許可できません。";
    return;
  }
  if (!isStandalone) {
    target.textContent = "通知状態：Safariで開いた後、ホーム画面に追加し、ホーム画面のアイコンから起動してください。";
    return;
  }
  target.textContent = `通知状態：${permission === "granted" ? "許可済み" : permission === "denied" ? "拒否されています。iPhoneの設定から許可してください。" : "未許可"}`;
}

function renderSettings() {
  document.getElementById("intervalMinutes").value = String(state.settings.intervalMinutes);
  document.getElementById("shortenWhenRisky").checked = state.settings.shortenWhenRisky;
  document.getElementById("notifyWarnings").checked = state.settings.notifyWarnings;
  document.getElementById("notifyEvacuation").checked = state.settings.notifyEvacuation;
}

function renderStatus() {
  const badge = document.getElementById("riskBadge");
  badge.className = `risk-badge ${state.risk}`;
  badge.textContent = riskLabels[state.risk];
  document.getElementById("riskTitle").textContent = `危険度：${riskLabels[state.risk]}`;

  const baseMessage = {
    low: "菊陽町に通知対象の警報はありません。",
    medium: "避難所開設につながる可能性がある情報を検知しました。",
    high: "避難情報につながる可能性が高い情報を検知しました。",
    emergency: "即応が必要な緊急情報を検知しました。"
  }[state.risk];
  document.getElementById("riskMessage").textContent = state.error ? `${baseMessage} / ${state.error}` : baseMessage;
  document.getElementById("lastChecked").textContent = `最終確認：${formatTime(state.lastCheckedAt)}`;
  document.getElementById("nextCheck").textContent = `次回確認：約${currentIntervalMinutes()}分後`;
}

function renderOutlook() {
  document.getElementById("outlook").innerHTML = outlooks[state.risk].map(item => `
    <div class="outlook-card">
      <span>${item[0]}</span>
      <strong>${item[1]}</strong>
      <p>${item[2]}</p>
    </div>
  `).join("");
}

function renderReasons() {
  const reasons = [];
  if (state.events.length === 0) {
    reasons.push("菊陽町コード 4340400 に通知対象の警報がありません。");
    reasons.push("注意報のみ、解除済み、または避難所対応につながる可能性が低い情報は通知しません。");
  } else {
    for (const event of state.events) {
      reasons.push(`${event.title}: ${event.summary}`);
      reasons.push(`危険度 ${event.riskLabel}: ${event.preparation}`);
    }
  }
  reasons.push("同一IDの情報は重複通知せず、危険度が上がった場合のみ再通知します。");
  document.getElementById("reasons").innerHTML = reasons.map(reason => `<li>${escapeHTML(reason)}</li>`).join("");
}

function renderEvents(targetId, events) {
  const target = document.getElementById(targetId);
  if (!events.length) {
    target.innerHTML = `<div class="empty">表示する情報はありません。</div>`;
    return;
  }
  target.innerHTML = events.map(event => `
    <article class="event">
      <span class="event-meta">${CONFIG.regionName} / ${event.category} / 発表 ${formatTime(event.announcedAt)}</span>
      <strong>【${event.riskLabel}】${escapeHTML(event.title)}</strong>
      <p>${escapeHTML(event.summary)}</p>
      <p>${escapeHTML(event.preparation)}</p>
      <a href="${event.url}" target="_blank" rel="noreferrer">参照元：${event.source}</a>
    </article>
  `).join("");
}

function escapeHTML(value) {
  return String(value).replace(/[&<>"']/g, char => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    "\"": "&quot;",
    "'": "&#39;"
  }[char]));
}

function scheduleNextRefresh() {
  clearTimeout(state.timerId);
  state.timerId = setTimeout(refresh, currentIntervalMinutes() * 60 * 1000);
}

function bindUI() {
  document.getElementById("refreshButton").addEventListener("click", refresh);
  document.getElementById("notificationButton").addEventListener("click", maybeRequestNotification);
  document.getElementById("clearHistoryButton").addEventListener("click", () => {
    state.history = [];
    state.notifiedIds = new Set();
    save("history", state.history);
    save("notifiedIds", []);
    render();
  });

  for (const id of ["intervalMinutes", "shortenWhenRisky", "notifyWarnings", "notifyEvacuation"]) {
    document.getElementById(id).addEventListener("change", () => {
      state.settings = {
        intervalMinutes: Number(document.getElementById("intervalMinutes").value),
        shortenWhenRisky: document.getElementById("shortenWhenRisky").checked,
        notifyWarnings: document.getElementById("notifyWarnings").checked,
        notifyEvacuation: document.getElementById("notifyEvacuation").checked
      };
      save("settings", state.settings);
      render();
      scheduleNextRefresh();
    });
  }
}

async function maybeRequestNotification() {
  if (!("Notification" in window)) {
    alert("このブラウザは通知に対応していません。");
    return;
  }
  if (!window.isSecureContext) {
    alert("iPhoneの通知許可にはHTTPS公開URLが必要です。http://192.168... のローカルURLでは許可できません。");
    renderNotificationStatus();
    return;
  }
  const isStandalone = window.matchMedia("(display-mode: standalone)").matches || window.navigator.standalone === true;
  if (!isStandalone) {
    alert("Safariの共有ボタンから「ホーム画面に追加」し、ホーム画面のアイコンから開いてから通知を許可してください。");
    renderNotificationStatus();
    return;
  }
  const permission = await Notification.requestPermission();
  alert(permission === "granted" ? "通知を許可しました。" : "通知は許可されませんでした。");
  renderNotificationStatus();
}

async function registerServiceWorker() {
  if (!("serviceWorker" in navigator)) return;
  try {
    await navigator.serviceWorker.register("./service-worker.js");
  } catch {
    // Offline cache is optional; monitoring still works while online.
  }
}

bindUI();
render();
registerServiceWorker();
refresh();
