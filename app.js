"use strict";

const $ = id => document.getElementById(id);
const {
  categories, localDate, currentMonth, utc, shiftDay, shiftMonth, weekStart, daysInMonth, validMonth, validDate,
  money, id, categoryFor, billDate, actualExpense, totalExpense, amountCents, readEntries,
  freshState, backupData, budgetFor, backupDue, mergeBackup, csv,
  readSyncedState, trackLedgerChange, mergeCloudLedgers, sameLedgerValue,
} = ledgerData;
const legacyKey = "riyong-ledger.entries.v1";
const storageKey = "riyong-ledger.state.v2";
const cloudOwnerKey = "riyong-ledger.cloud-owner";
const started = Date.now();
const dailyFormat = new Intl.NumberFormat("zh-CN", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
let state = freshState(started);
let month = currentMonth();
let range = { type: "today", date: localDate() };
let calendarMonth = month;
let view = "list";
let editing = null;
let billEditing = null;
let entryCategory = "";
let entryAmountField = "entry-amount";
let quickCategory = "";
let quickExpression = "";
let confirmation;
let toastTimer;

function make(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function button(text, onClick, className) {
  const node = make("button", text, className);
  node.type = "button";
  node.addEventListener("click", onClick);
  return node;
}

const monthLabel = value => `${value.slice(0, 4)}年${Number(value.slice(-2))}月`;
const dayLabel = value => `${Number(value.slice(5, 7))}月${Number(value.slice(-2))}日`;
const entryType = () => $("entry-form").elements["entry-type"].value;
const restoreMonth = value => validMonth(value) && value <= currentMonth();
const samePayment = (entry, bill, occurrence) => entry.billId === bill.id && entry.billMonth === occurrence;

function loadState() {
  const current = localStorage.getItem(storageKey);
  const owner = localStorage.getItem(cloudOwnerKey);
  const legacy = current === null ? localStorage.getItem(legacyKey) : null;
  const local = readSyncedState(current === null
    ? freshState(started, legacy === null ? [] : readEntries(JSON.parse(legacy)))
    : JSON.parse(current));
  if (!owner) return local;
  if (local.cloudOwner && local.cloudOwner !== owner) throw new Error("本地账本的账号绑定不一致。");
  return readSyncedState({ ...local, cloudOwner: owner });
}

const withLedgerLock = apply => navigator.locks ? navigator.locks.request(legacyKey, apply) : apply();

function writeState(next) {
  localStorage.setItem(storageKey, JSON.stringify(next));
  state = next;
}

async function updateState(update, clearLegacy = false) {
  const changed = await withLedgerLock(() => {
    let previous;
    try { previous = loadState(); }
    catch (error) {
      if (!clearLegacy) throw error;
      let owner = localStorage.getItem(cloudOwnerKey);
      try { owner ||= JSON.parse(localStorage.getItem(storageKey))?.cloudOwner; } catch {}
      previous = readSyncedState({ ...freshState(started), cloudOwner: owner });
    }
    const next = update(clearLegacy ? undefined : previous);
    if (!next) return false;
    writeState(clearLegacy && !previous.cloudOwner ? readSyncedState(next) : trackLedgerChange(previous, next, clearLegacy));
    if (clearLegacy) localStorage.removeItem(legacyKey);
    return true;
  });
  if (changed) cloud.schedule();
}

const cloud = createLedgerCloud({
  bindOwner(owner, isCurrent) {
    return withLedgerLock(() => {
      if (!isCurrent()) return false;
      const local = loadState();
      if (local.cloudOwner && local.cloudOwner !== owner) return false;
      // Keep the account binding even if an older open tab saves a snapshot without cloud metadata.
      if (!localStorage.getItem(cloudOwnerKey)) localStorage.setItem(cloudOwnerKey, owner);
      if (!local.cloudOwner) writeState({ ...local, cloudOwner: owner });
      return true;
    });
  },
  mergeLocal(owner, remote, isCurrent) {
    return withLedgerLock(() => {
      if (!isCurrent()) return null;
      const local = loadState();
      if (local.cloudOwner !== owner) return null;
      if (!remote) return local;
      const merged = mergeCloudLedgers(local, remote);
      if (!sameLedgerValue(local, merged)) {
        writeState(merged);
        render();
        if ($("bills").open) renderBills();
      }
      return merged;
    });
  },
});

function clearCloudDetail() {
  return state.cloudOwner ? " 下次同步时，同一账号的云端账本也会清空。" : "";
}

function toast(message) {
  clearTimeout(toastTimer);
  $("toast").textContent = message;
  $("toast").hidden = false;
  toastTimer = setTimeout(() => { $("toast").hidden = true; }, 3200);
}

async function operate(control, operation, failure = toast) {
  if (control.disabled) return;
  control.disabled = true;
  try {
    await operation();
  } catch (error) {
    failure(error instanceof DOMException ? "无法访问本地存储，请检查浏览器设置或可用空间。" : error.message);
  } finally {
    control.disabled = false;
  }
}

function entriesInRange() {
  if (range.type === "all") return state.entries;
  if (range.type === "month") return state.entries.filter(entry => entry.date.startsWith(month));
  if (range.type === "week") {
    const start = weekStart(range.date);
    const end = shiftDay(start, 6);
    return state.entries.filter(entry => entry.date >= start && entry.date <= end);
  }
  return state.entries.filter(entry => entry.date === range.date);
}

function renderBudget() {
  const today = localDate();
  const active = month === today.slice(0, 7);
  const draft = active && quickCategory ? amountCents(quickExpression.replace(/[+-]$/, ""), true) || 0 : 0;
  const budget = budgetFor(state, month, today, draft);
  $("month-title").textContent = monthLabel(month);
  $("range-title").textContent = { today: "今天", week: "本周", month: "整月", all: "全部", day: dayLabel(range.date) }[range.type];
  $("prev-month").disabled = month <= "1900-01";
  $("next-month").disabled = active;
  $("budget-label").textContent = budget.limit === undefined ? (active ? "本月结余" : "当月结余")
    : budget.remaining < 0 ? (active ? "本月超支" : "当月超支") : active ? "本月还剩" : "当月还剩";
  const amount = money(budget.limit && budget.remaining < 0 ? -budget.remaining : budget.remaining);
  $("budget-value").textContent = amount;
  $("budget-preview").hidden = !draft;
  $("budget-preview").textContent = draft ? `−${money(draft)}` : "";
  $("budget").dataset.wide = String(amount.length > 12);
  $("budget").dataset.tone = budget.tone;
  $("budget").dataset.high = String(budget.ratio > .53);
  $("budget").style.setProperty("--level", `${Math.max(7, budget.ratio * 100)}%`);
  $("budget-daily").textContent = budget.limit === undefined ? (active ? `未设预算 · 剩余 ${budget.days} 天` : "未设预算")
    : active ? `日均可用 ¥${dailyFormat.format(budget.daily / 100)} · 剩余 ${budget.days} 天` : "本月周期已结束";
}

function setRange(type, date = localDate()) {
  range = { type, date };
  month = date.slice(0, 7);
  render();
}

function moveMonth(step) {
  const target = shiftMonth(month, step);
  if (restoreMonth(target)) setRange("month", `${target}-01`);
}

function renderCalendar() {
  const first = `${calendarMonth}-01`;
  const today = localDate();
  const offset = (utc(first).getUTCDay() + 6) % 7;
  const end = calendarMonth === currentMonth() ? Number(today.slice(-2)) : daysInMonth(calendarMonth);
  const cells = Array.from({ length: offset }, () => make("span"));
  for (let day = 1; day <= end; day += 1) {
    const date = `${calendarMonth}-${String(day).padStart(2, "0")}`;
    const cell = button(day, () => {
      setRange(date === localDate() ? "today" : "day", date);
      $("calendar").close();
    });
    const active = (range.type === "today" || range.type === "day") && date === range.date;
    cell.setAttribute("aria-pressed", String(active));
    cell.setAttribute("aria-label", `${dayLabel(date)}${date === today ? "，今天" : ""}`);
    if (date === today) cell.setAttribute("aria-current", "date");
    cells.push(cell);
  }
  $("calendar-days").replaceChildren(...cells);
  $("cal-month").textContent = monthLabel(calendarMonth);
  $("cal-prev").disabled = calendarMonth <= "1900-01";
  $("cal-next").disabled = calendarMonth >= currentMonth();
  for (const control of $("calendar").querySelectorAll("[data-range]")) {
    control.setAttribute("aria-pressed", String(control.dataset.range === range.type
      && (range.type !== "month" || calendarMonth === month)));
  }
}

function moveCalendar(step) {
  const target = shiftMonth(calendarMonth, step);
  if (!restoreMonth(target)) return;
  calendarMonth = target;
  renderCalendar();
}

const icons = { 餐饮: "餐", 水电: "水", 日常: "日", 生活费: "生", 兼职: "工", 其他: "·" };
function transactionRow(entry) {
  const category = categoryFor(entry.type, entry.category);
  const row = button(undefined, () => openEntry(entry), "transaction");
  const icon = make("span", icons[category], "category-icon");
  icon.setAttribute("aria-hidden", "true");
  const title = make("span", undefined, "row-title");
  title.append(make("strong", category));
  const meta = [entry.note, entry.aaCents ? `AA ${entry.aaRecovered ? "已收回" : "待收回"} ${money(entry.aaCents)}` : ""].filter(Boolean).join(" · ");
  if (meta) title.append(make("small", meta));
  const amount = entry.type === "income" ? entry.cents : actualExpense(entry);
  row.append(icon, title, make("span", `${entry.type === "income" ? "+" : "−"}${money(amount)}`, `row-amount ${entry.type}`));
  return row;
}

function renderList(items) {
  const filter = $("category-filter").value;
  const sort = $("amount-sort").value;
  const groups = new Map();
  for (const entry of [...items].reverse().sort((a, b) => b.date.localeCompare(a.date))) {
    if (filter && filter !== `${entry.type}:${categoryFor(entry.type, entry.category)}`) continue;
    if (!groups.has(entry.date)) groups.set(entry.date, []);
    groups.get(entry.date).push(entry);
  }
  const container = $("transactions");
  if (!groups.size) {
    container.replaceChildren(make("p", filter ? "此分类暂无流水" : "这段时间还没有流水", "empty"));
    return;
  }
  container.replaceChildren(...Array.from(groups, ([date, entries]) => {
    const day = make("section", undefined, "transaction-day");
    const header = make("header", undefined, "day-head");
    const label = make("time", date.replaceAll("-", "."));
    label.dateTime = date;
    header.append(label, make("span", `支出 ${money(totalExpense(entries))}`));
    if (sort !== "recent") entries.sort((a, b) => {
      const left = a.type === "income" ? a.cents : actualExpense(a);
      const right = b.type === "income" ? b.cents : actualExpense(b);
      return sort === "high" ? right - left : left - right;
    });
    day.append(header, ...entries.map(transactionRow));
    return day;
  }));
}

function renderTasks() {
  const tasks = [];
  const aa = state.entries.filter(entry => entry.aaCents && !entry.aaRecovered);
  const occurrence = currentMonth();
  const bills = state.bills.filter(bill => !state.entries.some(entry => samePayment(entry, bill, occurrence)))
    .sort((a, b) => a.day - b.day);
  if (aa.length) {
    const [entry] = aa;
    tasks.push(taskRow(`AA ${entry.note || categoryFor(entry.type, entry.category)} ${money(entry.aaCents)}`, aa.length,
      "已收回", ({ currentTarget }) => operate(currentTarget, async () => {
        await updateState(previous => {
          const current = previous.entries.find(item => item.id === entry.id);
          if (!current || current.aaCents !== entry.aaCents) throw new Error("这笔 AA 已更新，请重新查看。");
          return { ...previous, entries: previous.entries.map(item => item.id === current.id ? { ...item, aaRecovered: true } : item) };
        });
        render();
        toast("已冲减实际支出");
      })));
  }
  if (bills.length) {
    const [bill] = bills;
    tasks.push(taskRow(`${dayLabel(billDate(bill, occurrence))} · ${bill.name} ${money(bill.cents)}`, bills.length,
      "一键入账", ({ currentTarget }) => operate(currentTarget, async () => {
        let added = false;
        await updateState(previous => {
          const rule = previous.bills.find(item => item.id === bill.id);
          if (!rule || previous.entries.some(entry => samePayment(entry, rule, occurrence))) return;
          const due = billDate(rule, occurrence);
          const today = localDate();
          const entry = { id: id(), type: "expense", category: categoryFor("expense", rule.category), date: due > today ? today : due,
            cents: rule.cents, note: rule.name, billId: rule.id, billMonth: occurrence };
          added = true;
          return { ...previous, entries: [...previous.entries, entry], added: previous.added + 1 };
        });
        render();
        toast(added ? "固定扣费已入账" : "扣费状态已更新");
      })));
  }
  $("tasks").replaceChildren(...tasks);
  $("tasks").hidden = !tasks.length;
}

function taskRow(text, count, action, handler) {
  const row = make("div", undefined, "task-row");
  const label = make("span", count > 1 ? `${text} · 共 ${count} 笔` : text);
  label.title = label.textContent;
  row.append(label, button(action, handler, "quiet"));
  return row;
}

function renderStats(items) {
  const expenses = items.filter(entry => actualExpense(entry) > 0);
  const total = totalExpense(expenses);
  if (!total) {
    $("trend").replaceChildren(make("p", "这段时间暂无支出", "empty"));
    $("breakdown").replaceChildren(make("p", "暂无分类数据", "empty"));
    return;
  }
  const bins = new Map();
  const perCategory = new Map();
  for (const entry of expenses) {
    const when = range.type === "all" ? entry.date.slice(0, 7) : entry.date;
    const category = categoryFor(entry.type, entry.category);
    const value = actualExpense(entry);
    bins.set(when, (bins.get(when) || 0) + value);
    perCategory.set(category, (perCategory.get(category) || 0) + value);
  }
  const trend = Array.from(bins).sort(([left], [right]) => left.localeCompare(right));
  const actualBins = range.type === "month" ? groupTrendByWeek(trend) : trend.slice(-8);
  const maximum = Math.max(...actualBins.map(([, value]) => value));
  $("trend").replaceChildren(...actualBins.map(([date, value]) => metricRow(
    date.length === 10 ? dayLabel(date) : date, money(value), value / maximum)));
  const categories = Array.from(perCategory).sort(([, a], [, b]) => b - a);
  $("breakdown").replaceChildren(...categories.map(([category, value]) => metricRow(
    category, `${money(value)} · ${(value / total * 100).toFixed(1)}%`, value / total, () => {
      $("category-filter").value = `expense:${category}`;
      $("filters").hidden = false;
      setView("list");
    })));
}

function groupTrendByWeek(trend) {
  const grouped = new Map();
  for (const [date, value] of trend) {
    const day = Number(date.slice(-2));
    const start = Math.floor((day - 1) / 7) * 7 + 1;
    const label = `${start}–${Math.min(start + 6, daysInMonth(month))}日`;
    grouped.set(label, (grouped.get(label) || 0) + value);
  }
  return [...grouped];
}

function metricRow(label, detail, portion, onClick) {
  const row = onClick ? button(undefined, onClick, "metric") : make("div", undefined, "metric");
  const text = make("span", undefined, "metric-label");
  text.append(make("span", label), make("strong", detail));
  const track = make("span", undefined, "metric-track");
  const fill = make("span");
  fill.style.width = `${portion * 100}%`;
  track.append(fill);
  row.append(text, track);
  return row;
}

function render() {
  renderBudget();
  const reminder = backupDue(state);
  $("backup-dot").hidden = !reminder;
  $("tools-open").setAttribute("aria-label", reminder ? "账本工具，建议备份" : "账本工具");
  $("backup-status").textContent = reminder ? "建议备份" : "";
  const items = entriesInRange();
  $("list-panel").hidden = view !== "list";
  $("stats-panel").hidden = view !== "stats";
  $("view-list").setAttribute("aria-pressed", String(view === "list"));
  $("view-stats").setAttribute("aria-pressed", String(view === "stats"));
  $("filter-open").hidden = view === "stats";
  $("filter-open").setAttribute("aria-expanded", String(!$("filters").hidden));
  $("filter-open").textContent = !$("filters").hidden || $("category-filter").value || $("amount-sort").value !== "recent" ? "筛选中" : "筛选";
  if (view === "list") {
    renderTasks();
    renderList(items);
  } else renderStats(items);
}

function setView(next) {
  view = next;
  if (view === "stats") $("filters").hidden = true;
  render();
}

function renderQuickAmount() {
  $("quick-amount").value = quickExpression.replaceAll("-", "−");
  $("quick-error").textContent = "";
  renderBudget();
}

function setQuickCategory(category) {
  for (const shortcut of $("quick-expenses").children) {
    if (!category && shortcut.textContent === quickCategory) shortcut.focus({ preventScroll: true });
    shortcut.setAttribute("aria-expanded", String(shortcut.textContent === category));
  }
  quickCategory = category;
  $("budget").dataset.composing = String(Boolean(category));
  $("quick-panel").inert = !category;
  if (!category) {
    quickExpression = "";
    $("quick-form").reset();
    $("quick-note").hidden = true;
    $("quick-note-toggle").setAttribute("aria-expanded", "false");
  } else if (month !== currentMonth()) setRange("today");
  renderQuickAmount();
}

function keyExpression(expression, key) {
  if (key === "backspace") return expression.slice(0, -1);
  let next = expression + key;
  if ("+-*/".includes(key)) {
    const complete = expression.replace(/[+*/-]$/, "");
    if (!complete) return expression;
    next = complete + key;
  } else if (key === ".") {
    const term = expression.split(/[+*/-]/).at(-1);
    if (term.includes(".")) return expression;
    if (!term) next = expression + "0.";
  }
  return next.length <= 60 ? next : expression;
}

function installKeypad(keypad, onKey) {
  keypad.prepend($("number-key-template").content.cloneNode(true));
  for (const key of keypad.querySelectorAll("[data-key]")) {
    key.addEventListener("click", () => onKey(key.dataset.key));
  }
}

function changeQuickExpression(key) {
  quickExpression = keyExpression(quickExpression, key);
  renderQuickAmount();
}

function saveTransaction({ type, selected, cents, date, note, editingId = null, aaCents = null }) {
  return updateState(previous => {
    const existing = previous.entries.find(entry => entry.id === editingId);
    if (editingId && !existing) throw new Error("这笔流水已被删除。");
    const category = existing?.type === type && categoryFor(type, existing.category) === selected ? existing.category : selected;
    const item = { id: editingId || id(), type, category, cents, date, note };
    if (aaCents !== null) Object.assign(item, { aaCents, aaRecovered: Boolean(existing?.aaRecovered && existing.aaCents === aaCents) });
    if (existing?.billId) Object.assign(item, { billId: existing.billId, billMonth: existing.billMonth });
    const entries = editingId ? previous.entries.map(entry => entry.id === editingId ? item : entry) : [...previous.entries, item];
    return { ...previous, entries, added: previous.added + (editingId ? 0 : 1), lastCategory: { ...previous.lastCategory, [type]: selected } };
  });
}

function renderSavedDate(date) {
  const today = localDate();
  if (date <= today && !entriesInRange().some(entry => entry.date === date)) setRange(date === today ? "today" : "day", date);
  else render();
}

function saveQuickEntry(event) {
  event.preventDefault();
  if (!quickCategory) return;
  operate($("quick-controls"), async () => {
    const cents = amountCents(quickExpression, true);
    if (cents === null) throw new Error("请输入大于 0 的金额或完整算式。");
    const date = localDate();
    await saveTransaction({ type: "expense", selected: quickCategory, cents, date, note: $("quick-note").value.trim() });
    setQuickCategory("");
    renderSavedDate(date);
    toast("流水已保存");
  }, message => { $("quick-error").textContent = message; });
}

function renderCategories(preferred) {
  const type = entryType();
  entryCategory = preferred || state.lastCategory[type] || categories[type][0];
  $("entry-categories").replaceChildren(...categories[type].map(category => {
    const item = button(category, () => {
      entryCategory = category;
      for (const chip of $("entry-categories").children) chip.setAttribute("aria-pressed", String(chip === item));
    });
    item.setAttribute("aria-pressed", String(category === entryCategory));
    return item;
  }));
  $("aa-wrap").hidden = type !== "expense";
  renderAA();
}

function renderAA() {
  const active = entryType() === "expense" && $("aa-on").checked;
  $("aa-fields").hidden = !active;
  const entry = state.entries.find(item => item.id === editing);
  $("aa-status").hidden = !entry?.aaRecovered;
  if (!active && entryAmountField === "aa-amount") selectEntryAmount($("entry-amount"));
}

function selectEntryAmount(input) {
  entryAmountField = input.id;
  $("entry-main-field").classList.toggle("selected-amount", input.id === "entry-amount");
  $("aa-fields").classList.toggle("selected-amount", input.id === "aa-amount");
  $("entry-keypad").hidden = false;
  $("recent-notes").hidden = true;
}

function previewAmount(input) {
  const amount = amountCents(input.value, true);
  const output = $(input.id === "aa-amount" ? "aa-result" : "amount-result");
  output.textContent = amount !== null && /[+*/-]/.test(input.value) ? `= ${money(amount)}` : "";
}

function changeEntryExpression(key) {
  if ($("save-entry").disabled || $("save-another").disabled) return;
  const input = $(entryAmountField);
  input.value = keyExpression(input.value, key);
  $("entry-error").textContent = "";
  previewAmount(input);
}

function fillEntry(entry, keepType = false) {
  const type = entry?.type || (keepType ? entryType() : "expense");
  editing = entry?.id || null;
  $("entry-form").reset();
  $("entry-form").elements["entry-type"].value = type;
  $("entry-title").textContent = entry ? "编辑流水" : "记一笔";
  $("delete-entry").hidden = !entry;
  $("entry-amount").value = entry ? (entry.cents / 100).toFixed(2) : "";
  $("entry-date").value = entry?.date || localDate();
  $("entry-note").value = entry?.note || "";
  $("entry-error").textContent = "";
  $("aa-on").checked = Boolean(entry?.aaCents);
  $("aa-amount").value = entry?.aaCents ? (entry.aaCents / 100).toFixed(2) : "";
  selectEntryAmount($("entry-amount"));
  renderCategories(entry ? categoryFor(type, entry.category) : undefined);
  previewAmount($("entry-amount"));
  previewAmount($("aa-amount"));
  const notes = [...new Set([...state.entries].reverse().map(item => item.note.trim()).filter(Boolean))].slice(0, 6);
  $("recent-notes").replaceChildren(...notes.map(note => button(note, () => { $("entry-note").value = note; })));
}

function openEntry(entry) {
  fillEntry(entry);
  $("entry").showModal();
  $("entry-amount").focus();
}

async function saveEntry(event) {
  event.preventDefault();
  const control = event.submitter || $("save-entry");
  if ($("save-entry").disabled || $("save-another").disabled) return;
  const another = control === $("save-another");
  const otherButton = another ? $("save-entry") : $("save-another");
  otherButton.disabled = true;
  try {
    await operate(control, async () => {
      const type = entryType();
      const cents = amountCents($("entry-amount").value, true);
      const date = $("entry-date").value;
      const aa = type === "expense" && $("aa-on").checked;
      const aaCents = aa ? amountCents($("aa-amount").value, true) : null;
      if (cents === null) throw new Error("请输入有效金额或算式，例如 15+8。");
      if (!validDate(date)) throw new Error("请选择有效日期。");
      if (aa && (aaCents === null || aaCents > cents)) throw new Error("待收回金额须大于 0，且不能超过支出。");
      await saveTransaction({ type, selected: entryCategory, cents, date, note: $("entry-note").value.trim(), editingId: editing, aaCents });
      renderSavedDate(date);
      if (another) {
        fillEntry(undefined, true);
        $("entry").querySelector(".entry-body").scrollTop = 0;
        $("entry-amount").focus();
      } else $("entry").close();
      toast("流水已保存");
    }, message => { $("entry-error").textContent = message; });
  } finally {
    otherButton.disabled = false;
  }
}

function resetBillForm(bill) {
  billEditing = bill?.id || null;
  $("bill-form").reset();
  $("bill-form-title").textContent = bill ? "编辑扣费" : "新增扣费";
  $("bill-name").value = bill?.name || "";
  $("bill-day").value = bill?.day || "";
  $("bill-amount").value = bill ? (bill.cents / 100).toFixed(2) : "";
  $("bill-category").value = bill ? categoryFor("expense", bill.category) : "日常";
  $("bill-cancel").hidden = !bill;
  $("bill-error").textContent = "";
}

function renderBills() {
  $("bill-list").replaceChildren(...state.bills.map(bill => {
    const row = make("div", undefined, "bill-row");
    const label = make("div");
    label.append(make("strong", bill.name), make("small", `每月 ${bill.day} 日 · ${money(bill.cents)}`));
    row.append(label, button("编辑", () => { resetBillForm(bill); $("bill-name").focus(); }, "quiet"),
      button("移除", () => askConfirm({
        title: "移除固定扣费？", detail: `移除 ${bill.name} 的每月提醒。已入账流水可在流水里查看。`,
        label: "移除", back: "bills", action: async () => {
          await updateState(previous => ({ ...previous, bills: previous.bills.filter(item => item.id !== bill.id) }));
          resetBillForm();
          renderBills();
          render();
        },
      }), "danger-link"));
    return row;
  }));
  if (!state.bills.length) $("bill-list").append(make("p", "还没有固定扣费", "hint"));
}

function openTool(tool) {
  $("tools").close();
  if (tool === "budget-dialog") {
    $("budget-month").value = month;
    showBudgetAmount();
  } else if (tool === "bills") {
    resetBillForm();
    renderBills();
  } else if (tool === "backup") $("backup-error").textContent = "";
  $(tool).showModal();
}

function showBudgetAmount() {
  const cents = state.budgets[$("budget-month").value];
  $("budget-amount").value = cents ? (cents / 100).toFixed(2) : "";
  $("budget-error").textContent = "";
}

function download(text, name, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const link = make("a");
  link.download = name;
  link.href = url;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

async function downloadBackup() {
  await updateState(previous => {
    const { entries, budgets, bills } = previous;
    download(JSON.stringify({ format: "riyong-ledger", version: 2, entries, budgets, bills }, null, 2),
      `账本备份-${localDate()}.json`, "application/json");
    return { ...previous, lastBackup: Date.now(), added: 0 };
  });
  render();
  toast("已开始下载 JSON 备份");
}

function askConfirm(options) {
  if ($(options.back).open) $(options.back).close();
  confirmation = { ...options, step: 1 };
  $("confirm-title").textContent = options.title;
  $("confirm-text").textContent = options.detail;
  $("confirm-action").textContent = options.label;
  $("confirm-error").textContent = "";
  $("confirm-backup").hidden = !options.double;
  $("confirm").showModal();
}

function setupFilters() {
  $("category-filter").add(new Option("全部分类", ""));
  for (const [type, names] of Object.entries(categories)) {
    const group = make("optgroup");
    group.label = type === "expense" ? "支出" : "收入";
    for (const name of names) group.append(new Option(name, `${type}:${name}`));
    $("category-filter").append(group);
  }
  for (const name of categories.expense) $("bill-category").add(new Option(name, name));
}

setupFilters();
$("quick-expenses").replaceChildren(...categories.expense.map(category => {
  const shortcut = button(category, () => {
    if (!$("quick-controls").disabled) setQuickCategory(quickCategory === category ? "" : category);
  });
  shortcut.setAttribute("aria-controls", "quick-panel");
  shortcut.setAttribute("aria-expanded", "false");
  return shortcut;
}));
try {
  state = loadState();
} catch {
  $("storage-error").hidden = false;
}
setQuickCategory(categories.expense[0]);
render();
if ($("storage-error").hidden) {
  updateState(previous => localStorage.getItem(storageKey) === null ? previous : undefined)
    .catch(() => { $("storage-error").hidden = false; });
}
cloud.start();

$("prev-month").addEventListener("click", () => moveMonth(-1));
$("next-month").addEventListener("click", () => moveMonth(1));
$("calendar-open").addEventListener("click", () => {
  calendarMonth = month;
  renderCalendar();
  $("calendar").showModal();
});
$("cal-prev").addEventListener("click", () => moveCalendar(-1));
$("cal-next").addEventListener("click", () => moveCalendar(1));
for (const control of $("calendar").querySelectorAll("[data-range]")) control.addEventListener("click", () => {
  const type = control.dataset.range;
  setRange(type, type === "month" ? `${calendarMonth}-01` : localDate());
  $("calendar").close();
});
$("view-list").addEventListener("click", () => setView("list"));
$("view-stats").addEventListener("click", () => setView("stats"));
$("filter-open").addEventListener("click", () => { $("filters").hidden = !$("filters").hidden; render(); });
$("category-filter").addEventListener("change", render);
$("amount-sort").addEventListener("change", render);
$("quick-form").addEventListener("submit", saveQuickEntry);
installKeypad($("quick-keypad"), changeQuickExpression);
$("quick-note-toggle").addEventListener("click", ({ currentTarget }) => {
  const note = $("quick-note");
  note.hidden = !note.hidden;
  currentTarget.setAttribute("aria-expanded", String(!note.hidden));
  if (!note.hidden) note.focus({ preventScroll: true });
});
$("quick-entry").addEventListener("keydown", event => {
  if (event.key !== "Escape" || !quickCategory || $("quick-controls").disabled) return;
  event.preventDefault();
  setQuickCategory("");
});
$("add-entry").addEventListener("click", () => openEntry());
installKeypad($("entry-keypad"), changeEntryExpression);
for (const input of [$("entry-amount"), $("aa-amount")]) {
  for (const event of ["focus", "click"]) input.addEventListener(event, () => selectEntryAmount(input));
  input.addEventListener("keydown", event => {
    if (event.ctrlKey || event.metaKey || event.altKey || !/^[0-9.+*/-]$|^Backspace$/.test(event.key)) return;
    event.preventDefault();
    changeEntryExpression(event.key === "Backspace" ? "backspace" : event.key);
  });
}
$("entry-note").addEventListener("focus", () => {
  $("entry-keypad").hidden = true;
  $("entry-main-field").classList.remove("selected-amount");
  $("aa-fields").classList.remove("selected-amount");
  $("recent-notes").hidden = !$("recent-notes").childElementCount;
});
$("entry-note").addEventListener("keydown", event => {
  if (event.key !== "Enter" || event.isComposing) return;
  event.preventDefault();
  $(entryAmountField).focus({ preventScroll: true });
});
$("entry-form").addEventListener("submit", saveEntry);
$("aa-on").addEventListener("change", () => {
  renderAA();
  if (!$("aa-fields").hidden) $("aa-amount").focus({ preventScroll: true });
});
for (const radio of $("entry-form").querySelectorAll('input[name="entry-type"]')) radio.addEventListener("change", () => renderCategories());
for (const control of $("entry").querySelectorAll("[data-day]")) control.addEventListener("click", () => {
  $("entry-date").value = shiftDay(localDate(), Number(control.dataset.day));
});
for (const control of document.querySelectorAll("[data-close]")) control.addEventListener("click", () => $(control.dataset.close).close());
$("tools-open").addEventListener("click", () => $("tools").showModal());
$("budget-daily").addEventListener("click", () => openTool("budget-dialog"));
for (const control of $("tools").querySelectorAll("[data-tool]")) control.addEventListener("click", () => openTool(control.dataset.tool));
$("budget-month").addEventListener("change", showBudgetAmount);
$("budget-form").addEventListener("submit", event => {
  event.preventDefault();
  operate(event.submitter || $("budget-form").querySelector('[type="submit"]'), async () => {
    const selected = $("budget-month").value;
    const entered = $("budget-amount").value.trim();
    const amount = entered ? amountCents(entered) : null;
    if (!validMonth(selected) || (entered && amount === null)) throw new Error("请选择有效月份，并输入大于 0 的预算金额。");
    await updateState(previous => {
      const budgets = { ...previous.budgets };
      if (amount === null) delete budgets[selected];
      else budgets[selected] = amount;
      return { ...previous, budgets };
    });
    if (restoreMonth(selected) && selected !== month) setRange("month", `${selected}-01`);
    else render();
    $("budget-dialog").close();
    toast("月预算已保存");
  }, message => { $("budget-error").textContent = message; });
});
$("bill-cancel").addEventListener("click", () => resetBillForm());
$("bill-form").addEventListener("submit", event => {
  event.preventDefault();
  operate(event.submitter || $("bill-form").querySelector('[type="submit"]'), async () => {
    const name = $("bill-name").value.trim();
    const day = Number($("bill-day").value);
    const cents = amountCents($("bill-amount").value);
    if (!name || !Number.isInteger(day) || day < 1 || day > 31 || cents === null) throw new Error("请输入名称、有效扣费日和金额。");
    const bill = { id: billEditing || id(), name, day, cents, category: $("bill-category").value };
    await updateState(previous => {
      if (billEditing && !previous.bills.some(item => item.id === billEditing)) throw new Error("这项扣费已被移除。");
      return { ...previous, bills: billEditing ? previous.bills.map(item => item.id === bill.id ? bill : item) : [...previous.bills, bill] };
    });
    resetBillForm();
    renderBills();
    render();
    toast("固定扣费已保存");
  }, message => { $("bill-error").textContent = message; });
});
$("export-json").addEventListener("click", ({ currentTarget }) => operate(currentTarget, downloadBackup, message => { $("backup-error").textContent = message; }));
$("export-csv").addEventListener("click", ({ currentTarget }) => operate(currentTarget, () => {
  download(csv(loadState().entries), `账本-${localDate()}.csv`, "text/csv;charset=utf-8");
}, message => { $("backup-error").textContent = message; }));
$("import-json").addEventListener("click", () => $("backup-file").click());
$("backup-file").addEventListener("change", async ({ target }) => {
  const file = target.files[0];
  target.value = "";
  if (!file) return;
  await operate($("import-json"), async () => {
    let backup;
    try { backup = backupData(JSON.parse(await file.text())); }
    catch { throw new Error("无法识别这份备份，请选择账本导出的 JSON 文件。"); }
    let added = 0;
    await updateState(previous => {
      const next = mergeBackup(previous, backup);
      added = next.entries.length - previous.entries.length;
      return { ...previous, ...next };
    });
    $("backup-error").textContent = "";
    render();
    toast(`已增量导入 ${added} 笔流水`);
  }, message => { $("backup-error").textContent = message; });
});
$("delete-entry").addEventListener("click", () => {
  const editingId = editing;
  askConfirm({ title: "删除这笔流水？", detail: "删除后，预算和统计会重新计算。", label: "删除", back: "entry",
    action: async () => {
      await updateState(previous => ({ ...previous, entries: previous.entries.filter(entry => entry.id !== editingId) }));
      render();
      toast("流水已删除");
    } });
});
$("clear-open").addEventListener("click", () => askConfirm({
  title: "清空本地数据？", detail: "流水、预算和固定扣费都会被删除。请先下载 JSON 备份，以便恢复。" + clearCloudDetail(),
  label: "继续清空", back: "backup", double: true,
  action: async () => {
    await updateState(() => freshState(), true);
    $("storage-error").hidden = true;
    $("category-filter").value = "";
    $("amount-sort").value = "recent";
    setRange("today");
    toast("本地数据已清空");
  },
}));
$("confirm-backup").addEventListener("click", ({ currentTarget }) => operate(currentTarget, downloadBackup,
  message => { $("confirm-error").textContent = message; }));
$("confirm-action").addEventListener("click", ({ currentTarget }) => {
  if (confirmation.double && confirmation.step === 1) {
    confirmation.step = 2;
    $("confirm-title").textContent = "再次确认清空";
    $("confirm-text").textContent = "请确认已备份所需数据。点击「确认清空」将删除当前浏览器中的整个账本。" + clearCloudDetail();
    currentTarget.textContent = "确认清空";
    return;
  }
  operate(currentTarget, async () => {
    await confirmation.action();
    $("confirm").close();
  }, message => { $("confirm-error").textContent = message; });
});

window.addEventListener("storage", event => {
  if (![null, legacyKey, storageKey].includes(event.key)) return;
  try {
    state = loadState();
    $("storage-error").hidden = true;
    render();
    if ($("bills").open) renderBills();
    cloud.schedule();
  } catch {
    $("storage-error").hidden = false;
  }
});
document.addEventListener("visibilitychange", () => {
  if (document.hidden) return;
  if (range.type === "today" || range.type === "week") setRange(range.type);
  else render();
});

if (window.visualViewport) {
  const resizeDrawer = () => {
    const viewport = window.visualViewport;
    if (viewport.scale !== 1) return;
    const covered = Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop);
    $("entry").style.setProperty("--visible-height", `${viewport.height}px`);
    $("entry").style.setProperty("--keyboard-bottom", `${covered}px`);
  };
  window.visualViewport.addEventListener("resize", resizeDrawer);
  window.visualViewport.addEventListener("scroll", resizeDrawer);
  resizeDrawer();
}

if ("serviceWorker" in navigator && location.protocol.startsWith("http")) {
  navigator.serviceWorker.register("./sw.js", { updateViaCache: "none" }).catch(() => {});
}
