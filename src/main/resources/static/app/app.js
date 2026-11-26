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

let session = null;
let categories = [];
let editedBudget = null;
let budgetLoad = 0;
let transactionLoad = 0;
let transactionPage = 0;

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

async function request(path, { method = "GET", body, publicRequest = false } = {}) {
  const active = publicRequest ? null : session;
  if (!publicRequest && !active) throw new DOMException("Session ended", "AbortError");

  const headers = new Headers({ Accept: "application/json" });
  if (body !== undefined) headers.set("Content-Type", "application/json");
  if (active) headers.set("Authorization", `Bearer ${active.token}`);
  const response = await fetch(`../api/${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: active?.controller.signal,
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

function bindForm(form, submit) {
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
    controls.forEach((control) => { control.disabled = true; });
    try {
      await submit(values);
    } catch (error) {
      formFailure(form, error);
    } finally {
      controls.forEach((control) => { control.disabled = false; });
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

function signIn(account) {
  session = { ...account, controller: new AbortController() };
  const name = account.user.fullName || account.user.email;
  byId("account-name").textContent = name;
  byId("account-initial").textContent = name.charAt(0).toLocaleUpperCase("vi");
  budgetPeriod.value = localDate().slice(0, 7);
  authScreen.hidden = true;
  workspace.hidden = false;
  byId("overview").focus({ preventScroll: true });
  loadCategories();
  loadBudgets();
  loadTransactions(0);
}

function signOut(notice = "") {
  session?.controller.abort();
  session = null;
  sessionStorage.removeItem(sessionKey);
  categories = [];
  editedBudget = null;
  document.querySelectorAll("dialog[open]").forEach((dialog) => dialog.close());
  for (const id of ["budget-list", "category-list", "transaction-list"]) byId(id).replaceChildren();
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

function updateNavigation() {
  const hash = location.hash || "#overview";
  document.querySelectorAll(".sidebar-nav a").forEach((link) => {
    if (link.hash === hash) link.setAttribute("aria-current", "location");
    else link.removeAttribute("aria-current");
  });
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

function renderSummary(budgets) {
  const fields = { "summary-limit": "limitAmount", "summary-spent": "spentAmount", "summary-remaining": "remainingAmount" };
  for (const [id, field] of Object.entries(fields)) {
    const cents = budgets?.reduce((sum, budget) => sum + Math.round(budget[field] * 100), 0) ?? 0;
    const total = cents / 100;
    byId(id).textContent = budgets ? currency.format(total) : "—";
    byId(id).classList.toggle("negative", total < 0);
  }
}

function budgetCard(budget) {
  const card = element("li", undefined, "budget-card");
  card.classList.toggle("is-exceeded", budget.exceeded);
  const heading = element("div", undefined, "budget-card-heading");
  const actions = element("div", undefined, "budget-card-actions");
  const atLimit = Number(budget.remainingAmount) === 0;
  const state = budget.exceeded ? "Vượt ngân sách" : atLimit ? "Đã dùng hết" : "Trong hạn mức";
  const variant = budget.exceeded ? "exceeded" : atLimit ? "at-limit" : "within";
  const edit = element("button", "Sửa", "text-button");
  edit.type = "button";
  edit.setAttribute("aria-label", `Sửa ngân sách ${budget.categoryName}`);
  edit.addEventListener("click", () => openBudget(budget));
  actions.append(element("span", state, `tag ${variant}`), edit);
  heading.append(element("h3", budget.categoryName), actions);

  const progress = element("progress");
  progress.max = 100;
  progress.value = Math.min(100, budget.usagePercentage);
  progress.setAttribute("aria-label", `Đã dùng ${percentage.format(budget.usagePercentage)}% ngân sách ${budget.categoryName}`);
  const amounts = element("dl", undefined, "budget-amounts");
  for (const [label, value] of [["Hạn mức", budget.limitAmount], ["Đã chi", budget.spentAmount], ["Còn lại", budget.remainingAmount]]) {
    const item = element("div");
    item.append(element("dt", label), element("dd", currency.format(value), value < 0 ? "negative" : undefined));
    amounts.append(item);
  }
  card.append(heading, progress, amounts);
  return card;
}

async function loadBudgets() {
  const current = ++budgetLoad;
  const period = budgetPeriod.value;
  const status = byId("budgets-state");
  byId("budget-list").replaceChildren();
  renderSummary(null);
  if (!monthIsValid(period)) {
    status.textContent = "Chọn tháng để xem ngân sách.";
    setNotice("period-error", "Hãy chọn tháng ngân sách từ 01/2000 đến 12/2100.");
    return;
  }
  setNotice("period-error", "");
  status.textContent = "Đang tải ngân sách…";
  const [year, month] = period.split("-");
  try {
    const budgets = await request(`budgets?${new URLSearchParams({ year, month })}`);
    if (current !== budgetLoad) return;
    renderSummary(budgets);
    byId("budget-list").replaceChildren(...budgets.map(budgetCard));
    status.textContent = budgets.length ? "" : `Chưa có ngân sách cho tháng ${month}/${year}.`;
  } catch (error) {
    if (current === budgetLoad && error.name !== "AbortError") status.textContent = errorMessage(error);
  }
}

function transactionRow(transaction) {
  const row = element("tr");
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

async function loadTransactions(page) {
  const current = ++transactionLoad;
  const status = byId("transactions-state");
  const previous = byId("previous-page");
  const next = byId("next-page");
  previous.disabled = true;
  next.disabled = true;
  byId("transaction-table").hidden = true;
  byId("transaction-pages").hidden = true;
  status.textContent = "Đang tải giao dịch…";
  const query = new URLSearchParams({ page, size: 10, sortBy: "id", sortDir: "desc" });
  try {
    const response = await request(`transactions?${query}`);
    if (current !== transactionLoad) return;
    const totalPages = response.page?.totalPages ?? response.totalPages;
    transactionPage = page;
    const rows = response.content.map(transactionRow);
    byId("transaction-list").replaceChildren(...rows);
    byId("transaction-table").hidden = !rows.length;
    byId("transaction-pages").hidden = !(totalPages > 1);
    byId("page-label").textContent = `Trang ${page + 1} / ${totalPages}`;
    previous.disabled = page <= 0;
    next.disabled = page + 1 >= totalPages;
    status.textContent = rows.length ? "" : "Chưa có giao dịch nào.";
  } catch (error) {
    if (current === transactionLoad && error.name !== "AbortError") status.textContent = errorMessage(error);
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
budgetPeriod.addEventListener("change", loadBudgets);
byId("previous-page").addEventListener("click", () => loadTransactions(transactionPage - 1));
byId("next-page").addEventListener("click", () => loadTransactions(transactionPage + 1));
window.addEventListener("hashchange", updateNavigation);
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
  await request("transactions", { method: "POST", body });
  byId("transaction-dialog").close();
  setNotice("dashboard-notice", "Đã lưu giao dịch.");
  await Promise.all([loadTransactions(0), loadBudgets()]);
});

try {
  const saved = JSON.parse(sessionStorage.getItem(sessionKey));
  if (typeof saved?.token === "string" && saved.user?.email) signIn(saved);
} catch {
  sessionStorage.removeItem(sessionKey);
}
