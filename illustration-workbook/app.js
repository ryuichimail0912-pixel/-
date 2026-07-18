"use strict";

const DB_NAME = "illustration-workbook";
const DB_VERSION = 1;
const STORE_NAME = "images";
const MAX_FILE_SIZE = 20 * 1024 * 1024;
const ACCEPTED_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);
const ACCESS_HASH = "88eaa28fe348477777ce587e1243d9cd2942e8063875c89db17a5d2dc979011d";
const ACCESS_SESSION_KEY = "illustration-workbook-unlocked";

const $ = (selector) => document.querySelector(selector);
const form = $("#prompt-form");
const promptPreview = $("#prompt-preview");
const promptCount = $("#prompt-count");
const fileInput = $("#image-file");
const dropZone = $("#drop-zone");
const uploadPreview = $("#upload-preview");
const dropPlaceholder = $("#drop-placeholder");
const saveButton = $("#save-image");
const gallery = $("#gallery");
const emptyState = $("#empty-state");
const searchInput = $("#search");
const detailDialog = $("#detail-dialog");
const dialogContent = $("#dialog-content");
const accessForm = $("#access-form");
const accessPassword = $("#access-password");
const accessError = $("#access-error");
const accessSubmit = $("#access-submit");

let selectedFile = null;
let selectedPreviewUrl = null;
let records = [];
let toastTimer = null;
let failedAccessAttempts = 0;

async function hashText(text) {
  const bytes = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function unlockSite() {
  sessionStorage.setItem(ACCESS_SESSION_KEY, "yes");
  document.body.classList.remove("locked");
  accessPassword.value = "";
  accessError.textContent = "";
  window.setTimeout(() => $("#title").focus(), 0);
}

if (sessionStorage.getItem(ACCESS_SESSION_KEY) === "yes") {
  document.body.classList.remove("locked");
} else {
  window.setTimeout(() => accessPassword.focus(), 0);
}

accessForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  accessSubmit.disabled = true;
  accessError.textContent = "確認しています…";

  try {
    const enteredHash = await hashText(accessPassword.value);
    if (enteredHash === ACCESS_HASH) {
      failedAccessAttempts = 0;
      unlockSite();
      return;
    }

    failedAccessAttempts += 1;
    accessPassword.value = "";
    accessError.textContent = "合言葉が違います。もう一度確認してください。";
    if (failedAccessAttempts >= 5) {
      accessError.textContent = "入力回数が多いため、5秒後に再試行できます。";
      await new Promise((resolve) => window.setTimeout(resolve, 5000));
      failedAccessAttempts = 0;
    }
    accessPassword.focus();
  } catch (error) {
    console.error(error);
    accessError.textContent = "確認処理に失敗しました。ページを再読み込みしてください。";
  } finally {
    accessSubmit.disabled = false;
  }
});

$("#lock-site").addEventListener("click", () => {
  sessionStorage.removeItem(ACCESS_SESSION_KEY);
  document.body.classList.add("locked");
  accessPassword.value = "";
  accessError.textContent = "";
  accessPassword.focus();
});

function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        const store = db.createObjectStore(STORE_NAME, { keyPath: "id" });
        store.createIndex("createdAt", "createdAt");
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function withStore(mode, operation) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(STORE_NAME, mode);
    const store = transaction.objectStore(STORE_NAME);
    let result;
    try {
      result = operation(store);
    } catch (error) {
      db.close();
      reject(error);
      return;
    }
    transaction.oncomplete = () => {
      db.close();
      resolve(result);
    };
    transaction.onerror = () => {
      db.close();
      reject(transaction.error);
    };
    transaction.onabort = () => {
      db.close();
      reject(transaction.error || new Error("保存処理が中断されました。"));
    };
  });
}

function values() {
  return Object.fromEntries(new FormData(form).entries());
}

function buildPrompt(data = values()) {
  const subject = data.subject?.trim() || "（ここに描きたい内容を入力）";
  const colors = data.colors?.trim() || "内容に合う、見やすく調和した配色";
  const text = data.textInImage?.trim() || "文字は入れない";
  const details = data.details?.trim() || "特になし";
  const avoid = data.avoid?.trim() || "著作権のあるキャラクター、企業ロゴ、透かし、不自然な手や表情";

  return `次の条件で、業務資料にも使いやすい高品質な画像を1枚作成してください。

【描く内容】
${subject}

【用途】
${data.purpose}

【表現スタイル】
${data.style}

【雰囲気】
${data.mood}

【配色】
${colors}

【構図・縦横比】
${data.ratio}。主要な要素が端で切れない、余白のある見やすい構図にしてください。

【画像内の文字】
${text}

【必ず入れたい要素】
${details}

【避けたい表現】
${avoid}

全体として、情報が伝わりやすく、清潔感があり、幅広い年代に受け入れられる自然な仕上がりにしてください。画像内に不要な署名、ロゴ、透かしは入れないでください。`;
}

function updatePrompt() {
  const prompt = buildPrompt();
  promptPreview.textContent = prompt;
  promptCount.textContent = `${prompt.length.toLocaleString("ja-JP")}文字`;
}

function showToast(message, isError = false) {
  const toast = $("#toast");
  window.clearTimeout(toastTimer);
  toast.textContent = message;
  toast.classList.toggle("error", isError);
  toast.classList.add("show");
  toastTimer = window.setTimeout(() => toast.classList.remove("show"), 3200);
}

async function copyText(text) {
  if (navigator.clipboard && window.isSecureContext) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const area = document.createElement("textarea");
  area.value = text;
  area.style.position = "fixed";
  area.style.opacity = "0";
  document.body.appendChild(area);
  area.select();
  const copied = document.execCommand("copy");
  area.remove();
  if (!copied) throw new Error("コピーできませんでした。");
}

function clearSelectedFile() {
  selectedFile = null;
  fileInput.value = "";
  if (selectedPreviewUrl) URL.revokeObjectURL(selectedPreviewUrl);
  selectedPreviewUrl = null;
  uploadPreview.removeAttribute("src");
  uploadPreview.hidden = true;
  dropPlaceholder.hidden = false;
  saveButton.disabled = true;
}

function chooseFile(file) {
  if (!file) return;
  if (!ACCEPTED_TYPES.has(file.type)) {
    showToast("PNG・JPG・WebP・GIF画像を選んでください。", true);
    return;
  }
  if (file.size > MAX_FILE_SIZE) {
    showToast("画像は20MB以下にしてください。", true);
    return;
  }
  clearSelectedFile();
  selectedFile = file;
  selectedPreviewUrl = URL.createObjectURL(file);
  uploadPreview.src = selectedPreviewUrl;
  uploadPreview.hidden = false;
  dropPlaceholder.hidden = true;
  saveButton.disabled = false;
  showToast("画像を読み込みました。内容を確認して保存してください。");
}

async function loadRecords() {
  try {
    const db = await openDatabase();
    records = await new Promise((resolve, reject) => {
      const transaction = db.transaction(STORE_NAME, "readonly");
      const request = transaction.objectStore(STORE_NAME).getAll();
      request.onsuccess = () => resolve(request.result || []);
      request.onerror = () => reject(request.error);
      transaction.oncomplete = () => db.close();
    });
    records.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
    renderGallery();
  } catch (error) {
    console.error(error);
    showToast("保存データを読み込めませんでした。", true);
  }
}

function formatDate(dateString) {
  return new Intl.DateTimeFormat("ja-JP", {
    year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit"
  }).format(new Date(dateString));
}

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function safeFilename(title, extension) {
  const base = title.replace(/[\\/:*?"<>|]/g, "_").trim().slice(0, 80) || "image";
  return `${base}.${extension}`;
}

function extensionForType(type) {
  return ({ "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif" })[type] || "png";
}

function createButton(label, className, action) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = className;
  button.textContent = label;
  button.addEventListener("click", action);
  return button;
}

function renderGallery() {
  const query = searchInput.value.trim().toLowerCase();
  const filtered = records.filter((record) =>
    !query || `${record.title}\n${record.prompt}`.toLowerCase().includes(query)
  );

  gallery.replaceChildren();
  $("#record-count").textContent = `${filtered.length.toLocaleString("ja-JP")}件`;
  emptyState.hidden = filtered.length > 0;
  gallery.hidden = filtered.length === 0;

  filtered.forEach((record) => {
    const card = document.createElement("article");
    card.className = "image-card";

    const openButton = document.createElement("button");
    openButton.type = "button";
    openButton.className = "card-open";
    openButton.setAttribute("aria-label", `${record.title}の詳細を見る`);
    const image = document.createElement("img");
    const imageUrl = URL.createObjectURL(record.image);
    image.src = imageUrl;
    image.alt = record.title;
    image.addEventListener("load", () => URL.revokeObjectURL(imageUrl), { once: true });
    openButton.appendChild(image);
    openButton.addEventListener("click", () => showDetail(record));

    const body = document.createElement("div");
    body.className = "card-body";
    const title = document.createElement("h3");
    title.textContent = record.title;
    const time = document.createElement("time");
    time.dateTime = record.createdAt;
    time.textContent = formatDate(record.createdAt);
    const actions = document.createElement("div");
    actions.className = "card-actions";
    actions.append(
      createButton("詳細", "button secondary", () => showDetail(record)),
      createButton("保存", "button ghost", () => downloadBlob(record.image, safeFilename(record.title, extensionForType(record.image.type))))
    );
    body.append(title, time, actions);
    card.append(openButton, body);
    gallery.appendChild(card);
  });
}

function showDetail(record) {
  dialogContent.replaceChildren();
  const image = document.createElement("img");
  image.className = "detail-image";
  const imageUrl = URL.createObjectURL(record.image);
  image.src = imageUrl;
  image.alt = record.title;
  const body = document.createElement("div");
  body.className = "detail-body";
  const title = document.createElement("h2");
  title.textContent = record.title;
  const time = document.createElement("time");
  time.dateTime = record.createdAt;
  time.textContent = formatDate(record.createdAt);
  const prompt = document.createElement("div");
  prompt.className = "detail-prompt";
  prompt.textContent = record.prompt;
  const actions = document.createElement("div");
  actions.className = "detail-actions";
  actions.append(
    createButton("文章をコピー", "button primary", async () => {
      try { await copyText(record.prompt); showToast("文章をコピーしました。"); }
      catch { showToast("コピーできませんでした。", true); }
    }),
    createButton("画像をダウンロード", "button secondary", () => downloadBlob(record.image, safeFilename(record.title, extensionForType(record.image.type)))),
    createButton("この記録を削除", "button danger", () => deleteRecord(record.id))
  );
  body.append(title, time, prompt, actions);
  dialogContent.append(image, body);
  detailDialog.addEventListener("close", () => URL.revokeObjectURL(imageUrl), { once: true });
  detailDialog.showModal();
}

async function deleteRecord(id) {
  if (!window.confirm("この画像と依頼内容を、この端末から削除しますか？")) return;
  try {
    await withStore("readwrite", (store) => store.delete(id));
    detailDialog.close();
    await loadRecords();
    showToast("記録を削除しました。");
  } catch (error) {
    console.error(error);
    showToast("削除できませんでした。", true);
  }
}

function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

function dataUrlToBlob(dataUrl) {
  const [header, encoded] = dataUrl.split(",");
  const match = /^data:([^;]+);base64$/.exec(header);
  if (!match || !encoded) throw new Error("画像データの形式が正しくありません。");
  const binary = atob(encoded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type: match[1] });
}

async function exportBackup() {
  if (!records.length) {
    showToast("書き出す画像がありません。", true);
    return;
  }
  try {
    const serialized = await Promise.all(records.map(async (record) => ({
      ...record,
      image: await blobToDataUrl(record.image)
    })));
    const payload = {
      application: "イラスト作成ノート",
      version: 1,
      exportedAt: new Date().toISOString(),
      records: serialized
    };
    const date = new Date().toISOString().slice(0, 10);
    downloadBlob(new Blob([JSON.stringify(payload)], { type: "application/json" }), `イラスト作成ノート_${date}.json`);
    showToast("バックアップを書き出しました。");
  } catch (error) {
    console.error(error);
    showToast("バックアップを作成できませんでした。", true);
  }
}

async function importBackup(file) {
  if (!file) return;
  try {
    const payload = JSON.parse(await file.text());
    if (payload.application !== "イラスト作成ノート" || payload.version !== 1 || !Array.isArray(payload.records)) {
      throw new Error("このサイトのバックアップファイルではありません。");
    }
    if (!window.confirm(`${payload.records.length}件の記録を復元します。同じ記録は上書きされます。`)) return;
    const restored = payload.records.map((record) => ({
      id: String(record.id),
      title: String(record.title || "無題"),
      prompt: String(record.prompt || ""),
      createdAt: String(record.createdAt || new Date().toISOString()),
      image: dataUrlToBlob(record.image)
    }));
    await withStore("readwrite", (store) => restored.forEach((record) => store.put(record)));
    await loadRecords();
    showToast(`${restored.length}件を復元しました。`);
  } catch (error) {
    console.error(error);
    showToast(error.message || "復元できませんでした。", true);
  } finally {
    $("#import-file").value = "";
  }
}

form.addEventListener("input", updatePrompt);
form.addEventListener("change", updatePrompt);

$("#copy-prompt").addEventListener("click", async () => {
  if (!form.reportValidity()) return;
  try {
    await copyText(buildPrompt());
    showToast("文章をコピーしました。ChatGPTへ貼り付けてください。");
  } catch (error) {
    console.error(error);
    showToast("コピーできませんでした。文章を選択してコピーしてください。", true);
  }
});

$("#reset-form").addEventListener("click", () => {
  if (!window.confirm("入力中の内容をリセットしますか？")) return;
  form.reset();
  clearSelectedFile();
  updatePrompt();
  $("#title").focus();
});

dropZone.addEventListener("click", () => fileInput.click());
dropZone.addEventListener("keydown", (event) => {
  if (event.key === "Enter" || event.key === " ") {
    event.preventDefault();
    fileInput.click();
  }
});
fileInput.addEventListener("change", () => chooseFile(fileInput.files[0]));
["dragenter", "dragover"].forEach((type) => dropZone.addEventListener(type, (event) => {
  event.preventDefault();
  dropZone.classList.add("dragging");
}));
["dragleave", "drop"].forEach((type) => dropZone.addEventListener(type, (event) => {
  event.preventDefault();
  dropZone.classList.remove("dragging");
}));
dropZone.addEventListener("drop", (event) => chooseFile(event.dataTransfer.files[0]));

saveButton.addEventListener("click", async () => {
  if (!selectedFile || !form.reportValidity()) {
    if (!selectedFile) showToast("先に完成画像を選んでください。", true);
    return;
  }
  const data = values();
  const record = {
    id: crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`,
    title: data.title.trim(),
    prompt: buildPrompt(data),
    createdAt: new Date().toISOString(),
    image: selectedFile
  };
  try {
    saveButton.disabled = true;
    await withStore("readwrite", (store) => store.put(record));
    clearSelectedFile();
    await loadRecords();
    showToast("画像と依頼内容をこの端末に保存しました。");
    $("#library").scrollIntoView({ behavior: "smooth" });
  } catch (error) {
    console.error(error);
    saveButton.disabled = false;
    showToast("保存できませんでした。ブラウザの空き容量を確認してください。", true);
  }
});

searchInput.addEventListener("input", renderGallery);
$("#export-data").addEventListener("click", exportBackup);
$("#import-data").addEventListener("click", () => $("#import-file").click());
$("#import-file").addEventListener("change", () => importBackup($("#import-file").files[0]));
$("#close-dialog").addEventListener("click", () => detailDialog.close());
detailDialog.addEventListener("click", (event) => {
  if (event.target === detailDialog) detailDialog.close();
});

window.addEventListener("beforeunload", () => {
  if (selectedPreviewUrl) URL.revokeObjectURL(selectedPreviewUrl);
});

updatePrompt();
loadRecords();
