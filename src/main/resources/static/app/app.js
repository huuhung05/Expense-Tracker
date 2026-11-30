"use strict";

const byId = (id) => document.getElementById(id);
const authScreen = byId("auth-screen");
const workspace = byId("workspace");
const loginForm = byId("login-form");
const registerForm = byId("register-form");
const categoryForm = byId("category-form");
const budgetForm = byId("budget-form");
const transactionForm = byId("transaction-form");
const budgetPeriod = byId("budget-period");
const sessionKey = "expense-tracker-session";
const currency = new Intl.NumberFormat("vi-VN", { style: "currency", currency: "VND", maximumFractionDigits: 2 });
const percentage = new Intl.NumberFormat("vi-VN", { maximumFractionDigits: 2 });
const typeNames = { INCOME: "Thu", EXPENSE: "Chi" };
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
const easeOut = "cubic-bezier(.2,.75,.25,1)";
const motions = new Map();
const transactionRows = new Map();
const transactionCounts = new Map();
const budgetCards = new Map();

let session = null;
let categories = [];
let editedBudget = null;
let budgetLoad = 0;
let displayedPeriod = "";
let transactionRequest;
let transactionPage = 0;
let countVersion = 0;
let savedRow;
let pendingSavedId;
let navigationMotion;
let chartRevealed = false;
let noticeTimer;

function playMotion(node, frames, duration, options = {}) {
  motions.get(node)?.cancel();
  if (reducedMotion.matches) return;
  const motion = node.animate(frames, { duration, easing: easeOut, ...options });
  motions.set(node, motion);
  const cleanup = () => {
    if (motions.get(node) === motion) motions.delete(node);
  };
  motion.finished.then(cleanup, cleanup);
  return motion;
}

function enter(node, duration = 220, delay = 0) {
  return playMotion(node, [
    { opacity: .55, transform: "translateY(7px)" },
    { opacity: 1, transform: "translateY(0)" },
  ], duration, { delay, fill: "backwards" });
}

const reveals = new IntersectionObserver((entries) => {
  for (const { target, isIntersecting } of entries) {
    if (!isIntersecting) continue;
    reveals.unobserve(target);
    if (target.id === "cash-flow") {
      chartRevealed = true;
      target.querySelectorAll(".cash-track span").forEach((bar, index) => {
        playMotion(bar, [{ transform: "scaleX(0)" }, { transform: bar.style.transform }],
          260, { delay: index * 45, fill: "backwards" });
      });
    } else {
      animateSection(target);
    }
  }
}, { threshold: 0 });

const savedRowReveal = new IntersectionObserver((entries) => {
  if (!entries.some(({ target, isIntersecting }) => target === savedRow && isIntersecting)) return;
  savedRowReveal.disconnect();
  playMotion(savedRow, [
    { opacity: .55, transform: "translateY(-8px)", backgroundColor: "#d7f2e0" },
    { opacity: 1, transform: "translateY(0)", backgroundColor: "#d7f2e0", offset: .4 },
    { opacity: 1, transform: "translateY(0)", backgroundColor: "transparent" },
  ], 520);
}, { threshold: .15 });

reducedMotion.addEventListener("change", ({ matches }) => {
  if (!matches) return;
  for (const motion of motions.values()) motion.cancel();
  savedRowReveal.disconnect();
});

function localDate() {
  const today = new Date();
  const month = String(today.getMonth() + 1).padStart(2, "0");
  const day = String(today.getDate()).padStart(2, "0");
  return `${today.getFullYear()}-${month}-${day}`;
}

function monthIsValid(value) {
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(value) && value >= "2000-01" && value <= "2100-12";
}

function parseAmount(input) {
  const value = input.trim();
  const grouped = /^\d{1,3}(\.\d{3})+(,\d{1,2})?$/.test(value);
  const normalized = (grouped ? value.replaceAll(".", "") : value).replace(",", ".");
  if (!/^\d{1,13}(\.\d{1,2})?$/.test(normalized)) return null;
  const amount = Number(normalized);
  return amount > 0 ? amount : null;
}

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function setNotice(id, message) {
  const node = byId(id);
  node.textContent = message;
  node.hidden = !message;
  if (id === "dashboard-notice") {
    clearTimeout(noticeTimer);
    if (message) noticeTimer = setTimeout(() => setNotice(id, ""), 4200);
  }
}

class ApiError extends Error {
  constructor(status, payload) {
    const fallback = {
      400: "Dữ liệu chưa hợp lệ. Hãy kiểm tra lại các trường trên form.",
      401: "Email hoặc mật khẩu chưa đúng.",
      403: "Bạn không có quyền thực hiện thao tác này.",
      404: "Dữ liệu đã chọn không còn tồn tại.",
      409: "Dữ liệu này đã tồn tại.",
      429: "Bạn đã thử đăng nhập quá nhiều lần. Hãy đợi một phút rồi thử lại.",
    };
    super(payload?.message && status < 500 && ![401, 403, 429].includes(status)
      ? payload.message : fallback[status] || "Máy chủ chưa xử lý được yêu cầu. Hãy thử lại.");
    this.status = status;
    this.details = payload?.details;
  }
}

async function request(path, { method = "GET", body, publicRequest = false, signal } = {}) {
  const active = publicRequest ? null : session;
  if (!publicRequest && !active) throw new DOMException("Session ended", "AbortError");

  const headers = new Headers({ Accept: "application/json" });
  if (body !== undefined) headers.set("Content-Type", "application/json");
  if (active) headers.set("Authorization", `Bearer ${active.token}`);
  const response = await fetch(`../api/${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: signal ?? active?.controller.signal,
  });
  if (active && [401, 403].includes(response.status) && active === session) {
    signOut("Phiên đăng nhập đã hết hạn. Hãy đăng nhập lại.");
    throw new DOMException("Session ended", "AbortError");
  }

  const isJson = response.headers.get("Content-Type")?.includes("json");
  const payload = isJson ? await response.json() : null;
  if (active && active !== session) throw new DOMException("Session ended", "AbortError");
  if (!response.ok) throw new ApiError(response.status, payload);
  return payload;
}

function errorMessage(error) {
  return error instanceof ApiError ? error.message : "Chưa thể kết nối với máy chủ. Hãy thử lại.";
}

function resetErrors(form) {
  const list = form.querySelector("[data-form-errors]");
  list.replaceChildren();
  list.hidden = true;
  form.querySelectorAll("[aria-invalid]").forEach((field) => field.removeAttribute("aria-invalid"));
}

function showErrors(form, errors) {
  resetErrors(form);
  const list = form.querySelector("[data-form-errors]");
  let firstInvalid;
  for (const { field, message } of errors) {
    if (field) {
      field.setAttribute("aria-invalid", "true");
      firstInvalid ??= field;
    }
    list.append(element("li", message));
  }
  list.hidden = false;
  firstInvalid?.focus();
}

function validate(form) {
  const errors = [];
  for (const field of form.querySelectorAll("input, select")) {
    const label = field.labels[0].firstChild.textContent.trim();
    const value = field.value;
    let message = "";
    if (field.required && !value.trim()) message = `Hãy điền hoặc chọn ${label.toLowerCase()}.`;
    else if (field.validity.typeMismatch) message = "Hãy nhập địa chỉ email hợp lệ.";
    else if (field.minLength > 0 && value.length < field.minLength) message = `${label} cần ít nhất ${field.minLength} ký tự.`;
    else if (field.maxLength > 0 && value.length > field.maxLength) message = `${label} được tối đa ${field.maxLength} ký tự.`;
    else if (field.name === "amount" && parseAmount(value) === null) message = `${label} phải lớn hơn 0, tối đa 13 chữ số nguyên và 2 số lẻ.`;
    else if (field.name === "period" && !monthIsValid(value)) message = "Hãy chọn tháng từ 01/2000 đến 12/2100.";
    else if (!field.validity.valid) message = `${label} chưa hợp lệ.`;
    if (message) errors.push({ field, message });
  }
  return errors;
}

function formFailure(form, error) {
  if (error.name === "AbortError") return;
  if (error.details && typeof error.details === "object") {
    const errors = Object.entries(error.details).map(([name, message]) => ({
      field: form.elements.namedItem(["month", "year"].includes(name) ? "period" : name),
      message,
    }));
    if (errors.length) {
      showErrors(form, errors);
      return;
    }
  }
  const conflicts = {
    "register-form": "Email này đã được đăng ký. Hãy đăng nhập hoặc dùng email khác.",
    "category-form": "Đã có danh mục trùng tên và loại. Hãy chọn tên khác.",
    "budget-form": "Danh mục này đã có ngân sách trong tháng đã chọn. Bạn có thể sửa ngân sách hiện có.",
  };
  const message = error.status === 409 && conflicts[form.id] ? conflicts[form.id] : errorMessage(error);
  showErrors(form, [{ message }]);
}

function bindForm(form, submit, pending) {
  const dialog = form.closest("dialog");
  const controls = [form.querySelector('[type="submit"]'), ...(dialog
    ? dialog.querySelectorAll("[data-close]") : [byId("show-login"), byId("show-register")])];
  dialog?.addEventListener("cancel", (event) => {
    if (controls[0].disabled) event.preventDefault();
  });

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (controls[0].disabled) return;
    resetErrors(form);
    const errors = validate(form);
    if (errors.length) {
      showErrors(form, errors);
      return;
    }

    const values = Object.fromEntries(new FormData(form));
    const submitHadFocus = document.activeElement === controls[0];
    controls.forEach((control) => { control.disabled = true; });
    if (pending) {
      pending.textContent = "Đang lưu giao dịch…";
      controls[0].setAttribute("aria-busy", "true");
    }
    try {
      await submit(values);
    } catch (error) {
      formFailure(form, error);
    } finally {
      controls.forEach((control) => { control.disabled = false; });
      if (pending) {
        controls[0].removeAttribute("aria-busy");
        pending.textContent = "";
        if (dialog.open && submitHadFocus && [dialog, document.body].includes(document.activeElement)) {
          controls[0].focus();
        }
      }
    }
  });
}

function showAuthMode(register, notice = "") {
  loginForm.hidden = register;
  registerForm.hidden = !register;
  byId("auth-title").textContent = register ? "Tạo tài khoản" : "Đăng nhập";
  byId("show-login").setAttribute("aria-pressed", String(!register));
  byId("show-register").setAttribute("aria-pressed", String(register));
  resetErrors(loginForm);
  resetErrors(registerForm);
  setNotice("auth-notice", notice);
}

function signIn(account, restore = false) {
  const active = { ...account, controller: new AbortController() };
  session = active;
  const name = account.user.fullName || account.user.email;
  byId("account-name").textContent = name;
  byId("account-initial").textContent = name.charAt(0).toLocaleUpperCase("vi");
  budgetPeriod.value = localDate().slice(0, 7);
  authScreen.hidden = true;
  workspace.classList.add("is-loading-dashboard");
  workspace.hidden = false;
  if (!restore) byId("overview").focus({ preventScroll: true });
  requestAnimationFrame(() => {
    if (active !== session) return;
    workspace.querySelectorAll(".metric").forEach((card, index) => enter(card, 240, index * 45));
    reveals.observe(byId("budgets"));
  });
  Promise.allSettled([loadCategories(), loadBudgets(), loadTransactions(0)]).then(() => {
    if (active !== session) return;
    workspace.classList.remove("is-loading-dashboard");
    for (const id of ["categories", "transactions"]) reveals.observe(byId(id));
    if (["#budgets", "#categories", "#transactions"].includes(location.hash)) {
      byId(location.hash.slice(1)).scrollIntoView();
      updateNavigation(true);
    }
  });
  warmTransactionCounts();
}

function signOut(notice = "") {
  session?.controller.abort();
  transactionRequest?.abort();
  countVersion++;
  session = null;
  sessionStorage.removeItem(sessionKey);
  categories = [];
  editedBudget = null;
  document.querySelectorAll("dialog[open]").forEach((dialog) => dialog.close());
  for (const id of ["budget-list", "category-list", "transaction-list"]) byId(id).replaceChildren();
  budgetCards.clear();
  transactionRows.clear();
  transactionCounts.clear();
  byId("transaction-filter").value = "";
  byId("transaction-sort").value = "id-desc";
  byId("transaction-table").hidden = true;
  byId("transaction-pages").hidden = true;
  byId("budget-announcement").textContent = "";
  displayedPeriod = "";
  chartRevealed = false;
  reveals.disconnect();
  savedRowReveal.disconnect();
  savedRow = null;
  pendingSavedId = null;
  for (const motion of motions.values()) motion.cancel();
  setNotice("dashboard-notice", "");
  setNotice("period-error", "");
  workspace.hidden = true;
  authScreen.hidden = false;
  loginForm.reset();
  registerForm.reset();
  showAuthMode(false, notice);
  history.replaceState(null, "", location.pathname + location.search);
  updateNavigation();
  byId("auth-title").focus();
}

function updateNavigation(animate = false) {
  const hash = location.hash || "#overview";
  document.querySelectorAll(".sidebar-nav a").forEach((link) => {
    if (link.hash === hash) link.setAttribute("aria-current", "location");
    else link.removeAttribute("aria-current");
  });
  const destination = byId(hash.slice(1));
  if (!animate || workspace.hidden || !destination?.matches(".dashboard, .dashboard-grid > .panel")) return;
  if (workspace.classList.contains("is-loading-dashboard") && ["categories", "transactions"].includes(destination.id)) return;
  destination.focus({ preventScroll: true });
  reveals.unobserve(destination);
  navigationMotion?.cancel();
  navigationMotion = animateSection(destination);
}

function animateSection(section) {
  return enter(section.firstElementChild);
}

function fillCategories(form, type, hint, selectedId) {
  const select = form.elements.categoryId;
  const choices = categories.filter((category) => category.type === type);
  select.replaceChildren(new Option("Chọn danh mục", ""), ...choices.map((category) => new Option(category.name, category.id)));
  if (choices.some(({ id }) => String(id) === String(selectedId))) select.value = String(selectedId);
  byId(hint).hidden = choices.length > 0;
}

function typeTag(type) {
  return element("span", typeNames[type], `tag ${type === "INCOME" ? "income" : "expense"}`);
}

async function loadCategories() {
  const status = byId("categories-state");
  status.textContent = "Đang tải danh mục…";
  try {
    categories = await request("categories");
    const items = categories.map((category) => {
      const row = element("li");
      row.append(element("span", category.name), typeTag(category.type));
      return row;
    });
    byId("category-list").replaceChildren(...items);
    status.textContent = items.length ? "" : "Bạn chưa có danh mục. Hãy tạo danh mục thu hoặc chi để thêm giao dịch.";
    if (byId("budget-dialog").open) {
      fillCategories(budgetForm, "EXPENSE", "budget-category-hint", budgetForm.elements.categoryId.value);
    }
    if (byId("transaction-dialog").open) {
      fillCategories(transactionForm, transactionForm.elements.type.value, "transaction-category-hint", transactionForm.elements.categoryId.value);
    }
  } catch (error) {
    if (error.name !== "AbortError") status.textContent = errorMessage(error);
  }
}

function setMoney(node, value, animate = false) {
  const text = value == null ? "—" : currency.format(value);
  if (text !== node.textContent) {
    node.textContent = text;
    if (animate) enter(node, 240);
  }
  node.classList.toggle("negative", value < 0);
}

function renderSummary(budgets, animate) {
  const fields = { "summary-limit": "limitAmount", "summary-spent": "spentAmount", "summary-remaining": "remainingAmount" };
  for (const [id, field] of Object.entries(fields)) {
    const cents = budgets?.reduce((sum, budget) => sum + Math.round(budget[field] * 100), 0);
    setMoney(byId(id), cents == null ? null : cents / 100, animate);
  }
}

function setBar(bar, scale, animate) {
  const transform = `scaleX(${scale})`;
  if (bar.style.transform === transform) return;
  bar.classList.toggle("is-updating", Boolean(animate));
  if (!animate) motions.get(bar)?.cancel();
  bar.style.transform = transform;
}

function renderCashFlow(report, animate) {
  setMoney(byId("monthly-balance"), report?.netSavings, animate);
  setMoney(byId("monthly-income"), report?.totalIncome);
  setMoney(byId("monthly-expense"), report?.totalExpense);
  const max = Math.max(report?.totalIncome ?? 0, report?.totalExpense ?? 0, 1);
  setBar(byId("income-bar"), (report?.totalIncome ?? 0) / max, animate);
  setBar(byId("expense-bar"), (report?.totalExpense ?? 0) / max, animate);
  if (report && !chartRevealed) reveals.observe(byId("cash-flow"));
}

function createBudgetCard() {
  const card = element("li", undefined, "budget-card");
  const heading = element("div", undefined, "budget-card-heading");
  const actions = element("div", undefined, "budget-card-actions");
  const title = element("h3");
  const tag = element("span");
  const edit = element("button", "Sửa", "text-button");
  edit.type = "button";
  actions.append(tag, edit);
  heading.append(title, actions);

  const progress = element("div", undefined, "budget-progress");
  progress.setAttribute("role", "progressbar");
  const bar = element("span");
  progress.append(bar);
  const amounts = element("dl", undefined, "budget-amounts");
  const values = ["Hạn mức", "Đã chi", "Còn lại"].map((label) => {
    const item = element("div");
    const value = element("dd");
    item.append(element("dt", label), value);
    amounts.append(item);
    return value;
  });
  card.append(heading, progress, amounts);
  const view = { card, title, tag, edit, progress, bar, values, budget: null };
  edit.addEventListener("click", () => openBudget(view.budget));
  return view;
}

function renderBudgets(budgets, savedCategory) {
  const list = byId("budget-list");
  const nextCards = new Map();
  let cursor = list.firstElementChild;
  for (const budget of budgets) {
    const view = budgetCards.get(budget.id) ?? createBudgetCard();
    const { card, title, tag, edit, progress, bar, values } = view;
    const atLimit = Number(budget.remainingAmount) === 0;
    const highlight = view.budget && savedCategory === budget.categoryId;
    const crossed = highlight && !view.budget.exceeded && budget.exceeded;
    const usage = Math.max(0, Math.min(100, Number(budget.usagePercentage)));
    setBar(bar, usage / 100, highlight && !reducedMotion.matches);
    card.classList.toggle("is-exceeded", budget.exceeded);
    title.textContent = budget.categoryName;
    tag.textContent = budget.exceeded ? "Vượt ngân sách" : atLimit ? "Đã dùng hết" : "Trong hạn mức";
    tag.className = `tag ${budget.exceeded ? "exceeded" : atLimit ? "at-limit" : "within"}`;
    edit.setAttribute("aria-label", `Sửa ngân sách ${budget.categoryName}`);
    progress.setAttribute("aria-label", `Ngân sách ${budget.categoryName}`);
    progress.setAttribute("aria-valuenow", usage);
    progress.setAttribute("aria-valuetext", `Đã dùng ${percentage.format(budget.usagePercentage)}%`);
    [budget.limitAmount, budget.spentAmount, budget.remainingAmount].forEach((amount, index) => {
      setMoney(values[index], amount, highlight);
    });
    if (crossed) {
      byId("budget-announcement").textContent = `Vượt ngân sách: ${budget.categoryName}`;
      playMotion(tag, [
        { opacity: 0, transform: "translateY(4px)" },
        { opacity: 1, transform: "translateY(0)" },
      ], 220, { delay: 180, fill: "backwards" });
    }
    view.budget = budget;
    nextCards.set(budget.id, view);
    if (card === cursor) cursor = cursor.nextElementSibling;
    else list.insertBefore(card, cursor);
  }
  for (const [id, { card }] of budgetCards) {
    if (!nextCards.has(id)) card.remove();
  }
  budgetCards.clear();
  for (const [id, view] of nextCards) budgetCards.set(id, view);
}

async function loadBudgets(saved) {
  const current = ++budgetLoad;
  const period = budgetPeriod.value;
  const status = byId("budgets-state");
  if (period !== displayedPeriod || !monthIsValid(period)) {
    displayedPeriod = "";
    renderBudgets([]);
    renderSummary(null);
    renderCashFlow(null);
    setNotice("cash-flow-state", "");
    status.textContent = "Đang tải ngân sách…";
  }
  if (!monthIsValid(period)) {
    status.textContent = "Chọn tháng để xem ngân sách.";
    setNotice("period-error", "Hãy chọn tháng ngân sách từ 01/2000 đến 12/2100.");
    return;
  }
  setNotice("period-error", "");
  const [year, month] = period.split("-");
  const query = new URLSearchParams({ year, month });
  const [budgetResult, reportResult] = await Promise.allSettled([
    request(`budgets?${query}`),
    request(`reports/monthly-summary?${query}`),
  ]);
  if (current !== budgetLoad || !session) return;
  const samePeriodSave = saved?.transactionDate.slice(0, 7) === period;
  if (reportResult.status === "fulfilled") {
    renderCashFlow(reportResult.value, samePeriodSave && chartRevealed && !reducedMotion.matches);
    setNotice("cash-flow-state", "");
  } else if (reportResult.reason.name !== "AbortError") {
    setNotice("cash-flow-state", errorMessage(reportResult.reason));
  }
  if (budgetResult.status === "fulfilled") {
    const budgets = budgetResult.value;
    renderSummary(budgets, samePeriodSave);
    renderBudgets(budgets, samePeriodSave && saved.type === "EXPENSE" ? saved.categoryId : undefined);
    status.textContent = budgets.length ? "" : `Chưa có ngân sách cho tháng ${month}/${year}.`;
  } else if (budgetResult.reason.name !== "AbortError") {
    status.textContent = errorMessage(budgetResult.reason);
  }
  displayedPeriod = period;
}

function transactionRow(transaction) {
  const row = element("tr");
  row.dataset.id = transaction.id;
  const description = element("td");
  description.append(element("strong", transaction.categoryName));
  if (transaction.description) description.append(element("small", transaction.description, "transaction-note"));
  const type = element("td");
  type.append(typeTag(transaction.type));
  const date = transaction.transactionDate.split("-").reverse().join("/");
  const isIncome = transaction.type === "INCOME";
  const amount = `${isIncome ? "+" : "−"}${currency.format(transaction.amount)}`;
  row.append(description, type, element("td", date), element("td", amount, isIncome ? "income-amount" : undefined));
  return row;
}

function showTransactionCount() {
  const type = byId("transaction-filter").value;
  const total = transactionCounts.get(type);
  const count = byId("transaction-count");
  const message = Number.isFinite(total) ? `${total.toLocaleString("vi-VN")} giao dịch` : "Đang đếm giao dịch…";
  if (count.textContent !== message) count.textContent = message;
}

const pageTotal = (response, key) => response.page?.[key] ?? response[key];

function updateTransactionCount(type, total) {
  transactionCounts.set(type, total);
  const all = transactionCounts.get("");
  const knownType = type || (transactionCounts.has("INCOME") ? "INCOME" : "EXPENSE");
  const knownCount = transactionCounts.get(knownType);
  if (all >= knownCount) {
    transactionCounts.set(knownType === "INCOME" ? "EXPENSE" : "INCOME", all - knownCount);
  }
  showTransactionCount();
}

async function warmTransactionCounts() {
  const version = countVersion;
  try {
    const response = await request("transactions?type=INCOME&size=1&sortBy=id");
    if (version === countVersion) updateTransactionCount("INCOME", pageTotal(response, "totalElements"));
  } catch {
    // The selected page still supplies an authoritative count if this prefetch fails.
  }
}

function renderTransactionRows(transactions, animate) {
  const list = byId("transaction-list");
  const rows = transactions.map((transaction) => {
    const id = String(transaction.id);
    const previous = transactionRows.get(id);
    const signature = JSON.stringify(transaction);
    const row = previous?.signature === signature ? previous.row : transactionRow(transaction);
    transactionRows.delete(id);
    transactionRows.set(id, { row, signature });
    return row;
  });
  while (transactionRows.size > 60) transactionRows.delete(transactionRows.keys().next().value);

  const previousRows = [...list.children];
  const wanted = new Set(rows);
  if (previousRows.length === rows.length && rows.every((row, index) => row === previousRows[index])) return;
  const previousTop = new Map();
  const bounds = animate && !reducedMotion.matches && previousRows.length && rows.length
    ? list.getBoundingClientRect() : null;
  const inView = bounds && bounds.bottom > 0 && bounds.top < innerHeight;
  if (inView) {
    for (const row of previousRows) {
      if (!wanted.has(row)) continue;
      previousTop.set(row, row.getBoundingClientRect().top);
    }
  }

  for (const row of previousRows) {
    if (previousTop.has(row) || !wanted.has(row)) motions.get(row)?.cancel();
    if (!wanted.has(row)) row.remove();
  }
  let cursor = list.firstElementChild;
  for (const row of rows) {
    if (row === cursor) cursor = cursor.nextElementSibling;
    else list.insertBefore(row, cursor);
  }
  if (!inView) return;
  const changes = [];
  for (const row of rows) {
    if (row.dataset.id === pendingSavedId) continue;
    const rect = row.getBoundingClientRect();
    if (rect.bottom <= 0 || rect.top >= innerHeight) continue;
    const top = previousTop.get(row);
    const delta = top == null ? null : top - rect.top;
    if (delta == null || Math.abs(delta) >= 1) changes.push([row, delta]);
    if (changes.length === 8) break;
  }
  for (const [row, delta] of changes) {
    if (delta == null) enter(row, 200);
    else {
      const travel = Math.max(-120, Math.min(120, delta));
      playMotion(row, [{ transform: `translateY(${travel}px)` }, { transform: "translateY(0)" }], 220);
    }
  }
}

async function loadTransactions(page, animate = false) {
  transactionRequest?.abort();
  const current = new AbortController();
  transactionRequest = current;
  const status = byId("transactions-state");
  const previous = byId("previous-page");
  const next = byId("next-page");
  const table = byId("transaction-table");
  const type = byId("transaction-filter").value;
  const [sortBy, sortDir] = byId("transaction-sort").value.split("-");
  const query = new URLSearchParams({ page, size: 10, sortBy, sortDir });
  if (type) query.set("type", type);
  showTransactionCount();
  table.setAttribute("aria-busy", "true");
  if (table.hidden) status.textContent = "Đang tải giao dịch…";
  try {
    const response = await request(`transactions?${query}`, { signal: current.signal });
    if (current.signal.aborted) return;
    const totalPages = pageTotal(response, "totalPages");
    updateTransactionCount(type, pageTotal(response, "totalElements"));
    transactionPage = page;
    renderTransactionRows(response.content, animate);
    const hasRows = response.content.length > 0;
    table.hidden = !hasRows;
    byId("transaction-pages").hidden = !(totalPages > 1);
    byId("page-label").textContent = `Trang ${page + 1} / ${totalPages}`;
    previous.setAttribute("aria-disabled", page <= 0);
    next.setAttribute("aria-disabled", page + 1 >= totalPages);
    status.textContent = hasRows ? "" : "Không có giao dịch phù hợp.";
    if (savedRow && !savedRow.isConnected) {
      savedRowReveal.disconnect();
      savedRow = null;
    }
    const newRow = transactionRows.get(pendingSavedId)?.row;
    if (newRow?.isConnected) {
      savedRowReveal.disconnect();
      savedRow = newRow;
      pendingSavedId = null;
      if (!reducedMotion.matches) savedRowReveal.observe(savedRow);
    }
  } catch (error) {
    if (!current.signal.aborted && error.name !== "AbortError") status.textContent = errorMessage(error);
  } finally {
    if (current === transactionRequest) table.removeAttribute("aria-busy");
  }
}

function prepareDialog(form) {
  form.reset();
  resetErrors(form);
  setNotice("dashboard-notice", "");
  return form.closest("dialog");
}

function openBudget(budget = null) {
  editedBudget = budget;
  const dialog = prepareDialog(budgetForm);
  byId("budget-title").textContent = budget ? "Sửa ngân sách" : "Đặt ngân sách";
  fillCategories(budgetForm, "EXPENSE", "budget-category-hint", budget?.categoryId);
  const period = monthIsValid(budgetPeriod.value) ? budgetPeriod.value : localDate().slice(0, 7);
  budgetForm.elements.period.value = budget ? `${budget.year}-${String(budget.month).padStart(2, "0")}` : period;
  if (budget) budgetForm.elements.amount.value = budget.limitAmount;
  dialog.showModal();
}

byId("show-login").addEventListener("click", () => showAuthMode(false));
byId("show-register").addEventListener("click", () => showAuthMode(true));
byId("logout").addEventListener("click", () => signOut("Bạn đã đăng xuất."));
byId("new-category").addEventListener("click", () => prepareDialog(categoryForm).showModal());
byId("new-budget").addEventListener("click", () => openBudget());
byId("new-transaction").addEventListener("click", () => {
  const dialog = prepareDialog(transactionForm);
  fillCategories(transactionForm, transactionForm.elements.type.value, "transaction-category-hint");
  transactionForm.elements.transactionDate.value = localDate();
  dialog.showModal();
});
transactionForm.elements.type.addEventListener("change", () => {
  fillCategories(transactionForm, transactionForm.elements.type.value, "transaction-category-hint");
});
document.querySelectorAll("[data-close]").forEach((button) => {
  button.addEventListener("click", () => button.closest("dialog").close());
});
budgetPeriod.addEventListener("change", () => loadBudgets());
for (const id of ["transaction-filter", "transaction-sort"]) {
  byId(id).addEventListener("change", () => loadTransactions(0, true));
}
for (const [id, delta] of [["previous-page", -1], ["next-page", 1]]) {
  byId(id).addEventListener("click", (event) => {
    if (event.currentTarget.getAttribute("aria-disabled") === "true" ||
        byId("transaction-table").hasAttribute("aria-busy")) return;
    loadTransactions(transactionPage + delta);
  });
}
window.addEventListener("hashchange", () => updateNavigation(true));
workspace.querySelectorAll(".sidebar a").forEach((link) => {
  link.addEventListener("click", (event) => {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    if (link.hash === location.hash) updateNavigation(true);
  });
});
document.addEventListener("click", (event) => {
  const button = event.target.closest("button");
  if (!button || event.detail !== 0 || button.getAttribute("aria-disabled") === "true") return;
  playMotion(button, [{ transform: "scale(.97)" }, { transform: "none" }], 140);
}, { capture: true });
updateNavigation();

bindForm(registerForm, async ({ fullName, email, password }) => {
  const user = await request("auth/register", { method: "POST", publicRequest: true, body: { fullName: fullName.trim(), email: email.trim(), password } });
  registerForm.reset();
  loginForm.reset();
  loginForm.elements.email.value = user.email;
  showAuthMode(false, "Đã tạo tài khoản. Hãy đăng nhập để bắt đầu.");
  loginForm.elements.password.focus();
});

bindForm(loginForm, async ({ email, password }) => {
  const { token, user } = await request("auth/login", { method: "POST", publicRequest: true, body: { email: email.trim(), password } });
  const account = { token, user };
  sessionStorage.setItem(sessionKey, JSON.stringify(account));
  loginForm.reset();
  registerForm.reset();
  signIn(account);
});

bindForm(categoryForm, async ({ name, type }) => {
  await request("categories", { method: "POST", body: { name: name.trim(), type } });
  byId("category-dialog").close();
  setNotice("dashboard-notice", "Đã lưu danh mục.");
  await loadCategories();
});

bindForm(budgetForm, async ({ categoryId, period, amount }) => {
  const [year, month] = period.split("-").map(Number);
  const body = { categoryId: Number(categoryId), year, month, amount: parseAmount(amount) };
  if (editedBudget) await request(`budgets/${editedBudget.id}`, { method: "PUT", body });
  else await request("budgets", { method: "POST", body });
  byId("budget-dialog").close();
  budgetPeriod.value = period;
  setNotice("dashboard-notice", "Đã lưu ngân sách.");
  await loadBudgets();
});

bindForm(transactionForm, async ({ type, categoryId, amount, transactionDate, description }) => {
  const body = { type, categoryId: Number(categoryId), amount: parseAmount(amount), transactionDate, description: description.trim() || null };
  const saved = await request("transactions", { method: "POST", body });
  countVersion++;
  for (const key of ["", saved.type]) {
    const total = transactionCounts.get(key);
    if (Number.isFinite(total)) transactionCounts.set(key, total + 1);
  }
  pendingSavedId = String(saved.id);
  savedRowReveal.disconnect();
  if (savedRow) motions.get(savedRow)?.cancel();
  savedRow = null;
  byId("transaction-dialog").close();
  byId("budget-announcement").textContent = "";
  setNotice("dashboard-notice", "Đã lưu giao dịch.");
  enter(byId("dashboard-notice"), 240);
  loadTransactions(0, true);
  loadBudgets(saved);
  if (!transactionCounts.has("INCOME")) warmTransactionCounts();
}, byId("transaction-pending"));

try {
  const saved = JSON.parse(sessionStorage.getItem(sessionKey));
  if (typeof saved?.token === "string" && saved.user?.email) signIn(saved, true);
} catch {
  sessionStorage.removeItem(sessionKey);
}
