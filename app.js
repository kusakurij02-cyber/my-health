"use strict";
const TYPES = ["Аналіз", "Дослідження", "Висновок лікаря", "Рецепт", "Інше"];
const HUES = [212, 152, 32, 345, 268, 185, 52, 10];
const ROUNDS = 600000, LIMIT = 2 * 1024 ** 3, LOCK_AFTER = 5 * 60000;
const app = document.getElementById("app");
const enc = new TextEncoder(), dec = new TextDecoder();
let db, key = null, items = new Map(), urls = [], picking = false, hiddenAt = 0;
let nav = { tab: "home" }, bpDays = 30, planTab = "meds";

// ---------- дрібні помічники ----------
function el(tag, props, ...kids) {
  const n = Object.assign(document.createElement(tag), props || {});
  n.append(...kids.flat(9).filter(k => k !== null && k !== false && k !== undefined));
  return n;
}
const PATHS = {
  home: "M4 11l8-7 8 7v8a1 1 0 0 1-1 1h-4v-6H9v6H5a1 1 0 0 1-1-1z",
  folder: "M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z",
  plus: "M12 5v14M5 12h14",
  heart: "M3 12h4l2-5 4 10 2-5h6",
  plan: "M5 5h14a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1zM4 10h16M8 3v4M16 3v4",
  pill: "M10.5 20.5a5 5 0 0 1-7-7l10-10a5 5 0 0 1 7 7zM8.5 8.5l7 7",
  gear: "M4 7h9M17 7h3M4 17h3M11 17h9M15 5v4M9 15v4",
  back: "M15 5l-7 7 7 7", close: "M6 6l12 12M18 6L6 18", check: "M5 12.5l4.5 4.5L19 7.5",
  camera: "M4 8h3l2-3h6l2 3h3a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1zM12 16.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7z",
  doc: "M6 3h8l4 4v14H6zM14 3v4h4M9 12h6M9 16h6"
};
const NS = "http://www.w3.org/2000/svg";
function svg(tag, attrs, ...kids) {
  const n = document.createElementNS(NS, tag);
  for (const k in attrs) n.setAttribute(k, attrs[k]);
  n.append(...kids.flat()); return n;
}
const ico = name => svg("svg", { viewBox: "0 0 24 24", class: "i", "aria-hidden": "true" }, svg("path", { d: PATHS[name] }));
const btn = (text, onclick, cls) => el("button", { type: "button", onclick, className: "btn " + (cls || "") }, text);
const link = (text, onclick) => el("button", { type: "button", onclick, className: "link" }, text);
const round = (icon, label, onclick) => el("button", { type: "button", className: "round", ariaLabel: label, onclick }, ico(icon));
const field = (label, input) => el("label", { className: "field" }, label, input);
const input = (type, value, more) => el("input", { type, value: value || "", ...more });
const select = (list, value) => { const s = el("select", null, list.map(([v, t]) => el("option", { value: v }, t))); s.value = value; return s; };
const grow = (title, sub, late) => el("span", { className: "grow" }, el("b", null, title), sub ? el("span", { className: "mute" + (late ? " late" : "") }, sub) : null);
const p2 = n => String(n).padStart(2, "0");
const dayOf = d => d.getFullYear() + "-" + p2(d.getMonth() + 1) + "-" + p2(d.getDate());
const today = () => dayOf(new Date());
const daysAgo = n => { const d = new Date(); d.setDate(d.getDate() - n); return dayOf(d); };
const localNow = () => { const d = new Date(); return dayOf(d) + "T" + p2(d.getHours()) + ":" + p2(d.getMinutes()); };
const nice = s => s.slice(0, 10).split("-").reverse().join(".");
const niceTime = s => nice(s) + ", " + s.slice(11, 16);
const mb = n => (n / 1048576).toFixed(n < 10485760 ? 1 : 0).replace(".", ",") + " МБ";
const plural = (n, a, b, c) => n + " " + (n % 10 === 1 && n % 100 !== 11 ? a : n % 10 > 1 && n % 10 < 5 && (n % 100 < 12 || n % 100 > 14) ? b : c);
const docsWord = n => plural(n, "документ", "документи", "документів");
const uid = () => crypto.randomUUID ? crypto.randomUUID() : Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, "0")).join("");
const safe = s => s.replace(/[\\/:*?"<>|\u0000-\u001f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 60) || "документ";
const fail = e => { console.warn(e); alert("Не вдалося: " + (e && e.message || e)); };
const guard = fn => async (...a) => { try { return await fn(...a); } catch (e) { fail(e); } };
const blobUrl = f => { const u = URL.createObjectURL(f); urls.push(u); return u; };
const freeUrls = () => { urls.forEach(u => URL.revokeObjectURL(u)); urls = []; };

// ---------- база та шифрування ----------
const wait = r => new Promise((ok, no) => { r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
const done = t => new Promise((ok, no) => { t.oncomplete = ok; t.onerror = t.onabort = () => no(t.error || new Error("запис перервано")); });
function openDb() {
  const r = indexedDB.open("health2", 1);
  r.onupgradeneeded = () => ["meta", "items", "files"].forEach(s => r.result.createObjectStore(s, { keyPath: "id" }));
  return wait(r);
}
const read = (store, id) => wait(db.transaction(store).objectStore(store).get(id));
async function passKey(pass, salt, iter) {
  const base = await crypto.subtle.importKey("raw", enc.encode(pass.normalize("NFC")), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt, iterations: iter }, base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}
async function seal(k, id, data) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  return { id, iv, ct: await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: enc.encode(id) }, k, data) };
}
const unseal = (k, r) => crypto.subtle.decrypt({ name: "AES-GCM", iv: r.iv, additionalData: enc.encode(r.id) }, k, r.ct);
const rawKey = raw => crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
async function lockBox(pass, raw) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return { ...await seal(await passKey(pass, salt, ROUNDS), "vault", raw), salt, iter: ROUNDS };
}
async function openBox(pass, v) {
  const k = await passKey(pass, v.salt, v.iter);
  try { return await unseal(k, v); } catch (e) { throw new Error("пароль не підходить"); }
}
async function createVault(pass) {
  const raw = crypto.getRandomValues(new Uint8Array(32)), box = await lockBox(pass, raw);
  const t = db.transaction("meta", "readwrite"); t.objectStore("meta").put(box); await done(t);
  key = await rawKey(raw); items = new Map();
}
async function unlock(pass) {
  const k = await rawKey(await openBox(pass, await read("meta", "vault")));
  const rows = await wait(db.transaction("items").objectStore("items").getAll()), m = new Map();
  for (const r of rows) m.set(r.id, JSON.parse(dec.decode(await unseal(k, r))));
  key = k; items = m;
}
// list: записи; files: [{id, data}]; gone: які файли стерти
async function save(list, files = [], gone = []) {
  const a = [], b = [];
  for (const x of list) a.push(await seal(key, x.id, enc.encode(JSON.stringify(x))));
  for (const f of files) b.push(await seal(key, f.id, f.data));
  const t = db.transaction(["items", "files"], "readwrite");
  a.forEach(r => t.objectStore("items").put(r));
  b.forEach(r => t.objectStore("files").put(r));
  gone.forEach(id => t.objectStore("files").delete(id));
  await done(t);
  list.forEach(x => items.set(x.id, x));
}
async function erase(ids, files = []) {
  const t = db.transaction(["items", "files"], "readwrite");
  ids.forEach(i => t.objectStore("items").delete(i));
  files.forEach(i => t.objectStore("files").delete(i));
  await done(t); ids.forEach(i => items.delete(i));
}
async function fileData(id) {
  const r = await read("files", id);
  if (!r) throw new Error("файл не знайдено");
  return unseal(key, r);
}
const kind = k => [...items.values()].filter(x => x.k === k);
const docs = () => kind("doc").sort((a, b) => b.date.localeCompare(a.date) || b.created - a.created);
const doctors = () => kind("doctor").sort((a, b) => a.name.localeCompare(b.name, "uk"));
const bps = () => kind("bp").sort((a, b) => a.at.localeCompare(b.at));
const visits = () => kind("visit").sort((a, b) => a.at.localeCompare(b.at));
const meds = () => kind("med").sort((a, b) => (a.time || "99").localeCompare(b.time || "99") || a.name.localeCompare(b.name, "uk"));
const active = m => !m.until || m.until >= today();
const settings = () => items.get("settings") || { id: "settings", k: "settings" };
const used = () => kind("doc").reduce((s, d) => s + d.files.reduce((a, f) => a + f.size, 0), 0);
const doctorNames = d => d.doctors.map(i => items.get(i)).filter(Boolean).map(x => x.name);
const same = s => s.trim().replace(/\s+/g, " ").toLocaleLowerCase("uk");
const findDoctor = name => doctors().find(d => same(d.name) === same(name));
const newDoctor = (name, i) => ({ id: uid(), k: "doctor", name: name.trim().replace(/\s+/g, " "), hue: HUES[i % HUES.length] });
async function addDoctor(name) {
  if (!name.trim()) throw new Error("напишіть, який це лікар");
  const old = findDoctor(name); if (old) return old;
  const d = newDoctor(name, doctors().length); await save([d]); return d;
}

// ---------- екрани ----------
function go(to) { nav = to; render(); }
function render(keep) {
  if (!key) return;
  const y = keep ? scrollY : 0;
  freeUrls();
  const view = { home: homeView, docs: docsView, folder: folderView, doc: docView, bp: bpView, plan: planView, settings: settingsView }[nav.tab]();
  const on = { folder: "docs", doc: "docs", settings: "home" }[nav.tab] || nav.tab;
  const tab = (id, icon, text) => {
    const b = el("button", { type: "button", className: on === id ? "on" : "", onclick: () => go({ tab: id }) }, ico(icon), text);
    if (on === id) b.setAttribute("aria-current", "page"); return b;
  };
  app.replaceChildren(el("main", null, view), el("nav", null, el("div", null,
    tab("home", "home", "Огляд"), tab("docs", "folder", "Документи"),
    el("button", { type: "button", className: "plus", ariaLabel: "Додати", onclick: addSheet }, ico("plus")),
    tab("bp", "heart", "Тиск"), tab("plan", "plan", "План"))));
  scrollTo(0, y);
}
const head = (title, sub, right, back) => el("div", { className: "top" }, back ? round("back", "Назад", back) : null,
  el("div", null, el("h1", null, title), sub ? el("p", { className: "mute" }, sub) : null), right);
const section = (title, action) => el("div", { className: "sec" }, el("h2", null, title), action || null);
const empty = (text, label, fn) => el("div", { className: "card empty" }, text, label ? btn(label, fn, "main") : null);

function homeView() {
  const now = localNow(), next = visits().find(v => !v.done && v.at.slice(0, 10) >= today()), all = bps(), last = all.at(-1), list = meds().filter(active);
  const s = settings(), stale = docs().length && (!s.backup || Date.now() - s.backup > 14 * 864e5);
  const date = new Date().toLocaleDateString("uk-UA", { weekday: "long", day: "numeric", month: "long" });
  return [head("Огляд", date, round("gear", "Налаштування", () => go({ tab: "settings" }))),
    next ? visitCard(next) : el("button", { type: "button", className: "visit", onclick: () => visitForm() }, ico("plan"), el("span", { className: "grow" }, el("b", null, "Візитів не заплановано"), el("span", null, "Додати візит до лікаря"))),
    section("Тиск", link("Записати", () => bpForm())),
    last ? el("button", { type: "button", className: "card", onclick: () => go({ tab: "bp" }) },
      el("span", { className: "bp" }, el("span", null, el("span", { className: "num" }, last.sys + "/" + last.dia),
        el("span", { className: "mute", style: "display:block;margin-top:6px" }, (last.at.slice(0, 10) === today() ? "сьогодні, " + last.at.slice(11) : niceTime(last.at)) + (last.pulse ? " · пульс " + last.pulse : ""))),
        all.length > 1 ? spark(all.slice(-10)) : null))
      : empty("Запишіть перший вимір, і тут з'явиться графік."),
    section("Ліки сьогодні", link("Усі", () => { planTab = "meds"; go({ tab: "plan" }); })),
    list.length ? el("div", { className: "rows" }, list.map(m => medRow(m, now))) : empty("Активних ліків немає.", "Додати ліки", () => medForm()),
    section("Папки лікарів", link("Усі", () => go({ tab: "docs" }))),
    folders(4),
    stale ? el("div", { className: "note" }, el("p", null, s.backup ? "Резервну копію не робили понад 2 тижні." : "Резервної копії ще немає. Якщо видалити значок, усі дані зникнуть."), link("Зберегти копію", guard(backup))) : null];
}
function visitCard(v) {
  const d = new Date(v.at), left = Math.round((new Date(v.at.slice(0, 10)) - new Date(today())) / 864e5);
  return el("button", { type: "button", className: "visit", onclick: () => visitForm(v) },
    el("span", { className: "day num" }, el("b", null, d.getDate()), el("span", null, d.toLocaleDateString("uk-UA", { month: "short" }))),
    el("span", { className: "grow" }, el("b", null, v.doctor), el("span", null, (left ? left === 1 ? "завтра" : "через " + plural(left, "день", "дні", "днів") : "сьогодні") + " о " + v.at.slice(11)),
      v.bring ? el("span", null, "Взяти: " + v.bring) : null));
}
function medRow(m, now) {
  const t = today(), on = !!m.taken[t], late = !on && m.time && now.slice(11) > m.time;
  const tick = el("button", { type: "button", className: "tick" + (on ? " on" : ""), ariaLabel: (on ? "Випито: " : "Відмітити: ") + m.name,
    onclick: guard(async () => { const n = { ...m, taken: { ...m.taken } }; if (on) delete n.taken[t]; else n.taken[t] = 1; await save([n]); render(true); }) }, ico("check"));
  tick.setAttribute("aria-pressed", on);
  return el("div", null, grow(m.name + (m.dose ? ", " + m.dose : ""), on ? "Випито" : m.time ? "до " + m.time + (late ? " · не відмічено" : "") : "будь-коли за день", late), tick);
}
function folders(max) {
  const all = docs(), list = doctors().map(d => ({ d, n: all.filter(x => x.doctors.includes(d.id)).length }));
  const none = all.filter(x => !doctorNames(x).length).length;
  if (max) list.sort((a, b) => b.n - a.n);
  const tile = (name, n, h, id) => { const b = el("button", { type: "button", className: "folder", onclick: () => go({ tab: "folder", id }) }, el("b", null, name), el("span", null, docsWord(n))); b.style.setProperty("--h", h); return b; };
  return el("div", { className: "folders" }, list.slice(0, max || 999).map(({ d, n }) => tile(d.name, n, d.hue, d.id)),
    !max && none ? tile("Без лікаря", none, 220, "none") : null,
    !max || !list.length ? el("button", { type: "button", className: "folder new", onclick: () => doctorForm() }, ico("plus"), "Новий лікар") : null);
}
function docRow(d) {
  const first = items.get(d.doctors[0]), m = el("span", { className: "mark" }, ico("doc")); m.style.setProperty("--h", first ? first.hue : 220);
  return el("button", { type: "button", onclick: () => go({ tab: "doc", id: d.id, back: nav }) }, m, grow(d.title, [nice(d.date), d.type, ...doctorNames(d)].join(" · ")));
}
function docsView() {
  const all = docs(), out = el("div");
  const q = input("search", nav.q, { placeholder: "Пошук документа", ariaLabel: "Пошук документа" });
  const fill = () => {
    nav.q = q.value; const s = same(q.value);
    if (!s) return out.replaceChildren(folders(), all.length ? section("Останні") : "", all.length ? el("div", { className: "rows" }, all.slice(0, 10).map(docRow)) : "",
      all.length > 10 ? btn("Усі документи (" + all.length + ")", () => go({ tab: "folder", id: "all" })) : "");
    const hit = all.filter(d => same([d.title, d.note, d.type, ...doctorNames(d)].join(" ")).includes(s));
    out.replaceChildren(section("Знайдено: " + hit.length), hit.length ? el("div", { className: "rows" }, hit.map(docRow)) : empty("Нічого не знайдено."));
  };
  q.oninput = fill; fill();
  return [head("Документи", docsWord(all.length)), q, el("div", { style: "height:16px" }), out];
}
function folderDocs(id) {
  return docs().filter(d => id === "all" || (id === "none" ? !doctorNames(d).length : d.doctors.includes(id)));
}
function folderView() {
  const d = items.get(nav.id), name = d ? d.name : nav.id === "none" ? "Без лікаря" : "Усі документи", list = folderDocs(nav.id);
  return [head(name, docsWord(list.length), d ? round("gear", "Змінити папку", () => doctorForm(d)) : null, () => go({ tab: "docs" })),
    list.length ? [btn("Зібрати PDF для лікаря", () => exportSheet(nav.id, name), "main"), el("div", { style: "height:14px" }), el("div", { className: "rows" }, list.map(docRow))]
      : empty("У папці ще порожньо.", "Додати фото чи PDF", () => pickFiles(d && d.id))];
}
function docView() {
  const d = items.get(nav.id), back = () => go(nav.back || { tab: "docs" });
  if (!d) return [head("Документ видалено", "", null, () => go({ tab: "docs" }))];
  const body = d.files.map((f, i) => {
    const box = el("div", { style: "margin-top:14px" }, el("p", { className: "mute" }, "Відкриваю..."));
    fileData(f.id).then(data => {
      const file = new File([data], safe(d.date + " " + d.title + (d.files.length > 1 ? " " + (i + 1) : "")) + ext(f), { type: f.type });
      box.replaceChildren(f.type === "application/pdf" ? el("div", { className: "card", style: "margin-bottom:8px" }, el("b", null, "PDF"), el("p", { className: "mute" }, f.name)) : el("img", { className: "doc", src: blobUrl(file), alt: d.title }),
        btn(f.type === "application/pdf" ? "Відкрити або надіслати PDF" : "Надіслати фото", guard(() => send([file]))));
    }).catch(e => box.replaceChildren(el("p", { className: "err" }, "Не вдалося відкрити файл: " + e.message)));
    return box;
  });
  return [head(d.title, nice(d.date) + " · " + d.type, null, back),
    el("p", null, doctorNames(d).join(", ") || "Без лікаря"), d.note ? el("div", { className: "note" }, d.note) : null, body,
    el("div", { className: "pair" }, btn("Редагувати", () => docForm(d)), btn("Видалити", guard(async () => {
      if (!confirm("Видалити «" + d.title + "» назавжди?")) return;
      await erase([d.id], d.files.map(f => f.id)); back();
    }), "bad"))];
}

// ---------- тиск ----------
function chart(list, w, h, axes) {
  const s = settings(), t = list.map(b => +new Date(b.at)), vals = list.flatMap(b => [b.sys, b.dia]);
  if (axes && s.goalSys) vals.push(s.goalSys, s.goalDia);
  const lo = Math.floor((Math.min(...vals) - 5) / 10) * 10, hi = Math.ceil((Math.max(...vals) + 5) / 10) * 10, L = axes ? 34 : 4, B = axes ? 24 : 4;
  const x = i => t.length < 2 || t.at(-1) === t[0] ? (L + w - 6) / 2 : L + 6 + (t[i] - t[0]) / (t.at(-1) - t[0]) * (w - L - 14), y = v => 6 + (hi - v) / (hi - lo) * (h - B - 10);
  const g = svg("svg", { viewBox: `0 0 ${w} ${h}`, role: "img", "aria-label": "Графік тиску, вимірів: " + list.length, style: axes ? "width:100%;display:block" : "" });
  const text = (v, tx, ty, a) => { const n = svg("text", { x: tx, y: ty, "text-anchor": a, "font-size": 12, fill: "var(--mute)" }); n.textContent = v; return n; };
  if (axes) {
    const step = hi - lo > 80 ? 40 : 20;
    for (let v = Math.ceil(lo / step) * step; v <= hi; v += step) g.append(svg("line", { x1: L, x2: w, y1: y(v), y2: y(v), stroke: "var(--line)" }), text(v, L - 6, y(v) + 4, "end"));
    if (s.goalSys) [["--sys", s.goalSys], ["--dia", s.goalDia]].forEach(([c, v]) => g.append(svg("line", { x1: L, x2: w, y1: y(v), y2: y(v), stroke: `var(${c})`, "stroke-dasharray": "4 5", opacity: .7 })));
    g.append(text(nice(list[0].at).slice(0, 5), L, h - 4, "start"));
    if (t.length > 1) g.append(text(nice(list.at(-1).at).slice(0, 5), w - 2, h - 4, "end"));
  }
  [["sys", "--sys"], ["dia", "--dia"]].forEach(([k, c]) => {
    g.append(svg("polyline", { points: list.map((b, i) => x(i) + "," + y(b[k])).join(" "), fill: "none", stroke: `var(${c})`, "stroke-width": 2.5, "stroke-linejoin": "round", "stroke-linecap": "round" }));
    if (axes && list.length < 40) list.forEach((b, i) => g.append(svg("circle", { cx: x(i), cy: y(b[k]), r: 3.5, fill: `var(${c})` })));
  });
  return g;
}
const spark = list => chart(list, 150, 64, false);
const mean = (list, k) => { const v = list.map(b => b[k]).filter(Boolean); return v.length ? Math.round(v.reduce((a, b) => a + b, 0) / v.length) : null; };
function bpView() {
  const all = bps(), list = all.filter(b => !bpDays || b.at.slice(0, 10) > daysAgo(bpDays)), s = settings();
  const seg = el("div", { className: "seg" }, [[7, "7 днів"], [30, "30 днів"], [90, "90 днів"], [0, "Усе"]].map(([n, t]) => {
    const b = el("button", { type: "button", className: bpDays === n ? "on" : "", onclick: () => { bpDays = n; render(true); } }, t); b.setAttribute("aria-pressed", bpDays === n); return b; }));
  if (!all.length) return [head("Тиск"), empty("Записуйте тиск сидячи, після 5 хвилин спокою. З другого виміру з'явиться графік.", "Записати тиск", () => bpForm())];
  return [head("Тиск", plural(all.length, "вимір", "виміри", "вимірів")), btn("Записати тиск", () => bpForm(), "main"), el("div", { style: "height:14px" }), seg,
    list.length ? [el("div", { className: "card" }, chart(list, 340, 210, true), el("div", { className: "legend" },
      el("span", null, el("i", { style: "background:var(--sys)" }), "верхній"), el("span", null, el("i", { style: "background:var(--dia)" }), "нижній"), s.goalSys ? "пунктир: ваша ціль" : null)),
      el("div", { className: "stats" }, el("div", null, el("span", { className: "num" }, mean(list, "sys") + "/" + mean(list, "dia")), el("span", { className: "mute" }, "середній тиск")),
        el("div", null, el("span", { className: "num" }, mean(list, "pulse") || "–"), el("span", { className: "mute" }, "середній пульс"))),
      el("div", { className: "pair" }, btn("Звіт PDF", guard(() => bpReport(list))), btn("Ціль від лікаря", goalForm))] : empty("За цей період вимірів немає."),
    section("Виміри"),
    el("div", { className: "rows" }, list.slice().reverse().slice(0, 60).map(b => el("button", { type: "button", onclick: () => bpForm(b) },
      el("span", { className: "num", style: "font-size:22px;min-width:92px" }, b.sys + "/" + b.dia), grow(niceTime(b.at), [b.pulse ? "пульс " + b.pulse : "", b.note].filter(Boolean).join(" · ")))))];
}
function bpAlert(b) {
  if (b.sys >= 180 || b.dia >= 120) return "Дуже високий тиск. Якщо є біль у грудях чи спині, задишка, сильний головний біль, слабкість або оніміння, порушення зору чи мови, телефонуйте 103 одразу. Якщо цього немає, посидьте спокійно, переміряйте за кілька хвилин. Якщо лишається таким високим, зв'яжіться з лікарем сьогодні. Не приймайте додаткову дозу ліків без поради лікаря.";
  if (b.sys < 90 || b.dia < 60) return "Тиск низький. Якщо є слабкість чи запаморочення, сядьте або ляжте й переміряйте. Якщо повторюється, скажіть лікарю. При втраті свідомості або болю в грудях телефонуйте 103.";
  return "";
}

// ---------- план: ліки й візити ----------
function planView() {
  const seg = el("div", { className: "seg" }, [["meds", "Ліки"], ["visits", "Візити"]].map(([k, t]) => {
    const b = el("button", { type: "button", className: planTab === k ? "on" : "", onclick: () => { planTab = k; render(); } }, t); b.setAttribute("aria-pressed", planTab === k); return b; }));
  if (planTab === "meds") {
    const on = meds().filter(active), off = meds().filter(m => !active(m)), week = [6, 5, 4, 3, 2, 1, 0].map(daysAgo);
    const row = m => el("button", { type: "button", onclick: () => medForm(m) }, el("span", { className: "grow" }, el("b", null, m.name + (m.dose ? ", " + m.dose : "")),
      el("span", { className: "mute" }, [m.time ? "до " + m.time : "", m.until ? "до " + nice(m.until) : "безстроково"].filter(Boolean).join(" · ")),
      el("span", { className: "dots", role: "img", ariaLabel: "Відмічено за 7 днів: " + week.filter(d => m.taken[d]).length }, week.map(d => el("i", { className: m.taken[d] ? "on" : "" })))));
    return [head("План"), seg, btn("Додати ліки", () => medForm(), "main"),
      on.length ? [section("Сьогодні"), el("div", { className: "rows" }, on.map(m => medRow(m, localNow()))), section("Курси, останні 7 днів"), el("div", { className: "rows" }, on.map(row)),
        el("p", { className: "mute", style: "margin-top:12px" }, "Сам сайт не надсилає сповіщень. Щоб телефон нагадував, відкрийте ліки й додайте нагадування в Календар.")] : null,
      off.length ? [section("Завершені"), el("div", { className: "rows" }, off.map(row))] : null];
  }
  const all = visits(), next = all.filter(v => !v.done && v.at.slice(0, 10) >= today()), old = all.filter(v => !next.includes(v)).reverse();
  return [head("План"), seg, btn("Додати візит", () => visitForm(), "main"), el("div", { style: "height:14px" }),
    next.length ? next.map((v, i) => el("div", { style: i ? "margin-top:10px" : "" }, visitCard(v))) : empty("Запланованих візитів немає."),
    old.length ? [section("Минулі"), el("div", { className: "rows" }, old.map(v => el("button", { type: "button", onclick: () => visitForm(v) }, grow(v.doctor, niceTime(v.at) + (v.done ? " · відбувся" : "")))))] : null];
}

// ---------- вікна ----------
function sheet(title, ...body) {
  const d = el("dialog"), close = () => { d.close(); };
  d.append(el("div", { className: "sheet" }, el("div", { className: "top" }, el("div", null, el("h2", null, title)), round("close", "Закрити", close)), body.flat(9).filter(Boolean)));
  d.addEventListener("close", () => d.remove());
  d.setAttribute("aria-label", title);
  document.body.append(d); d.showModal(); d.scrollTop = 0; return close;
}
const saver = (text, fn) => { const b = btn(text, async () => { b.disabled = true; try { await fn(); } catch (e) { fail(e); } b.disabled = false; }, "main"); return b; };
const remover = (what, fn) => btn("Видалити", guard(async () => { if (confirm("Видалити " + what + "?")) await fn(); }), "bad");
function addSheet() {
  const row = (icon, h, t, sub, fn) => { const m = el("span", { className: "mark" }, ico(icon)); m.style.setProperty("--h", h); return el("button", { type: "button", onclick: () => { close(); fn(); } }, m, grow(t, sub)); };
  const close = sheet("Що додати?", el("div", { className: "rows" },
    row("camera", 212, "Документ", "Фото або PDF у папку лікаря", () => pickFiles(nav.tab === "folder" && items.has(nav.id) ? nav.id : null)),
    row("heart", 345, "Тиск", "Верхній, нижній, пульс", () => bpForm()),
    row("pill", 152, "Ліки", "Курс, доза, час", () => medForm()),
    row("plan", 268, "Візит", "Лікар, дата, що взяти", () => visitForm())));
}
function doctorPicker(chosen) {
  const set = new Set(chosen), box = el("div", { className: "chips" }), name = input("text", "", { placeholder: "Новий: напр. Кардіолог", maxLength: 60, ariaLabel: "Новий лікар" });
  const draw = () => box.replaceChildren(...doctors().map(d => { const b = el("button", { type: "button", className: "chip" + (set.has(d.id) ? " on" : ""), onclick: () => { set.has(d.id) ? set.delete(d.id) : set.add(d.id); draw(); } }, d.name); b.setAttribute("aria-pressed", set.has(d.id)); return b; }));
  const add = async () => { if (name.value.trim()) { set.add((await addDoctor(name.value)).id); name.value = ""; draw(); } };
  draw();
  return { node: el("div", { className: "field" }, "До якого лікаря (можна кілька)", box, el("div", { className: "add" }, name, btn("Додати", guard(add)))), value: async () => { await add(); return [...set]; } };
}
function pickFiles(doctorId) {
  const f = input("file", "", { accept: "image/*,application/pdf", multiple: true, hidden: true });
  document.body.append(f); picking = true;
  f.oncancel = () => f.remove();
  f.onchange = () => { const list = [...f.files]; f.remove(); if (list.length) docForm(null, list, doctorId); };
  f.click();
}
const ext = f => f.type === "application/pdf" ? ".pdf" : ".jpg";
async function prepare(file) {
  if (file.type.startsWith("image/")) {
    const url = URL.createObjectURL(file);
    try {
      const img = new Image(); img.src = url;
      try { await img.decode(); } catch (e) { throw new Error("не читається фото " + file.name); }
      const k = Math.min(1, 2400 / Math.max(img.naturalWidth, img.naturalHeight));
      const c = el("canvas", { width: Math.round(img.naturalWidth * k), height: Math.round(img.naturalHeight * k) }), x = c.getContext("2d");
      x.fillStyle = "#fff"; x.fillRect(0, 0, c.width, c.height); x.drawImage(img, 0, 0, c.width, c.height);
      const data = await jpeg(c, .82); c.width = c.height = 0;
      return { id: uid(), name: file.name.replace(/\.\w+$/, "") + ".jpg", type: "image/jpeg", data };
    } finally { URL.revokeObjectURL(url); }
  }
  if (file.type !== "application/pdf") throw new Error("підходять лише фото та PDF");
  return { id: uid(), name: file.name, type: file.type, data: await file.arrayBuffer() };
}
const jpeg = (c, q) => new Promise((ok, no) => c.toBlob(b => b ? b.arrayBuffer().then(ok, no) : no(new Error("не вдалося обробити фото")), "image/jpeg", q));
function docForm(doc, picked = [], doctorId) {
  const title = input("text", doc && doc.title, { placeholder: "Напр. Загальний аналіз крові", maxLength: 120 }), date = input("date", doc ? doc.date : today(), { max: today() });
  const type = select(TYPES.map(t => [t, t]), doc ? doc.type : TYPES[0]), note = el("textarea", { rows: 2, value: doc ? doc.note : "" });
  const who = doctorPicker(doc ? doc.doctors : doctorId ? [doctorId] : []);
  let keep = doc ? [...doc.files] : []; let fresh = [...picked];
  const thumbs = el("div", { className: "thumbs" }), split = el("input", { type: "checkbox" }), splitRow = el("label", { className: "check" }, split, "Кожен файл окремим документом");
  const mine = [], showFresh = () => { thumbs.replaceChildren(...fresh.map(f => { if (!f.type.startsWith("image/")) return el("div", null, "PDF"); const u = URL.createObjectURL(f); mine.push(u); return el("img", { src: u, alt: "" }); })); splitRow.hidden = !!doc || fresh.length < 2; };
  const more = input("file", "", { accept: "image/*,application/pdf", multiple: true, hidden: true });
  more.onclick = () => { picking = true; }; more.onchange = () => { fresh = fresh.concat([...more.files]); more.value = ""; showFresh(); };
  const kept = el("div"), drawKept = () => kept.replaceChildren(...keep.map((f, i) => el("div", { className: "check" }, el("span", { className: "grow" }, "Файл " + (i + 1) + ", " + mb(f.size)), link("Прибрати", () => { keep.splice(i, 1); drawKept(); }))));
  showFresh(); drawKept();
  const status = el("p", { className: "mute" }); status.setAttribute("role", "status");
  const go1 = saver("Зберегти", async () => {
    if (!keep.length && !fresh.length) throw new Error("додайте фото або PDF");
    const whoIds = await who.value(), one = doc || !split.checked || fresh.length < 2, ready = [];
    for (const f of fresh) { status.textContent = "Обробляю " + (ready.length + 1) + " із " + fresh.length; ready.push(await prepare(f)); }
    status.textContent = "";
    const goneIds = doc ? doc.files.filter(f => !keep.includes(f)).map(f => f.id) : [];
    if (used() + ready.reduce((s, f) => s + f.data.byteLength, 0) > LIMIT) throw new Error("перевищено ліміт 2 ГБ");
    const meta = f => ({ id: f.id, name: f.name, type: f.type, size: f.data.byteLength }), t = title.value.trim() || type.value;
    const make = (files, n) => ({ id: doc && !n ? doc.id : uid(), k: "doc", created: doc ? doc.created : Date.now() - (n || 0), title: n ? t + " " + n : t, date: date.value || today(), type: type.value, doctors: whoIds, note: note.value.trim(), files });
    const list = one ? [make(keep.concat(ready.map(meta)))] : ready.map((f, i) => make([meta(f)], i + 1));
    await save(list, ready, goneIds);
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
    mine.forEach(u => URL.revokeObjectURL(u)); close();
    if (doc) render(); else go(whoIds.length ? { tab: "folder", id: whoIds[0] } : { tab: "docs" });
  });
  const close = sheet(doc ? "Редагувати документ" : "Новий документ", thumbs, kept, btn("Додати ще фото чи PDF", () => more.click()), more, splitRow, who.node,
    field("Назва", title), field("Дата документа", date), field("Тип", type), field("Нотатка", note), status, go1);
}
function doctorForm(d) {
  const name = input("text", d && d.name, { placeholder: "Напр. Кардіолог або ім'я", maxLength: 60 });
  const close = sheet(d ? "Папка лікаря" : "Новий лікар", field("Назва папки", name), saver("Зберегти", async () => {
    const other = findDoctor(name.value);
    if (!name.value.trim()) throw new Error("напишіть назву");
    if (d && other && other.id !== d.id) throw new Error("така папка вже є");
    if (d) await save([{ ...d, name: name.value.trim() }]); else nav = { tab: "folder", id: (await addDoctor(name.value)).id };
    close(); render();
  }), d ? el("div", { className: "pair" }, remover("папку «" + d.name + "»? Документи залишаться", async () => {
    await save(docs().filter(x => x.doctors.includes(d.id)).map(x => ({ ...x, doctors: x.doctors.filter(i => i !== d.id) })));
    await erase([d.id]); close(); go({ tab: "docs" });
  })) : null);
}
function bpForm(b) {
  const n = (v, ph) => input("text", v ? String(v) : "", { inputMode: "numeric", maxLength: 3, placeholder: ph }), sys = n(b && b.sys, "120"), dia = n(b && b.dia, "80"), pulse = n(b && b.pulse, "70");
  const at = input("datetime-local", b ? b.at : localNow()), note = input("text", b && b.note, { placeholder: "Напр. після прогулянки", maxLength: 120 });
  const close = sheet(b ? "Вимір тиску" : "Записати тиск", el("div", { className: "big3" }, field("Верхній", sys), field("Нижній", dia), field("Пульс", pulse)), field("Коли", at), field("Нотатка", note),
    saver("Зберегти", async () => {
      const num = (f, lo, hi, what) => { const v = Number(f.value); if (!Number.isInteger(v) || v < lo || v > hi) throw new Error("перевірте " + what); return v; };
      const x = { id: b ? b.id : uid(), k: "bp", sys: num(sys, 50, 300, "верхній тиск"), dia: num(dia, 30, 200, "нижній тиск"), pulse: pulse.value.trim() ? num(pulse, 25, 250, "пульс") : null, at: at.value || localNow(), note: note.value.trim() };
      if (x.dia >= x.sys) throw new Error("верхній тиск має бути більшим за нижній");
      await save([x]); close(); render(true);
      const warn = bpAlert(x); if (warn) { const c = sheet(x.sys + "/" + x.dia, el("div", { className: "note bad" }, warn), btn("Зрозуміло", () => c(), "main")); }
    }), b ? el("div", { className: "pair" }, remover("цей вимір", async () => { await erase([b.id]); close(); render(true); })) : null);
}
function goalForm() {
  const s = settings(), a = input("text", s.goalSys ? String(s.goalSys) : "", { inputMode: "numeric", maxLength: 3 }), b = input("text", s.goalDia ? String(s.goalDia) : "", { inputMode: "numeric", maxLength: 3 });
  const close = sheet("Ціль від лікаря", el("p", { className: "mute" }, "Впишіть межу, яку назвав ваш лікар. На графіку вона буде пунктиром. Порожні поля приберуть її."), el("div", { className: "big3" }, field("Верхній", a), field("Нижній", b)),
    saver("Зберегти", async () => {
      const x = Number(a.value), y = Number(b.value);
      if ((a.value || b.value) && !(x >= 80 && x <= 200 && y >= 40 && y < x)) throw new Error("перевірте числа");
      await save([{ ...settings(), goalSys: x || null, goalDia: y || null }]); close(); render(true);
    }));
}
function medForm(m) {
  const name = input("text", m && m.name, { maxLength: 60, placeholder: "Назва" }), dose = input("text", m && m.dose, { maxLength: 40, placeholder: "Необов'язково, як у рецепті" });
  const time = input("time", m && m.time), until = input("date", m && m.until);
  const close = sheet(m ? "Ліки" : "Нові ліки", field("Назва", name), field("Порція", dose), field("Випити до (година)", time), field("Останній день прийому (порожньо = безстроково)", until),
    saver("Зберегти", async () => {
      if (!name.value.trim()) throw new Error("напишіть назву");
      await save([{ id: m ? m.id : uid(), k: "med", name: name.value.trim(), dose: dose.value.trim(), time: time.value, until: until.value, taken: m ? m.taken : {} }]); close(); render(true);
    }),
    m && m.time && active(m) ? [el("div", { className: "pair" }, btn("Нагадування в Календар", guard(() => calendar("Прийняти ліки", today() + "T" + m.time, 5, "RRULE:FREQ=DAILY" + (m.until ? ";UNTIL=" + m.until.replace(/-/g, "") + "T235959" : ""), ["PT0M"])))),
      el("p", { className: "mute", style: "margin-top:8px" }, "Щоденна подія «Прийняти ліки», без назви препарату. Вона не знає про вашу відмітку тут.")] : null,
    m ? el("div", { className: "pair" }, remover("«" + m.name + "» разом з відмітками", async () => { await erase([m.id]); close(); render(true); })) : null);
}
function visitForm(v) {
  const doctor = input("text", v && v.doctor, { maxLength: 60, placeholder: "Напр. Ендокринолог" }), at = input("datetime-local", v ? v.at : daysAgo(-1) + "T10:00");
  const place = input("text", v && v.place, { maxLength: 100, placeholder: "Клініка, кабінет" }), bring = el("textarea", { rows: 2, value: v ? v.bring : "", placeholder: "Напр. свіжий аналіз крові" });
  const chips = el("div", { className: "chips" }, doctors().map(d => el("button", { type: "button", className: "chip", onclick: () => { doctor.value = d.name; } }, d.name)));
  const collect = async done1 => {
    if (!doctor.value.trim()) throw new Error("напишіть, до якого лікаря");
    if (!at.value) throw new Error("вкажіть дату й час");
    const x = { id: v ? v.id : uid(), k: "visit", doctor: doctor.value.trim(), at: at.value.slice(0, 16), place: place.value.trim(), bring: bring.value.trim(), done: done1 };
    await save([x]); return x;
  };
  const folder = v && findDoctor(v.doctor);
  const close = sheet(v ? "Візит" : "Новий візит", field("Лікар", doctor), chips, field("Дата і час", at), field("Місце", place), field("Що взяти або зробити до візиту", bring),
    saver("Зберегти", async () => { await collect(v ? v.done : false); close(); if (!v) { planTab = "visits"; nav = { tab: "plan" }; } render(); }),
    v ? [el("div", { className: "pair" }, btn("У Календар", guard(async () => { const x = await collect(v.done); await calendar("Візит: " + x.doctor, x.at, 60, "", ["-P1D", "-PT2H"], x.place); })),
      btn(v.done ? "Ще не відбувся" : "Візит відбувся", guard(async () => { await collect(!v.done); close(); render(); }))),
      folder && folderDocs(folder.id).length ? el("div", { className: "pair" }, btn("Зібрати PDF для цього лікаря", () => { close(); exportSheet(folder.id, folder.name); })) : null,
      el("div", { className: "pair" }, remover("візит", async () => { await erase([v.id]); close(); render(); }))] : null);
}

// ---------- надсилання ----------
async function send(files) {
  if (navigator.canShare && navigator.canShare({ files })) {
    picking = true;
    try { await navigator.share({ files }); return true; } catch (e) { if (e.name === "AbortError") return false; }
  }
  for (const f of files) {
    const a = el("a", { href: URL.createObjectURL(f), download: f.name });
    document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  }
  return true;
}
// iPhone дозволяє «Поділитися» лише одразу після дотику, тому потрібна окрема кнопка
function ready(title, files, text, after) {
  const close = sheet(title, el("p", null, files.map(f => f.name).join(", ")), el("p", { className: "mute" }, mb(files.reduce((s, f) => s + f.size, 0))), text ? el("div", { className: "note" }, text) : null,
    btn("Зберегти у «Файли» або надіслати", guard(async () => { if (await send(files)) { close(); if (after) await after(); } }), "main"));
}
async function calendar(title, at, minutes, rule, alarms, place) {
  const f = s => s.replace(/[-:]/g, "") + "00", e = new Date(new Date(at).getTime() + minutes * 60000), t = s => s.replace(/([\\;,])/g, "\\$1").replace(/\n/g, "\\n");
  const end = dayOf(e) + "T" + p2(e.getHours()) + ":" + p2(e.getMinutes());
  const text = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//my-health//UK", "BEGIN:VEVENT", "UID:" + uid(), "DTSTAMP:" + new Date().toISOString().replace(/[-:]|\.\d+/g, ""), "DTSTART:" + f(at), "DTEND:" + f(end),
    "SUMMARY:" + t(title), place ? "LOCATION:" + t(place) : "", rule, ...alarms.flatMap(a => ["BEGIN:VALARM", "ACTION:DISPLAY", "DESCRIPTION:" + t(title), "TRIGGER:" + a, "END:VALARM"]), "END:VEVENT", "END:VCALENDAR"].filter(Boolean).join("\r\n") + "\r\n";
  await send([new File([text], "нагадування.ics", { type: "text/calendar" })]);
}

// ---------- PDF ----------
let pdfLib;
const loadPdf = () => pdfLib || (pdfLib = new Promise((ok, no) => document.head.append(el("script", { src: "pdf-lib.min.js", onload: () => ok(window.PDFLib), onerror: () => { pdfLib = null; no(new Error("не завантажився модуль PDF, перевірте файл pdf-lib.min.js")); } }))));
const A4 = [595.28, 841.89];
// Текст малюється на полотні, щоб українські літери були правильні на будь-якому пристрої
function paper() {
  const pages = []; let c, x, y;
  const add = () => { c = el("canvas", { width: 1240, height: 1754 }); x = c.getContext("2d"); x.fillStyle = "#fff"; x.fillRect(0, 0, 1240, 1754); y = 90; pages.push(c); };
  add();
  return { pages, gap: n => { y += n; }, room: n => { if (y + n > 1680) add(); }, ctx: () => x, y: () => y, move: v => { y = v; },
    text(s, size = 28, bold = false, color = "#141c33") {
      const font = (bold ? "700 " : "400 ") + size + "px -apple-system, system-ui, sans-serif"; let line = "";
      const out = () => { if (y + size * 1.4 > 1680) add(); x.font = font; x.fillStyle = color; x.fillText(line, 90, y + size); y += size * 1.4; line = ""; };
      x.font = font;
      for (const w of s.split(/\s+/)) { const n = line ? line + " " + w : w; if (line && x.measureText(n).width > 1060) { out(); line = w; } else line = n; }
      out();
    } };
}
async function addPaper(pdf, p) {
  for (const c of p.pages) { const page = pdf.addPage(A4); page.drawImage(await pdf.embedJpg(await jpeg(c, .9)), { x: 0, y: 0, width: A4[0], height: A4[1] }); c.width = c.height = 0; }
}
function exportSheet(id, name) {
  const all = folderDocs(id), period = select([["12", "За останній рік"], ["6", "За 6 місяців"], ["3", "За 3 місяці"], ["", "За весь час"]], "12"), box = el("div", { className: "rows" }), withBp = el("input", { type: "checkbox" });
  let checks = [];
  const fill = () => {
    const from = new Date(); if (period.value) from.setMonth(from.getMonth() - Number(period.value));
    const list = all.filter(d => !period.value || d.date >= dayOf(from));
    checks = list.map(d => ({ d, c: el("input", { type: "checkbox", checked: true }) }));
    box.replaceChildren(...(list.length ? checks.map(({ d, c }) => el("label", null, c, grow(d.title, nice(d.date) + " · " + d.type))) : [el("p", { className: "mute" }, "За цей період документів немає.")]));
  };
  period.onchange = fill; fill();
  const status = el("p", { className: "mute" }); status.setAttribute("role", "status");
  const close = sheet("PDF: " + name, field("Період", period), box, bps().length ? el("label", { className: "check" }, withBp, "Додати виміри тиску за 90 днів") : null, status,
    saver("Створити PDF", async () => {
      const list = checks.filter(x => x.c.checked).map(x => x.d), pressure = withBp.checked ? bps().filter(b => b.at.slice(0, 10) > daysAgo(90)) : [];
      if (!list.length && !pressure.length) throw new Error("виберіть хоча б один документ");
      const { PDFDocument } = await loadPdf(), pdf = await PDFDocument.create(), p = paper(), apart = [];
      p.text(name, 52, true); p.text("Зібрано " + nice(today()) + ". " + docsWord(list.length) + ".", 26, false, "#59637c"); p.gap(30);
      list.forEach((d, i) => { p.room(110); p.text((i + 1) + ". " + d.title, 30, true); p.text(nice(d.date) + " · " + d.type, 25, false, "#59637c"); if (d.note) p.text(d.note, 25); p.gap(16); });
      await addPaper(pdf, p);
      if (pressure.length) await addPaper(pdf, bpPaper(pressure));
      for (const [i, d] of list.entries()) {
        status.textContent = "Документ " + (i + 1) + " із " + list.length;
        for (const f of d.files) {
          const data = await fileData(f.id);
          if (f.type === "application/pdf") {
            try { const src = await PDFDocument.load(data); (await pdf.copyPages(src, src.getPageIndices())).forEach(pg => pdf.addPage(pg)); }
            catch (e) { apart.push(new File([data], safe((i + 1) + " " + d.title) + ".pdf", { type: f.type })); }
          } else {
            const im = await pdf.embedJpg(data), page = pdf.addPage(A4), c = el("canvas", { width: 1240, height: 90 }), x = c.getContext("2d");
            x.fillStyle = "#fff"; x.fillRect(0, 0, 1240, 90); x.fillStyle = "#141c33"; x.font = "600 26px -apple-system, system-ui, sans-serif"; x.fillText((i + 1) + ". " + d.title + ", " + nice(d.date), 50, 60, 1140);
            page.drawImage(await pdf.embedJpg(await jpeg(c, .9)), { x: 0, y: A4[1] - 43, width: A4[0], height: 43 });
            const k = Math.min((A4[0] - 40) / im.width, (A4[1] - 70) / im.height), w = im.width * k, h = im.height * k;
            page.drawImage(im, { x: (A4[0] - w) / 2, y: A4[1] - 48 - h, width: w, height: h });
          }
        }
      }
      pdf.setTitle(name); const file = new File([await pdf.save()], safe(name + " " + today()) + ".pdf", { type: "application/pdf" });
      close(); ready("PDF готовий", [file, ...apart], (apart.length ? "Деякі PDF захищені або пошкоджені, тому додані окремими файлами. " : "") + "Файл не захищений паролем: надсилайте лише тому, кому довіряєте.");
    }));
}
function bpPaper(list) {
  const p = paper(), days = nice(list[0].at) + " – " + nice(list.at(-1).at);
  p.text("Тиск і пульс", 52, true); p.text(days + ". Вимірів: " + list.length + ".", 26, false, "#59637c"); p.gap(14);
  p.text("Середній тиск: " + mean(list, "sys") + "/" + mean(list, "dia") + " мм рт. ст." + (mean(list, "pulse") ? " Середній пульс: " + mean(list, "pulse") : ""), 32, true); p.gap(24);
  if (list.length > 1) {
    const x = p.ctx(), top = p.y(), H = 360, v = list.flatMap(b => [b.sys, b.dia]), lo = Math.floor((Math.min(...v) - 5) / 10) * 10, hi = Math.ceil((Math.max(...v) + 5) / 10) * 10, t = list.map(b => +new Date(b.at)), Y = n => top + (hi - n) / (hi - lo) * H;
    x.font = "400 22px -apple-system, system-ui, sans-serif"; x.lineWidth = 1;
    for (let n = Math.ceil(lo / 20) * 20; n <= hi; n += 20) { x.strokeStyle = "#d9deea"; x.beginPath(); x.moveTo(150, Y(n)); x.lineTo(1150, Y(n)); x.stroke(); x.fillStyle = "#59637c"; x.fillText(n, 90, Y(n) + 8); }
    [["sys", "#c93552"], ["dia", "#2a4fd0"]].forEach(([k, c]) => { x.strokeStyle = c; x.lineWidth = 4; x.beginPath(); list.forEach((b, i) => x.lineTo(150 + (t.at(-1) === t[0] ? 0 : (t[i] - t[0]) / (t.at(-1) - t[0])) * 1000, Y(b[k]))); x.stroke(); });
    p.move(top + H + 14); p.text("Червона лінія: верхній тиск. Синя: нижній.", 22, false, "#59637c"); p.gap(20);
  }
  list.slice().reverse().forEach(b => p.text([niceTime(b.at), b.sys + "/" + b.dia, b.pulse ? "пульс " + b.pulse : "", b.note].filter(Boolean).join("  ·  "), 25));
  return p;
}
async function bpReport(list) {
  const { PDFDocument } = await loadPdf(), pdf = await PDFDocument.create();
  await addPaper(pdf, bpPaper(list));
  ready("Звіт готовий", [new File([await pdf.save()], "Тиск " + today() + ".pdf", { type: "application/pdf" })], "Файл не захищений паролем.");
}

// ---------- резервна копія ----------
const MAGIC = "MYHEALTH2\n";
const b64 = a => btoa(String.fromCharCode(...new Uint8Array(a))), unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
async function backup() {
  const v = await read("meta", "vault"), parts = [], h = { salt: b64(v.salt), iter: v.iter, iv: b64(v.iv), ct: b64(v.ct), items: [], files: [] };
  for (const s of ["items", "files"]) for (const id of await wait(db.transaction(s).objectStore(s).getAllKeys())) { const r = await read(s, id); h[s].push([id, b64(r.iv), r.ct.byteLength]); parts.push(new Blob([r.ct])); }
  const json = enc.encode(JSON.stringify(h)), len = new Uint8Array(4); new DataView(len.buffer).setUint32(0, json.length);
  ready("Копія готова", [new File([MAGIC, len, json, ...parts], "Моє здоровя копія " + today() + ".health", { type: "application/octet-stream" })],
    "Копія зашифрована. Щоб її відкрити, потрібен ваш поточний пароль. Краще тримати її ще й на комп'ютері чи в хмарі.", async () => { await save([{ ...settings(), backup: Date.now() }]); render(true); });
}
async function importNew(file, pass) {
  const n = MAGIC.length, size = new DataView(await file.slice(n, n + 4).arrayBuffer()).getUint32(0);
  const h = JSON.parse(await file.slice(n + 4, n + 4 + size).text()), k = await rawKey(await openBox(pass, { id: "vault", salt: unb64(h.salt), iter: h.iter, iv: unb64(h.iv), ct: unb64(h.ct) }));
  let at = n + 4 + size; const list = [], where = new Map();
  for (const [id, iv, len] of h.items) { list.push(JSON.parse(dec.decode(await unseal(k, { id, iv: unb64(iv), ct: await file.slice(at, at + len).arrayBuffer() })))); at += len; }
  for (const [id, iv, len] of h.files) { where.set(id, [iv, at, len]); at += len; }
  if (at !== file.size) throw new Error("копія пошкоджена або неповна");
  const map = new Map();
  for (const d of list.filter(x => x.k === "doctor")) { const old = findDoctor(d.name); if (old) map.set(d.id, old.id); else await save([d]); }
  let count = 0;
  for (const x of list) {
    if (x.k === "doctor" || (x.k === "settings" && items.has("settings"))) continue;
    if (x.k !== "doc") { await save([x]); continue; }
    const files = [];
    for (const f of x.files) { const [iv, a, len] = where.get(f.id); files.push({ id: f.id, data: await unseal(k, { id: f.id, iv: unb64(iv), ct: await file.slice(a, a + len).arrayBuffer() }) }); }
    await save([{ ...x, doctors: x.doctors.map(i => map.get(i) || i) }], files); count++;
  }
  return count;
}
// Копії та дані з першої версії
async function importOld(list) {
  for (const d of list) {
    const ids = [];
    for (const n of d.dir || []) if (n !== "Інше") ids.push((await addDoctor(n)).id);
    const files = d.files.map(f => ({ id: uid(), name: String(f.name), type: f.type === "application/pdf" ? f.type : "image/jpeg", data: f.data }));
    await save([{ id: String(d.id), k: "doc", created: Number(d.created) || Date.now(), title: String(d.title), date: String(d.date), type: String(d.type), doctors: ids, note: String(d.note || ""), files: files.map(f => ({ id: f.id, name: f.name, type: f.type, size: f.data.byteLength })) }], files);
  }
  return list.length;
}
function unzip(buf) {
  const v = new DataView(buf), out = new Map(); let end = buf.byteLength - 22;
  while (end >= 0 && v.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) throw new Error("це не файл копії");
  let p = v.getUint32(end + 16, true);
  for (let i = 0; i < v.getUint16(end + 10, true); i++) {
    if (v.getUint16(p + 10, true) !== 0) throw new Error("архів перепаковано; оберіть оригінальний файл копії");
    const len = v.getUint32(p + 20, true), n = v.getUint16(p + 28, true), at = v.getUint32(p + 42, true), start = at + 30 + v.getUint16(at + 26, true) + v.getUint16(at + 28, true);
    out.set(dec.decode(new Uint8Array(buf, p + 46, n)), buf.slice(start, start + len)); p += 46 + n + v.getUint16(p + 30, true) + v.getUint16(p + 32, true);
  }
  return out;
}
const isNew = async f => await f.slice(0, MAGIC.length).text() === MAGIC;
async function importZip(file) {
  const z = unzip(await file.arrayBuffer()), j = z.get("data.json");
  if (!j) throw new Error("це не файл копії");
  const data = JSON.parse(dec.decode(j));
  if (data.app !== "medcard") throw new Error("це не файл копії");
  return importOld(data.docs.map(d => ({ ...d, files: d.files.map(f => { if (!z.has(f.path)) throw new Error("копія пошкоджена"); return { ...f, data: z.get(f.path) }; }) })));
}
const pickBackup = then => { const f = input("file", "", { hidden: true }); document.body.append(f); picking = true; f.oncancel = () => f.remove(); f.onchange = guard(async () => { const x = f.files[0]; f.remove(); if (x) await then(x); }); f.click(); };
async function restore(file) {
  const finish = n => { render(); alert("Відновлено: " + docsWord(n) + "."); };
  if (!await isNew(file)) return confirm("Додати документи з копії першої версії?") && finish(await importZip(file));
  const pass = input("password", "", { autocomplete: "off" });
  const close = sheet("Відновити з копії", el("p", { className: "mute" }, "Однакові записи буде замінено тими, що в копії. Інші залишаться."), field("Пароль, який був під час створення копії", pass),
    saver("Відновити", async () => { const n = await importNew(file, pass.value); close(); finish(n); }));
}
function openOld() {
  const r = indexedDB.open("medcard", 1);
  r.onupgradeneeded = () => r.result.createObjectStore("docs", { keyPath: "id" });
  return wait(r);
}
async function migrate() {
  const old = await openOld(), list = await wait(old.transaction("docs").objectStore("docs").getAll());
  const n = await importOld(list); old.close();
  // Старі незашифровані дані стираються лише після успішного перенесення
  if (list.every(d => items.has(String(d.id)))) { await wait(indexedDB.deleteDatabase("medcard")); localStorage.removeItem("backupAt"); }
  return n;
}

// ---------- налаштування та вхід ----------
function settingsView() {
  const s = settings(), row = (t, sub, fn) => el("button", { type: "button", onclick: fn }, grow(t, sub));
  return [head("Налаштування", "", null, () => go({ tab: "home" })), el("div", { className: "rows" },
    row("Зберегти копію", s.backup ? "Остання: " + nice(dayOf(new Date(s.backup))) : "Ще не робили", guard(backup)),
    row("Відновити з копії", "Підходять і копії першої версії", () => pickBackup(restore)),
    row("Змінити пароль", "Старі копії відкриваються старим паролем", changePass),
    row("Заблокувати зараз", "Блокується й саме після 5 хвилин у фоні", lock)),
    el("p", { className: "mute", style: "margin-top:16px" }, "Зайнято: " + mb(used()) + " із 2 ГБ. Дані зашифровані й лежать тільки на цьому пристрої. Застосунок нічого нікуди не надсилає сам."),
    el("p", { className: "mute", style: "margin-top:8px" }, "Версія 2")];
}
const passInput = (label, auto) => input("password", "", { autocomplete: auto, ariaLabel: label });
function checkPass(a, b) { if (a.length < 8) throw new Error("пароль має бути від 8 символів"); if (a !== b) throw new Error("паролі не збігаються"); }
function changePass() {
  const old = passInput("Поточний", "current-password"), a = passInput("Новий", "new-password"), b = passInput("Ще раз", "new-password");
  const close = sheet("Змінити пароль", field("Поточний пароль", old), field("Новий пароль, від 8 символів", a), field("Новий пароль ще раз", b), saver("Змінити", async () => {
    checkPass(a.value, b.value);
    const box = await lockBox(a.value, await openBox(old.value, await read("meta", "vault"))), t = db.transaction("meta", "readwrite");
    t.objectStore("meta").put(box); await done(t); close(); alert("Пароль змінено. Зробіть нову резервну копію.");
  }));
}
function lock() {
  key = null; items = new Map(); nav = { tab: "home" }; freeUrls();
  document.querySelectorAll("dialog").forEach(d => { d.close(); d.remove(); });
  loginView();
}
function gate(title, text, fields, label, run, extra) {
  const err = el("p", { className: "err" }), b = el("button", { type: "submit", className: "btn main" }, label); err.setAttribute("role", "alert");
  const user = input("text", "Моє здоров'я", { name: "username", autocomplete: "username", hidden: true });
  const form = el("form", { onsubmit: async e => {
    e.preventDefault(); if (b.disabled) return; b.disabled = true; b.textContent = "Зачекайте..."; err.textContent = "";
    try { await run(); } catch (x) { console.warn(x); err.textContent = "Не вдалося: " + (x.message || x); b.disabled = false; b.textContent = label; }
  } }, user, fields, err, b);
  app.replaceChildren(el("div", { className: "lock" }, el("img", { src: "icon.png?v=2", alt: "" }), el("h1", null, title), text ? el("p", { className: "mute", style: "margin-top:8px" }, text) : null, form, extra));
  scrollTo(0, 0);
}
function loginView() {
  const p = passInput("Пароль", "current-password");
  gate("Моє здоров'я", "", field("Пароль", p), "Відкрити", async () => {
    await unlock(p.value);
    try { await migrate(); } catch (e) { fail(e); }
    render();
  }, link("Забули пароль?", () => {
    const close = sheet("Забули пароль", el("p", null, "Відновити пароль неможливо: дані зашифровані, і ключа більше ні в кого немає. Можна стерти все й почати заново або відновити копію, якщо пам'ятаєте її пароль."),
      el("div", { className: "pair" }, btn("Стерти всі дані", guard(async () => {
        if (!confirm("Стерти всі документи, тиск, ліки й візити назавжди?") || !confirm("Точно? Скасувати це не можна.")) return;
        const t = db.transaction(["meta", "items", "files"], "readwrite"); ["meta", "items", "files"].forEach(s => t.objectStore(s).clear()); await done(t); close(); welcomeView();
      }), "bad")));
  }));
}
function welcomeView() {
  const a = passInput("Пароль", "new-password"), b = passInput("Ще раз", "new-password");
  gate("Створіть пароль", "Ним шифруються всі документи й записи. Відновити його неможливо, тож збережіть у застосунку «Паролі».", [field("Пароль, від 8 символів", a), field("Ще раз", b)], "Почати", async () => {
    checkPass(a.value, b.value); await createVault(a.value);
    let n = 0; try { n = await migrate(); } catch (e) { fail(e); }
    render(); if (n) alert("Перенесено з першої версії: " + docsWord(n) + ".");
  }, link("У мене є копія", () => alert("Спершу створіть пароль. Потім відкрийте «Налаштування» (значок угорі праворуч) і натисніть «Відновити з копії».")));
}
document.addEventListener("visibilitychange", () => {
  if (document.hidden) { hiddenAt = Date.now(); document.body.classList.add("away"); return; }
  document.body.classList.remove("away");
  if (key && !picking && Date.now() - hiddenAt > LOCK_AFTER) lock();
  else if (key && !document.querySelector("dialog")) render(true);
  picking = false;
});
(async () => {
  try { db = await openDb(); (await read("meta", "vault")) ? loginView() : welcomeView(); }
  catch (e) { app.replaceChildren(el("div", { className: "lock" }, el("h1", null, "Не вдалося відкрити сховище"), el("p", null, "Вимкніть приватний режим і відкрийте сайт ще раз."))); }
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
})();
