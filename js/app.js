import { LANGS, UI, KINDS, GLOSSARY } from "./i18n.js";
import { EXAMPLES } from "./examples.js";

const $ = (id) => document.getElementById(id);
const code = $("code");
const inputs = $("inputs");
const runBtn = $("run");
const statusEl = $("status");
const resultEl = $("result");
const gutter = $("gutter");
const lineMark = $("line-mark");
const TIME_LIMIT_MS = 5000;

const store = {
  get(k, d) { try { return JSON.parse(localStorage.getItem("eb:" + k)) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem("eb:" + k, JSON.stringify(v)); } catch { /* private mode */ } },
};

// ------------------------------------------------------------ language
function pickLang() {
  const q = new URLSearchParams(location.search).get("lang");
  if (q && UI[q]) return q;
  const saved = store.get("lang", null);
  if (saved && UI[saved]) return saved;
  for (const l of navigator.languages || [navigator.language || "en"]) {
    const c = l.slice(0, 2).toLowerCase();
    if (UI[c]) return c;
  }
  return "en";
}
let lang = pickLang();

function fill(text, data = {}, asHtml = false) {
  return text.replace(/\{(\w+)\}/g, (m, k) => {
    if (!(k in data) || data[k] === null || data[k] === undefined) return m;
    const v = String(data[k]);
    return asHtml ? `<code>${esc(v)}</code>` : v;
  });
}
function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}
function t(key, data) { return fill(UI[lang][key] ?? UI.en[key] ?? key, data); }
// Translated sentence with values shown as <code>; the sentence itself is ours, values are escaped.
function tHtml(text, data) { return fill(esc(text), data, true); }

function applyUiText() {
  document.documentElement.lang = lang === "zh" ? "zh-Hans" : lang;
  document.querySelectorAll("[data-i18n]").forEach((el) => { el.textContent = t(el.dataset.i18n); });
  $("examples").setAttribute("aria-label", t("examples"));
  renderExamples();
  if (lastResult) render(lastResult);
}

function setupLangSelect() {
  const sel = $("lang");
  for (const l of LANGS) sel.add(new Option(l.name, l.code));
  sel.value = lang;
  sel.addEventListener("change", () => {
    lang = sel.value;
    store.set("lang", lang);
    applyUiText();
  });
}

// ------------------------------------------------------------ display options
const OPTIONS = { "opt-big": "big", "opt-wide": "wide", "opt-contrast": "contrast" };
function setupDisplay() {
  for (const [id, cls] of Object.entries(OPTIONS)) {
    const box = $(id);
    box.checked = store.get(cls, false);
    document.documentElement.classList.toggle(cls, box.checked);
    box.addEventListener("change", () => {
      document.documentElement.classList.toggle(cls, box.checked);
      store.set(cls, box.checked);
      syncEditor();
    });
  }
}

// ------------------------------------------------------------ editor
let markedLine = 0;
function lineHeight() { return parseFloat(getComputedStyle(code).lineHeight); }
function syncEditor() {
  const n = code.value.split("\n").length;
  if (gutter.childElementCount !== n) {
    gutter.textContent = "";
    for (let i = 1; i <= n; i++) {
      const d = document.createElement("div");
      d.textContent = i;
      gutter.appendChild(d);
    }
  }
  [...gutter.children].forEach((d, i) => d.classList.toggle("bad", i + 1 === markedLine));
  gutter.style.transform = `translateY(${-code.scrollTop}px)`;
  if (markedLine) {
    const pad = parseFloat(getComputedStyle(code).paddingTop);
    lineMark.hidden = false;
    lineMark.style.height = `${lineHeight()}px`;
    lineMark.style.transform = `translateY(${pad + (markedLine - 1) * lineHeight() - code.scrollTop}px)`;
  } else {
    lineMark.hidden = true;
  }
}
function markLine(n) { markedLine = n || 0; syncEditor(); }

let escPressed = false;
code.addEventListener("keydown", (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key === "Enter") { e.preventDefault(); run(); return; }
  if (e.key === "Escape") { escPressed = true; return; }
  if (e.key === "Tab" && !escPressed && !e.shiftKey) {
    e.preventDefault();
    const { selectionStart: s, selectionEnd: en } = code;
    code.setRangeText("    ", s, en, "end");
    onEdit();
    return;
  }
  escPressed = false;
});
function onEdit() { if (markedLine) markLine(0); syncEditor(); store.set("code", code.value); }
code.addEventListener("input", onEdit);
code.addEventListener("scroll", syncEditor);
inputs.addEventListener("keydown", (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key === "Enter") { e.preventDefault(); run(); }
});
window.addEventListener("resize", syncEditor);

function goToLine(n) {
  const lines = code.value.split("\n");
  const start = lines.slice(0, n - 1).reduce((a, l) => a + l.length + 1, 0);
  code.focus();
  code.setSelectionRange(start, start + (lines[n - 1] || "").length);
  code.scrollTop = Math.max(0, (n - 3) * lineHeight());
  syncEditor();
}

// ------------------------------------------------------------ examples
function renderExamples() {
  const sel = $("examples");
  sel.textContent = "";
  sel.add(new Option(t("examples"), ""));
  EXAMPLES.forEach((ex, i) => {
    const k = KINDS[ex.kind];
    const title = (k[lang] || k.en)[0].replace(/\{\w+\}/g, "…").replace(/\s+/g, " ").trim();
    sel.add(new Option(`${i + 1}. ${title}`, String(i)));
  });
  sel.value = "";
}
function loadExample(i) {
  const ex = EXAMPLES[i];
  code.value = ex.code;
  inputs.value = ex.inputs || "";
  if (ex.inputs) $("input-box").open = true;
  lastResult = null;
  undoCode = null;
  resultEl.innerHTML = `<p class="empty">${esc(t("empty"))}</p>`;
  onEdit();
  code.focus();
}
$("examples").addEventListener("change", (e) => {
  if (e.target.value !== "") loadExample(Number(e.target.value));
});

// ------------------------------------------------------------ Python worker
let worker = null;
let ready = false;
let pending = null;
let seq = 0;

function startWorker() {
  ready = false;
  runBtn.disabled = true;
  statusEl.textContent = t("loading");
  worker = new Worker(new URL("./worker.mjs", import.meta.url), { type: "module" });
  worker.onmessage = ({ data }) => {
    if (data.type === "ready") {
      ready = true;
      runBtn.disabled = false;
      statusEl.textContent = "";
    } else if (data.type === "result" && pending && data.id === pending.id) {
      clearTimeout(pending.timer);
      pending.resolve(data.result);
      pending = null;
    } else if (data.type === "fatal") {
      statusEl.textContent = t("loadFail");
      if (pending) { clearTimeout(pending.timer); pending.resolve(null); pending = null; }
    }
  };
  worker.onerror = () => { statusEl.textContent = t("loadFail"); };
}

function execute(src, answers) {
  return new Promise((resolve) => {
    const id = ++seq;
    const timer = setTimeout(() => {
      // Endless loop: stop the worker and start a fresh Python.
      worker.terminate();
      pending = null;
      resolve({ ok: false, stdout: "", error: { kind: "timeout", type: "Timeout", message: "Stopped after 5 seconds.", line: 0, data: {}, fix: null } });
      startWorker();
    }, TIME_LIMIT_MS);
    pending = { id, resolve, timer };
    worker.postMessage({ id, code: src, inputs: answers });
  });
}

let lastResult = null;
let undoCode = null;

async function run() {
  if (!ready || pending) return;
  const answers = inputs.value.replace(/\r/g, "").split("\n");
  while (answers.length && answers[answers.length - 1] === "") answers.pop();
  runBtn.disabled = true;
  statusEl.textContent = t("running");
  resultEl.setAttribute("aria-busy", "true");
  const res = await execute(code.value, answers);
  resultEl.removeAttribute("aria-busy");
  if (ready) { runBtn.disabled = false; statusEl.textContent = ""; }
  if (!res) return;
  lastResult = res;
  render(res);
  resultEl.querySelector(".diag-title, .ok-title")?.focus({ preventScroll: false });
}
runBtn.addEventListener("click", run);

// ------------------------------------------------------------ rendering
function render(res) {
  resultEl.textContent = "";
  const err = res.error;
  markLine(err && err.line ? err.line : 0);

  if (!err) {
    const ok = document.createElement("div");
    ok.className = "ok";
    ok.innerHTML = `<h3 class="ok-title" tabindex="-1">${esc(t("ok"))}</h3>`;
    if (undoCode !== null) {
      const undo = document.createElement("button");
      undo.type = "button";
      undo.className = "btn-quiet";
      undo.textContent = t("undo");
      undo.addEventListener("click", () => { code.value = undoCode; undoCode = null; onEdit(); run(); });
      ok.appendChild(undo);
    }
    resultEl.appendChild(ok);
  } else {
    resultEl.appendChild(renderDiagnosis(err));
  }
  const out = document.createElement("section");
  out.className = "output";
  out.innerHTML = `<h4>${esc(t("output"))}</h4>`;
  const pre = document.createElement("pre");
  pre.textContent = res.stdout || t("noOutput");
  if (!res.stdout) pre.classList.add("muted");
  out.appendChild(pre);
  resultEl.appendChild(out);
}

function renderDiagnosis(err) {
  const node = $("tpl-diagnosis").content.firstElementChild.cloneNode(true);
  const k = KINDS[err.kind] || KINDS.generic_runtime;
  const [title, what, how] = k[lang] || k.en;
  const data = { line: err.line, ...err.data };
  node.querySelectorAll("[data-k]").forEach((h) => { h.textContent = t(h.dataset.k); });

  const lineEl = node.querySelector(".diag-line");
  if (err.line) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "linkish";
    b.textContent = t("goto", { line: err.line });
    b.addEventListener("click", () => goToLine(err.line));
    lineEl.appendChild(b);
  } else {
    lineEl.remove();
  }
  const titleEl = node.querySelector(".diag-title");
  titleEl.innerHTML = tHtml(title, data);
  titleEl.tabIndex = -1;

  // The broken line with its neighbours, the error position underlined.
  const codeEl = node.querySelector(".diag-code");
  if (err.line) {
    const lines = code.value.split("\n");
    for (let n = Math.max(1, err.line - 1); n <= Math.min(lines.length, err.line + 1); n++) {
      const row = document.createElement("span");
      row.className = "cl" + (n === err.line ? " cl-bad" : "");
      const num = document.createElement("span");
      num.className = "cl-n";
      num.textContent = String(n);
      row.appendChild(num);
      const text = lines[n - 1];
      if (n === err.line && err.col > 0 && err.end_col > err.col && err.end_col - 1 <= text.length) {
        row.append(text.slice(0, err.col - 1));
        const u = document.createElement("mark");
        u.textContent = text.slice(err.col - 1, err.end_col - 1);
        row.append(u, text.slice(err.end_col - 1));
      } else {
        row.append(text || " ");
      }
      codeEl.appendChild(row);
    }
    if (err.stack && err.stack.length > 1) {
      const calls = err.stack.slice(0, -1).join(", ");
      const p = document.createElement("p");
      p.className = "stack";
      p.textContent = t("stack", { lines: calls });
      codeEl.after(p);
    }
  } else {
    codeEl.remove();
  }

  let whatHtml = tHtml(what, data);
  if (data.suggest && ["attr_error", "module_missing"].includes(err.kind)) {
    whatHtml += " " + tHtml(UI[lang].didYouMean, data);
  }
  node.querySelector(".diag-what").innerHTML = whatHtml;
  node.querySelector(".diag-how").innerHTML = tHtml(how, data);
  const tip = node.querySelector(".diag-tip");
  if (data.from_input) { tip.textContent = t("inputTip"); tip.hidden = false; }
  if (data.decimal) { tip.textContent = t("decimalTip"); tip.hidden = false; }

  // Suggested fix: before/after for each changed line, then one-click apply.
  if (err.fix) {
    const box = node.querySelector(".diag-fix");
    box.hidden = false;
    const rows = box.querySelector(".fix-rows");
    for (const ch of err.fix.lines.slice(0, 4)) {
      const r = document.createElement("div");
      r.className = "fix-row";
      r.innerHTML = `<p class="fix-label">${esc(t("line", { line: ch.n }))}</p>
        <div class="fix-pair">
          <div><span class="tag">${esc(t("before"))}</span><pre class="before"></pre></div>
          <div><span class="tag">${esc(t("after"))}</span><pre class="after"></pre></div>
        </div>`;
      r.querySelector(".before").textContent = ch.before || " ";
      r.querySelector(".after").textContent = ch.after || " ";
      rows.appendChild(r);
    }
    const apply = box.querySelector(".apply");
    const undo = box.querySelector(".undo");
    apply.textContent = t("apply");
    undo.textContent = t("undo");
    apply.addEventListener("click", () => {
      undoCode = code.value;
      code.value = err.fix.code;
      onEdit();
      run();
    });
    if (undoCode !== null) undo.hidden = false;
    undo.addEventListener("click", () => { code.value = undoCode; undoCode = null; onEdit(); run(); });
  }

  // The original English message, with the hard words translated.
  node.querySelector(".orig").textContent = err.message;
  if (lang !== "en") {
    const found = glossaryFor(err.message);
    if (found.length) {
      const g = node.querySelector(".glossary");
      g.hidden = false;
      const dl = g.querySelector("dl");
      for (const [word, meaning] of found) {
        const dt = document.createElement("dt");
        dt.textContent = word;
        dt.lang = "en";
        const dd = document.createElement("dd");
        dd.textContent = meaning;
        dl.append(dt, dd);
      }
    }
  }

  const practice = node.querySelector(".practice");
  const sameKind = EXAMPLES.map((e, i) => [e, i]).filter(([e]) => e.kind === err.kind && e.code.trim() !== code.value.trim());
  if (sameKind.length) {
    practice.hidden = false;
    practice.textContent = t("practice");
    practice.addEventListener("click", () => loadExample(sameKind[0][1]));
  }
  const copy = node.querySelector(".copy");
  copy.textContent = t("copy");
  copy.addEventListener("click", async () => {
    const text = [titleEl.textContent, node.querySelector(".diag-what").textContent,
      node.querySelector(".diag-how").textContent, err.message].join("\n\n");
    try { await navigator.clipboard.writeText(text); copy.textContent = t("copied"); } catch { /* blocked */ }
  });
  return node;
}

function glossaryFor(message) {
  const lower = message.toLowerCase();
  const hits = [];
  const taken = [];
  const words = Object.keys(GLOSSARY).sort((a, b) => b.length - a.length);
  for (const w of words) {
    const re = new RegExp(`(^|[^a-z])${w.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![a-z])`);
    const m = re.exec(lower);
    if (!m) continue;
    const at = m.index + m[1].length;
    if (taken.some(([s, e]) => at < e && at + w.length > s)) continue;
    taken.push([at, at + w.length]);
    hits.push([at, w, GLOSSARY[w][lang]]);
  }
  return hits.sort((a, b) => a[0] - b[0]).map(([, w, m]) => [w, m]).filter(([, m]) => m);
}

// ------------------------------------------------------------ start
setupLangSelect();
setupDisplay();
code.value = store.get("code", EXAMPLES[0].code);
applyUiText();
syncEditor();
startWorker();
