"use strict";
const TYPES = ["Аналіз", "Дослідження", "Висновок лікаря", "Інше"];
const DIRS = ["Терапевт", "Ендокринолог", "Кардіолог", "Невролог", "Ортопед", "Інше"];
const LIMIT = 2 * 1024 ** 3;
const app = document.getElementById("app");
const filter = { q: "", dir: "", period: "" };
let db, urls = [], shownUrls = [];

// ---------- база даних у телефоні ----------
const wait = r => new Promise((ok, no) => { r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
function open() {
  const r = indexedDB.open("medcard", 1);
  r.onupgradeneeded = () => r.result.createObjectStore("docs", { keyPath: "id" });
  return wait(r);
}
const done = t => new Promise((ok, no) => { t.oncomplete = ok; t.onerror = t.onabort = () => no(t.error); });
const all = async () => (await wait(db.transaction("docs").objectStore("docs").getAll()))
  .sort((a, b) => b.date.localeCompare(a.date) || b.created - a.created);
async function put(list) {
  const t = db.transaction("docs", "readwrite");
  list.forEach(d => t.objectStore("docs").put(d));
  await done(t);
}
async function remove(id) {
  const t = db.transaction("docs", "readwrite");
  t.objectStore("docs").delete(id);
  await done(t);
}

// ---------- дрібні помічники ----------
function el(tag, props, ...kids) {
  const n = Object.assign(document.createElement(tag), props || {});
  n.append(...kids.flat().filter(k => k !== null && k !== false && k !== undefined));
  return n;
}
const field = (label, input) => el("label", null, label, input);
const btn = (text, onclick, cls) => el("button", { type: "button", textContent: text, onclick, className: cls || "" });
function show(...nodes) {
  shownUrls.forEach(u => URL.revokeObjectURL(u)); shownUrls = urls; urls = [];
  app.replaceChildren(...nodes.filter(Boolean));
  window.scrollTo(0, 0);
}
const blobUrl = f => { const u = URL.createObjectURL(new Blob([f.data], { type: f.type })); urls.push(u); return u; };
const today = () => { const d = new Date(); return new Date(d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };
const nice = s => s.split("-").reverse().join(".");
const mb = n => (n / 1048576).toFixed(n < 10485760 ? 1 : 0) + " МБ";
const size = docs => docs.reduce((s, d) => s + d.files.reduce((a, f) => a + f.data.byteLength, 0), 0);
const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
function fail(e) { alert("Не вдалося: " + (e && e.message || e)); }

// Зменшує фото, щоб не займало багато місця. PDF лишається як є.
async function prepare(file) {
  if (file.type.startsWith("image/")) {
    const url = URL.createObjectURL(file);
    try {
      const img = new Image(); img.src = url; await img.decode();
      const k = Math.min(1, 2200 / Math.max(img.naturalWidth, img.naturalHeight));
      const c = el("canvas", { width: Math.round(img.naturalWidth * k), height: Math.round(img.naturalHeight * k) });
      const x = c.getContext("2d"); x.fillStyle = "#fff"; x.fillRect(0, 0, c.width, c.height);
      x.drawImage(img, 0, 0, c.width, c.height);
      const blob = await new Promise(ok => c.toBlob(ok, "image/jpeg", 0.8));
      if (!blob) throw new Error("не вдалося обробити фото " + file.name);
      return { name: file.name.replace(/\.\w+$/, "") + ".jpg", type: "image/jpeg", data: await blob.arrayBuffer() };
    } finally { URL.revokeObjectURL(url); }
  }
  if (file.type !== "application/pdf") throw new Error("підходять лише фото та PDF");
  return { name: file.name, type: file.type, data: await file.arrayBuffer() };
}

// ---------- головний екран ----------
function matches(d) {
  if (filter.dir && !d.dir.includes(filter.dir)) return false;
  if (filter.period) {
    const from = new Date(); from.setMonth(from.getMonth() - Number(filter.period));
    if (new Date(d.date + "T23:59:59") < from) return false;
  }
  const q = filter.q.trim().toLowerCase();
  return !q || (d.title + " " + d.note + " " + d.type).toLowerCase().includes(q);
}
const select = (options, value, onchange) => {
  const s = el("select", { onchange }, options.map(([v, t]) => el("option", { value: v, textContent: t })));
  s.value = value; return s;
};
async function home() {
  const docs = await all();
  const list = el("div"), count = el("p", { className: "mute" }), pack = btn("Зібрати для лікаря", null, "main");
  function fill() {
    const found = docs.filter(matches);
    count.textContent = "Знайдено: " + found.length + " із " + docs.length;
    pack.disabled = !found.length;
    pack.onclick = () => exportDoctor(found).catch(fail);
    list.replaceChildren(...found.map(d => el("button", { type: "button", className: "card", onclick: () => view(d) },
      el("b", null, d.title), el("span", null, nice(d.date) + " · " + d.type + (d.dir.length ? " · " + d.dir.join(", ") : "")))));
    if (!docs.length) list.append(el("p", { className: "mute" }, "Поки порожньо. Додайте перший документ."));
  }
  const search = el("input", { type: "search", placeholder: "Пошук за назвою чи нотаткою", value: filter.q, ariaLabel: "Пошук" });
  search.oninput = () => { filter.q = search.value; fill(); };
  const dir = select([["", "Усі напрямки"], ...DIRS.map(d => [d, d])], filter.dir, e => { filter.dir = e.target.value; fill(); });
  const per = select([["", "За весь час"], ["6", "За 6 місяців"], ["12", "За рік"]], filter.period, e => { filter.period = e.target.value; fill(); });

  const last = Number(localStorage.getItem("backupAt") || 0);
  const need = docs.length && Date.now() - last > 14 * 864e5;
  const restore = el("input", { type: "file", accept: ".zip,application/zip", hidden: true });
  restore.onchange = () => restore.files[0] && importBackup(restore.files[0]).catch(fail);
  show(el("h1", null, "Моє здоров'я"),
    btn("+ Додати документ", () => edit(), "main"),
    search, el("div", { className: "row" }, dir, per), count, list, pack,
    el("h2", null, "Резервна копія"),
    need ? el("div", { className: "warn" }, last ? "Копію давно не робили." : "Копії ще немає. Якщо видалити значок застосунку, документи зникнуть.") : null,
    el("div", { className: "row" }, btn("Зберегти копію", () => backup(docs).catch(fail)), btn("Відновити", () => restore.click())),
    restore,
    el("p", { className: "mute" }, "Зайнято: " + mb(size(docs)) + " із ліміту 2 ГБ. Дані лежать тільки на цьому пристрої."),
    el("div", { className: "warn" }, "Перша версія: ще без PIN і шифрування. Архіви теж не захищені паролем."));
  fill();
}

// ---------- додавання та редагування ----------
function edit(doc) {
  const title = el("input", { value: doc ? doc.title : "", placeholder: "Напр. Загальний аналіз крові", maxLength: 120 });
  const date = el("input", { type: "date", value: doc ? doc.date : today(), max: today() });
  const type = select(TYPES.map(t => [t, t]), doc ? doc.type : TYPES[0]);
  const boxes = DIRS.map(d => el("input", { type: "checkbox", value: d, checked: !!doc && doc.dir.includes(d) }));
  const note = el("textarea", { rows: 3, value: doc ? doc.note : "" });
  const files = el("input", { type: "file", accept: "image/*,application/pdf", multiple: true });
  let keep = doc ? [...doc.files] : [];
  const kept = el("div");
  const drawKept = () => kept.replaceChildren(...keep.map((f, i) => el("div", { className: "row" },
    el("span", { className: "mute" }, "Файл " + (i + 1) + " · " + mb(f.data.byteLength)),
    btn("Прибрати", () => { keep.splice(i, 1); drawKept(); }, "bad"))));
  drawKept();
  const save = btn("Зберегти", async () => {
    save.disabled = true;
    try {
      const added = [];
      for (const f of files.files) added.push(await prepare(f));
      const list = keep.concat(added);
      if (!list.length) throw new Error("додайте фото або PDF");
      const d = {
        id: doc ? doc.id : newId(), created: doc ? doc.created : Date.now(),
        title: title.value.trim() || type.value, date: date.value || today(), type: type.value,
        dir: boxes.filter(b => b.checked).map(b => b.value), note: note.value.trim(), files: list
      };
      const others = (await all()).filter(o => o.id !== d.id);
      if (size(others) + size([d]) > LIMIT) throw new Error("перевищено ліміт 2 ГБ");
      await put([d]);
      if (navigator.storage && navigator.storage.persist) navigator.storage.persist();
      view(d);
    } catch (e) { fail(e); save.disabled = false; }
  }, "main");
  show(btn("‹ Назад", () => doc ? view(doc) : home()),
    el("h2", null, doc ? "Редагувати" : "Новий документ"),
    field("Фото або PDF", files), kept,
    field("Назва", title), field("Дата документа", date), field("Тип", type),
    el("div", { className: "mute" }, "Для яких лікарів (можна кілька)"),
    el("div", { className: "chips" }, boxes.map(b => el("label", null, b, b.value))),
    field("Нотатка", note), save);
}

// ---------- перегляд ----------
function view(d) {
  const files = d.files.map((f, i) => {
    const share = btn(f.type === "application/pdf" ? "Відкрити або поділитися PDF" : "Поділитися фото",
      () => send([new File([f.data], safe(d.date + " " + d.title + (d.files.length > 1 ? " " + (i + 1) : "")) + ext(f), { type: f.type })]).catch(fail));
    return el("div", null, f.type.startsWith("image/") ? el("img", { className: "doc", src: blobUrl(f), alt: d.title }) : el("p", null, f.name), share);
  });
  show(btn("‹ До списку", () => home()),
    el("h2", null, d.title),
    el("p", { className: "mute" }, nice(d.date) + " · " + d.type + (d.dir.length ? " · " + d.dir.join(", ") : "")),
    d.note ? el("p", null, d.note) : null,
    ...files,
    el("div", { className: "row" }, btn("Редагувати", () => edit(d)),
      btn("Видалити", async () => {
        if (!confirm("Видалити «" + d.title + "» назавжди?")) return;
        try { await remove(d.id); home(); } catch (e) { fail(e); }
      }, "bad")));
}

// ---------- архіви ----------
const safe = s => s.replace(/[\\/:*?"<>|\u0000-\u001f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 60) || "документ";
const ext = f => f.type === "application/pdf" ? ".pdf" : ".jpg";
const table = new Uint32Array(256).map((_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n; });
function crc32(a) { let c = -1; for (let i = 0; i < a.length; i++) c = table[(c ^ a[i]) & 255] ^ (c >>> 8); return (c ^ -1) >>> 0; }

// ZIP без стиснення: фото й PDF уже стиснуті
function zip(entries) {
  const enc = new TextEncoder(), parts = [], dir = [];
  let at = 0;
  const bytes = (...f) => { const b = []; for (const [v, n] of f) for (let i = 0; i < n; i++) b.push((v >>> (8 * i)) & 255); return new Uint8Array(b); };
  for (const [name, data] of entries) {
    const n = enc.encode(name), a = new Uint8Array(data), crc = crc32(a);
    const common = [[20, 2], [0x800, 2], [0, 2], [0, 2], [0x21, 2], [crc, 4], [a.length, 4], [a.length, 4], [n.length, 2], [0, 2]];
    parts.push(bytes([0x04034b50, 4], ...common), n, a);
    dir.push(bytes([0x02014b50, 4], [20, 2], ...common, [0, 2], [0, 2], [0, 2], [0, 4], [at, 4]), n);
    at += 30 + n.length + a.length;
  }
  const dirSize = dir.reduce((s, p) => s + p.length, 0);
  return new Blob([...parts, ...dir, bytes([0x06054b50, 4], [0, 2], [0, 2], [entries.length, 2], [entries.length, 2], [dirSize, 4], [at, 4], [0, 2])], { type: "application/zip" });
}
function unzip(buf) {
  const v = new DataView(buf), out = new Map(), dec = new TextDecoder();
  let end = buf.byteLength - 22;
  while (end >= 0 && v.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) throw new Error("це не архів копії");
  let p = v.getUint32(end + 16, true);
  for (let i = 0; i < v.getUint16(end + 10, true); i++) {
    if (v.getUint16(p + 10, true) !== 0) throw new Error("архів перепаковано; оберіть оригінальний файл копії");
    const len = v.getUint32(p + 20, true), n = v.getUint16(p + 28, true), local = v.getUint32(p + 42, true);
    const name = dec.decode(new Uint8Array(buf, p + 46, n));
    const start = local + 30 + v.getUint16(local + 26, true) + v.getUint16(local + 28, true);
    out.set(name, buf.slice(start, start + len));
    p += 46 + n + v.getUint16(p + 30, true) + v.getUint16(p + 32, true);
  }
  return out;
}

async function send(files) {
  if (navigator.canShare && navigator.canShare({ files })) {
    try { await navigator.share({ files }); return true; }
    catch (e) { if (e.name === "AbortError") return false; }
  }
  for (const f of files) {
    const a = el("a", { href: URL.createObjectURL(f), download: f.name });
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  }
  return true;
}
// Окрема кнопка, бо iPhone дозволяє «Поділитися» лише одразу після дотику
function ready(file, title, after) {
  show(btn("‹ До списку", () => home()), el("h2", null, title),
    el("p", { className: "mute" }, file.name + " · " + mb(file.size)),
    el("div", { className: "warn" }, "Архів не захищений паролем. Надсилайте лише тому, кому довіряєте."),
    btn("Зберегти у «Файли» або надіслати", async () => { try { if (await send([file]) && after) { after(); home(); } } catch (e) { fail(e); } }, "main"));
}
const esc = s => s.replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

async function exportDoctor(docs) {
  const entries = [], rows = [];
  docs.forEach((d, i) => {
    const links = d.files.map((f, j) => {
      const name = "файли/" + String(i + 1).padStart(3, "0") + " " + d.date + " " + safe(d.title) + " " + (j + 1) + ext(f);
      entries.push([name, f.data]);
      const href = esc(encodeURI(name).replace(/#/g, "%23"));
      return f.type === "application/pdf" ? `<p><a href="${href}">PDF ${j + 1}</a></p>` : `<p><img src="${href}" style="max-width:100%"></p>`;
    });
    rows.push(`<h2>${i + 1}. ${esc(d.title)}</h2><p>${nice(d.date)} · ${esc(d.type)}</p>${d.note ? `<p>${esc(d.note)}</p>` : ""}${links.join("")}`);
  });
  const head = "Документи" + (filter.dir ? ": " + filter.dir : "");
  const page = `<!DOCTYPE html><html lang="uk"><meta charset="utf-8"><title>${esc(head)}</title><body style="font-family:sans-serif;max-width:800px;margin:auto;padding:16px"><h1>${esc(head)}</h1><p>Зібрано ${nice(today())}. Документів: ${docs.length}.</p>${rows.join("")}`;
  entries.unshift(["опис.html", new TextEncoder().encode(page)]);
  const name = safe(today() + " " + (filter.dir || "усі документи")) + ".zip";
  ready(new File([zip(entries)], name, { type: "application/zip" }), "Архів для лікаря готовий");
}

async function backup(docs) {
  const entries = [];
  const meta = docs.map(d => ({ ...d, files: d.files.map((f, j) => {
    const path = d.id + "/" + j + ext(f);
    entries.push([path, f.data]);
    return { name: f.name, type: f.type, path };
  }) }));
  entries.push(["data.json", new TextEncoder().encode(JSON.stringify({ app: "medcard", version: 1, docs: meta }))]);
  ready(new File([zip(entries)], "medcard-копія " + today() + ".zip", { type: "application/zip" }),
    "Копія готова", () => localStorage.setItem("backupAt", String(Date.now())));
}

async function importBackup(file) {
  const z = unzip(await file.arrayBuffer());
  if (!z.has("data.json")) throw new Error("це не файл резервної копії");
  const data = JSON.parse(new TextDecoder().decode(z.get("data.json")));
  if (data.app !== "medcard" || !Array.isArray(data.docs)) throw new Error("це не файл резервної копії");
  const docs = data.docs.map(d => ({
    id: String(d.id), created: Number(d.created) || Date.now(), title: String(d.title), date: String(d.date),
    type: String(d.type), note: String(d.note || ""), dir: (d.dir || []).map(String),
    files: d.files.map(f => {
      if (!z.has(f.path)) throw new Error("копія пошкоджена");
      return { name: String(f.name), type: f.type === "application/pdf" ? f.type : "image/jpeg", data: z.get(f.path) };
    })
  }));
  if (!confirm("Відновити документів: " + docs.length + "? Однакові будуть замінені, інші залишаться.")) return home();
  await put(docs);
  home();
}

(async () => {
  try { db = await open(); await home(); }
  catch (e) { show(el("p", null, "Не вдалося відкрити сховище. Вимкніть приватний режим Safari і спробуйте ще раз.")); }
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
})();
