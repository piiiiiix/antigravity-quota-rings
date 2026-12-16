(() => {
  const ROOT_ID = 'agy-quota-rings-root';
  const STYLE_ID = 'agy-quota-rings-style';
  const OVERLAY_ID = 'agy-quota-rings-overlay';

  const TOP_PATH = 'M 8.454 8.454 A 13.5 13.5 0 0 1 27.546 8.454';
  const BOT_PATH = 'M 4.705 15.656 A 13.5 13.5 0 1 0 31.295 15.656';
  const TOP_LEN = 2 * Math.PI * 13.5 * (90 / 360);
  const BOT_LEN = 2 * Math.PI * 13.5 * (200 / 360);

  let state = window.__AGY_QUOTA_RINGS_DATA__ || {
    updatedAt: null,
    refreshing: false,
    error: null,
    pools: {
      gemini: {
        key: 'gemini',
        title: 'Gemini 主池',
        shortLabel: 'Gemini',
        sourceLabel: '额度来源：Gemini 主池',
        fiveHour: { remaining: null, resetTime: null },
        weekly: { remaining: null, resetTime: null },
      },
      thirdParty: {
        key: 'thirdParty',
        title: '第三方池（Claude）',
        shortLabel: 'Claude',
        sourceLabel: '额度来源：第三方池（Claude）',
        fiveHour: { remaining: null, resetTime: null },
        weekly: { remaining: null, resetTime: null },
      },
    },
  };

  let openPoolKey = null;
  let hoveredRingKey = null;
  let hoveredRowKind = null;
  let observer = null;
  let mountScheduled = false;
  let cleanupFns = [];

  function isDarkTheme() {
    try {
      const bg = getComputedStyle(document.body).backgroundColor || '';
      const m = bg.match(/\d+/g);
      if (m && m.length >= 3) {
        const lum = 0.299 * Number(m[0]) + 0.587 * Number(m[1]) + 0.114 * Number(m[2]);
        return lum < 128;
      }
    } catch {}
    return document.documentElement.classList.contains('dark');
  }

  function clamp01(v) {
    if (typeof v !== 'number' || Number.isNaN(v)) return null;
    return Math.max(0, Math.min(1, v));
  }

  function formatPct(frac) {
    const f = clamp01(frac);
    if (f === null) return '--%';
    return `${Math.round(f * 100)}%`;
  }

  function formatResetCountdown(isoStr) {
    if (!isoStr) return '当前满额（使用后开始计时）';
    const ts = Date.parse(isoStr);
    if (Number.isNaN(ts)) return '重置时间待同步';
    const diffMs = ts - Date.now();
    if (diffMs <= 60 * 1000) return '即将重置';
    const totalMin = Math.floor(diffMs / 60000);
    const days = Math.floor(totalMin / (60 * 24));
    const hours = Math.floor((totalMin % (60 * 24)) / 60);
    const mins = totalMin % 60;
    if (days > 0) {
      return hours > 0 ? `将在 ${days} 天 ${hours} 小时后重置` : `将在 ${days} 天后重置`;
    }
    if (hours > 0) {
      return mins > 0 ? `将在 ${hours} 小时 ${mins} 分钟后重置` : `将在 ${hours} 小时后重置`;
    }
    return `将在 ${mins} 分钟后重置`;
  }

  function formatUpdatedTime(ts) {
    if (!ts) return '同步中…';
    const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
    if (diffSec < 15) return '刚刚更新';
    if (diffSec < 60) return `${diffSec} 秒前更新`;
    const mins = Math.floor(diffSec / 60);
    return `${mins} 分钟前更新`;
  }

  function injectStyles() {
    let style = document.getElementById(STYLE_ID);
    if (!style) {
      style = document.createElement('style');
      style.id = STYLE_ID;
      document.head.appendChild(style);
    }
    style.textContent = `
      #${ROOT_ID} {
        display: flex;
        align-items: center;
        justify-content: flex-start;
        gap: 10px;
        padding: 4px 8px 6px 8px;
        margin-bottom: 2px;
        user-select: none;
        box-sizing: border-box;
      }
      #${ROOT_ID} .agy-qr-btn {
        position: relative;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 34px;
        height: 34px;
        padding: 0;
        border: none;
        border-radius: 9999px;
        background: transparent;
        cursor: pointer;
        outline: none;
        transition: background-color 140ms ease, transform 120ms ease;
      }
      #${ROOT_ID} .agy-qr-btn:hover,
      #${ROOT_ID} .agy-qr-btn[data-open="true"] {
        background-color: var(--agy-qr-hover-bg, rgba(0, 0, 0, 0.06));
      }
      #${ROOT_ID} .agy-qr-btn:active {
        transform: scale(0.95);
      }
      #${ROOT_ID} .agy-qr-svg {
        width: 28px;
        height: 28px;
        display: block;
        overflow: visible;
      }
      #${OVERLAY_ID} {
        position: fixed;
        inset: 0;
        pointer-events: none;
        z-index: 2147483000;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
      }
      .agy-qr-pill-tip {
        position: fixed;
        background: #18181b;
        color: #ffffff;
        border-radius: 12px;
        padding: 7px 12px;
        font-size: 12px;
        line-height: 1.55;
        font-weight: 500;
        white-space: nowrap;
        box-shadow: 0 8px 24px rgba(0, 0, 0, 0.22);
        pointer-events: none;
        z-index: 2147483020;
        transform: translateY(-4px);
        animation: agy-qr-fade-in 110ms ease-out forwards;
      }
      .agy-qr-pill-tip-title {
        font-size: 11px;
        color: rgba(255, 255, 255, 0.62);
        margin-bottom: 2px;
      }
      .agy-qr-popover {
        position: fixed;
        width: 248px;
        background: var(--agy-qr-card-bg, #ffffff);
        color: var(--agy-qr-card-fg, #18181b);
        border: 1px solid var(--agy-qr-card-border, rgba(0, 0, 0, 0.09));
        border-radius: 16px;
        padding: 8px;
        box-shadow: 0 12px 36px rgba(0, 0, 0, 0.14), 0 2px 8px rgba(0, 0, 0, 0.06);
        pointer-events: auto;
        z-index: 2147483010;
        box-sizing: border-box;
        animation: agy-qr-fade-in 120ms ease-out forwards;
      }
      .agy-qr-pop-header {
        padding: 6px 10px 8px;
        font-size: 12px;
        color: var(--agy-qr-muted, #71717a);
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .agy-qr-pop-divider {
        height: 1px;
        background: var(--agy-qr-divider, rgba(0, 0, 0, 0.08));
        margin: 4px 2px;
      }
      .agy-qr-pop-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 8px 10px;
        border-radius: 10px;
        font-size: 13px;
        cursor: default;
        transition: background-color 120ms ease;
      }
      .agy-qr-pop-row:hover {
        background: var(--agy-qr-row-hover, rgba(0, 0, 0, 0.055));
      }
      .agy-qr-pop-row-val {
        font-variant-numeric: tabular-nums;
        font-weight: 500;
      }
      .agy-qr-pop-action {
        display: flex;
        align-items: center;
        justify-content: space-between;
        width: 100%;
        padding: 8px 10px;
        border: none;
        border-radius: 10px;
        background: transparent;
        color: inherit;
        font-size: 13px;
        cursor: pointer;
        text-align: left;
        transition: background-color 120ms ease;
      }
      .agy-qr-pop-action:hover {
        background: var(--agy-qr-row-hover, rgba(0, 0, 0, 0.055));
      }
      .agy-qr-pop-action-meta {
        font-size: 11px;
        color: var(--agy-qr-muted, #71717a);
      }
      .agy-qr-reset-tip {
        position: fixed;
        background: #18181b;
        color: #ffffff;
        border-radius: 9999px;
        padding: 6px 12px;
        font-size: 12px;
        font-weight: 500;
        white-space: nowrap;
        box-shadow: 0 8px 20px rgba(0, 0, 0, 0.24);
        pointer-events: none;
        z-index: 2147483030;
        animation: agy-qr-fade-in 100ms ease-out forwards;
      }
      @keyframes agy-qr-fade-in {
        from { opacity: 0; }
        to { opacity: 1; }
      }
    `;
  }

  function applyThemeVars(el) {
    if (!el) return;
    const dark = isDarkTheme();
    el.style.setProperty('--agy-qr-hover-bg', dark ? 'rgba(255, 255, 255, 0.10)' : 'rgba(0, 0, 0, 0.06)');
    el.style.setProperty('--agy-qr-card-bg', dark ? '#202124' : '#ffffff');
    el.style.setProperty('--agy-qr-card-fg', dark ? '#f4f4f5' : '#18181b');
    el.style.setProperty('--agy-qr-card-border', dark ? 'rgba(255, 255, 255, 0.12)' : 'rgba(0, 0, 0, 0.09)');
    el.style.setProperty('--agy-qr-muted', dark ? '#a1a1aa' : '#71717a');
    el.style.setProperty('--agy-qr-divider', dark ? 'rgba(255, 255, 255, 0.10)' : 'rgba(0, 0, 0, 0.08)');
    el.style.setProperty('--agy-qr-row-hover', dark ? 'rgba(255, 255, 255, 0.08)' : 'rgba(0, 0, 0, 0.055)');
  }

  function buildRingSvg(poolKey, poolData) {
    const dark = isDarkTheme();
    const trackOpacity = dark ? '0.26' : '0.22';

    const f5 = clamp01(poolData?.fiveHour?.remaining);
    const fw = clamp01(poolData?.weekly?.remaining);

    const topFilled = f5 === null ? 0 : TOP_LEN * f5;
    const botFilled = fw === null ? 0 : BOT_LEN * fw;

    const gradId = `agy-qr-gemini-grad-${poolKey}`;
    const strokeRef = poolKey === 'gemini' ? `url(#${gradId})` : '#D97757';

    const defs = poolKey === 'gemini'
      ? `<defs>
          <linearGradient id="${gradId}" gradientUnits="userSpaceOnUse" x1="5" y1="14" x2="31" y2="22">
            <stop offset="0%" stop-color="#3B82F6"/>
            <stop offset="34%" stop-color="#8B5CF6"/>
            <stop offset="68%" stop-color="#EC4899"/>
            <stop offset="100%" stop-color="#10B981"/>
          </linearGradient>
          <linearGradient id="${gradId}-logo" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stop-color="#3B82F6"/>
            <stop offset="38%" stop-color="#8B5CF6"/>
            <stop offset="72%" stop-color="#EC4899"/>
            <stop offset="100%" stop-color="#10B981"/>
          </linearGradient>
        </defs>`
      : '';

    const GEMINI_LOGO_PATH = 'M164.93 86.68c-13.56-5.84-25.42-13.84-35.6-24.01-10.17-10.17-18.18-22.04-24.01-35.6-2.23-5.19-4.04-10.54-5.42-16.02C99.45 9.26 97.85 8 96 8s-3.45 1.26-3.9 3.05c-1.38 5.48-3.18 10.81-5.42 16.02-5.84 13.56-13.84 25.43-24.01 35.6-10.17 10.16-22.04 18.17-35.6 24.01-5.19 2.23-10.54 4.04-16.02 5.42C9.26 92.55 8 94.15 8 96s1.26 3.45 3.05 3.9c5.48 1.38 10.81 3.18 16.02 5.42 13.56 5.84 25.42 13.84 35.6 24.01 10.17 10.17 18.18 22.04 24.01 35.6 2.24 5.2 4.04 10.54 5.42 16.02A4.03 4.03 0 0 0 96 184c1.85 0 3.45-1.26 3.9-3.05 1.38-5.48 3.18-10.81 5.42-16.02 5.84-13.56 13.84-25.42 24.01-35.6 10.17-10.17 22.04-18.18 35.6-24.01 5.2-2.24 10.54-4.04 16.02-5.42A4.03 4.03 0 0 0 184 96c0-1.85-1.26-3.45-3.05-3.9-5.48-1.38-10.81-3.18-16.02-5.42';
    const CLAUDE_LOGO_PATH = 'M54.375 118.75L56.125 111L58.125 101L59.75 93L61.25 83.125L62.125 79.875L62 79.625L61.375 79.75L53.875 90L42.5 105.375L33.5 114.875L31.375 115.75L27.625 113.875L28 110.375L30.125 107.375L42.5 91.5L50 81.625L54.875 76L54.75 75.25H54.5L21.5 96.75L15.625 97.5L13 95.125L13.375 91.25L14.625 90L24.5 83.125L49.125 69.375L49.5 68.125L49.125 67.5H47.875L43.75 67.25L29.75 66.875L17.625 66.375L5.75 65.75L2.75 65.125L0 61.375L0.25 59.5L2.75 57.875L6.375 58.125L14.25 58.75L26.125 59.5L34.75 60L47.5 61.375H49.5L49.75 60.5L49.125 60L48.625 59.5L36.25 51.25L23 42.5L16 37.375L12.25 34.75L10.375 32.375L9.625 27.125L13 23.375L17.625 23.75L18.75 24L23.375 27.625L33.25 35.25L46.25 44.875L48.125 46.375L49 45.875V45.5L48.125 44.125L41.125 31.375L33.625 18.375L30.25 13L29.375 9.75C29.0417 8.625 28.875 7.375 28.875 6L32.75 0.750006L34.875 0L40.125 0.750006L42.25 2.625L45.5 10L50.625 21.625L58.75 37.375L61.125 42.125L62.375 46.375L62.875 47.75H63.75V47L64.375 38L65.625 27.125L66.875 13.125L67.25 9.125L69.25 4.375L73.125 1.87501L76.125 3.25L78.625 6.875L78.25 9.125L76.875 18.75L73.875 33.875L72 44.125H73.125L74.375 42.75L79.5 36L88.125 25.25L91.875 21L96.375 16.25L99.25 14H104.625L108.5 19.875L106.75 26L101.25 33L96.625 38.875L90 47.75L86 54.875L86.375 55.375H87.25L102.125 52.125L110.25 50.75L119.75 49.125L124.125 51.125L124.625 53.125L122.875 57.375L112.625 59.875L100.625 62.25L82.75 66.5L82.5 66.625L82.75 67L90.75 67.75L94.25 68H102.75L118.5 69.125L122.625 71.875L125 75.125L124.625 77.75L118.25 80.875L109.75 78.875L89.75 74.125L83 72.5H82V73L87.75 78.625L98.125 88L111.25 100.125L111.875 103.125L110.25 105.625L108.5 105.375L97 96.625L92.5 92.75L82.5 84.375H81.875V85.25L84.125 88.625L96.375 107L97 112.625L96.125 114.375L92.875 115.5L89.5 114.875L82.25 104.875L74.875 93.5L68.875 83.375L68.25 83.875L64.625 121.625L63 123.5L59.25 125L56.125 122.625L54.375 118.75Z';

    const centerLogo = poolKey === 'gemini'
      ? `<g transform="translate(12.2 12.2) scale(0.0604)"><path d="${GEMINI_LOGO_PATH}" fill="url(#${gradId}-logo)"/></g>`
      : `<g transform="translate(12.2 12.2) scale(0.0928)"><path d="${CLAUDE_LOGO_PATH}" fill="#D97757"/></g>`;

    return `<svg class="agy-qr-svg" viewBox="0 0 36 36" fill="none" aria-hidden="true">
      ${defs}
      <path d="${TOP_PATH}" stroke="${strokeRef}" stroke-width="3" stroke-linecap="round" opacity="${trackOpacity}"/>
      <path d="${BOT_PATH}" stroke="${strokeRef}" stroke-width="3" stroke-linecap="round" opacity="${trackOpacity}"/>
      <path d="${TOP_PATH}" stroke="${strokeRef}" stroke-width="3" stroke-linecap="round"
        stroke-dasharray="${topFilled.toFixed(3)} 999" opacity="${topFilled > 0.05 ? 1 : 0}"/>
      <path d="${BOT_PATH}" stroke="${strokeRef}" stroke-width="3" stroke-linecap="round"
        stroke-dasharray="${botFilled.toFixed(3)} 999" opacity="${botFilled > 0.05 ? 1 : 0}"/>
      ${centerLogo}
    </svg>`;
  }

  function ensureOverlay() {
    let overlay = document.getElementById(OVERLAY_ID);
    if (!overlay) {
      overlay = document.createElement('div');
      overlay.id = OVERLAY_ID;
      document.body.appendChild(overlay);
    }
    applyThemeVars(overlay);
    return overlay;
  }

  function renderOverlay() {
    const overlay = ensureOverlay();
    overlay.innerHTML = '';

    // 1. Hover pill tooltip on ring (only when that ring's popover is not open)
    if (hoveredRingKey && openPoolKey !== hoveredRingKey) {
      const btn = document.querySelector(`#${ROOT_ID} .agy-qr-btn[data-pool="${hoveredRingKey}"]`);
      const pool = state.pools[hoveredRingKey];
      if (btn && pool) {
        const rect = btn.getBoundingClientRect();
        const tip = document.createElement('div');
        tip.className = 'agy-qr-pill-tip';
        tip.innerHTML = `
          <div class="agy-qr-pill-tip-title">${pool.title}</div>
          <div>5 小时限额 · 剩余 ${formatPct(pool.fiveHour?.remaining)}</div>
          <div>每周限额 · 剩余 ${formatPct(pool.weekly?.remaining)}</div>
        `;
        overlay.appendChild(tip);
        const tipRect = tip.getBoundingClientRect();
        const left = Math.max(8, Math.min(window.innerWidth - tipRect.width - 8, rect.left + rect.width / 2 - tipRect.width / 2));
        const top = Math.max(8, rect.top - tipRect.height - 10);
        tip.style.left = `${Math.round(left)}px`;
        tip.style.top = `${Math.round(top)}px`;
      }
    }

    // 2. Click popover card
    if (openPoolKey) {
      const btn = document.querySelector(`#${ROOT_ID} .agy-qr-btn[data-pool="${openPoolKey}"]`);
      const pool = state.pools[openPoolKey];
      if (btn && pool) {
        const rect = btn.getBoundingClientRect();
        const pop = document.createElement('div');
        pop.className = 'agy-qr-popover';
        pop.dataset.pool = openPoolKey;
        pop.innerHTML = `
          <div class="agy-qr-pop-header">${pool.sourceLabel}</div>
          <div class="agy-qr-pop-divider"></div>
          <div class="agy-qr-pop-row" data-row="fiveHour">
            <span>5 小时用量上限</span>
            <span class="agy-qr-pop-row-val">剩余 ${formatPct(pool.fiveHour?.remaining)}</span>
          </div>
          <div class="agy-qr-pop-row" data-row="weekly">
            <span>每周限额</span>
            <span class="agy-qr-pop-row-val">剩余 ${formatPct(pool.weekly?.remaining)}</span>
          </div>
          <div class="agy-qr-pop-divider"></div>
          <button type="button" class="agy-qr-pop-action" data-action="refresh">
            <span>${state.refreshing ? '正在刷新…' : '刷新用量'}</span>
            <span class="agy-qr-pop-action-meta">${state.error ? '刷新失败' : formatUpdatedTime(state.updatedAt)}</span>
          </button>
        `;
        overlay.appendChild(pop);

        const popRect = pop.getBoundingClientRect();
        const left = Math.max(8, Math.min(window.innerWidth - popRect.width - 8, rect.left));
        const top = Math.max(8, rect.top - popRect.height - 10);
        pop.style.left = `${Math.round(left)}px`;
        pop.style.top = `${Math.round(top)}px`;

        pop.querySelectorAll('.agy-qr-pop-row').forEach(rowEl => {
          rowEl.addEventListener('mouseenter', () => {
            hoveredRowKind = rowEl.dataset.row;
            renderResetTip(overlay, pop, rowEl, pool[hoveredRowKind]);
          });
          rowEl.addEventListener('mouseleave', () => {
            hoveredRowKind = null;
            overlay.querySelectorAll('.agy-qr-reset-tip').forEach(n => n.remove());
          });
        });

        const refreshBtn = pop.querySelector('[data-action="refresh"]');
        if (refreshBtn) {
          refreshBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            triggerRefresh();
          });
        }
      }
    }
  }

  function renderResetTip(overlay, pop, rowEl, bucket) {
    overlay.querySelectorAll('.agy-qr-reset-tip').forEach(n => n.remove());
    if (!bucket) return;
    const popRect = pop.getBoundingClientRect();
    const rowRect = rowEl.getBoundingClientRect();
    const tip = document.createElement('div');
    tip.className = 'agy-qr-reset-tip';
    tip.textContent = formatResetCountdown(bucket.resetTime);
    overlay.appendChild(tip);
    const tipRect = tip.getBoundingClientRect();
    const left = Math.min(window.innerWidth - tipRect.width - 8, popRect.right + 10);
    const top = Math.max(8, rowRect.top + (rowRect.height - tipRect.height) / 2);
    tip.style.left = `${Math.round(left)}px`;
    tip.style.top = `${Math.round(top)}px`;
  }

  function triggerRefresh() {
    state.refreshing = true;
    renderOverlay();
    try {
      if (typeof window.__AGY_QUOTA_RINGS_REFRESH__ === 'function') {
        window.__AGY_QUOTA_RINGS_REFRESH__('manual');
      }
    } catch {}
  }

  function renderRings() {
    const root = document.getElementById(ROOT_ID);
    if (!root) return;
    applyThemeVars(root);
    for (const key of ['gemini', 'thirdParty']) {
      const btn = root.querySelector(`.agy-qr-btn[data-pool="${key}"]`);
      if (!btn) continue;
      btn.dataset.open = openPoolKey === key ? 'true' : 'false';
      btn.innerHTML = buildRingSvg(key, state.pools[key]);
    }
    renderOverlay();
  }

  function findSettingsAnchor() {
    const btns = document.querySelectorAll('button, a, [role="button"]');
    for (const b of btns) {
      const txt = (b.innerText || '').trim();
      if (/^(Settings|设置)$/.test(txt)) {
        const parent = b.parentElement;
        const container = parent?.parentElement;
        if (parent && container) return { container, beforeEl: parent };
      }
    }
    return null;
  }

  function mountWidget() {
    mountScheduled = false;
    injectStyles();
    const anchor = findSettingsAnchor();
    if (!anchor) return false;

    let root = document.getElementById(ROOT_ID);
    if (!root) {
      root = document.createElement('div');
      root.id = ROOT_ID;
      for (const key of ['gemini', 'thirdParty']) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'agy-qr-btn';
        btn.dataset.pool = key;
        btn.setAttribute('aria-label', state.pools[key].title);

        btn.addEventListener('mouseenter', () => {
          hoveredRingKey = key;
          renderOverlay();
        });
        btn.addEventListener('mouseleave', () => {
          if (hoveredRingKey === key) {
            hoveredRingKey = null;
            renderOverlay();
          }
        });
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          openPoolKey = openPoolKey === key ? null : key;
          hoveredRingKey = null;
          hoveredRowKind = null;
          renderRings();
        });
        root.appendChild(btn);
      }
    }

    if (root.parentElement !== anchor.container || root.nextElementSibling !== anchor.beforeEl) {
      anchor.container.insertBefore(root, anchor.beforeEl);
    }

    renderRings();
    return true;
  }

  function scheduleMount() {
    if (mountScheduled) return;
    mountScheduled = true;
    requestAnimationFrame(() => mountWidget());
  }

  const onDocClick = (e) => {
    if (!openPoolKey) return;
    const root = document.getElementById(ROOT_ID);
    const pop = document.querySelector(`#${OVERLAY_ID} .agy-qr-popover`);
    if ((root && root.contains(e.target)) || (pop && pop.contains(e.target))) return;
    openPoolKey = null;
    hoveredRowKind = null;
    renderRings();
  };

  const onKeyDown = (e) => {
    if (e.key === 'Escape' && openPoolKey) {
      openPoolKey = null;
      hoveredRowKind = null;
      renderRings();
    }
  };

  const onResize = () => {
    if (openPoolKey || hoveredRingKey) renderOverlay();
  };

  document.addEventListener('click', onDocClick, true);
  document.addEventListener('keydown', onKeyDown, true);
  window.addEventListener('resize', onResize);
  cleanupFns.push(
    () => document.removeEventListener('click', onDocClick, true),
    () => document.removeEventListener('keydown', onKeyDown, true),
    () => window.removeEventListener('resize', onResize),
  );

  observer = new MutationObserver(() => {
    if (!document.getElementById(ROOT_ID)) scheduleMount();
  });
  observer.observe(document.documentElement, { childList: true, subtree: true });

  window.__AGY_QUOTA_RINGS_UPDATE__ = (nextState) => {
    if (nextState && typeof nextState === 'object') {
      state = nextState;
      window.__AGY_QUOTA_RINGS_DATA__ = state;
    }
    if (!document.getElementById(ROOT_ID)) mountWidget();
    else renderRings();
  };

  window.__AGY_QUOTA_RINGS_DISPOSE__ = () => {
    try { observer?.disconnect(); } catch {}
    for (const fn of cleanupFns) { try { fn(); } catch {} }
    cleanupFns = [];
    try { document.getElementById(ROOT_ID)?.remove(); } catch {}
    try { document.getElementById(OVERLAY_ID)?.remove(); } catch {}
    try { document.getElementById(STYLE_ID)?.remove(); } catch {}
    delete window.__AGY_QUOTA_RINGS_INITIALIZED__;
    delete window.__AGY_QUOTA_RINGS_UPDATE__;
    delete window.__AGY_QUOTA_RINGS_DISPOSE__;
  };

  window.__AGY_QUOTA_RINGS_INITIALIZED__ = true;
  mountWidget();
})();
