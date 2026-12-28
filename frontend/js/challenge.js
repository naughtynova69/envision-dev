import {
  apiFetch,
  fetchAndSolveChallenge as _fetchAndSolveChallenge,
  solvePowChallenge as _solvePowChallenge,
  withChallengeRetry as _withChallengeRetry,
} from "./api.js";

const TURNSTILE_SCRIPT_SRC =
  "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
const DEFAULT_LOAD_TIMEOUT_MS = 5000;

const scriptLoadPromises = new WeakMap();

/**
 * Load the Cloudflare Turnstile script once and track its state directly on
 * `<script data-turnstile-api="1">` via `dataset.state` ("loading" | "loaded" | "error")
 * so duplicate listeners are never attached and already-loaded or errored scripts
 * settle immediately without stalling.
 */
export function loadTurnstileScript({ timeoutMs = DEFAULT_LOAD_TIMEOUT_MS } = {}) {
  if (typeof window !== "undefined" && window.turnstile) {
    const existing =
      typeof document !== "undefined"
        ? document.querySelector('script[data-turnstile-api="1"]')
        : null;
    if (existing) {
      existing.dataset.state = "loaded";
    }
    return Promise.resolve(window.turnstile);
  }

  if (typeof document === "undefined") {
    return Promise.reject(new Error("Turnstile requires a browser document"));
  }

  let script = document.querySelector('script[data-turnstile-api="1"]');
  if (script) {
    const state = script.dataset.state;
    if (state === "loaded") {
      return window.turnstile
        ? Promise.resolve(window.turnstile)
        : Promise.reject(new Error("Turnstile API missing after script load"));
    }
    if (state === "error") {
      return Promise.reject(new Error("Turnstile script previously failed to load"));
    }
  } else {
    script = document.createElement("script");
    script.src = TURNSTILE_SCRIPT_SRC;
    script.async = true;
    script.defer = true;
    script.dataset.turnstileApi = "1";
    script.dataset.state = "loading";
  }

  let basePromise = scriptLoadPromises.get(script);
  if (!basePromise) {
    if (!script.dataset.state) {
      script.dataset.state = "loading";
    }
    basePromise = new Promise((resolve, reject) => {
      const handleLoad = () => {
        if (window.turnstile) {
          script.dataset.state = "loaded";
          resolve(window.turnstile);
        } else {
          script.dataset.state = "error";
          reject(new Error("Turnstile global unavailable after script load"));
        }
      };
      const handleError = () => {
        script.dataset.state = "error";
        reject(new Error("Failed to load Turnstile script"));
      };
      script.addEventListener("load", handleLoad, { once: true });
      script.addEventListener("error", handleError, { once: true });
    });
    scriptLoadPromises.set(script, basePromise);
    if (!script.parentNode) {
      document.head.appendChild(script);
    }
  }

  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    return basePromise;
  }

  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error("Timed out waiting for Turnstile script"));
    }, timeoutMs);

    basePromise.then(
      (api) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(api);
      },
      (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

/**
 * Create a shared security challenge controller managing Turnstile rendering,
 * PoW fallback, status updates, retry UI, and challenge token building.
 */
export function createChallengeManager({
  form = null,
  submitBtn = null,
  statusEl = null,
  containerEl = null,
  retryBtnEl = null,
  retryBtnId = "challenge-retry-btn",
  retryBtnText = "Retry",
  retryMarginLeft = "",
  emptyChallengeErrorMessage = "Security check could not be loaded. Please click Retry and try again.",
  onRetryClick = null,
  onRefreshStart = null,
  onRefreshEnd = null,
} = {}) {
  let turnstileContainer = containerEl;
  let retryChallengeBtn = retryBtnEl;
  let currentChallenge = null;
  let turnstileWidgetId = null;
  let turnstileToken = "";
  let turnstileLoadFailed = false;
  let renderSessionId = 0;

  function setChallengeStatus(text, pillClass = "pill-neutral") {
    if (!statusEl) return;
    statusEl.textContent = text;
    if (statusEl.classList.contains("pill")) {
      statusEl.className = `pill ${pillClass}`;
    } else {
      statusEl.classList.remove("hidden");
    }
  }

  function ensureTurnstileContainer() {
    if (turnstileContainer) return turnstileContainer;
    if (!form) return null;
    turnstileContainer = document.createElement("div");
    turnstileContainer.id = "turnstile-container";
    turnstileContainer.className = "form-field hidden";
    if (submitBtn && submitBtn.parentNode === form) {
      form.insertBefore(turnstileContainer, submitBtn);
    } else {
      form.appendChild(turnstileContainer);
    }
    return turnstileContainer;
  }

  function ensureRetryButton() {
    if (retryChallengeBtn) return retryChallengeBtn;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.id = retryBtnId;
    btn.className = "btn btn-secondary btn-sm hidden";
    btn.textContent = retryBtnText;
    if (retryMarginLeft) {
      btn.style.marginLeft = retryMarginLeft;
    }
    btn.setAttribute("hidden", "");
    btn.addEventListener("click", async () => {
      turnstileLoadFailed = false;
      if (typeof onRetryClick === "function") {
        onRetryClick();
      }
      await refreshChallenge();
    });
    if (statusEl && statusEl.parentNode) {
      statusEl.insertAdjacentElement("afterend", btn);
    } else if (form) {
      if (submitBtn && submitBtn.parentNode === form) {
        form.insertBefore(btn, submitBtn);
      } else {
        form.appendChild(btn);
      }
    }
    retryChallengeBtn = btn;
    return retryChallengeBtn;
  }

  function setRetryVisible(visible) {
    const btn = visible ? ensureRetryButton() : retryChallengeBtn;
    if (!btn) return;
    btn.classList.toggle("hidden", !visible);
    if (visible) {
      btn.removeAttribute("hidden");
    } else {
      btn.setAttribute("hidden", "");
    }
  }

  function resetTurnstile() {
    turnstileToken = "";
    if (typeof window !== "undefined" && window.turnstile && turnstileWidgetId !== null) {
      try {
        window.turnstile.reset(turnstileWidgetId);
      } catch (_) {}
    }
  }

  function fallbackToPow(message = "Human verification unavailable — falling back to PoW") {
    turnstileLoadFailed = true;
    turnstileToken = "";
    if (turnstileContainer) {
      turnstileContainer.classList.add("hidden");
    }
    setChallengeStatus(message, "pill-warning");
  }

  function renderTurnstileWidget(siteKey) {
    if (!siteKey || turnstileLoadFailed) return;
    const container = ensureTurnstileContainer();
    if (!container) return;
    container.classList.remove("hidden");

    const sessionId = ++renderSessionId;
    const mountWidget = () => {
      if (sessionId !== renderSessionId || turnstileLoadFailed || !window.turnstile) {
        return;
      }
      if (turnstileWidgetId !== null) {
        resetTurnstile();
        return;
      }
      try {
        turnstileWidgetId = window.turnstile.render("#turnstile-container", {
          sitekey: siteKey,
          theme: "dark",
          callback: (token) => {
            turnstileToken = token || "";
            setChallengeStatus("Human verification ready", "pill-participated");
          },
          "expired-callback": () => {
            turnstileToken = "";
            setChallengeStatus("Verification expired — please verify again", "pill-warning");
          },
          "error-callback": () => {
            fallbackToPow("Human verification unavailable — falling back to PoW");
          },
        });
      } catch (_) {
        fallbackToPow("Human verification unavailable — falling back to PoW");
      }
    };

    if (typeof window !== "undefined" && window.turnstile) {
      mountWidget();
      return;
    }

    loadTurnstileScript()
      .then(() => {
        mountWidget();
      })
      .catch(() => {
        if (sessionId === renderSessionId) {
          fallbackToPow("Human verification unavailable — falling back to PoW");
        }
      });
  }

  async function refreshChallenge() {
    if (typeof onRefreshStart === "function") {
      onRefreshStart();
    }
    resetTurnstile();
    setRetryVisible(false);
    setChallengeStatus("Syncing security check...", "pill-neutral");
    try {
      currentChallenge = await apiFetch("/api/auth/challenge", { skipAuthRefresh: true });
      if (currentChallenge.turnstile_site_key && !turnstileLoadFailed) {
        renderTurnstileWidget(currentChallenge.turnstile_site_key);
        if (!turnstileLoadFailed) {
          setChallengeStatus("Human verification required", "pill-neutral");
        }
      } else {
        if (turnstileContainer) {
          turnstileContainer.classList.add("hidden");
        }
        setChallengeStatus("Security check ready (PoW)", "pill-participated");
      }
    } catch (_) {
      currentChallenge = null;
      resetTurnstile();
      setChallengeStatus("Security check unavailable — click Retry", "pill-warning");
      setRetryVisible(true);
    } finally {
      if (typeof onRefreshEnd === "function") {
        onRefreshEnd();
      }
    }
  }

  async function buildChallengeFields(forcePow = false) {
    if (!forcePow && !turnstileLoadFailed && currentChallenge?.turnstile_site_key) {
      if (turnstileToken) {
        return { challenge_token: turnstileToken };
      }
      throw new Error("Please complete the human verification check before continuing.");
    }

    if (
      !currentChallenge ||
      Math.floor(Date.now() / 1000) >= Number(currentChallenge.expires_at || 0) - 10
    ) {
      await refreshChallenge();
    }
    if (!currentChallenge) {
      throw new Error(emptyChallengeErrorMessage);
    }

    if (!forcePow && !turnstileLoadFailed && currentChallenge.turnstile_site_key) {
      if (turnstileToken) {
        return { challenge_token: turnstileToken };
      }
      throw new Error("Please complete the human verification check before continuing.");
    }

    setChallengeStatus("Verifying Proof-of-Work...", "pill-warning");
    const powNonce = await solvePowChallenge(
      currentChallenge.prefix,
      Number(currentChallenge.difficulty || 0)
    );
    setChallengeStatus("Security check verified", "pill-participated");
    return {
      challenge_token: currentChallenge.challenge_token,
      pow_nonce: powNonce,
    };
  }

  async function buildFreshPowChallenge() {
    resetTurnstile();
    setChallengeStatus("Retrying with fresh Proof-of-Work...", "pill-warning");
    const fresh = await fetchAndSolveChallenge();
    currentChallenge = fresh.challenge || currentChallenge;
    setChallengeStatus("Security check verified", "pill-participated");
    return {
      challenge_token: fresh.challenge_token,
      pow_nonce: fresh.pow_nonce,
    };
  }

  return {
    refreshChallenge,
    buildChallengeFields,
    buildFreshPowChallenge,
    resetTurnstile,
    setChallengeStatus,
    getCurrentChallenge: () => currentChallenge,
  };
}

export const fetchAndSolveChallenge = _fetchAndSolveChallenge;
export const solvePowChallenge = _solvePowChallenge;
export const withChallengeRetry = _withChallengeRetry;
