(() => {
  "use strict";

  const state = {
    data: null,
    theme: "all",
    nature: "all",
    status: "all",
    query: "",
    sort: "updated_desc",
    groupByTheme: true,
    view: "gallery",
  };

  const els = {
    lastSync: document.getElementById("last-sync-time"),
    lastSyncSlot: document.getElementById("last-sync-slot"),
    themeToggle: document.getElementById("theme-toggle"),
    themeToggleLabel: document.getElementById("theme-toggle-label"),
    statTotal: document.getElementById("stat-total"),
    statHtmlCount: document.getElementById("stat-html-count"),
    statEditing: document.getElementById("stat-editing"),
    statAutomated: document.getElementById("stat-automated"),
    statCompleted: document.getElementById("stat-completed"),
    statButtons: Array.from(document.querySelectorAll("[data-status-filter]")),
    themeTabs: document.getElementById("theme-tabs"),
    searchInput: document.getElementById("search-input"),
    searchClear: document.getElementById("search-clear"),
    natureSelect: document.getElementById("nature-select"),
    statusSelect: document.getElementById("status-select"),
    sortSelect: document.getElementById("sort-select"),
    groupToggle: document.getElementById("group-by-theme"),
    groupToggleWrap: document.getElementById("group-toggle-wrap"),
    viewButtons: Array.from(document.querySelectorAll("[data-view]")),
    resultSummary: document.getElementById("result-summary"),
    resetBtn: document.getElementById("reset-filters"),
    contentRoot: document.getElementById("content-root"),
    syncHistorySummary: document.getElementById("sync-history-summary"),
    syncHistoryList: document.getElementById("sync-history-list"),
    excludedSummary: document.getElementById("excluded-summary"),
    excludedList: document.getElementById("excluded-list"),
    footerMeta: document.getElementById("footer-meta"),
    toast: document.getElementById("toast"),
  };

  let toastTimer = null;

  function escapeHtml(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function showToast(message) {
    els.toast.textContent = message;
    els.toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      els.toast.hidden = true;
    }, 2200);
  }

  /** Compute days since update dynamically in Taipei date space so it stays fresh even with zero empty commits. */
  function computeLiveDaysSince(site) {
    const dateStr = site.updated_date;
    if (!dateStr || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
      return Number.isFinite(site.days_since_update) ? site.days_since_update : 0;
    }
    try {
      const nowTpeStr = new Intl.DateTimeFormat("en-CA", {
        timeZone: "Asia/Taipei",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      }).format(new Date());
      const msPerDay = 86400000;
      const diff = Math.floor((Date.parse(nowTpeStr + "T00:00:00Z") - Date.parse(dateStr + "T00:00:00Z")) / msPerDay);
      return Math.max(0, Number.isFinite(diff) ? diff : site.days_since_update || 0);
    } catch (e) {
      return Number.isFinite(site.days_since_update) ? site.days_since_update : 0;
    }
  }

  function formatRelativeDays(days) {
    if (days === 0) return "今天更新";
    if (days === 1) return "昨天更新";
    if (days < 30) return `${days} 天前`;
    const months = Math.floor(days / 30);
    if (months < 12) return `約 ${months} 個月前`;
    return `約 ${Math.floor(months / 12)} 年前`;
  }

  function updateThemeButtonLabel() {
    const isDark = document.documentElement.getAttribute("data-theme") === "dark";
    els.themeToggleLabel.textContent = isDark ? "淺色" : "深色";
  }

  function initThemeToggle() {
    updateThemeButtonLabel();
    els.themeToggle.addEventListener("click", () => {
      const isDark = document.documentElement.getAttribute("data-theme") === "dark";
      const next = isDark ? "light" : "dark";
      if (next === "dark") {
        document.documentElement.setAttribute("data-theme", "dark");
      } else {
        document.documentElement.removeAttribute("data-theme");
      }
      try {
        localStorage.setItem("lohas_portal_theme", next);
      } catch (e) {}
      updateThemeButtonLabel();
    });
  }

  function readQueryParams() {
    try {
      const params = new URLSearchParams(window.location.search);
      const validThemes = new Set(["all", ...(state.data.themes || []).map((t) => t.id)]);
      const validNatures = new Set(["all", ...(state.data.natures || []).map((n) => n.id)]);
      const validStatuses = new Set(["all", "editing", "automated", "completed"]);
      const validSorts = new Set(["updated_desc", "created_desc", "created_asc", "commits_desc", "name_asc"]);

      const t = params.get("theme");
      const n = params.get("nature");
      const s = params.get("status");
      const sort = params.get("sort");
      const v = params.get("view");
      const q = params.get("q");
      const g = params.get("group");

      if (t && validThemes.has(t)) state.theme = t;
      if (n && validNatures.has(n)) state.nature = n;
      if (s && validStatuses.has(s)) state.status = s;
      if (sort && validSorts.has(sort)) state.sort = sort;
      if (v === "table" || v === "gallery") state.view = v;
      if (q) {
        state.query = q;
        els.searchInput.value = q;
      }
      if (g === "0") state.groupByTheme = false;
    } catch (e) {}
  }

  function syncUrlParams() {
    try {
      const params = new URLSearchParams();
      if (state.theme !== "all") params.set("theme", state.theme);
      if (state.nature !== "all") params.set("nature", state.nature);
      if (state.status !== "all") params.set("status", state.status);
      if (state.sort !== "updated_desc") params.set("sort", state.sort);
      if (state.view !== "gallery") params.set("view", state.view);
      if (!state.groupByTheme) params.set("group", "0");
      if (state.query.trim()) params.set("q", state.query.trim());

      const qs = params.toString();
      const target = qs ? `${window.location.pathname}?${qs}` : window.location.pathname;
      window.history.replaceState(null, "", target);
    } catch (e) {}
  }

  function copyUrl(url, name) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(url).then(
        () => showToast(`已複製「${name}」公開網址`),
        () => fallbackCopy(url, name)
      );
    } else {
      fallbackCopy(url, name);
    }
  }

  function fallbackCopy(url, name) {
    const ta = document.createElement("textarea");
    ta.value = url;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    try {
      document.execCommand("copy");
      showToast(`已複製「${name}」公開網址`);
    } catch (e) {
      showToast("無法自動複製，請直接開啟網址");
    }
    document.body.removeChild(ta);
  }

  function formatSyncChanges(ch) {
    if (!ch) return "基準同步";
    const parts = [];
    if (ch.added && ch.added.length) parts.push(`新增 ${ch.added.length} 站（${ch.added.map((x) => x.name).slice(0, 2).join("、")}）`);
    if (ch.updated && ch.updated.length) parts.push(`更新 ${ch.updated.length} 站`);
    if (ch.status_changed && ch.status_changed.length) parts.push(`狀態變更 ${ch.status_changed.length} 站`);
    if (ch.removed && ch.removed.length) parts.push(`移除 ${ch.removed.length} 站`);
    return parts.length ? parts.join(" · ") : "基準同步";
  }

  function renderControlsMetadata() {
    const { stats, themes, natures, generated_at_taipei, sync_slot, sync_slot_label, sync_id, excluded_repos, recent_syncs } = state.data;

    const shortSync = (generated_at_taipei || "").replace(/^\d{4}-/, "");
    els.lastSync.textContent = shortSync || generated_at_taipei;
    if (sync_slot_label && els.lastSyncSlot) {
      els.lastSyncSlot.textContent = sync_slot_label;
      els.lastSyncSlot.className = `slot-pill is-${sync_slot === "pm" ? "pm" : "am"}`;
      els.lastSyncSlot.hidden = false;
    }

    els.statTotal.textContent = String(stats.published_sites);
    els.statHtmlCount.textContent = `${stats.total_html_files} HTML`;
    els.statHtmlCount.hidden = false;
    els.statEditing.textContent = String(stats.by_status.editing);
    els.statAutomated.textContent = String(stats.by_status.automated);
    els.statCompleted.textContent = String(stats.by_status.completed);

    // Theme tabs
    const allTab = `<button type="button" class="theme-tab ${state.theme === "all" ? "is-active" : ""}" data-theme-id="all" role="tab" aria-selected="${state.theme === "all"}">全部主題 <span class="theme-tab-count">${stats.published_sites}</span></button>`;
    const themeTabsHtml = themes
      .map((t) => {
        const count = stats.by_theme[t.id] || 0;
        const active = state.theme === t.id;
        return `<button type="button" class="theme-tab ${active ? "is-active" : ""}" data-theme-id="${escapeHtml(t.id)}" role="tab" aria-selected="${active}">${escapeHtml(t.short_label || t.label)} <span class="theme-tab-count">${count}</span></button>`;
      })
      .join("");
    els.themeTabs.innerHTML = allTab + themeTabsHtml;

    // Nature select
    const natureOptions = [`<option value="all">全部性質 (${stats.published_sites})</option>`].concat(
      natures.map((n) => `<option value="${escapeHtml(n.id)}">${escapeHtml(n.label)} (${stats.by_nature[n.id] || 0})</option>`)
    );
    els.natureSelect.innerHTML = natureOptions.join("");

    // Recent dual-slot sync history
    const history = Array.isArray(recent_syncs) ? recent_syncs : [];
    els.syncHistorySummary.textContent = `近期雙時段同步異動紀錄（共 ${history.length} 筆實質更新）`;
    els.syncHistoryList.innerHTML = history.length
      ? history
          .slice(0, 8)
          .map((item) => {
            const slotCls = item.slot === "pm" ? "is-pm" : "is-am";
            return `
              <li class="sync-history-item">
                <span class="sync-history-head">
                  <span class="mono">${escapeHtml(item.date)}</span>
                  <span class="slot-pill ${slotCls}">${escapeHtml(item.slot_label || item.slot)}</span>
                  <span class="mono">${escapeHtml(item.published_sites)} 站</span>
                </span>
                <span class="sync-history-desc">${escapeHtml(formatSyncChanges(item.changes))}</span>
              </li>
            `;
          })
          .join("")
      : `<li class="sync-history-desc">尚無歷史異動紀錄</li>`;

    // Excluded repos
    els.excludedSummary.textContent = `檢視未列入之倉庫（共 ${excluded_repos.length} 個：Fork / 尚未發佈網頁 / 總站本身）`;
    els.excludedList.innerHTML = excluded_repos
      .map((item) => `<li><span class="mono">${escapeHtml(item.repo)}</span> — ${escapeHtml(item.reason)}</li>`)
      .join("");

    els.footerMeta.textContent = `SYNC ${sync_id || ""} · SCANNED ${stats.total_scanned_repos} REPOS · PUBLISHED ${stats.published_sites} SITES · ${generated_at_taipei} UTC+8`;
  }

  function getFilteredSites() {
    const q = state.query.trim().toLowerCase();
    let list = state.data.sites.filter((site) => {
      if (state.theme !== "all" && site.theme_id !== state.theme) return false;
      if (state.nature !== "all" && site.nature_id !== state.nature) return false;
      if (state.status !== "all" && site.status_id !== state.status) return false;
      if (q) {
        const subText = (site.subpages || []).map((p) => `${p.title} ${p.path}`).join(" ");
        const haystack = [
          site.name,
          site.repo,
          site.summary,
          site.theme_label,
          site.nature_label,
          site.status_label,
          site.schedule_label,
          site.latest_commit_message,
          (site.tags || []).join(" "),
          subText,
        ]
          .join(" ")
          .toLowerCase();
        if (!haystack.includes(q)) return false;
      }
      return true;
    });

    const sorters = {
      updated_desc: (a, b) => b.updated_at.localeCompare(a.updated_at) || b.created_at.localeCompare(a.created_at),
      created_desc: (a, b) => b.created_at.localeCompare(a.created_at) || b.updated_at.localeCompare(a.updated_at),
      created_asc: (a, b) => a.created_at.localeCompare(b.created_at),
      commits_desc: (a, b) => (b.commit_count || 0) - (a.commit_count || 0) || b.updated_at.localeCompare(a.updated_at),
      name_asc: (a, b) => a.name.localeCompare(b.name, "zh-Hant"),
    };

    return list.slice().sort(sorters[state.sort] || sorters.updated_desc);
  }

  function renderCard(site, showThemeInline) {
    const statusClass = `is-${site.status_id}`;
    const liveDays = computeLiveDaysSince(site);
    const tagsHtml = (site.tags || [])
      .slice(0, 3)
      .map((tag) => `<span class="tag-item">${escapeHtml(tag)}</span>`)
      .join("");

    const subpages = site.subpages || [];
    const subpagesHtml = subpages.length
      ? `<details class="subpages-box">
          <summary>內含 ${subpages.length} 個子頁面／關卡</summary>
          <ul class="subpages-list">
            ${subpages
              .map(
                (sp) =>
                  `<li><a href="${escapeHtml(sp.url)}" target="_blank" rel="noopener noreferrer"><span>${escapeHtml(sp.title)}</span><span aria-hidden="true">↗</span></a></li>`
              )
              .join("")}
          </ul>
        </details>`
      : "";

    const activityMain = site.has_schedule ? site.schedule_label || "每日排程" : `${site.commit_count} 次提交`;
    const activitySub = site.has_schedule ? `累計 ${site.commit_count} 次 · HTTP ${site.http_status}` : `HTTP ${site.http_status}`;

    return `
      <article class="site-card" data-site-id="${escapeHtml(site.id)}">
        <div class="card-top">
          <span class="status-badge ${statusClass}" title="${escapeHtml(site.status_reason)}">
            <span class="status-dot" aria-hidden="true"></span>
            ${escapeHtml(site.status_label)}
          </span>
          <span class="nature-chip">${escapeHtml(site.nature_label)}</span>
        </div>

        <div class="card-title-block">
          <h3 class="card-title">
            <a href="${escapeHtml(site.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(site.name)}</a>
          </h3>
          <div class="card-slug">
            <span>${escapeHtml(site.repo)}</span>
            ${showThemeInline ? `<span class="theme-inline-tag">· ${escapeHtml(site.theme_label)}</span>` : ""}
          </div>
        </div>

        <p class="card-summary">${escapeHtml(site.summary)}</p>

        ${tagsHtml ? `<div class="tag-row">${tagsHtml}</div>` : ""}

        <div class="card-dates">
          <div class="date-cell">
            <span class="date-k">建立日期</span>
            <span class="date-v">${escapeHtml(site.created_date)}</span>
          </div>
          <div class="date-cell">
            <span class="date-k">最後更新</span>
            <span class="date-v">${escapeHtml(site.updated_date)}</span>
            <span class="date-rel">${escapeHtml(formatRelativeDays(liveDays))}</span>
          </div>
          <div class="date-cell">
            <span class="date-k">運行／動態</span>
            <span class="date-v">${escapeHtml(activityMain)}</span>
            <span class="date-rel">${escapeHtml(activitySub)}</span>
          </div>
        </div>

        ${
          site.latest_commit_message
            ? `<p class="commit-note" title="最新提交：${escapeHtml(site.latest_commit_message)}">最新紀錄：${escapeHtml(site.latest_commit_message)}</p>`
            : ""
        }

        ${subpagesHtml}

        <div class="card-actions">
          <a class="btn-primary" href="${escapeHtml(site.url)}" target="_blank" rel="noopener noreferrer">
            開啟網站 <span aria-hidden="true">↗</span>
          </a>
          <button type="button" class="btn-ghost" data-copy-url="${escapeHtml(site.url)}" data-copy-name="${escapeHtml(site.name)}">
            複製網址
          </button>
          <a class="btn-ghost" href="${escapeHtml(site.repo_url)}" target="_blank" rel="noopener noreferrer" title="檢視 GitHub 原始碼">
            GitHub
          </a>
        </div>
      </article>
    `;
  }

  function renderGallery(sites) {
    if (!state.groupByTheme || state.theme !== "all") {
      return `<div class="card-grid">${sites.map((s) => renderCard(s, state.theme === "all")).join("")}</div>`;
    }

    return state.data.themes
      .map((theme) => {
        const group = sites.filter((s) => s.theme_id === theme.id);
        if (!group.length) return "";
        return `
          <section class="theme-section" aria-labelledby="theme-h-${escapeHtml(theme.id)}">
            <div class="theme-header">
              <div class="theme-heading-wrap">
                <span class="theme-index">${escapeHtml(theme.index)}</span>
                <h2 class="theme-title" id="theme-h-${escapeHtml(theme.id)}">${escapeHtml(theme.label)}</h2>
                <span class="theme-count">${group.length} 個網站</span>
              </div>
              <p class="theme-desc">${escapeHtml(theme.description)}</p>
            </div>
            <div class="card-grid">
              ${group.map((s) => renderCard(s, false)).join("")}
            </div>
          </section>
        `;
      })
      .join("");
  }

  function renderTable(sites) {
    const rows = sites
      .map((site) => {
        const shortUrl = site.url.replace(/^https?:\/\//, "").replace(/\/$/, "");
        const liveDays = computeLiveDaysSince(site);
        const schedText = site.has_schedule ? site.schedule_label || "每日排程" : `${site.commit_count} 次`;
        return `
          <tr>
            <td>
              <div class="tbl-site-name">
                <a href="${escapeHtml(site.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(site.name)}</a>
                <span class="tbl-url">${escapeHtml(shortUrl)}</span>
              </div>
            </td>
            <td>${escapeHtml(site.theme_label)}</td>
            <td><span class="nature-chip">${escapeHtml(site.nature_label)}</span></td>
            <td>
              <span class="status-badge is-${escapeHtml(site.status_id)}" title="${escapeHtml(site.status_reason)}">
                <span class="status-dot" aria-hidden="true"></span>
                ${escapeHtml(site.status_label)}
              </span>
            </td>
            <td class="mono">${escapeHtml(site.created_date)}</td>
            <td>
              <div class="mono">${escapeHtml(site.updated_date)}</div>
              <div class="date-rel">${escapeHtml(formatRelativeDays(liveDays))}</div>
            </td>
            <td class="mono">${escapeHtml(schedText)}</td>
            <td>
              <div class="tbl-actions">
                <a class="tbl-link" href="${escapeHtml(site.url)}" target="_blank" rel="noopener noreferrer">開啟 ↗</a>
                <button type="button" class="tbl-copy" data-copy-url="${escapeHtml(site.url)}" data-copy-name="${escapeHtml(site.name)}">複製</button>
              </div>
            </td>
          </tr>
        `;
      })
      .join("");

    return `
      <div class="table-wrap">
        <table class="inventory-table">
          <thead>
            <tr>
              <th>網站名稱與公開網址</th>
              <th>主題分類</th>
              <th>網站性質</th>
              <th>目前狀態</th>
              <th>建立日期</th>
              <th>最後更新</th>
              <th>提交／排程</th>
              <th>快速操作</th>
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
    `;
  }

  function syncControlStates() {
    els.statButtons.forEach((btn) => {
      btn.classList.toggle("is-active", btn.dataset.statusFilter === state.status);
    });
    els.themeTabs.querySelectorAll(".theme-tab").forEach((tab) => {
      const active = tab.dataset.themeId === state.theme;
      tab.classList.toggle("is-active", active);
      tab.setAttribute("aria-selected", String(active));
    });
    els.natureSelect.value = state.nature;
    els.statusSelect.value = state.status;
    els.sortSelect.value = state.sort;
    els.groupToggle.checked = state.groupByTheme;
    els.groupToggleWrap.style.opacity = state.view === "gallery" && state.theme === "all" ? "1" : "0.45";
    els.searchClear.hidden = !state.query;

    els.viewButtons.forEach((btn) => {
      btn.classList.toggle("is-active", btn.dataset.view === state.view);
    });

    const hasActiveFilters =
      state.theme !== "all" || state.nature !== "all" || state.status !== "all" || state.query.trim() !== "";
    els.resetBtn.hidden = !hasActiveFilters;
  }

  function render() {
    if (!state.data) return;
    syncControlStates();
    syncUrlParams();
    const sites = getFilteredSites();
    const total = state.data.stats.published_sites;

    els.resultSummary.textContent =
      sites.length === total
        ? `共收錄 ${total} 個公開發佈網站（皆已驗證可公開瀏覽）`
        : `符合條件：${sites.length} / ${total} 個公開發佈網站`;

    if (!sites.length) {
      els.contentRoot.innerHTML = `
        <div class="empty-state">
          <h3>找不到符合條件的公開網站</h3>
          <p>請嘗試調整主題、性質、狀態篩選或清除搜尋關鍵字。</p>
        </div>
      `;
      return;
    }

    els.contentRoot.innerHTML = state.view === "table" ? renderTable(sites) : renderGallery(sites);
  }

  function bindEvents() {
    els.statButtons.forEach((btn) => {
      btn.addEventListener("click", () => {
        state.status = btn.dataset.statusFilter || "all";
        render();
      });
    });

    els.themeTabs.addEventListener("click", (e) => {
      const btn = e.target.closest(".theme-tab");
      if (!btn) return;
      state.theme = btn.dataset.themeId || "all";
      render();
    });

    els.natureSelect.addEventListener("change", () => {
      state.nature = els.natureSelect.value;
      render();
    });

    els.statusSelect.addEventListener("change", () => {
      state.status = els.statusSelect.value;
      render();
    });

    els.sortSelect.addEventListener("change", () => {
      state.sort = els.sortSelect.value;
      render();
    });

    els.groupToggle.addEventListener("change", () => {
      state.groupByTheme = els.groupToggle.checked;
      render();
    });

    els.viewButtons.forEach((btn) => {
      btn.addEventListener("click", () => {
        state.view = btn.dataset.view || "gallery";
        render();
      });
    });

    els.searchInput.addEventListener("input", () => {
      state.query = els.searchInput.value;
      render();
    });

    els.searchClear.addEventListener("click", () => {
      state.query = "";
      els.searchInput.value = "";
      els.searchInput.focus();
      render();
    });

    els.resetBtn.addEventListener("click", () => {
      state.theme = "all";
      state.nature = "all";
      state.status = "all";
      state.query = "";
      els.searchInput.value = "";
      render();
    });

    els.contentRoot.addEventListener("click", (e) => {
      const copyBtn = e.target.closest("[data-copy-url]");
      if (!copyBtn) return;
      copyUrl(copyBtn.dataset.copyUrl, copyBtn.dataset.copyName || "網站");
    });

    document.addEventListener("keydown", (e) => {
      if (e.key === "/" && document.activeElement !== els.searchInput && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)) {
        e.preventDefault();
        els.searchInput.focus();
      } else if (e.key === "Escape" && document.activeElement === els.searchInput) {
        els.searchInput.blur();
      }
    });
  }

  async function bootstrap() {
    initThemeToggle();
    bindEvents();
    try {
      const res = await fetch(`data/sites.json?v=${Date.now()}`, { cache: "no-store" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      state.data = await res.json();
      renderControlsMetadata();
      readQueryParams();
      render();
    } catch (err) {
      els.contentRoot.innerHTML = `
        <div class="empty-state">
          <h3>無法讀取網站資料檔</h3>
          <p>請確認 <span class="mono">data/sites.json</span> 已正確同步（${escapeHtml(err.message)}）。</p>
        </div>
      `;
    }
  }

  bootstrap();
})();
