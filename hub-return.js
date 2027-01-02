(() => {
  "use strict";

  const HUB_URL = "https://lohastaiwan.github.io/";
  const TEACHER_AUTH_SRC = "https://lohastaiwan.github.io/cyhs-teacher-auth/teacher-auth.js";
  const DISMISS_KEY = "lohas_hub_return_dismissed_v1";
  const CYHS_SSO_KEY = "cyhs_teacher_sso_v1";
  const FALLBACK_TEACHER_HASH = "d5c5cc4f727653784c15deb9";

  // One-way FNV-1a hashes of personal-only repos (no plaintext personal repo names exposed).
  // Fail-closed by default: any classroom/shared/campus or unlisted repo REQUIRES verified teacher login.
  const PERSONAL_REPO_HASHES = new Set([
    "4b4a9a26",
    "863e7a8c",
    "1ab2aa43",
    "4fdfb4fa",
    "fe010911",
    "fe3cdcfc",
    "99aaff99",
    "951ef88a",
  ]);

  function fnv1a(str) {
    let h = 0x811c9dc5;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    return (h >>> 0).toString(16).padStart(8, "0");
  }

  let repoSlug = "";
  let currentScope = "";
  try {
    const loc = window.location;
    if (
      loc.hostname.toLowerCase() === "lohastaiwan.github.io" &&
      (loc.pathname === "/" || loc.pathname === "/index.html")
    ) {
      return;
    }
    if (window.self !== window.top) return;
    const segs = loc.pathname.split("/").filter(Boolean);
    if (segs.length >= 1) {
      repoSlug = segs[0].toLowerCase();
      if (repoSlug === "interactive-hub" && segs[1] === "pages" && segs[2]) {
        currentScope = `interactive-hub--${segs[2]}`;
      } else {
        currentScope = segs[0];
      }
    }
  } catch (e) {
    return;
  }

  let forceTeacherGate = false;
  try {
    const cs = document.currentScript;
    if (cs && cs.getAttribute("data-hub-gate") === "teacher") {
      forceTeacherGate = true;
    }
  } catch (e) {}

  const isPersonalSite = !forceTeacherGate && Boolean(repoSlug) && PERSONAL_REPO_HASHES.has(fnv1a(repoSlug));
  const requireTeacherAuth = !isPersonalSite;

  // Dynamically load master cyhs-teacher-auth/teacher-auth.js on teacher-gated pages so
  // updating TEACHER_HASH in cyhs-teacher-auth automatically propagates everywhere in 1 step!
  function ensureMasterAuthLoaded(onReady) {
    if (!requireTeacherAuth) return;
    if (window.CYHS_TEACHER_AUTH && typeof window.CYHS_TEACHER_AUTH.isLoggedIn === "function") {
      return;
    }
    try {
      const existing = document.querySelector('script[src*="cyhs-teacher-auth/teacher-auth.js"]');
      if (existing) {
        existing.addEventListener("load", onReady, { once: true });
        return;
      }
      const s = document.createElement("script");
      s.src = TEACHER_AUTH_SRC;
      s.async = true;
      s.addEventListener("load", onReady, { once: true });
      (document.head || document.documentElement).appendChild(s);
    } catch (e) {}
  }

  function isDismissed() {
    try {
      return sessionStorage.getItem(DISMISS_KEY) === "1";
    } catch (e) {
      return false;
    }
  }

  function isTeacherAuthenticated() {
    // Primary: live Single Source of Truth from cyhs-teacher-auth/teacher-auth.js
    try {
      if (window.CYHS_TEACHER_AUTH && typeof window.CYHS_TEACHER_AUTH.isLoggedIn === "function") {
        return window.CYHS_TEACHER_AUTH.isLoggedIn() === true;
      }
    } catch (e) {}
    // Offline fallback only when teacher-auth.js has not loaded yet
    try {
      const raw = localStorage.getItem(CYHS_SSO_KEY);
      if (!raw) return false;
      const parsed = JSON.parse(raw);
      return Boolean(parsed && parsed.role === "teacher" && parsed.hash === FALLBACK_TEACHER_HASH);
    } catch (e) {
      return false;
    }
  }

  function shouldShowWidget() {
    if (isDismissed()) return false;
    if (!requireTeacherAuth) return true;
    return isTeacherAuthenticated();
  }

  function unmount() {
    const existing = document.getElementById("lohas-hub-return-host");
    if (existing) existing.remove();
  }

  function mount() {
    if (document.getElementById("lohas-hub-return-host")) return;
    if (!document.body && !document.documentElement) return;

    const host = document.createElement("div");
    host.id = "lohas-hub-return-host";
    host.setAttribute("data-lohas-hub-return", "1");
    host.setAttribute("data-auth-mode", requireTeacherAuth ? "teacher-only" : "personal");
    host.style.cssText =
      "position:fixed;left:max(10px,env(safe-area-inset-left));bottom:max(10px,env(safe-area-inset-bottom));z-index:2147483640;pointer-events:auto;";

    const linkTitle = requireTeacherAuth
      ? "教師已登入・回到 LOHASTAIWAN 作品總覽首頁"
      : "回到 LOHASTAIWAN 數位作品與公開網頁總覽";

    const shadow = host.attachShadow({ mode: "open" });
    shadow.innerHTML = `
      <style>
        :host {
          all: initial;
          font-family: "Noto Sans TC", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
        }
        @media print {
          :host { display: none !important; }
        }
        .wrap {
          position: relative;
          display: inline-flex;
          flex-direction: column;
          align-items: flex-start;
          gap: 6px;
        }
        .search-pop {
          display: none;
          align-items: center;
          gap: 5px;
          padding: 5px 7px;
          border-radius: 10px;
          background: rgba(24, 22, 20, 0.94);
          border: 1px solid rgba(255, 255, 255, 0.18);
          box-shadow: 0 8px 24px rgba(0, 0, 0, 0.34);
          backdrop-filter: blur(10px);
          -webkit-backdrop-filter: blur(10px);
        }
        .search-pop.is-open {
          display: inline-flex;
        }
        .scope-sel {
          height: 26px;
          border-radius: 6px;
          border: 1px solid rgba(255, 255, 255, 0.16);
          background: rgba(255, 255, 255, 0.08);
          color: #f7f4ee;
          font-size: 11px;
          padding: 0 6px;
          cursor: pointer;
          outline: none;
        }
        .scope-sel option {
          background: #1a1816;
          color: #f7f4ee;
        }
        .q-input {
          width: 170px;
          height: 26px;
          border-radius: 6px;
          border: 1px solid rgba(255, 255, 255, 0.2);
          background: rgba(255, 255, 255, 0.1);
          color: #fff;
          font-size: 12px;
          padding: 0 8px;
          outline: none;
        }
        .q-input::placeholder {
          color: rgba(247, 244, 238, 0.58);
        }
        .q-input:focus {
          border-color: #e06a4d;
        }
        .q-go {
          appearance: none;
          height: 26px;
          padding: 0 9px;
          border: none;
          border-radius: 6px;
          background: #e06a4d;
          color: #fff;
          font-size: 11px;
          font-weight: 600;
          cursor: pointer;
          white-space: nowrap;
        }
        .q-go:hover {
          background: #ef7e62;
        }
        .pill {
          display: inline-flex;
          align-items: center;
          height: 28px;
          border-radius: 999px;
          background: rgba(24, 22, 20, 0.84);
          color: #f7f4ee;
          border: 1px solid rgba(255, 255, 255, 0.16);
          box-shadow: 0 3px 12px rgba(0, 0, 0, 0.22);
          backdrop-filter: blur(8px);
          -webkit-backdrop-filter: blur(8px);
          opacity: 0.85;
          transition: opacity 0.16s ease, transform 0.16s ease, background-color 0.16s ease;
          overflow: hidden;
        }
        .pill:hover, .pill:focus-within {
          opacity: 1;
          background: rgba(24, 22, 20, 0.96);
          transform: translateY(-1px);
        }
        .link {
          display: inline-flex;
          align-items: center;
          gap: 6px;
          height: 100%;
          padding: 0 9px 0 10px;
          color: inherit;
          text-decoration: none;
          font-size: 12px;
          font-weight: 600;
          letter-spacing: 0.02em;
          white-space: nowrap;
        }
        .diamond {
          width: 7px;
          height: 7px;
          border-radius: 1.5px;
          background: #e06a4d;
          transform: rotate(45deg);
          flex-shrink: 0;
        }
        .arrow {
          opacity: 0.72;
          font-size: 11px;
        }
        .tool-btn {
          appearance: none;
          border: none;
          border-left: 1px solid rgba(255, 255, 255, 0.12);
          background: transparent;
          color: rgba(247, 244, 238, 0.8);
          height: 100%;
          padding: 0 8px;
          font-size: 11px;
          font-weight: 600;
          line-height: 1;
          cursor: pointer;
          display: inline-flex;
          align-items: center;
          justify-content: center;
          gap: 3px;
          white-space: nowrap;
          transition: color 0.14s ease, background-color 0.14s ease;
        }
        .tool-btn:hover {
          color: #fff;
          background: rgba(255, 255, 255, 0.11);
        }
        .close {
          width: 22px;
          padding: 0;
          font-size: 13px;
          color: rgba(247, 244, 238, 0.62);
        }
      </style>
      <div class="wrap">
        <form class="search-pop" id="hub-search-pop" role="search" aria-label="全網與本站關鍵字搜尋">
          <select class="scope-sel" id="hub-scope" aria-label="搜尋範圍">
            <option value="all">搜全網</option>
            ${currentScope ? `<option value="${currentScope}">搜本站</option>` : ""}
          </select>
          <input class="q-input" id="hub-q" type="text" placeholder="輸入關鍵字…" autocomplete="off" />
          <button type="submit" class="q-go">搜尋</button>
        </form>
        <div class="pill" role="navigation" aria-label="返回 LOHASTAIWAN 整合首頁">
          <a class="link" href="${HUB_URL}" title="${linkTitle}">
            <span class="diamond" aria-hidden="true"></span>
            <span class="arrow" aria-hidden="true">&larr;</span>
            <span>作品總覽</span>
          </a>
          <button type="button" class="tool-btn" id="hub-search-toggle" aria-label="開啟全網與本站關鍵字搜尋" title="全網／本站關鍵字搜尋">搜全網</button>
          <button type="button" class="tool-btn close" id="hub-close" aria-label="此次瀏覽暫時隱藏返回按鈕" title="此次瀏覽暫時隱藏">&times;</button>
        </div>
      </div>
    `;

    const pop = shadow.getElementById("hub-search-pop");
    const toggle = shadow.getElementById("hub-search-toggle");
    const qInput = shadow.getElementById("hub-q");
    const scopeSel = shadow.getElementById("hub-scope");
    const closeBtn = shadow.getElementById("hub-close");

    toggle.addEventListener("click", () => {
      const open = pop.classList.toggle("is-open");
      if (open) qInput.focus();
    });

    pop.addEventListener("submit", (e) => {
      e.preventDefault();
      const q = (qInput.value || "").trim();
      const params = new URLSearchParams();
      if (q) params.set("q", q);
      if (scopeSel.value && scopeSel.value !== "all") params.set("scope", scopeSel.value);
      const target = params.toString() ? `${HUB_URL}?${params.toString()}` : HUB_URL;
      window.location.href = target;
    });

    closeBtn.addEventListener("click", () => {
      try {
        sessionStorage.setItem(DISMISS_KEY, "1");
      } catch (e) {}
      unmount();
    });

    (document.body || document.documentElement).appendChild(host);
  }

  function syncVisibility() {
    if (shouldShowWidget()) {
      mount();
    } else {
      unmount();
    }
  }

  function init() {
    ensureMasterAuthLoaded(syncVisibility);
    syncVisibility();
    if (requireTeacherAuth) {
      window.addEventListener("cyhs-teacher-auth-change", syncVisibility);
      window.addEventListener("storage", (e) => {
        if (!e.key || e.key === CYHS_SSO_KEY) {
          syncVisibility();
        }
      });
      setInterval(syncVisibility, 800);
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init, { once: true });
  } else {
    init();
  }
})();
