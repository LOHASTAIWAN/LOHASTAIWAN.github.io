(() => {
  "use strict";

  const HUB_URL = "https://lohastaiwan.github.io/";
  const DISMISS_KEY = "lohas_hub_return_dismissed_v1";

  // Do not render on the portal homepage itself or inside embedded iframes
  try {
    const loc = window.location;
    if (
      loc.hostname.toLowerCase() === "lohastaiwan.github.io" &&
      (loc.pathname === "/" || loc.pathname === "/index.html")
    ) {
      return;
    }
    if (window.self !== window.top) return;
    if (sessionStorage.getItem(DISMISS_KEY) === "1") return;
  } catch (e) {}

  function mount() {
    if (document.getElementById("lohas-hub-return-host")) return;

    const host = document.createElement("div");
    host.id = "lohas-hub-return-host";
    host.setAttribute("data-lohas-hub-return", "1");
    host.style.cssText =
      "position:fixed;left:max(10px,env(safe-area-inset-left));bottom:max(10px,env(safe-area-inset-bottom));z-index:2147483640;pointer-events:auto;";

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
        .pill {
          display: inline-flex;
          align-items: center;
          gap: 0;
          height: 28px;
          border-radius: 999px;
          background: rgba(24, 22, 20, 0.82);
          color: #f7f4ee;
          border: 1px solid rgba(255, 255, 255, 0.16);
          box-shadow: 0 3px 12px rgba(0, 0, 0, 0.22);
          backdrop-filter: blur(8px);
          -webkit-backdrop-filter: blur(8px);
          opacity: 0.82;
          transition: opacity 0.18s ease, transform 0.18s ease, background-color 0.18s ease;
          overflow: hidden;
        }
        .pill:hover, .pill:focus-within {
          opacity: 1;
          background: rgba(24, 22, 20, 0.95);
          transform: translateY(-1px);
        }
        .link {
          display: inline-flex;
          align-items: center;
          gap: 6px;
          height: 100%;
          padding: 0 8px 0 10px;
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
        .close {
          appearance: none;
          border: none;
          border-left: 1px solid rgba(255, 255, 255, 0.12);
          background: transparent;
          color: rgba(247, 244, 238, 0.65);
          width: 22px;
          height: 100%;
          padding: 0;
          font-size: 13px;
          line-height: 1;
          cursor: pointer;
          display: inline-flex;
          align-items: center;
          justify-content: center;
          transition: color 0.14s ease, background-color 0.14s ease;
        }
        .close:hover {
          color: #fff;
          background: rgba(255, 255, 255, 0.1);
        }
      </style>
      <div class="pill" role="navigation" aria-label="返回 LOHASTAIWAN 整合首頁">
        <a class="link" href="${HUB_URL}" title="回到 LOHASTAIWAN 數位作品與公開網頁總覽">
          <span class="diamond" aria-hidden="true"></span>
          <span class="arrow" aria-hidden="true">&larr;</span>
          <span>作品總覽</span>
        </a>
        <button type="button" class="close" aria-label="此次瀏覽暫時隱藏返回按鈕" title="此次瀏覽暫時隱藏">&times;</button>
      </div>
    `;

    const closeBtn = shadow.querySelector(".close");
    if (closeBtn) {
      closeBtn.addEventListener("click", () => {
        try {
          sessionStorage.setItem(DISMISS_KEY, "1");
        } catch (e) {}
        host.remove();
      });
    }

    (document.body || document.documentElement).appendChild(host);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", mount, { once: true });
  } else {
    mount();
  }
})();
