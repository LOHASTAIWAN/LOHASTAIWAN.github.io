(() => {
  "use strict";

  const state = {
    data: null,
    searchIndex: null,
    theme: "all",
    nature: "all",
    status: "all",
    scope: "all", // "all" for full network, or a specific site_id
    query: "",
    sort: "updated_desc",
    groupByTheme: true,
    view: "gallery",
    showAllHits: false,
    reportOpen: false,
    isComposing: false,
  };

  const HOT_KEYWORDS = ["水電", "AI Agent", "18歲", "試算表", "國泰", "Antigravity", "免試", "青春期", "NVDA"];

  const els = {
    lastSync: document.getElementById("last-sync-time"),
    lastSyncSlot: document.getElementById("last-sync-slot"),
    reportToggle: document.getElementById("report-toggle"),
    dailyReportPanel: document.getElementById("daily-report-panel"),
    themeToggle: document.getElementById("theme-toggle"),
    themeToggleLabel: document.getElementById("theme-toggle-label"),
    statTotal: document.getElementById("stat-total"),
    statHtmlCount: document.getElementById("stat-html-count"),
    indexStatusBadge: document.getElementById("index-status-badge"),
    statEditing: document.getElementById("stat-editing"),
    statAutomated: document.getElementById("stat-automated"),
    statCompleted: document.getElementById("stat-completed"),
    statButtons: Array.from(document.querySelectorAll("[data-status-filter]")),
    themeTabs: document.getElementById("theme-tabs"),
    searchForm: document.getElementById("search-form"),
    searchScope: document.getElementById("search-scope"),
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
    searchResultsPanel: document.getElementById("search-results-panel"),
    contentRoot: document.getElementById("content-root"),
    syncHistorySummary: document.getElementById("sync-history-summary"),
    syncHistoryList: document.getElementById("sync-history-list"),
    excludedSummary: document.getElementById("excluded-summary"),
    excludedList: document.getElementById("excluded-list"),
    footerMeta: document.getElementById("footer-meta"),
    toast: document.getElementById("toast"),
  };

  let toastTimer = null;
  let urlSyncTimer = null;

  function escapeHtml(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function escapeRegex(str) {
    return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }

  function normalizeText(str) {
    return String(str ?? "")
      .normalize("NFKC")
      .toLowerCase();
  }

  function tokenizeQuery(query) {
    const norm = normalizeText(query).trim();
    if (!norm) return [];
    return norm.split(/[\s,、，+|/]+/).filter(Boolean);
  }

  function tokenMatches(haystackNorm, haystackCompact, token) {
    if (haystackNorm.includes(token)) return true;
    const compactTok = token.replace(/\s+/g, "");
    return compactTok.length >= 2 && haystackCompact.includes(compactTok);
  }

  function highlightTokens(text, tokens) {
    const safe = escapeHtml(text);
    if (!tokens.length) return safe;
    const uniq = Array.from(new Set(tokens.filter((t) => t.length >= 1))).sort((a, b) => b.length - a.length);
    if (!uniq.length) return safe;
    const pattern = new RegExp(`(${uniq.map(escapeRegex).join("|")})`, "gi");
    return safe.replace(pattern, "<mark>$1</mark>");
  }

  function buildSnippet(text, tokens, radius = 64) {
    const src = String(text || "");
    if (!src) return "";
    const low = normalizeText(src);
    let hitIdx = -1;
    for (const tok of tokens) {
      const idx = low.indexOf(tok);
      if (idx !== -1 && (hitIdx === -1 || idx < hitIdx)) {
        hitIdx = idx;
      }
    }
    if (hitIdx === -1) {
      return src.length > radius * 2 ? src.slice(0, radius * 2) + "…" : src;
    }
    const start = Math.max(0, hitIdx - radius);
    const end = Math.min(src.length, hitIdx + radius + 50);
    const prefix = start > 0 ? "…" : "";
    const suffix = end < src.length ? "…" : "";
    return prefix + src.slice(start, end) + suffix;
  }

  function buildTextFragmentUrl(url, tokens) {
    if (!url || !tokens.length) return url;
    if (url.includes("#")) return url;
    // Use the longest meaningful token for native browser Scroll-to-Text Highlight
    const best = tokens.slice().sort((a, b) => b.length - a.length)[0];
    if (!best || best.length < 2) return url;
    return `${url}#:~:text=${encodeURIComponent(best)}`;
  }

  function showToast(message) {
    els.toast.textContent = message;
    els.toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      els.toast.hidden = true;
    }, 2200);
  }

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
      const diff = Math.floor((Date.parse(nowTpeStr + "T00:00:00Z") - Date.parse(dateStr + "T00:00:00Z")) / 86400000);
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
      const validScopes = new Set(["all", ...(state.data.sites || []).map((s) => s.id)]);
      const validStatuses = new Set(["all", "editing", "automated", "completed"]);
      const validSorts = new Set([
        "updated_desc",
        "updated_asc",
        "created_desc",
        "created_asc",
        "commits_desc",
        "pages_desc",
        "theme_asc",
        "nature_asc",
        "status_asc",
        "name_asc",
        "name_desc",
      ]);

      const t = params.get("theme");
      const n = params.get("nature");
      const s = params.get("status");
      const sc = params.get("scope");
      const sort = params.get("sort");
      const v = params.get("view");
      const q = params.get("q");
      const g = params.get("group");

      if (t && validThemes.has(t)) state.theme = t;
      if (n && validNatures.has(n)) state.nature = n;
      if (s && validStatuses.has(s)) state.status = s;
      if (sc && validScopes.has(sc)) state.scope = sc;
      if (sort && validSorts.has(sort)) state.sort = sort;
      if (v === "table" || v === "gallery") state.view = v;
      if (q) {
        state.query = q;
        els.searchInput.value = q;
      }
      if (g === "0") state.groupByTheme = false;
      if (params.get("report") === "1") state.reportOpen = true;
    } catch (e) {}
  }

  function scheduleSyncUrlParams() {
    clearTimeout(urlSyncTimer);
    urlSyncTimer = setTimeout(() => {
      try {
        const params = new URLSearchParams();
        if (state.theme !== "all") params.set("theme", state.theme);
        if (state.nature !== "all") params.set("nature", state.nature);
        if (state.status !== "all") params.set("status", state.status);
        if (state.scope !== "all") params.set("scope", state.scope);
        if (state.sort !== "updated_desc") params.set("sort", state.sort);
        if (state.view !== "gallery") params.set("view", state.view);
        if (!state.groupByTheme) params.set("group", "0");
        if (state.reportOpen) params.set("report", "1");
        if (state.query.trim()) params.set("q", state.query.trim());

        const qs = params.toString();
        const target = qs ? `${window.location.pathname}?${qs}` : window.location.pathname;
        window.history.replaceState(null, "", target);
      } catch (e) {}
    }, 180);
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

  function prepareSearchDocs(rawIndex) {
    if (!rawIndex || !Array.isArray(rawIndex.docs)) return [];
    return rawIndex.docs.map((doc) => {
      const titleNorm = normalizeText(doc.title);
      const siteNorm = normalizeText(doc.site_name);
      const headingsText = (doc.headings || []).join(" ");
      const headingsNorm = normalizeText(headingsText);
      const bodyNorm = normalizeText(doc.text);
      const fullNorm = `${titleNorm} ${siteNorm} ${headingsNorm} ${bodyNorm}`;
      return {
        ...doc,
        _titleNorm: titleNorm,
        _siteNorm: siteNorm,
        _headingsNorm: headingsNorm,
        _bodyNorm: bodyNorm,
        _fullNorm: fullNorm,
        _compact: fullNorm.replace(/\s+/g, ""),
      };
    });
  }

  function runFullTextSearch(tokens) {
    if (!tokens.length || !state.searchIndex || !state.searchIndex.length) {
      return { hits: [], siteHitCounts: new Map(), matchedSiteIds: new Set() };
    }

    const hits = [];
    const siteHitCounts = new Map();
    const matchedSiteIds = new Set();

    for (const doc of state.searchIndex) {
      if (state.scope !== "all" && doc.site_id !== state.scope) continue;
      if (state.theme !== "all" && doc.theme_id !== state.theme) continue;
      if (state.nature !== "all" && doc.nature_id !== state.nature) continue;
      if (state.status !== "all" && doc.status_id !== state.status) continue;

      let allMatch = true;
      let score = 0;
      for (const tok of tokens) {
        if (!tokenMatches(doc._fullNorm, doc._compact, tok)) {
          allMatch = false;
          break;
        }
        if (doc._titleNorm.includes(tok)) score += 12;
        if (doc._siteNorm.includes(tok)) score += 8;
        if (doc._headingsNorm.includes(tok)) score += 6;
        if (doc._bodyNorm.includes(tok)) score += 2;
      }

      if (!allMatch) continue;
      // Slightly prefer subpages/cases over generic home when body matched equally
      if (doc.kind && doc.kind !== "網站首頁") score += 1;

      hits.push({ doc, score });
      matchedSiteIds.add(doc.site_id);
      siteHitCounts.set(doc.site_id, (siteHitCounts.get(doc.site_id) || 0) + 1);
    }

    hits.sort((a, b) => b.score - a.score || (b.doc.updated_date || "").localeCompare(a.doc.updated_date || ""));
    return { hits, siteHitCounts, matchedSiteIds };
  }

  function renderControlsMetadata() {
    const { stats, themes, natures, sites, generated_at_taipei, sync_slot, sync_slot_label, sync_id, excluded_repos, recent_syncs } = state.data;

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

    // Search Scope dropdown (All network + every individual website)
    const scopeOptions = [`<option value="all">全網內文 (${stats.published_sites} 站)</option>`].concat(
      sites
        .slice()
        .sort((a, b) => a.name.localeCompare(b.name, "zh-Hant"))
        .map((s) => {
          const shortName = s.name.length > 16 ? s.name.slice(0, 16) + "…" : s.name;
          return `<option value="${escapeHtml(s.id)}">單站：${escapeHtml(shortName)}</option>`;
        })
    );
    els.searchScope.innerHTML = scopeOptions.join("");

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

  function getFilteredSites(tokens, fullTextResult) {
    let list = state.data.sites.filter((site) => {
      if (state.scope !== "all" && site.id !== state.scope) return false;
      if (state.theme !== "all" && site.theme_id !== state.theme) return false;
      if (state.nature !== "all" && site.nature_id !== state.nature) return false;
      if (state.status !== "all" && site.status_id !== state.status) return false;
      if (tokens.length) {
        if (fullTextResult.matchedSiteIds.has(site.id)) return true;
        const subText = (site.subpages || []).map((p) => `${p.title} ${p.path}`).join(" ");
        const haystack = normalizeText(
          [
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
          ].join(" ")
        );
        const compact = haystack.replace(/\s+/g, "");
        if (!tokens.every((tok) => tokenMatches(haystack, compact, tok))) return false;
      }
      return true;
    });

    const statusRank = { automated: 0, editing: 1, completed: 2 };
    const sorters = {
      updated_desc: (a, b) => (b.updated_at || "").localeCompare(a.updated_at || "") || (b.created_at || "").localeCompare(a.created_at || ""),
      updated_asc: (a, b) => (a.updated_at || "").localeCompare(b.updated_at || "") || (a.created_at || "").localeCompare(b.created_at || ""),
      created_desc: (a, b) => (b.created_at || "").localeCompare(a.created_at || "") || (b.updated_at || "").localeCompare(a.updated_at || ""),
      created_asc: (a, b) => (a.created_at || "").localeCompare(b.created_at || ""),
      commits_desc: (a, b) => (b.commit_count || 0) - (a.commit_count || 0) || (b.updated_at || "").localeCompare(a.updated_at || ""),
      pages_desc: (a, b) => (b.html_count || 0) - (a.html_count || 0) || (b.updated_at || "").localeCompare(a.updated_at || ""),
      theme_asc: (a, b) => (a.theme_label || "").localeCompare(b.theme_label || "", "zh-Hant") || (b.updated_at || "").localeCompare(a.updated_at || ""),
      nature_asc: (a, b) => (a.nature_label || "").localeCompare(b.nature_label || "", "zh-Hant") || (b.updated_at || "").localeCompare(a.updated_at || ""),
      status_asc: (a, b) => (statusRank[a.status_id] ?? 9) - (statusRank[b.status_id] ?? 9) || (b.updated_at || "").localeCompare(a.updated_at || ""),
      name_asc: (a, b) => (a.name || "").localeCompare(b.name || "", "zh-Hant"),
      name_desc: (a, b) => (b.name || "").localeCompare(a.name || "", "zh-Hant"),
    };

    const sorted = list.slice().sort(sorters[state.sort] || sorters.updated_desc);
    if (tokens.length) {
      // Rank sites with more full-text matches higher while preserving sort tie-breaker
      sorted.sort((a, b) => (fullTextResult.siteHitCounts.get(b.id) || 0) - (fullTextResult.siteHitCounts.get(a.id) || 0));
    }
    return sorted;
  }

  function renderSearchResultsPanel(tokens, fullTextResult) {
    if (!tokens.length) {
      els.searchResultsPanel.hidden = true;
      els.searchResultsPanel.innerHTML = "";
      return;
    }

    const { hits, siteHitCounts } = fullTextResult;
    const scopeSite = state.scope !== "all" ? state.data.sites.find((s) => s.id === state.scope) : null;
    const scopeLabel = scopeSite ? `「${scopeSite.name}」站內` : "全網內文";
    const siteMap = new Map(state.data.sites.map((s) => [s.id, s]));

    if (!hits.length) {
      els.searchResultsPanel.hidden = false;
      els.searchResultsPanel.innerHTML = `
        <div class="sr-header">
          <p class="sr-title">${escapeHtml(scopeLabel)}找不到包含「<strong>${escapeHtml(state.query.trim())}</strong>」的內文片段</p>
          <div class="sr-actions">
            ${state.scope !== "all" ? `<button type="button" class="sr-chip" data-scope-switch="all">改搜全網 18 站</button>` : ""}
            <button type="button" class="reset-btn" data-clear-search="1">清除搜尋</button>
          </div>
        </div>
        <div class="sr-chips">
          <span class="result-summary">試試熱門關鍵字：</span>
          ${HOT_KEYWORDS.map((kw) => `<button type="button" class="sr-chip" data-quick-kw="${escapeHtml(kw)}">${escapeHtml(kw)}</button>`).join("")}
        </div>
      `;
      return;
    }

    const uniqueSiteIds = Array.from(siteHitCounts.keys());
    const limit = state.showAllHits ? hits.length : 8;
    const shown = hits.slice(0, limit);

    const chipsHtml =
      uniqueSiteIds.length > 1 || state.scope !== "all"
        ? `<div class="sr-chips">
            <button type="button" class="sr-chip ${state.scope === "all" ? "is-active" : ""}" data-scope-switch="all">全網命中 (${hits.length})</button>
            ${uniqueSiteIds
              .map((sid) => {
                const s = siteMap.get(sid);
                const label = s ? (s.name.length > 14 ? s.name.slice(0, 14) + "…" : s.name) : sid;
                return `<button type="button" class="sr-chip ${state.scope === sid ? "is-active" : ""}" data-scope-switch="${escapeHtml(sid)}">${escapeHtml(label)} (${siteHitCounts.get(sid)})</button>`;
              })
              .join("")}
          </div>`
        : "";

    const itemsHtml = shown
      .map(({ doc }) => {
        const jumpUrl = buildTextFragmentUrl(doc.url, tokens);
        const parentSite = siteMap.get(doc.site_id);
        const snippetRaw = buildSnippet(doc.text || (doc.headings || []).join(" · "), tokens);
        return `
          <article class="sr-item">
            <div class="sr-meta">
              <span class="sr-site-label">${escapeHtml(doc.site_name)}</span>
              <span>
                <span class="sr-kind">${escapeHtml(doc.kind || "頁面")}</span>
                <span class="mono" style="margin-left:4px;">${escapeHtml(doc.updated_date || "")}</span>
              </span>
            </div>
            <h4 class="sr-doc-title">
              <a href="${escapeHtml(jumpUrl)}" target="_blank" rel="noopener noreferrer">${highlightTokens(doc.title, tokens)}</a>
            </h4>
            <p class="sr-snippet">${highlightTokens(snippetRaw, tokens)}</p>
            <div class="sr-item-foot">
              <a class="sr-jump" href="${escapeHtml(jumpUrl)}" target="_blank" rel="noopener noreferrer">直達命中處並高亮 ↗</a>
              ${parentSite ? `<a class="tbl-copy" style="text-decoration:none;" href="${escapeHtml(parentSite.url)}" target="_blank" rel="noopener noreferrer">該站首頁</a>` : ""}
            </div>
          </article>
        `;
      })
      .join("");

    const moreHtml =
      hits.length > limit
        ? `<div class="sr-more-wrap"><button type="button" class="btn-ghost" data-expand-hits="1">展開全部 ${hits.length} 筆內文命中</button></div>`
        : "";

    els.searchResultsPanel.hidden = false;
    els.searchResultsPanel.innerHTML = `
      <div class="sr-header">
        <p class="sr-title">${escapeHtml(scopeLabel)}共找到 <strong>${hits.length}</strong> 筆內文命中（橫跨 <strong>${uniqueSiteIds.length}</strong> 個網站）· 關鍵字「${escapeHtml(state.query.trim())}」</p>
        <div class="sr-actions">
          <button type="button" class="reset-btn" data-clear-search="1">清除搜尋</button>
        </div>
      </div>
      ${chipsHtml}
      <div class="sr-list">${itemsHtml}</div>
      ${moreHtml}
    `;
  }

  function renderCard(site, showThemeInline, tokens, hitCount) {
    const statusClass = `is-${site.status_id}`;
    const liveDays = computeLiveDaysSince(site);
    const tagsHtml = (site.tags || [])
      .slice(0, 3)
      .map((tag) => `<span class="tag-item">${highlightTokens(tag, tokens)}</span>`)
      .join("");

    const subpages = site.subpages || [];
    const subpagesHtml = subpages.length
      ? `<details class="subpages-box">
          <summary>內含 ${subpages.length} 個子頁面／關卡</summary>
          <ul class="subpages-list">
            ${subpages
              .map(
                (sp) =>
                  `<li><a href="${escapeHtml(sp.url)}" target="_blank" rel="noopener noreferrer"><span>${highlightTokens(sp.title, tokens)}</span><span aria-hidden="true">↗</span></a></li>`
              )
              .join("")}
          </ul>
        </details>`
      : "";

    const activityMain = site.has_schedule ? site.schedule_label || "每日排程" : `${site.commit_count} 次提交`;
    const activitySub = site.has_schedule ? `累計 ${site.commit_count} 次 · HTTP ${site.http_status}` : `HTTP ${site.http_status}`;
    const hitBadge = hitCount > 0 ? `<span class="sr-hit-badge">命中 ${hitCount} 處內文</span>` : "";
    const privacyBadge =
      site.hub_return_policy === "teacher_only"
        ? `<span class="privacy-chip" title="師生共用網站：未登入教師帳號時完全隱藏「返回作品總覽／搜全網」按鈕，避免個人資訊外洩">限師返回</span>`
        : "";

    return `
      <article class="site-card" data-site-id="${escapeHtml(site.id)}">
        <div class="card-top">
          <span class="status-badge ${statusClass}" title="${escapeHtml(site.status_reason)}">
            <span class="status-dot" aria-hidden="true"></span>
            ${escapeHtml(site.status_label)}
          </span>
          <div style="display:inline-flex;align-items:center;gap:5px;flex-wrap:wrap;">
            ${hitBadge}
            ${privacyBadge}
            <span class="nature-chip">${escapeHtml(site.nature_label)}</span>
          </div>
        </div>

        <div class="card-title-block">
          <h3 class="card-title">
            <a href="${escapeHtml(site.url)}" target="_blank" rel="noopener noreferrer">${highlightTokens(site.name, tokens)}</a>
          </h3>
          <div class="card-slug">
            <span>${escapeHtml(site.repo)}</span>
            ${showThemeInline ? `<span class="theme-inline-tag">· ${escapeHtml(site.theme_label)}</span>` : ""}
          </div>
        </div>

        <p class="card-summary">${highlightTokens(site.summary, tokens)}</p>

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

  function renderGallery(sites, tokens, siteHitCounts) {
    if (!state.groupByTheme || state.theme !== "all" || tokens.length > 0) {
      return `<div class="card-grid">${sites.map((s) => renderCard(s, true, tokens, siteHitCounts.get(s.id) || 0)).join("")}</div>`;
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
              ${group.map((s) => renderCard(s, false, tokens, siteHitCounts.get(s.id) || 0)).join("")}
            </div>
          </section>
        `;
      })
      .join("");
  }

  function renderTable(sites, tokens) {
    const rows = sites
      .map((site) => {
        const shortUrl = site.url.replace(/^https?:\/\//, "").replace(/\/$/, "");
        const liveDays = computeLiveDaysSince(site);
        const schedText = site.has_schedule ? site.schedule_label || "每日排程" : `${site.commit_count} 次`;
        return `
          <tr>
            <td>
              <div class="tbl-site-name">
                <a href="${escapeHtml(site.url)}" target="_blank" rel="noopener noreferrer">${highlightTokens(site.name, tokens)}</a>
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
    els.searchScope.value = state.scope;
    els.natureSelect.value = state.nature;
    els.statusSelect.value = state.status;
    els.sortSelect.value = state.sort;
    els.groupToggle.checked = state.groupByTheme;
    els.groupToggleWrap.style.opacity = state.view === "gallery" && state.theme === "all" && !state.query.trim() ? "1" : "0.45";
    els.searchClear.hidden = !state.query;

    els.viewButtons.forEach((btn) => {
      btn.classList.toggle("is-active", btn.dataset.view === state.view);
    });

    const hasActiveFilters =
      state.theme !== "all" ||
      state.nature !== "all" ||
      state.status !== "all" ||
      state.scope !== "all" ||
      state.query.trim() !== "";
    els.resetBtn.hidden = !hasActiveFilters;
  }

  function buildReportMarkdownText() {
    const d = state.data;
    const st = d.stats || {};
    const rep = d.daily_report || {};
    const editing = rep.editing_sites || d.sites.filter((s) => s.status_id === "editing");
    const auto = rep.automated_sites || d.sites.filter((s) => s.status_id === "automated");
    const hubCount = (rep.health && rep.health.hub_return_count != null) ? rep.health.hub_return_count : (st.hub_return_count || 0);
    const lines = [
      `## LOHASTAIWAN 每日網站健檢與進度總報（${d.sync_id || ""} · ${d.sync_slot_label || ""}）`,
      `- 巡檢時間：${d.generated_at_taipei} (Asia/Taipei)`,
      `- 公開網站健康度：${st.published_sites}/${st.published_sites} HTTP 200（${st.total_html_files} 份 HTML，全文索引 ${(state.searchIndex || []).length} 篇）`,
      `- 返回總覽按鈕覆蓋：${hubCount}/${st.published_sites} 站`,
      `- 狀態分佈：編修中 ${st.by_status.editing} ｜ 自動運行 ${st.by_status.automated} ｜ 已完成 ${st.by_status.completed}`,
      "",
      "### 近期編修中網站",
      ...editing.map((s) => `- ${s.name} (${s.updated_date}) ${s.url}`),
      "",
      "### 每日自動運行網站",
      ...auto.map((s) => `- ${s.name}｜${s.schedule_label || "每日排程"} (${s.updated_date}) ${s.url}`),
    ];
    return lines.join("\n");
  }

  function renderDailyReportPanel() {
    if (!els.dailyReportPanel || !els.reportToggle) return;
    els.reportToggle.classList.toggle("is-active", state.reportOpen);
    els.reportToggle.setAttribute("aria-expanded", String(state.reportOpen));

    if (!state.reportOpen) {
      els.dailyReportPanel.hidden = true;
      return;
    }

    const d = state.data;
    const st = d.stats || {};
    const rep = d.daily_report || {};
    const health = rep.health || {
      online: st.published_sites,
      total: st.published_sites,
      total_html_files: st.total_html_files,
      hub_return_count: st.hub_return_count || 0,
      missing_hub_return: st.missing_hub_return || [],
    };
    const editing = rep.editing_sites || d.sites.filter((s) => s.status_id === "editing");
    const auto = rep.automated_sites || d.sites.filter((s) => s.status_id === "automated");
    const history = Array.isArray(d.recent_syncs) ? d.recent_syncs : [];
    const hubPct = health.total ? Math.round((health.hub_return_count / health.total) * 100) : 100;
    const slotCls = d.sync_slot === "pm" ? "is-pm" : "is-am";
    const missing = health.missing_hub_return || [];

    const editingHtml = editing
      .map(
        (s) => `
          <li>
            <a href="${escapeHtml(s.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(s.name)}</a>
            <span class="dr-item-sub"><span class="mono">${escapeHtml(s.updated_date)}</span> · ${escapeHtml(s.latest_commit_message || "")}</span>
          </li>
        `
      )
      .join("");

    const autoHtml = auto
      .map(
        (s) => `
          <li>
            <a href="${escapeHtml(s.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(s.name)}</a>
            <span class="dr-item-sub">${escapeHtml(s.schedule_label || "每日排程")} · <span class="mono">${escapeHtml(s.updated_date)}</span></span>
          </li>
        `
      )
      .join("");

    const histHtml = history.length
      ? history
          .slice(0, 6)
          .map((item) => {
            const cls = item.slot === "pm" ? "is-pm" : "is-am";
            return `
              <li>
                <span class="mono">${escapeHtml(item.date)}</span>
                <span class="slot-pill ${cls}" style="margin-left:4px;">${escapeHtml(item.slot_label || item.slot)}</span>
                <span class="mono" style="margin-left:4px;">${escapeHtml(item.published_sites)} 站</span>
                <span class="dr-item-sub">${escapeHtml(formatSyncChanges(item.changes))}</span>
              </li>
            `;
          })
          .join("")
      : `<li>尚無歷史同步異動</li>`;

    const missingHtml = missing.length
      ? `<p class="dr-item-sub" style="margin:8px 0 0;color:var(--accent);">尚未偵測返回按鈕（${missing.length} 站）：${escapeHtml(missing.join("、"))}</p>`
      : "";

    els.dailyReportPanel.hidden = false;
    els.dailyReportPanel.innerHTML = `
      <div class="dr-header">
        <div class="dr-title-row">
          <h2 class="dr-title">每日網站健檢與進度總報</h2>
          <span class="slot-pill ${slotCls}">${escapeHtml(d.sync_slot_label || "")}</span>
          <span class="mono" style="font-size:0.74rem;color:var(--ink-muted);">${escapeHtml(d.generated_at_taipei)} TPE</span>
        </div>
        <div class="dr-links">
          <button type="button" class="tbl-copy" data-copy-report="1">複製總報</button>
          <button type="button" class="reset-btn" data-close-report="1">收合 ✕</button>
        </div>
      </div>

      <div class="dr-kpis">
        <div class="dr-kpi">
          <span class="dr-kpi-label">線上健康度</span>
          <span class="dr-kpi-val is-ok">${escapeHtml(health.online)} / ${escapeHtml(health.total)} 正常</span>
          <span class="dr-kpi-sub">全站 HTTP 200 · ${escapeHtml(health.total_html_files)} 份 HTML</span>
        </div>
        <div class="dr-kpi">
          <span class="dr-kpi-label">返回總覽按鈕覆蓋</span>
          <span class="dr-kpi-val ${hubPct === 100 ? "is-ok" : ""}">${escapeHtml(health.hub_return_count)} / ${escapeHtml(health.total)} (${hubPct}%)</span>
          <span class="dr-kpi-sub">${hubPct === 100 ? "全站皆可一鍵返回＋搜全網" : `尚有 ${missing.length} 站待補齊`}</span>
        </div>
        <div class="dr-kpi">
          <span class="dr-kpi-label">雙時段自動排程</span>
          <span class="dr-kpi-val">08:30 / 15:30</span>
          <span class="dr-kpi-sub">台北時間 · 無異動防空提交</span>
        </div>
        <div class="dr-kpi">
          <span class="dr-kpi-label">全網全文索引</span>
          <span class="dr-kpi-val">${escapeHtml((state.searchIndex || []).length)} 篇</span>
          <span class="dr-kpi-sub">已完成 ${escapeHtml(st.by_status.completed)} · 編修 ${escapeHtml(st.by_status.editing)} · 自動 ${escapeHtml(st.by_status.automated)}</span>
        </div>
      </div>

      ${missingHtml}

      <div class="dr-columns">
        <div class="dr-col">
          <h3 class="dr-col-title"><span>近期編修中網站</span><span class="mono">${editing.length} 站</span></h3>
          <ul class="dr-list">${editingHtml}</ul>
        </div>
        <div class="dr-col">
          <h3 class="dr-col-title"><span>每日自動運行網站</span><span class="mono">${auto.length} 站</span></h3>
          <ul class="dr-list">${autoHtml}</ul>
        </div>
        <div class="dr-col">
          <h3 class="dr-col-title"><span>雙時段同步異動紀錄</span><span class="mono">${history.length} 筆</span></h3>
          <ul class="dr-list">${histHtml}</ul>
        </div>
      </div>

      <div class="dr-footer">
        <span>本總報於每日 08:30 晨間與 15:30 午後隨 GitHub Actions 自動更新，與整合首頁清單完全同步。</span>
        <div class="dr-links">
          <a class="tbl-link" href="${escapeHtml(rep.issue_url || "https://github.com/LOHASTAIWAN/LOHASTAIWAN.github.io/issues/1")}" target="_blank" rel="noopener noreferrer">GitHub 總報 Issue #1 ↗</a>
          <a class="tbl-link" href="${escapeHtml(rep.actions_url || "https://github.com/LOHASTAIWAN/LOHASTAIWAN.github.io/actions")}" target="_blank" rel="noopener noreferrer">Actions 排程紀錄 ↗</a>
        </div>
      </div>
    `;
  }

  function render() {
    if (!state.data) return;
    syncControlStates();
    scheduleSyncUrlParams();
    renderDailyReportPanel();

    const tokens = tokenizeQuery(state.query);
    const fullTextResult = runFullTextSearch(tokens);
    renderSearchResultsPanel(tokens, fullTextResult);

    const sites = getFilteredSites(tokens, fullTextResult);
    const total = state.data.stats.published_sites;

    els.resultSummary.textContent =
      sites.length === total
        ? `共收錄 ${total} 個公開發佈網站`
        : `符合條件：${sites.length} / ${total} 個網站`;

    if (!sites.length) {
      els.contentRoot.innerHTML = `
        <div class="empty-state">
          <h3>找不到符合條件的公開網站</h3>
          <p>請嘗試調整搜尋範圍、主題或性質篩選，或點擊上方熱門關鍵字測試全網搜尋。</p>
        </div>
      `;
      return;
    }

    els.contentRoot.innerHTML =
      state.view === "table" ? renderTable(sites, tokens) : renderGallery(sites, tokens, fullTextResult.siteHitCounts);
  }

  function bindEvents() {
    if (els.reportToggle) {
      els.reportToggle.addEventListener("click", () => {
        state.reportOpen = !state.reportOpen;
        render();
      });
    }

    if (els.dailyReportPanel) {
      els.dailyReportPanel.addEventListener("click", (e) => {
        if (e.target.closest("[data-close-report]")) {
          state.reportOpen = false;
          render();
          return;
        }
        if (e.target.closest("[data-copy-report]")) {
          const md = buildReportMarkdownText();
          if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(md).then(
              () => showToast("已複製今日完整進度總報"),
              () => showToast("複製失敗，請手動選取")
            );
          }
        }
      });
    }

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

    els.searchScope.addEventListener("change", () => {
      state.scope = els.searchScope.value || "all";
      state.showAllHits = false;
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

    // Proper CJK IME-safe live search + explicit form submit
    els.searchInput.addEventListener("compositionstart", () => {
      state.isComposing = true;
    });
    els.searchInput.addEventListener("compositionend", () => {
      state.isComposing = false;
      state.query = els.searchInput.value;
      state.showAllHits = false;
      render();
    });
    els.searchInput.addEventListener("input", () => {
      if (state.isComposing) return;
      state.query = els.searchInput.value;
      state.showAllHits = false;
      render();
    });

    els.searchForm.addEventListener("submit", (e) => {
      e.preventDefault();
      state.query = els.searchInput.value;
      state.showAllHits = false;
      render();
    });

    els.searchClear.addEventListener("click", () => {
      state.query = "";
      state.showAllHits = false;
      els.searchInput.value = "";
      els.searchInput.focus();
      render();
    });

    els.resetBtn.addEventListener("click", () => {
      state.theme = "all";
      state.nature = "all";
      state.status = "all";
      state.scope = "all";
      state.query = "";
      state.showAllHits = false;
      els.searchInput.value = "";
      render();
    });

    els.searchResultsPanel.addEventListener("click", (e) => {
      const clearBtn = e.target.closest("[data-clear-search]");
      if (clearBtn) {
        state.query = "";
        state.scope = "all";
        state.showAllHits = false;
        els.searchInput.value = "";
        render();
        return;
      }
      const scopeBtn = e.target.closest("[data-scope-switch]");
      if (scopeBtn) {
        state.scope = scopeBtn.dataset.scopeSwitch || "all";
        state.showAllHits = false;
        render();
        return;
      }
      const kwBtn = e.target.closest("[data-quick-kw]");
      if (kwBtn) {
        state.query = kwBtn.dataset.quickKw || "";
        state.showAllHits = false;
        els.searchInput.value = state.query;
        render();
        return;
      }
      const expandBtn = e.target.closest("[data-expand-hits]");
      if (expandBtn) {
        state.showAllHits = true;
        render();
      }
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
    const bust = Date.now();
    try {
      const [sitesRes, indexRes] = await Promise.all([
        fetch(`data/sites.json?v=${bust}`, { cache: "no-store" }),
        fetch(`data/search_index.json?v=${bust}`, { cache: "no-store" }).catch(() => null),
      ]);
      if (!sitesRes.ok) throw new Error(`HTTP ${sitesRes.status}`);
      state.data = await sitesRes.json();

      if (indexRes && indexRes.ok) {
        const rawIdx = await indexRes.json();
        state.searchIndex = prepareSearchDocs(rawIdx);
        if (els.indexStatusBadge) {
          els.indexStatusBadge.textContent = `全文索引 ${state.searchIndex.length} 篇`;
          els.indexStatusBadge.title = `已索引全站 ${rawIdx.total_sites} 個網站共 ${state.searchIndex.length} 份頁面與資料`;
          els.indexStatusBadge.hidden = false;
        }
      } else {
        state.searchIndex = [];
      }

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
