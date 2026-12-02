"use strict";

const ledgerData = (() => {
  const maxCents = 99_999_999_999;
  const categories = {
    expense: ["餐饮", "水电", "日常"],
    income: ["生活费", "兼职", "其他"],
  };
  const legacy = {
    expense: {
      吃喝: "餐饮", 购物: "日常", 日用: "日常", 出行: "日常", 娱乐: "日常", 其他: "日常",
      交通: "日常", 住房: "日常", 医疗: "日常", 学习: "日常",
    },
    income: { 工资: "其他", 奖金: "其他", 利息: "其他" },
  };
  const formatter = new Intl.NumberFormat("zh-CN", { style: "currency", currency: "CNY", currencyDisplay: "narrowSymbol" });
  const money = cents => formatter.format(cents / 100);
  const pad = value => String(value).padStart(2, "0");
  const dayMs = 86_400_000;

  function localDate(date = new Date()) {
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  }

  const currentMonth = () => localDate().slice(0, 7);
  const utc = value => new Date(`${value}T00:00:00Z`);
  const isoDay = date => date.toISOString().slice(0, 10);
  const shiftDay = (value, step) => isoDay(new Date(utc(value).getTime() + step * dayMs));
  const weekStart = day => shiftDay(day, -(utc(day).getUTCDay() + 6) % 7);
  const daysInMonth = month => {
    const date = utc(`${month}-01`);
    date.setUTCMonth(date.getUTCMonth() + 1, 0);
    return date.getUTCDate();
  };
  function shiftMonth(month, step) {
    const date = utc(`${month}-01`);
    date.setUTCMonth(date.getUTCMonth() + step);
    return isoDay(date).slice(0, 7);
  }
  const validMonth = value => typeof value === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(value) && value >= "1900-01";
  function validDate(value) {
    return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) && validMonth(value.slice(0, 7))
      && Number.isFinite(utc(value).getTime()) && isoDay(utc(value)) === value;
  }
  const validCents = cents => Number.isSafeInteger(cents) && cents > 0 && cents <= maxCents;
  const validId = id => typeof id === "string" && id.length > 0 && id.length <= 120;
  const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
  const nonnegative = value => Number.isSafeInteger(value) && value >= 0;
  const id = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), value => value.toString(16).padStart(2, "0")).join("");
  const categoryFor = (type, category) => Object.hasOwn(legacy[type], category) ? legacy[type][category] : category;
  const billDate = (bill, month) => `${month}-${pad(Math.min(bill.day, daysInMonth(month)))}`;
  const actualExpense = entry => entry.type === "expense" ? entry.cents - (entry.aaRecovered ? entry.aaCents : 0) : 0;
  const totalExpense = entries => entries.reduce((total, entry) => total + actualExpense(entry), 0);
  const totalIncome = entries => entries.reduce((total, entry) => total + (entry.type === "income" ? entry.cents : 0), 0);

  function amountCents(raw, arithmetic = false) {
    const input = raw.normalize("NFKC").trim().replaceAll("−", "-").replaceAll("×", "*").replaceAll("÷", "/");
    const numberPattern = "(?:[0-9]+(?:\\.[0-9]*)?|\\.[0-9]+)";
    if (!new RegExp(`^${numberPattern}${arithmetic ? `(?:\\s*[+*/-]\\s*${numberPattern})*` : ""}$`).test(input)) return null;
    const parts = input.match(new RegExp(`${numberPattern}|[+*/-]`, "g"));
    let term = Number(parts[0]);
    let sum = 0;
    for (let index = 1; index < parts.length; index += 2) {
      const value = Number(parts[index + 1]);
      const operator = parts[index];
      if (operator === "*") term *= value;
      else if (operator === "/") term /= value;
      else {
        sum += term;
        term = operator === "-" ? -value : value;
      }
      if (!Number.isFinite(term) || !Number.isFinite(sum)) return null;
    }
    const rounded = Math.round(Number(((sum + term) * 100).toPrecision(15)));
    return validCents(rounded) ? rounded : null;
  }

  function readEntries(items) {
    if (!Array.isArray(items)) throw new Error("缺少流水列表。");
    const used = new Set();
    return items.map(entry => {
      if (!record(entry) || !Object.hasOwn(categories, entry.type) || !validId(entry.id) || used.has(entry.id)
        || !validDate(entry.date) || !validCents(entry.cents) || typeof entry.category !== "string"
        || !categories[entry.type].includes(categoryFor(entry.type, entry.category))
        || typeof entry.note !== "string" || entry.note.length > 100) {
        throw new Error("备份包含无效或重复的流水。");
      }
      const { id, type, date, cents, category, note } = entry;
      const result = { id, type, date, cents, category, note };
      if (entry.aaCents !== undefined || entry.aaRecovered !== undefined) {
        if (type !== "expense" || !validCents(entry.aaCents) || entry.aaCents > cents
          || (entry.aaRecovered !== undefined && typeof entry.aaRecovered !== "boolean")) throw new Error("AA 流水金额无效。");
        result.aaCents = entry.aaCents;
        result.aaRecovered = Boolean(entry.aaRecovered);
      }
      if (entry.billId !== undefined || entry.billMonth !== undefined) {
        if (!validId(entry.billId) || !validMonth(entry.billMonth)) throw new Error("扣费流水无效。");
        result.billId = entry.billId;
        result.billMonth = entry.billMonth;
      }
      used.add(id);
      return result;
    });
  }

  function readBudgets(budgets) {
    if (!record(budgets) || Object.entries(budgets).some(([month, amount]) => !validMonth(month) || !validCents(amount))) {
      throw new Error("备份包含无效月预算。");
    }
    return { ...budgets };
  }

  function readBills(bills) {
    if (!Array.isArray(bills)) throw new Error("备份的固定扣费格式无效。");
    const used = new Set();
    return bills.map(bill => {
      if (!record(bill) || !validId(bill.id) || used.has(bill.id) || typeof bill.name !== "string"
        || !bill.name.trim() || bill.name.length > 40 || !Number.isInteger(bill.day) || bill.day < 1 || bill.day > 31
        || !validCents(bill.cents) || typeof bill.category !== "string"
        || !categories.expense.includes(categoryFor("expense", bill.category))) throw new Error("备份包含无效固定扣费。");
      const { id, name, day, cents, category } = bill;
      used.add(id);
      return { id, name, day, cents, category };
    });
  }

  function backupData(backup) {
    if (backup?.format !== "riyong-ledger" || ![1, 2].includes(backup.version)) throw new Error("请选择账本导出的 JSON 备份。");
    const entries = readEntries(backup.entries);
    return backup.version === 1 ? { entries, budgets: {}, bills: [] }
      : { entries, budgets: readBudgets(backup.budgets), bills: readBills(backup.bills) };
  }

  function freshState(now = Date.now(), entries = []) {
    return { entries, budgets: {}, bills: [], lastCategory: {}, since: now, lastBackup: 0, added: 0 };
  }

  function readState(data) {
    if (!record(data) || !nonnegative(data.since) || !nonnegative(data.lastBackup)
      || !nonnegative(data.added) || !record(data.lastCategory)) throw new Error("账本格式无效。");
    const lastCategory = {};
    for (const type of Object.keys(categories)) {
      const saved = data.lastCategory[type];
      if (typeof saved !== "string") continue;
      const category = categoryFor(type, saved);
      if (categories[type].includes(category)) lastCategory[type] = category;
    }
    return { ...freshState(data.since, readEntries(data.entries)), budgets: readBudgets(data.budgets), bills: readBills(data.bills),
      lastCategory, lastBackup: data.lastBackup, added: data.added };
  }

  function budgetFor(state, month, today, draftExpense = 0) {
    const entries = state.entries.filter(entry => entry.date.startsWith(month) && entry.date <= today);
    const limit = state.budgets[month];
    const expense = totalExpense(entries);
    const balance = (limit ?? totalIncome(entries)) - expense;
    const remaining = balance - draftExpense;
    // Without a budget, the tank starts half full. Use at least ¥100 to scale its temporary drop.
    const ratio = limit ? remaining / limit : .5 * (1 - draftExpense / Math.max(balance, 10_000));
    const days = today.startsWith(month) ? daysInMonth(month) - Number(today.slice(-2)) + 1 : 0;
    return { limit, remaining, days, ratio: Math.min(1, Math.max(0, ratio)),
      daily: limit && days ? Math.max(0, remaining) / days : null,
      tone: limit && remaining < 0 ? "over" : limit && remaining / limit < .2 ? "low" : "normal" };
  }

  function backupDue(state, now = Date.now()) {
    return state.added >= 30 || now - (state.lastBackup || state.since) > 30 * dayMs;
  }

  function mergeBackup(state, backup) {
    const existing = new Set(state.entries.map(entry => entry.id));
    const payments = new Set(state.entries.filter(entry => entry.billId).map(entry => JSON.stringify([entry.billId, entry.billMonth])));
    const added = [];
    for (const entry of backup.entries) {
      const payment = entry.billId ? JSON.stringify([entry.billId, entry.billMonth]) : null;
      if (existing.has(entry.id) || (payment && payments.has(payment))) continue;
      added.push(entry);
      if (payment) payments.add(payment);
    }
    const ruleIds = new Set(state.bills.map(bill => bill.id));
    return { entries: [...state.entries, ...added], budgets: { ...backup.budgets, ...state.budgets },
      bills: [...state.bills, ...backup.bills.filter(bill => !ruleIds.has(bill.id))], added: state.added + added.length };
  }

  function csv(entries) {
    const cell = value => '"' + String(value).replaceAll('"', '""') + '"';
    const note = value => /^[\s\u0000-\u001f]*[=+\-@]/u.test(value) || /^[\t\r\n]/.test(value) ? "'" + value : value;
    const rows = [["日期", "类型", "分类", "金额（元）", "实际支出（元）", "AA 待收回（元）", "备注"]];
    for (const entry of entries) {
      rows.push([entry.date, entry.type === "income" ? "收入" : "支出", categoryFor(entry.type, entry.category),
        (entry.cents / 100).toFixed(2), (actualExpense(entry) / 100).toFixed(2),
        ((entry.aaRecovered ? 0 : entry.aaCents || 0) / 100).toFixed(2), note(entry.note)]);
    }
    return "\ufeff" + rows.map(row => row.map(cell).join(",")).join("\r\n");
  }

  return { categories, localDate, currentMonth, utc, shiftDay, shiftMonth, weekStart, daysInMonth, validMonth, validDate,
    money, id, categoryFor, billDate, actualExpense, totalExpense, totalIncome, amountCents, readEntries, readState,
    freshState, backupData, budgetFor, backupDue, mergeBackup, csv };
})();

if (typeof module !== "undefined") module.exports = ledgerData;
