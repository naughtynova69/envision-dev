import { apiFetch, saveSession } from "./api.js";

const collegeSelect = document.getElementById("college-select");
const otherCollegeWrap = document.getElementById("other-college-wrap");
const otherCollegeInput = document.getElementById("other-college-name");

const ccSelect = document.getElementById("cc-code-select");
const otherCcWrap = document.getElementById("other-cc-wrap");
const otherCcInput = document.getElementById("other-cc-name");

const errorBox = document.getElementById("signup-error");
const OTHER_VALUE = "__other__";

function escapeHtml(str) {
  return String(str ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function showError(message) {
  errorBox.textContent = message;
  errorBox.classList.remove("hidden");
}

function syncOtherField(selectEl, wrapEl, inputEl) {
  const isOther = selectEl.value === OTHER_VALUE;
  wrapEl.classList.toggle("hidden", !isOther);
  inputEl.required = isOther;
  if (!isOther) {
    inputEl.value = "";
  }
}

collegeSelect.addEventListener("change", () => syncOtherField(collegeSelect, otherCollegeWrap, otherCollegeInput));
ccSelect.addEventListener("change", () => syncOtherField(ccSelect, otherCcWrap, otherCcInput));

async function loadRegistrationOptions() {
  try {
    const [colleges, ccCodes] = await Promise.all([
      apiFetch("/api/v1/auth/colleges"),
      apiFetch("/api/v1/auth/cc-codes"),
    ]);

    const collegeOptions = colleges
      .map((c) => `<option value="${c.id}">${escapeHtml(c.name)} (${escapeHtml(c.code)})</option>`)
      .join("");
    collegeSelect.innerHTML =
      `<option value="" disabled selected>Select your college</option>` +
      collegeOptions +
      `<option value="${OTHER_VALUE}">Other</option>`;

    const ccOptions = ccCodes
      .map((cc) => `<option value="${escapeHtml(cc.code)}">${escapeHtml(cc.name)} (${escapeHtml(cc.code)})</option>`)
      .join("");
    ccSelect.innerHTML =
      `<option value="" disabled selected>Select your CC code</option>` +
      ccOptions +
      `<option value="${OTHER_VALUE}">Other</option>`;
  } catch (err) {
    showError(err.message || "Unable to load registration options");
  }
}

document.getElementById("signup-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  errorBox.classList.add("hidden");

  const phone = document.getElementById("phone").value.trim();
  const password = document.getElementById("password").value;
  const confirmPassword = document.getElementById("confirm-password").value;

  const normalizedPhone = phone.replace(/[\s\-().]/g, "");
  if (!/^\+?\d{10,15}$/.test(normalizedPhone)) {
    showError("Please enter a valid phone number (10-15 digits)");
    return;
  }

  if (!ccSelect.value) {
    showError("Please select a CC code or choose Other");
    return;
  }
  const isOtherCc = ccSelect.value === OTHER_VALUE;
  const otherCcName = otherCcInput.value.trim();
  if (isOtherCc && otherCcName.length < 2) {
    showError("Please enter your CC name (at least 2 characters)");
    return;
  }

  if (!collegeSelect.value) {
    showError("Please select your college or choose Other");
    return;
  }
  const isOtherCollege = collegeSelect.value === OTHER_VALUE;
  const otherCollegeName = otherCollegeInput.value.trim();
  if (isOtherCollege && otherCollegeName.length < 2) {
    showError("Please enter your college name (at least 2 characters)");
    return;
  }

  if (password !== confirmPassword) {
    showError("Passwords do not match");
    return;
  }

  const payload = {
    full_name: document.getElementById("full-name").value.trim(),
    email: document.getElementById("email").value.trim(),
    phone: normalizedPhone,
    password,
    confirm_password: confirmPassword,
  };

  if (isOtherCollege) {
    payload.other_college_name = otherCollegeName;
  } else {
    payload.college_id = Number(collegeSelect.value);
  }

  if (isOtherCc) {
    payload.other_cc_name = otherCcName;
  } else {
    payload.cc_code = ccSelect.value;
  }

  try {
    const data = await apiFetch("/api/v1/auth/register", {
      method: "POST",
      body: JSON.stringify(payload),
    });
    saveSession(data.access_token, data.user);
    window.location.href = "/student";
  } catch (err) {
    showError(err.message || "Registration failed");
  }
});

loadRegistrationOptions();
