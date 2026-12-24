// ==UserScript==
// @name         태진여객_자동배차_자동실행
// @namespace    https://gateapp.busanbus.or.kr/
// @version      1.14.14
// @description  gateapp.busanbus.or.kr 자동배차 화면이 열리면 클릭 없이 자동으로 깔끔한 배차표를 띄우고 3초 실시간 자동갱신·즉시 반영·검색·시간간격·다음출발(본인) 표시·노선 선택·Light/Dark 화면 선택을 제공합니다.
// @match        https://gateapp.busanbus.or.kr/*
// @run-at       document-idle
// @grant        GM_xmlhttpRequest
// @grant        unsafeWindow
// @require      https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/leaflet.js
// @connect      apis.data.go.kr
// @connect      cdn.jsdelivr.net
// @connect      unpkg.com
// @connect      script.google.com
// @connect      script.googleusercontent.com
// @connect      woojiwoong.github.io
// @updateURL    https://woojiwoong.github.io/BUS_system_DB/AutoJS/Busanbus_Dispatch_Auto_User.user.js
// @downloadURL  https://woojiwoong.github.io/BUS_system_DB/AutoJS/Busanbus_Dispatch_Auto_User.user.js
// ==/UserScript==

(function () {
  "use strict";

  const OVERLAY_ID = "bm-dispatch-overlay";
  const SCRIPT_VER = "1.14.14";
  const getScriptVersion = () => {
    try {
      if (typeof GM_info !== "undefined" && GM_info && GM_info.script && GM_info.script.version) {
        return GM_info.script.version;
      }
    } catch (e) {}
    return SCRIPT_VER;
  };
  const UPDATE_SCRIPT_URL = "https://woojiwoong.github.io/BUS_system_DB/AutoJS/Busanbus_Dispatch_Auto_User.user.js";
  const UPDATE_CHECK_INTERVAL_MS = 5 * 60 * 1000; // 새 버전 자동 확인 주기(5분)
  const compareVersions = (a, b) => {
    const pa = String(a || "").trim().split(".").map((n) => parseInt(n, 10) || 0);
    const pb = String(b || "").trim().split(".").map((n) => parseInt(n, 10) || 0);
    const len = Math.max(pa.length, pb.length);
    for (let i = 0; i < len; i++) {
      const da = pa[i] || 0;
      const db = pb[i] || 0;
      if (da !== db) return da > db ? 1 : -1;
    }
    return 0;
  };
  const FAB_ID = "bm-dispatch-fab";

  const AUTO_SEC = 3; // 실시간 갱신 주기(초)
  const REFRESH_DEBOUNCE_MS = 60; // DOM 변경 감지 후 안정화 대기(ms)
  const REFRESH_TIMEOUT_MS = 700; // 변경이 없을 때 최대 대기(ms)
  const ROUTE_WAIT_MAX_MS = 900; // 노선 변경 시 최대 대기(ms)
  const DEFAULT_ROUTE = "169"; // 기본 노선 번호
  const BIMS_SERVICE_KEY = "3010fb917ddad3d14136c6847a6bd10d703113d6f77f8ce1c3767981e86e466a";
  const BIMS_KEY_STORE = "bm-bims-service-key";
  const BIMS_API_BASE = "https://apis.data.go.kr/6260000/BusanBIMS";
  const BIMS_MAP_URL = "https://bus.busan.go.kr/busanBIMS/bus_map/map_main2.asp?menuNum=4";
  const LEAFLET_CSS = "https://unpkg.com/leaflet@1.9.4/dist/leaflet.css";
  const LEAFLET_JS = "https://unpkg.com/leaflet@1.9.4/dist/leaflet.js";
  const BUSAN_CENTER = [35.1796, 129.0756];
  const BIMS_POLL_MS = 10000; // 정류소 위치 갱신 주기(ms)
  const ADMIN_ID = "2022021"; // 관리자 버튼 표시 허용 로그인 아이디
  const SESSION_LOGIN_ID_KEY = "bm-session-login-id";

  // 로그인 화면 입력값/제출값 감지하여 세션 아이디로 저장 (배차 행에 본인 표시가 없어도 관리자 판별 가능)
  const extractIdCandidate = (val) => {
    const s = String(val || "").trim();
    if (!s) return "";
    if (/^\d{5,10}$/.test(s)) return s;
    const m = s.match(/(?:^|\D)(\d{5,10})(?:\D|$)/);
    return m ? m[1] : "";
  };

  const saveSessionLoginId = (id) => {
    const clean = String(id || "").trim();
    if (!clean) return;
    try {
      sessionStorage.setItem(SESSION_LOGIN_ID_KEY, clean);
    } catch (e) {}
  };

  let pendingLoginInputId = "";
  const findLoginInputValue = (root = document) => {
    const pw = root.querySelector('input[type="password"]');
    if (!pw) return "";
    const scope = pw.closest("form") || root;
    const inputs = Array.from(
      scope.querySelectorAll('input[type="text"], input[type="tel"], input[type="number"], input:not([type])')
    );
    for (const el of inputs) {
      if (el.disabled || el.readOnly) continue;
      const cand = extractIdCandidate(el.value);
      if (cand) return cand;
    }
    return "";
  };

  const commitLoginFormCapture = (target) => {
    const form = target && target.closest ? target.closest("form") : null;
    const captured =
      findLoginInputValue(form || document) ||
      (pendingLoginInputId ? extractIdCandidate(pendingLoginInputId) : "");
    if (captured) {
      saveSessionLoginId(captured);
    }
  };

  document.addEventListener(
    "input",
    (e) => {
      const el = e.target;
      if (!el || el.tagName !== "INPUT") return;
      const t = (el.type || "text").toLowerCase();
      if (t === "password" || t === "checkbox" || t === "radio" || t === "hidden") return;
      if (!document.querySelector('input[type="password"]')) return;
      const cand = extractIdCandidate(el.value);
      if (cand) pendingLoginInputId = cand;
    },
    true
  );

  document.addEventListener(
    "submit",
    (e) => {
      if (!document.querySelector('input[type="password"]')) return;
      commitLoginFormCapture(e.target);
    },
    true
  );

  document.addEventListener(
    "click",
    (e) => {
      if (!document.querySelector('input[type="password"]')) return;
      const btn = e.target && e.target.closest ? e.target.closest('button, input[type="submit"], a[role="button"]') : null;
      if (btn) commitLoginFormCapture(btn);
    },
    true
  );

  document.addEventListener(
    "keydown",
    (e) => {
      if (e.key !== "Enter") return;
      if (!document.querySelector('input[type="password"]')) return;
      commitLoginFormCapture(e.target);
    },
    true
  );
  const ACTIVE_USERS_STORE_KEY = "bm-active-users";
  const ACTIVE_USER_TTL_MS = 10 * 60 * 1000; // 로컬 접속자 유지 시간(10분)
  const PRESENCE_API_URL = "https://script.google.com/macros/s/AKfycbxW8IdUpyIcE0cboohSLdyV5XvAFlarRccSpNvSz59JXG-E9BBPSpuYcTJWeKmJwjwpbg/exec"; // 선택: 다중 기기 실시간 접속자 조회용 서버 API URL

  let dismissed = false;

  // 배차 화면 여부: 배차 카드가 있거나, 노선 선택 버튼이 있으면 배차 화면으로 본다(데이터 없음 포함)
  const onDispatchScreen = () =>
    document.querySelectorAll(".auto-car-grid-datas > .card").length > 0 ||
    Boolean(document.querySelector(".custom-dropdown-button > button"));

  const readData = () => {
    const routeBtn = document.querySelector(".custom-dropdown-button > button, .dropdown-toggle");
    const route = routeBtn ? routeBtn.textContent.trim().split(/\s+/)[0] : "";
    const cards = Array.from(document.querySelectorAll(".auto-car-grid-datas > .card"));
    const rows = cards
      .map((c) => {
        const bg = (c.style.backgroundColor || getComputedStyle(c).backgroundColor || "")
          .replace(/\s+/g, "")
          .toLowerCase();
        const hl = bg.includes("0,82,204") || bg.includes("#0052cc");
        const cols = Array.from(c.querySelectorAll(".auto-car-grid-body-text")).map((d) =>
          d.textContent.trim()
        );
        return {
          turn: cols[0] || "",
          time: cols[1] || "",
          bus: cols[2] || "",
          driver: cols[3] || "",
          note: cols[4] || "",
          hl,
        };
      })
      .filter((r) => r.turn || r.time || r.bus || r.driver);
    return { route, rows };
  };

  const dataSig = (d) =>
    `${d.route}|${d.rows
      .map((r) => `${r.turn}\t${r.time}\t${r.bus}\t${r.driver}\t${r.note || ""}\t${r.hl ? 1 : 0}`)
      .join("\n")}`;

  const clickSiteRefresh = () => {
    const ico = document.querySelector('svg[data-icon="rotate-right"]');
    const btn = ico ? ico.closest("button") : null;
    if (btn) {
      btn.click();
      return true;
    }
    return false;
  };

  const esc = (s) =>
    String(s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");

  const ensureFab = () => {
    if (document.getElementById(FAB_ID)) return;
    const fab = document.createElement("button");
    fab.id = FAB_ID;
    fab.type = "button";
    fab.textContent = "배차표 열기";
    fab.style.cssText =
      "position:fixed;right:14px;bottom:78px;z-index:2147483646;padding:10px 14px;border:none;border-radius:999px;background:#0052cc;color:#fff;font-size:13px;font-weight:700;box-shadow:0 4px 12px rgba(0,82,204,.35);cursor:pointer;";
    fab.addEventListener("click", () => {
      dismissed = false;
      openOverlay();
    });
    document.body.appendChild(fab);
  };

  const removeFab = () => {
    const fab = document.getElementById(FAB_ID);
    if (fab) fab.remove();
  };

  const openOverlay = () => {
    if (document.getElementById(OVERLAY_ID)) return;
    if (!onDispatchScreen()) return;
    const initial = readData();

    removeFab();

    let data = initial;
    let lastSig = dataSig(initial);
    let onlyHl = false;
    let theme = "dark"; // 기본값 Dark
    try {
      if (localStorage.getItem("bm-theme") === "white") theme = "white";
    } catch (e) {}

    let pendingTimer = null;
    let pendingPollTimer = null;
    let pendingSettleTimer = null;
    let gridDebounceTimer = null;
    let pendingState = null;       // { isAuto, clicked, beforeSig }
    let autoTimer = null;          // 자동갱신 타이머 (1초 단위)
    let autoOn = false;            // 자동갱신 상태
    let countdown = AUTO_SEC;      // 카운트다운 초
    let lastNowMin = -1;

    const wrap = document.createElement("div");
    wrap.id = OVERLAY_ID;
    wrap.style.cssText =
      'position:fixed;inset:0;z-index:2147483647;background:#f1f5f9;display:flex;flex-direction:column;font-family:-apple-system,BlinkMacSystemFont,"Apple SD Gothic Neo","Noto Sans KR",sans-serif;color:#0f172a;';

    wrap.innerHTML = `
      <style>
        #${OVERLAY_ID}, #${OVERLAY_ID} * { box-sizing: border-box; }
        #${OVERLAY_ID} .bm-top {
          flex: 0 0 auto;
          background: #fff;
          border-bottom: 1px solid #e2e8f0;
          padding: max(10px, env(safe-area-inset-top)) 12px 10px;
          display: flex;
          flex-direction: column;
          align-items: center;
        }
        #${OVERLAY_ID} .bm-top-inner {
          width: 100%;
          max-width: 960px;
          display: flex;
          flex-direction: column;
          gap: 8px;
        }
        #${OVERLAY_ID} .bm-hrow {
          width: 100%;
          display: flex;
          align-items: center;
          justify-content: space-between;
          flex-wrap: nowrap;
          white-space: nowrap;
          gap: 6px;
        }
        #${OVERLAY_ID} .bm-hrow-1-left {
          display: flex;
          align-items: center;
          gap: 7px;
          min-width: 0;
          flex: 1 1 auto;
        }
        #${OVERLAY_ID} #bm-route {
          background: #0052cc;
          color: #fff;
          font-weight: 700;
          height: 30px;
          padding: 0 clamp(8px, 2.4vw, 11px);
          border-radius: 8px;
          font-size: clamp(12px, 3.2vw, 13px);
          border: none;
          cursor: pointer;
          white-space: nowrap;
          flex-shrink: 0;
          display: inline-flex;
          align-items: center;
          justify-content: center;
        }
        #${OVERLAY_ID} .bm-title {
          font-size: clamp(12.5px, 3.7vw, 14.5px);
          font-weight: 700;
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
          min-width: 0;
          line-height: 1.2;
        }
        #${OVERLAY_ID} .bm-hrow-1-right {
          display: inline-flex;
          align-items: center;
          gap: 6px;
          flex-shrink: 0;
          white-space: nowrap;
        }
        #${OVERLAY_ID} .bm-ver {
          font-size: clamp(10.5px, 2.9vw, 12px);
          font-weight: 600;
          color: #64748b;
          white-space: nowrap;
          flex-shrink: 0;
        }
        #${OVERLAY_ID} #bm-admin-btn {
          display: none;
          height: 24px;
          padding: 0 8px;
          border: 1px solid #f59e0b;
          background: #fef3c7;
          color: #92400e;
          border-radius: 6px;
          font-size: clamp(10.5px, 2.8vw, 11.5px);
          font-weight: 800;
          cursor: pointer;
          align-items: center;
          justify-content: center;
          white-space: nowrap;
          flex-shrink: 0;
        }
        #${OVERLAY_ID}[data-theme="dark"] #bm-admin-btn {
          background: #78350f;
          color: #fde68a;
          border-color: #f59e0b;
        }
        #${OVERLAY_ID} #bm-update-banner {
          display: none;
          width: 100%;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
          padding: 6px 10px;
          border-radius: 8px;
          background: #dcfce7;
          border: 1px solid #22c55e;
          color: #14532d;
          font-size: 12px;
          font-weight: 700;
        }
        #${OVERLAY_ID}[data-theme="dark"] #bm-update-banner {
          background: #14532d;
          border-color: #22c55e;
          color: #dcfce7;
        }
        #${OVERLAY_ID} #bm-update-btn {
          height: 26px;
          padding: 0 10px;
          border: none;
          border-radius: 6px;
          background: #16a34a;
          color: #fff;
          font-size: 12px;
          font-weight: 800;
          cursor: pointer;
          white-space: nowrap;
          flex-shrink: 0;
        }
        #${OVERLAY_ID} .bm-hrow-2 {
          gap: clamp(4px, 1.5vw, 8px);
          overflow: hidden;
        }
        #${OVERLAY_ID} #bm-refresh {
          height: 32px;
          padding: 0 clamp(7px, 2.2vw, 10px);
          border: 1px solid #0052cc;
          background: #e8f0fe;
          color: #0052cc;
          border-radius: 8px;
          font-size: clamp(11px, 3vw, 12px);
          font-weight: 700;
          cursor: pointer;
          flex-shrink: 0;
          white-space: nowrap;
        }
        #${OVERLAY_ID} .bm-status {
          display: inline-flex;
          align-items: center;
          gap: clamp(4px, 1.6vw, 7px);
          flex-shrink: 0;
          white-space: nowrap;
        }
        #${OVERLAY_ID} #bm-live {
          display: inline-flex;
          align-items: center;
          gap: 4px;
          font-size: clamp(10.5px, 3vw, 12px);
          font-weight: 700;
          color: #16a34a;
          flex-shrink: 0;
          white-space: nowrap;
        }
        #${OVERLAY_ID} .bm-live-dot {
          width: 7px;
          height: 7px;
          border-radius: 50%;
          background: #16a34a;
          display: inline-block;
          flex-shrink: 0;
        }
        #${OVERLAY_ID} #bm-countdown {
          display: inline-block;
          font-size: clamp(13px, 3.6vw, 15px);
          font-weight: 800;
          color: #ef4444;
          min-width: 14px;
          text-align: center;
          flex-shrink: 0;
          font-variant-numeric: tabular-nums;
        }
        #${OVERLAY_ID} .bm-theme {
          display: inline-flex;
          align-items: center;
          gap: clamp(4px, 1.5vw, 7px);
          font-size: clamp(10.5px, 3vw, 12px);
          font-weight: 600;
          color: #334155;
          flex-shrink: 0;
          white-space: nowrap;
        }
        #${OVERLAY_ID} .bm-theme label {
          display: inline-flex;
          align-items: center;
          gap: 3px;
          cursor: pointer;
          white-space: nowrap;
        }
        #${OVERLAY_ID} .bm-theme input[type="radio"] {
          margin: 0;
          width: 14px;
          height: 14px;
          accent-color: #0052cc;
          flex-shrink: 0;
        }
        #${OVERLAY_ID} #bm-close {
          height: 32px;
          padding: 0 clamp(8px, 2.5vw, 12px);
          border: none;
          background: #0f172a;
          color: #fff;
          border-radius: 8px;
          font-size: clamp(11px, 3vw, 12px);
          font-weight: 600;
          cursor: pointer;
          flex-shrink: 0;
          white-space: nowrap;
        }
        #${OVERLAY_ID} .bm-hrow-3 {
          gap: 6px;
        }
        #${OVERLAY_ID} #bm-q {
          flex: 1 1 0;
          min-width: 0;
          height: 34px;
          padding: 0 10px;
          border: 1px solid #cbd5e1;
          border-radius: 8px;
          font-size: clamp(12px, 3.2vw, 13px);
          outline: none;
        }
        #${OVERLAY_ID} #bm-only,
        #${OVERLAY_ID} #bm-jump,
        #${OVERLAY_ID} #bm-map {
          height: 34px;
          padding: 0 clamp(8px, 2.5vw, 11px);
          border-radius: 8px;
          font-size: clamp(13.5px, 3.1vw, 14.5px);
          font-weight: 800;
          cursor: pointer;
          flex-shrink: 0;
          white-space: nowrap;
        }
        #${OVERLAY_ID} #bm-only {
          border: 1px solid #cbd5e1;
          background: #fff;
          color: #334155;
        }
        #${OVERLAY_ID} #bm-jump {
          display: none !important;
        }
        #${OVERLAY_ID} #bm-jump,
        #${OVERLAY_ID} #bm-map {
          border: 1px solid #bfdbfe;
          background: #e8f0fe;
          color: #0052cc;
        }
        #${OVERLAY_ID} .bm-body {
          flex: 1 1 auto;
          min-height: 0;
          display: flex;
          flex-direction: column;
          width: 100%;
          max-width: 960px;
          margin: 0 auto;
          padding: 10px 12px max(10px, env(safe-area-inset-bottom));
        }
        @media (max-width: 375px) {
          #${OVERLAY_ID} .bm-top { padding: max(8px, env(safe-area-inset-top)) 8px 8px; }
          #${OVERLAY_ID} .bm-top-inner { gap: 7px; }
          #${OVERLAY_ID} .bm-hrow-2 { gap: 3px; }
          #${OVERLAY_ID} #bm-refresh,
          #${OVERLAY_ID} #bm-close { height: 30px; padding: 0 7px; font-size: 11px; }
          #${OVERLAY_ID} #bm-live { font-size: 10.5px; gap: 3px; }
          #${OVERLAY_ID} .bm-theme { font-size: 10.5px; gap: 4px; }
          #${OVERLAY_ID} .bm-theme input[type="radio"] { width: 13px; height: 13px; }
          #${OVERLAY_ID} .bm-body { padding: 8px 8px max(8px, env(safe-area-inset-bottom)); }
        }
        #${OVERLAY_ID} .bm-credit {
          position: fixed;
          left: 50%;
          bottom: max(8px, env(safe-area-inset-bottom));
          transform: translateX(-50%);
          z-index: 2147483647;
          padding: 4px 12px;
          border-radius: 999px;
          font-size: 11px;
          font-weight: 600;
          letter-spacing: 0.02em;
          color: #475569;
          background: rgba(255, 255, 255, 0.85);
          border: 1px solid rgba(148, 163, 184, 0.35);
          backdrop-filter: blur(6px);
          -webkit-backdrop-filter: blur(6px);
          pointer-events: none;
          white-space: nowrap;
        }
        #${OVERLAY_ID}[data-theme="dark"] .bm-credit {
          color: #94a3b8;
          background: rgba(15, 23, 42, 0.82);
          border-color: rgba(148, 163, 184, 0.25);
        }
        #${OVERLAY_ID} .bm-grid-cols {
          display: grid;
          grid-template-columns: 0.52fr 0.78fr 0.88fr 0.82fr 1.35fr;
          align-items: center;
        }
        #${OVERLAY_ID} .bm-stop-wrap {
          display: flex;
          flex-direction: column;
          align-items: center;
          justify-content: center;
          gap: 2px;
          min-width: 0;
          line-height: 1.15;
          cursor: pointer;
        }
        #${OVERLAY_ID} .bm-dir-badge {
          display: inline-block;
          padding: 1px 5px;
          border-radius: 999px;
          font-size: 10px;
          font-weight: 800;
          line-height: 1.25;
          color: #fff;
          white-space: nowrap;
        }
        #${OVERLAY_ID} .bm-dir-up { background: #2563eb; }
        #${OVERLAY_ID} .bm-dir-dn { background: #059669; }
        #${OVERLAY_ID} .bm-hl .bm-dir-up { background: #1d4ed8; box-shadow: inset 0 0 0 1px rgba(255,255,255,.65); }
        #${OVERLAY_ID} .bm-hl .bm-dir-dn { background: #059669; box-shadow: inset 0 0 0 1px rgba(255,255,255,.65); }
        #${OVERLAY_ID} .bm-stop-name {
          font-size: 11.5px;
          font-weight: 600;
          max-width: 100%;
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
        }
        #${OVERLAY_ID} .bm-stop-empty {
          font-size: 12px;
          opacity: 0.45;
        }
        #${OVERLAY_ID}[data-only-hl="1"] .bm-grid-cols {
          grid-template-columns: 0.7fr 1fr 1fr 1.15fr;
        }
        #${OVERLAY_ID}[data-only-hl="1"] .bm-h-stop,
        #${OVERLAY_ID}[data-only-hl="1"] .bm-c-stop {
          display: none !important;
        }
        @media (max-width: 390px) {
          #${OVERLAY_ID} .bm-grid-cols {
            grid-template-columns: 0.48fr 0.76fr 0.86fr 0.78fr 1.32fr;
          }
          #${OVERLAY_ID}[data-only-hl="1"] .bm-grid-cols {
            grid-template-columns: 0.7fr 1fr 1fr 1.15fr;
          }
          #${OVERLAY_ID} .bm-row { font-size: 13.5px !important; }
          #${OVERLAY_ID} .bm-stop-name { font-size: 10.5px; }
        }
        #${OVERLAY_ID} #bm-list { padding-bottom: 34px; }
        #${OVERLAY_ID}[data-theme="dark"] .bm-top{background:#111827!important;border-color:#1f2937!important;}
        #${OVERLAY_ID}[data-theme="dark"] .bm-card{background:#111827!important;border-color:#1f2937!important;}
        #${OVERLAY_ID}[data-theme="dark"] .bm-title{color:#f1f5f9!important;}
        #${OVERLAY_ID}[data-theme="dark"] .bm-ver{color:#94a3b8!important;}
        #${OVERLAY_ID}[data-theme="dark"] .bm-theme{color:#e2e8f0!important;}
        #${OVERLAY_ID}[data-theme="dark"] #bm-q{background:#0f172a!important;color:#e2e8f0!important;border-color:#334155!important;}
        #${OVERLAY_ID}[data-theme="dark"] #bm-refresh,
        #${OVERLAY_ID}[data-theme="dark"] #bm-jump,
        #${OVERLAY_ID}[data-theme="dark"] #bm-map{background:#1e3a8a!important;color:#bfdbfe!important;border-color:#3b82f6!important;}
        #${OVERLAY_ID}[data-theme="dark"] #bm-close{background:#334155!important;}
        #${OVERLAY_ID}[data-theme="dark"] .bm-pk{background:#111827!important;}
        #${OVERLAY_ID}[data-theme="dark"] .bm-pk-h{color:#f1f5f9!important;border-color:#1f2937!important;}
        #${OVERLAY_ID}[data-theme="dark"] .bm-pk-b{background:#111827!important;color:#e5e7eb!important;border-color:#1f2937!important;}
        #${OVERLAY_ID}[data-theme="dark"] .bm-pk-b.bm-pk-cur{background:#1e3a8a!important;color:#bfdbfe!important;}
        #${OVERLAY_ID}[data-theme="white"] .bm-top{background:#fff!important;}
        #${OVERLAY_ID}[data-theme="white"] .bm-card{background:#fff!important;}
        #${OVERLAY_ID}[data-theme="white"] .bm-title,
        #${OVERLAY_ID}[data-theme="white"] .bm-theme,
        #${OVERLAY_ID}[data-theme="white"] #bm-q{color:#000!important;}
        #${OVERLAY_ID}[data-theme="white"] #bm-q{background:#fff!important;}
        #${OVERLAY_ID}[data-theme="white"] .bm-pk-h,
        #${OVERLAY_ID}[data-theme="white"] .bm-pk-b:not(.bm-pk-cur){color:#000!important;}
      </style>
      <div class="bm-top">
        <div class="bm-top-inner">
          <div class="bm-hrow bm-hrow-1">
            <div class="bm-hrow-1-left">
              <button id="bm-route" type="button"></button>
              <strong class="bm-title">태진여객_자동배차_관리시스템</strong>
            </div>
            <div class="bm-hrow-1-right">
              <span class="bm-ver">Ver ${esc(getScriptVersion())}</span>
              <button id="bm-admin-btn" type="button">관리자</button>
            </div>
          </div>
          <div id="bm-update-banner">
            <span id="bm-update-text">새 버전이 있습니다</span>
            <button id="bm-update-btn" type="button">업데이트</button>
          </div>
          <div class="bm-hrow bm-hrow-2">
            <button id="bm-refresh" type="button">지금 갱신</button>
            <div class="bm-status">
              <span id="bm-live"><span class="bm-live-dot"></span>실시간 갱신중</span>
              <span id="bm-countdown">${AUTO_SEC}</span>
            </div>
            <div class="bm-theme">
              <label><input type="radio" name="bm-theme" value="white">Light</label>
              <label><input type="radio" name="bm-theme" value="dark">Dark</label>
            </div>
            <button id="bm-close" type="button">닫기</button>
          </div>
          <div class="bm-hrow bm-hrow-3">
            <input id="bm-q" type="text" placeholder="회차·시간·차량·승무원·정류소 검색">
            <button id="bm-only" type="button">시간간격</button>
            <button id="bm-jump" type="button">다음출발</button>
            <button id="bm-map" type="button">버스위치</button>
          </div>
        </div>
      </div>
      <div class="bm-body">
        <div class="bm-card" style="flex:1 1 auto;min-height:0;display:flex;flex-direction:column;background:#fff;border:1px solid #e2e8f0;border-radius:12px;overflow:hidden;">
          <div class="bm-grid-cols" style="flex:0 0 auto;background:#bae6fd;border-bottom:1px solid #7dd3fc;font-weight:800;font-size:14px;color:#000;text-align:center;">
            <div style="padding:10px 2px;">회차</div>
            <div style="padding:10px 2px;">출발시간</div>
            <div style="padding:10px 2px;">차량번호</div>
            <div style="padding:10px 2px;">승무원</div>
            <div class="bm-h-stop" style="padding:10px 2px;white-space:nowrap;">현재버스위치</div>
          </div>
          <div id="bm-list" style="flex:1 1 auto;min-height:0;overflow-y:auto;-webkit-overflow-scrolling:touch;"></div>
        </div>
      </div>
      <div id="bm-toast" style="position:fixed;bottom:calc(38px + env(safe-area-inset-bottom));left:50%;transform:translateX(-50%);background:#0f172a;color:#fff;padding:8px 16px;border-radius:999px;font-size:12.5px;opacity:0;pointer-events:none;transition:opacity .15s;z-index:2147483647;"></div>
      <div class="bm-credit">Program by 우지웅</div>
    `;
    document.body.appendChild(wrap);

    const routeEl = wrap.querySelector("#bm-route");
    const refreshEl = wrap.querySelector("#bm-refresh");
    const qEl = wrap.querySelector("#bm-q");
    const onlyEl = wrap.querySelector("#bm-only");
    const listEl = wrap.querySelector("#bm-list");
    const toastEl = wrap.querySelector("#bm-toast");
    const countdownEl = wrap.querySelector("#bm-countdown");
    const adminBtnEl = wrap.querySelector("#bm-admin-btn");
    const updateBannerEl = wrap.querySelector("#bm-update-banner");
    const updateTextEl = wrap.querySelector("#bm-update-text");
    const updateBtnEl = wrap.querySelector("#bm-update-btn");

    let tTimer = null;
    const toast = (msg) => {
      toastEl.textContent = msg;
      toastEl.style.opacity = "1";
      clearTimeout(tTimer);
      tTimer = setTimeout(() => {
        toastEl.style.opacity = "0";
      }, 1800);
    };

    let mapPollTimer = null;
    let tableBimsTimer = null;
    let liveBuses = [];
    let liveBusesRoute = "";
    let isTableBimsFetching = false;
    let leafletLoadPromise = null;
    let routeIdCache = {};

    const getPageWindow = () => (typeof unsafeWindow !== "undefined" ? unsafeWindow : window);
    const getLeafletLib = () => {
      try {
        if (typeof L !== "undefined" && L && typeof L.map === "function") return L;
      } catch (e) {}
      const pw = getPageWindow();
      if (pw && pw.L && typeof pw.L.map === "function") return pw.L;
      if (window.L && typeof window.L.map === "function") return window.L;
      return null;
    };

    const ensureLeafletCss = async () => {
      if (document.getElementById("bm-leaflet-css-inline") || document.querySelector(`link[href="${LEAFLET_CSS}"]`)) {
        return;
      }
      try {
        const css = await gmGetText("https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/leaflet.css");
        if (css && css.includes(".leaflet-container")) {
          const st = document.createElement("style");
          st.id = "bm-leaflet-css-inline";
          st.textContent = css;
          document.head.appendChild(st);
          return;
        }
      } catch (e) {}
      const link = document.createElement("link");
      link.rel = "stylesheet";
      link.href = LEAFLET_CSS;
      document.head.appendChild(link);
    };

    const loadScriptOnce = (src) =>
      new Promise((resolve, reject) => {
        const script = document.createElement("script");
        script.src = src;
        script.async = true;
        script.onload = () => resolve();
        script.onerror = () => reject(new Error(`CDN load failed: ${src}`));
        document.head.appendChild(script);
      });

    const loadLeaflet = () => {
      const existing = getLeafletLib();
      if (existing) {
        ensureLeafletCss();
        return Promise.resolve(existing);
      }
      if (leafletLoadPromise) return leafletLoadPromise;

      leafletLoadPromise = (async () => {
        await ensureLeafletCss();
        const urls = [
          "https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/leaflet.js",
          LEAFLET_JS,
        ];
        for (const url of urls) {
          try {
            await loadScriptOnce(url);
            const lib = getLeafletLib();
            if (lib) return lib;
          } catch (e) {}
        }
        leafletLoadPromise = null;
        throw new Error("Leaflet 로드 차단됨 (스크립트 @require 적용 필요)");
      })();
      return leafletLoadPromise;
    };

    const getBimsKey = () => {
      try {
        const saved = (localStorage.getItem(BIMS_KEY_STORE) || "").trim();
        if (saved) return saved;
      } catch (e) {}
      return BIMS_SERVICE_KEY;
    };

    const setBimsKey = (k) => {
      try {
        const clean = (k || "").trim();
        if (clean) localStorage.setItem(BIMS_KEY_STORE, clean);
        else localStorage.removeItem(BIMS_KEY_STORE);
      } catch (e) {}
    };

    const encodeServiceKey = (k) => (k.includes("%") ? k : encodeURIComponent(k));

    const gmGetText = (url) =>
      new Promise((resolve, reject) => {
        if (typeof GM_xmlhttpRequest === "function") {
          GM_xmlhttpRequest({
            method: "GET",
            url,
            timeout: 8000,
            onload: (res) => {
              if (res.status >= 200 && res.status < 300) resolve(res.responseText);
              else reject(new Error(`HTTP ${res.status}`));
            },
            onerror: () => reject(new Error("네트워크 오류")),
            ontimeout: () => reject(new Error("요청 시간 초과")),
          });
        } else {
          fetch(url)
            .then((r) => (r.ok ? r.text() : Promise.reject(new Error(`HTTP ${r.status}`))))
            .then(resolve)
            .catch(reject);
        }
      });

    const gmPostText = (url, bodyObj) =>
      new Promise((resolve, reject) => {
        const dataStr = JSON.stringify(bodyObj);
        if (typeof GM_xmlhttpRequest === "function") {
          GM_xmlhttpRequest({
            method: "POST",
            url,
            data: dataStr,
            headers: { "Content-Type": "text/plain;charset=utf-8" },
            timeout: 8000,
            onload: (res) => {
              if (res.status >= 200 && res.status < 300) resolve(res.responseText);
              else reject(new Error(`HTTP ${res.status}`));
            },
            onerror: () => reject(new Error("네트워크 오류")),
            ontimeout: () => reject(new Error("요청 시간 초과")),
          });
        } else {
          fetch(url, {
            method: "POST",
            headers: { "Content-Type": "text/plain;charset=utf-8" },
            body: dataStr,
          })
            .then((r) => (r.ok ? r.text() : Promise.reject(new Error(`HTTP ${r.status}`))))
            .then(resolve)
            .catch(reject);
        }
      });

    const xmlText = (el, tags) => {
      const lowers = tags.map((t) => t.toLowerCase());
      const children = el.getElementsByTagName("*");
      for (const want of lowers) {
        for (let i = 0; i < children.length; i++) {
          const n = children[i];
          if ((n.localName || n.tagName || "").toLowerCase() === want) {
            const v = (n.textContent || "").trim();
            if (v !== "") return v;
          }
        }
      }
      return "";
    };

    const parseApiError = (doc) => {
      const code = xmlText(doc, ["resultCode", "returnReasonCode"]);
      const msg = xmlText(doc, ["resultMsg", "errMsg"]);
      if (code && code !== "00" && code !== "0") {
        return `${msg || "API 오류"} (코드: ${code})`;
      }
      return "";
    };

    const fetchRouteLineId = async (routeNo, serviceKey) => {
      if (routeIdCache[routeNo]) return routeIdCache[routeNo];
      const url = `${BIMS_API_BASE}/busInfo?serviceKey=${encodeServiceKey(serviceKey)}&lineno=${encodeURIComponent(routeNo)}`;
      const xmlStr = await gmGetText(url);
      const doc = new DOMParser().parseFromString(xmlStr, "text/xml");
      const apiErr = parseApiError(doc);
      if (apiErr) throw new Error(apiErr);
      const items = Array.from(doc.getElementsByTagName("item"));
      const targetLine = String(routeNo || DEFAULT_ROUTE).replace(/번\s*$/, "").trim();
      const normLine = (v) => String(v || "").replace(/번\s*$/, "").trim();
      const exact =
        items.find((it) => normLine(xmlText(it, ["lineno"])) === targetLine) ||
        items.find((it) => normLine(xmlText(it, ["buslinenum"])) === targetLine);
      const pick = exact || (items.length === 1 ? items[0] : null);
      const lineId = pick ? xmlText(pick, ["lineid"]) : "";
      if (lineId) routeIdCache[routeNo] = lineId;
      return lineId;
    };

    const fetchBusPositions = async (lineId, serviceKey) => {
      const url = `${BIMS_API_BASE}/busInfoByRouteId?serviceKey=${encodeServiceKey(serviceKey)}&lineid=${encodeURIComponent(lineId)}`;
      const xmlStr = await gmGetText(url);
      const doc = new DOMParser().parseFromString(xmlStr, "text/xml");
      const apiErr = parseApiError(doc);
      if (apiErr) throw new Error(apiErr);
      const items = Array.from(doc.getElementsByTagName("item"));
      let turnaroundIdx = -1;
      items.forEach((it, idx) => {
        const rp = xmlText(it, ["rpoint"]).toUpperCase();
        if (rp === "1" || rp === "Y" || (rp && rp !== "0" && Number(rp) > 0)) {
          const bidx = parseInt(xmlText(it, ["bstopidx"]), 10);
          turnaroundIdx = Number.isFinite(bidx) ? bidx : idx;
        }
      });
      const buses = items
        .map((it, idx) => {
          const lat = parseFloat(xmlText(it, ["lat", "gpsy", "gpslati", "nodey", "y"]));
          const lng = parseFloat(xmlText(it, ["lin", "lon", "gpsx", "lng", "gpslong", "nodex", "x"]));
          const carNo = xmlText(it, ["carno", "vehicleno", "busno"]);
          const stopNm = xmlText(it, ["bstopnm", "nodenm", "stopname"]);
          const gpsYm = xmlText(it, ["gpsym", "gpstm"]);
          const bidxRaw = parseInt(xmlText(it, ["bstopidx"]), 10);
          const bidx = Number.isFinite(bidxRaw) ? bidxRaw : idx;
          let dir = "";
          if (turnaroundIdx >= 0) {
            dir = bidx <= turnaroundIdx ? "상행" : "하행";
          }
          const hasCoord = Number.isFinite(lat) && Number.isFinite(lng) && lat > 30 && lng > 120;
          return { lat, lng, carNo, stopNm, gpsYm, dir, hasCoord };
        })
        .filter((x) => x.carNo || x.hasCoord);
      const sampleTags = items[0]
        ? Array.from(items[0].children).map((c) => c.localName || c.tagName).slice(0, 12).join(",")
        : "";
      return { buses, rawCount: items.length, sampleTags };
    };

    const findBusPosition = (busNo, buses = liveBuses) => {
      const target = String(busNo || "").trim();
      if (!target || !buses || !buses.length) return null;
      const targetDigits = target.replace(/\D/g, "");
      const busShort = targetDigits.length >= 4 ? targetDigits.slice(-4) : "";
      let hit = buses.find((b) => {
        const c = String(b.carNo || "").trim();
        return c && (c === target || c.includes(target));
      });
      if (!hit && busShort) {
        hit = buses.find((b) => {
          const cd = String(b.carNo || "").replace(/\D/g, "");
          return cd && (cd.endsWith(busShort) || cd.includes(busShort));
        });
      }
      return hit || null;
    };

    const refreshTablePositions = async (force = false) => {
      const routeNo = (data.route || DEFAULT_ROUTE).replace(/번\s*$/, "").trim();
      if (!routeNo) return;
      if (isTableBimsFetching && !force) return;
      const key = getBimsKey();
      if (!key) return;
      isTableBimsFetching = true;
      try {
        const lineId = await fetchRouteLineId(routeNo, key);
        if (!lineId || !document.getElementById(OVERLAY_ID)) return;
        const res = await fetchBusPositions(lineId, key);
        if (!document.getElementById(OVERLAY_ID)) return;
        liveBuses = res.buses || [];
        liveBusesRoute = routeNo;
        render();
      } catch (e) {
        // 정류소 자동 조회 실패 시 기존 화면 유지
      } finally {
        isTableBimsFetching = false;
      }
    };

    const startTableBimsPolling = () => {
      if (tableBimsTimer) {
        clearInterval(tableBimsTimer);
        tableBimsTimer = null;
      }
      if (updateCheckTimer) {
        clearInterval(updateCheckTimer);
        updateCheckTimer = null;
      }
      refreshTablePositions(true);
      tableBimsTimer = setInterval(() => refreshTablePositions(false), BIMS_POLL_MS);
    };

    const buildKakaoMapUrl = (b) => {
      const shortNo = (b.carNo || "").replace(/\D/g, "").slice(-4) || b.carNo || "버스";
      const label = b.stopNm ? `${shortNo} (${b.stopNm})` : shortNo;
      return `https://map.kakao.com/link/map/${encodeURIComponent(label)},${b.lat},${b.lng}`;
    };

    const closeMapModal = () => {
      if (mapPollTimer) {
        clearInterval(mapPollTimer);
        mapPollTimer = null;
      }
      const old = wrap.querySelector("#bm-map-modal");
      if (old) old.remove();
    };

    const openBimsMap = async (busNo = "") => {
      closeMapModal();
      const routeNo = (data.route || DEFAULT_ROUTE).replace(/번\s*$/, "").trim();
      const targetBus = (busNo || "").trim();
      const busDigits = targetBus.replace(/\D/g, "");
      const busShort = busDigits.length >= 4 ? busDigits.slice(-4) : targetBus;

      const modal = document.createElement("div");
      modal.id = "bm-map-modal";
      modal.style.cssText =
        "position:fixed;inset:0;z-index:2147483647;background:rgba(15,23,42,.65);display:flex;align-items:center;justify-content:center;padding:12px;";
      const dk = theme === "dark";
      modal.innerHTML = `
        <div style="width:100%;max-width:720px;height:78vh;background:${dk ? "#111827" : "#fff"};color:${dk ? "#f1f5f9" : "#0f172a"};border-radius:14px;overflow:hidden;display:flex;flex-direction:column;box-shadow:0 12px 32px rgba(0,0,0,.35);">
          <div style="flex:0 0 auto;display:flex;align-items:center;gap:6px;padding:10px 12px;border-bottom:1px solid ${dk ? "#1f2937" : "#e2e8f0"};flex-wrap:wrap;">
            <strong style="font-size:14px;margin-right:auto;">${esc(routeNo)}번 실시간 위치${targetBus ? ` · ${esc(targetBus)}` : ""}</strong>
            <button id="bm-map-key" type="button" style="display:none;height:28px;padding:0 9px;border:1px solid #cbd5e1;background:${dk ? "#1f2937" : "#f8fafc"};color:${dk ? "#e2e8f0" : "#0f172a"};border-radius:6px;font-size:12px;font-weight:600;cursor:pointer;">API키</button>
            <a href="${esc(BIMS_MAP_URL)}" target="_blank" rel="noopener noreferrer" style="display:none;height:28px;padding:0 9px;border:1px solid #0052cc;background:#e8f0fe;color:#0052cc;border-radius:6px;font-size:12px;font-weight:700;align-items:center;text-decoration:none;">BIMS</a>
            <button id="bm-map-close" type="button" style="height:28px;padding:0 10px;border:none;background:#0f172a;color:#fff;border-radius:6px;font-size:12px;font-weight:600;cursor:pointer;">닫기</button>
          </div>
          <div id="bm-map-status" style="flex:0 0 auto;padding:6px 12px;font-size:12px;background:${dk ? "#0f172a" : "#f1f5f9"};color:${dk ? "#cbd5e1" : "#334155"};">실시간 버스 위치를 준비하는 중…</div>
          <div id="bm-leaflet-box" style="flex:1 1 auto;min-height:0;width:100%;"></div>
          <div id="bm-bus-fallback" style="display:none;flex:1 1 auto;min-height:0;overflow-y:auto;padding:10px 12px;font-size:13px;"></div>
        </div>
      `;
      modal.addEventListener("click", (e) => {
        if (e.target === modal) closeMapModal();
      });
      wrap.appendChild(modal);

      const statusEl = modal.querySelector("#bm-map-status");
      const mapBoxEl = modal.querySelector("#bm-leaflet-box");
      const fallbackEl = modal.querySelector("#bm-bus-fallback");
      modal.querySelector("#bm-map-close").addEventListener("click", closeMapModal);

      let leafletRef = null;
      let map = null;
      let layerGroup = null;
      let centeredOnce = false;
      let isFetching = false;

      const renderBusFallbackList = (buses) => {
        if (!fallbackEl) return;
        mapBoxEl.style.display = "none";
        fallbackEl.style.display = "block";
        fallbackEl.innerHTML = buses
          .map((b) => {
            const isTarget =
              Boolean(targetBus) &&
              (b.carNo.includes(targetBus) || (busShort.length >= 4 && b.carNo.includes(busShort)));
            const kmBtn = b.hasCoord
              ? `<a href="${esc(buildKakaoMapUrl(b))}" target="_blank" rel="noopener noreferrer" style="padding:6px 10px;border-radius:6px;background:#fee500;color:#000;font-size:12px;font-weight:700;text-decoration:none;white-space:nowrap;">카카오맵</a>`
              : "";
            const subText = b.stopNm || (b.hasCoord ? `좌표 ${b.lat.toFixed(5)}, ${b.lng.toFixed(5)}` : "정류장 정보 없음");
            return `<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:10px;border-bottom:1px solid ${dk ? "#1f2937" : "#e2e8f0"};background:${isTarget ? (dk ? "#1e3a8a" : "#dbeafe") : "transparent"};border-radius:8px;margin-bottom:4px;">
              <div>
                <div style="font-weight:700;display:flex;align-items:center;gap:6px;"><span>${esc(b.carNo || "버스")}${isTarget ? " ★" : ""}</span>${b.dir ? `<span style="padding:1px 6px;border-radius:999px;font-size:11px;font-weight:700;background:${b.dir === "상행" ? "#2563eb" : "#059669"};color:#fff;">${b.dir}</span>` : ""}</div>
                <div style="font-size:12px;opacity:0.85;">${esc(subText)}${b.gpsYm ? ` · ${esc(b.gpsYm)}` : ""}</div>
              </div>
              ${kmBtn}
            </div>`;
          })
          .join("");
      };

      const updateMarkers = async () => {
        if (isFetching) return;
        const key = getBimsKey();
        if (!key) {
          statusEl.textContent = "상단 [API키] 버튼에 공공데이터포털 BIMS 인증키를 입력하세요.";
          return;
        }
        isFetching = true;
        try {
          statusEl.textContent = `${routeNo}번 실시간 버스 위치 조회 중…`;
          const lineId = await fetchRouteLineId(routeNo, key);
          if (!lineId) {
            statusEl.textContent = `${routeNo}번 노선 ID를 찾지 못했습니다.`;
            return;
          }
          const res = await fetchBusPositions(lineId, key);
          const buses = res.buses;
          if (!document.getElementById("bm-map-modal")) return;
          liveBuses = buses || [];
          liveBusesRoute = routeNo;
          render();
          if (!buses.length) {
            if (layerGroup) layerGroup.clearLayers();
            const diag = `lineId=${lineId}, 응답 item=${res.rawCount}건${res.sampleTags ? `, 태그=[${res.sampleTags}]` : ""}`;
            if (fallbackEl && fallbackEl.style.display === "block") {
              fallbackEl.innerHTML = `<div style="padding:20px;text-align:center;">운행 중인 차량 위치가 없습니다.<br><small style="opacity:.75;">${esc(diag)}</small></div>`;
            }
            statusEl.textContent = `${routeNo}번 차량 위치 없음 (${diag})`;
            return;
          }
          const nowStr = new Date().toLocaleTimeString("ko-KR", { hour12: false });
          if (map && layerGroup && leafletRef) {
            mapBoxEl.style.display = "block";
            if (fallbackEl) fallbackEl.style.display = "none";
            layerGroup.clearLayers();
            let focusMarker = null;
            const bounds = [];
            buses.forEach((b) => {
              if (!b.hasCoord) return;
              const isTarget =
                Boolean(targetBus) &&
                (b.carNo.includes(targetBus) || (busShort.length >= 4 && b.carNo.includes(busShort)));
              const badgeNo = (b.carNo || "").replace(/\D/g, "").slice(-4) || b.carNo || "버스";
              const dirArrow = b.dir === "상행" ? "▲" : b.dir === "하행" ? "▼" : "";
              const baseBg = b.dir === "하행" ? "#059669" : "#2563eb";
              const baseBorder = b.dir === "하행" ? "#065f46" : "#1e3a8a";
              const icon = leafletRef.divIcon({
                className: "",
                html: `<div style="padding:2px 6px;border-radius:999px;font-size:11px;font-weight:800;white-space:nowrap;text-align:center;line-height:1.2;border:2px solid ${isTarget ? "#b91c1c" : baseBorder};background:${isTarget ? "#facc15" : baseBg};color:${isTarget ? "#000" : "#fff"};box-shadow:0 2px 6px rgba(0,0,0,.35);transform:translate(-50%,-50%);display:inline-block;">${dirArrow}${esc(badgeNo)}</div>`,
                iconSize: [0, 0],
                iconAnchor: [0, 0],
              });
              const marker = leafletRef.marker([b.lat, b.lng], {
                icon,
                zIndexOffset: isTarget ? 1000 : 0,
              }).addTo(layerGroup);
              const kmUrl = buildKakaoMapUrl(b);
              const dirBadge = b.dir ? ` <span style="display:inline-block;padding:1px 6px;border-radius:999px;font-size:10px;font-weight:700;background:${b.dir === "상행" ? "#2563eb" : "#059669"};color:#fff;">${b.dir}</span>` : "";
              const label = `<strong>${esc(b.carNo || "버스")}</strong>${dirBadge}${b.stopNm ? `<br>${esc(b.stopNm)}` : ""}${b.gpsYm ? `<br><small>${esc(b.gpsYm)}</small>` : ""}<a href="${esc(kmUrl)}" target="_blank" rel="noopener noreferrer" style="display:none;font-weight:700;color:#0052cc;">카카오맵 열기</a>`;
              marker.bindPopup(label);
              if (isTarget) {
                const tipText = `<strong>${esc(badgeNo)}</strong>${b.dir ? ` [${b.dir}]` : ""}${b.stopNm ? ` · ${esc(b.stopNm)}` : ""}`;
                marker.bindTooltip(tipText, {
                  permanent: true,
                  direction: "top",
                  offset: [0, -14],
                }).openTooltip();
              }
              bounds.push([b.lat, b.lng]);
              if (isTarget) focusMarker = marker;
            });
            if (!centeredOnce) {
              if (focusMarker) {
                map.setView(focusMarker.getLatLng(), 15);
                focusMarker.openPopup();
              } else if (bounds.length) {
                map.fitBounds(bounds, { padding: [30, 30], maxZoom: 15 });
              }
              centeredOnce = true;
            }
            if (!bounds.length) {
              renderBusFallbackList(buses);
              statusEl.textContent = `${routeNo}번 운행 ${buses.length}대 (좌표 없음·목록 모드) · 갱신 ${nowStr}`;
            } else {
              const upCnt = buses.filter((b) => b.dir === "상행").length;
              const dnCnt = buses.filter((b) => b.dir === "하행").length;
              const dirSummary = upCnt || dnCnt ? ` (상행 ${upCnt} · 하행 ${dnCnt})` : "";
              statusEl.textContent = `${routeNo}번 실시간 ${buses.length}대${dirSummary} · 갱신 ${nowStr}`;
            }
          } else {
            renderBusFallbackList(buses);
            statusEl.textContent = `${routeNo}번 실시간 ${buses.length}대 (목록 모드) · 갱신 ${nowStr}`;
          }
        } catch (err) {
          statusEl.textContent = `위치 조회 실패: ${err.message || err}`;
        } finally {
          isFetching = false;
        }
      };

      modal.querySelector("#bm-map-key").addEventListener("click", () => {
        const cur = getBimsKey();
        const input = window.prompt(
          "공공데이터포털(data.go.kr) 부산버스정보시스템 일반 인증키를 입력하세요.\n(비우고 확인 시 기본 키로 초기화)",
          cur
        );
        if (input === null) return;
        setBimsKey(input);
        routeIdCache = {};
        centeredOnce = false;
        updateMarkers();
      });

      try {
        leafletRef = await loadLeaflet();
        if (!document.getElementById("bm-leaflet-box")) return;
        map = leafletRef.map(mapBoxEl).setView(BUSAN_CENTER, 12);
        leafletRef.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
          maxZoom: 19,
          attribution: "&copy; OpenStreetMap",
        }).addTo(map);
        layerGroup = leafletRef.layerGroup().addTo(map);
        setTimeout(() => map && map.invalidateSize(), 120);
      } catch (err) {
        statusEl.textContent = `지도 대신 실시간 목록으로 표시합니다 (${err.message || err})`;
      }
      await updateMarkers();
      mapPollTimer = setInterval(updateMarkers, 10000);
    };

    const setRefreshBusy = (busy) => {
      refreshEl.textContent = busy ? "갱신 중…" : "지금 갱신";
      refreshEl.style.opacity = busy ? "0.7" : "1";
    };

    const updateAutoButton = () => {
      countdownEl.textContent = countdown;
    };

    const clearPendingTimers = () => {
      if (pendingTimer) {
        clearTimeout(pendingTimer);
        pendingTimer = null;
      }
      if (pendingPollTimer) {
        clearInterval(pendingPollTimer);
        pendingPollTimer = null;
      }
      if (pendingSettleTimer) {
        clearTimeout(pendingSettleTimer);
        pendingSettleTimer = null;
      }
    };

    const stopAuto = () => {
      if (autoTimer) {
        clearInterval(autoTimer);
        autoTimer = null;
      }
      autoOn = false;
      countdown = AUTO_SEC;
      updateAutoButton();
    };

    const startAuto = () => {
      stopAuto();
      autoOn = true;
      countdown = AUTO_SEC;
      const now = new Date();
      lastNowMin = now.getHours() * 60 + now.getMinutes();
      updateAutoButton();

      autoTimer = setInterval(() => {
        const cur = new Date();
        const curMin = cur.getHours() * 60 + cur.getMinutes();
        if (curMin !== lastNowMin) {
          lastNowMin = curMin;
          render(); // 자정/분 변경 시 다음출발 강조 갱신
        }
        countdown -= 1;
        if (countdown <= 0) {
          countdown = AUTO_SEC;
          refresh(true); // 자동 갱신 (조용히)
        }
        countdownEl.textContent = countdown;
      }, 1000);
    };

    // 휴게시간 계산 (평일 30분 / 토요일 35분 / 일·공휴일 40분)
    const FIXED_HOLIDAYS = new Set([
      "01-01", "03-01", "05-05", "06-06", "08-15", "10-03", "10-09", "12-25",
    ]);
    const EXTRA_HOLIDAYS = new Set([
      // 2026 설날·부처님오신날·추석·대체공휴일·지방선거
      "2026-02-16", "2026-02-17", "2026-02-18",
      "2026-03-02", "2026-05-24", "2026-05-25", "2026-06-03",
      "2026-08-17", "2026-09-24", "2026-09-25", "2026-09-26", "2026-10-05",
      // 2027 설날·부처님오신날·추석·대체공휴일
      "2027-02-06", "2027-02-07", "2027-02-08", "2027-02-09",
      "2027-05-13", "2027-08-16",
      "2027-09-14", "2027-09-15", "2027-09-16", "2027-10-04", "2027-10-11",
    ]);
    const getBreakMin = (d = new Date()) => {
      const y = d.getFullYear();
      const mm = String(d.getMonth() + 1).padStart(2, "0");
      const dd = String(d.getDate()).padStart(2, "0");
      const day = d.getDay();
      if (day === 0 || FIXED_HOLIDAYS.has(`${mm}-${dd}`) || EXTRA_HOLIDAYS.has(`${y}-${mm}-${dd}`)) {
        return 40; // 일/공휴일
      }
      if (day === 6) return 35; // 토요일
      return 30; // 평일
    };

    // 본인(강조) 출발시간 간격 계산: 강조된 행끼리 이전 출발 대비 분 차이
    const toMin = (t) => {
      const m = String(t).match(/(\d{1,2}):(\d{2})/);
      return m ? parseInt(m[1], 10) * 60 + parseInt(m[2], 10) : null;
    };
    const fmtHM = (min) => {
      const sign = min < 0 ? "-" : "";
      const abs = Math.abs(min);
      return `${sign}${Math.floor(abs / 60)}:${String(abs % 60).padStart(2, "0")}`;
    };
    const fmtClock = (min) => {
      const m = ((min % 1440) + 1440) % 1440;
      return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
    };
    // 오늘 날짜 기준 노선별 본인 배차(r.hl) 이력 누적 보관 (이전 출발 행이 사이트에서 사라져도 유지)
    const getTodayKey = (d = new Date()) =>
      `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    const HL_STORE_KEY = "bm-hl-history";
    let hlHistMem = { date: getTodayKey(), routes: {} };

    const loadHlStore = () => {
      const today = getTodayKey();
      if (hlHistMem.date !== today) {
        hlHistMem = { date: today, routes: {} };
      }
      try {
        const raw = localStorage.getItem(HL_STORE_KEY);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (parsed && parsed.date === today && parsed.routes && typeof parsed.routes === "object") {
            hlHistMem = parsed;
          }
        }
      } catch (e) {}
      return hlHistMem;
    };

    const saveHlStore = () => {
      try {
        localStorage.setItem(HL_STORE_KEY, JSON.stringify(hlHistMem));
      } catch (e) {}
    };

    const hlRowKey = (r) => `${(r.driver || "").trim()}\t${r.turn || ""}\t${r.time || ""}`;
    let lastKnownDriver = "";

    const getCurrentDriver = (liveRows) => {
      if (liveRows && liveRows.length) {
        const liveHl = liveRows.find((r) => r.hl && (r.driver || "").trim());
        if (liveHl) {
          lastKnownDriver = liveHl.driver.trim();
          return lastKnownDriver;
        }
      }
      return lastKnownDriver;
    };

    const recordHlHistory = (route, rows) => {
      const rk = (route || "").trim();
      if (!rk || !rows || !rows.length) return;
      const liveHl = rows.find((r) => r.hl && (r.driver || "").trim());
      if (liveHl) lastKnownDriver = liveHl.driver.trim();
      const store = loadHlStore();
      if (!store.routes[rk]) store.routes[rk] = {};
      const bucket = store.routes[rk];
      let dirty = false;
      rows.forEach((r) => {
        const drv = (r.driver || "").trim();
        if (!r.hl || !drv) return;
        const k = hlRowKey(r);
        const prev = bucket[k];
        if (
          !prev ||
          prev.bus !== r.bus ||
          prev.driver !== drv ||
          prev.note !== r.note
        ) {
          bucket[k] = {
            turn: r.turn || "",
            time: r.time || "",
            bus: r.bus || "",
            driver: drv,
            note: r.note || "",
            hl: true,
          };
          dirty = true;
        }
      });
      if (dirty) saveHlStore();
    };

    const getMergedHlRows = (route, liveRows) => {
      const rk = (route || "").trim();
      const activeDriver = getCurrentDriver(liveRows);
      if (!activeDriver) return [];
      const map = new Map();
      const store = loadHlStore();
      const bucket = (rk && store.routes[rk]) || {};
      Object.keys(bucket).forEach((k) => {
        const row = bucket[k];
        if (row && (row.driver || "").trim() === activeDriver) {
          map.set(hlRowKey(row), { ...row, driver: activeDriver, hl: true });
        }
      });
      liveRows.forEach((r) => {
        if (r.hl && (r.driver || "").trim() === activeDriver) {
          map.set(hlRowKey(r), r);
        }
      });
      return Array.from(map.values()).sort((a, b) => {
        const ma = toMin(a.time);
        const mb = toMin(b.time);
        if (ma !== null && mb !== null && ma !== mb) return ma - mb;
        const ta = parseInt(a.turn, 10);
        const tb = parseInt(b.turn, 10);
        if (!Number.isNaN(ta) && !Number.isNaN(tb) && ta !== tb) return ta - tb;
        return 0;
      });
    };

    const calcGaps = (sourceRows = data.rows) => {
      const gaps = new Map();
      let prev = null;
      let offset = 0;
      sourceRows.forEach((r) => {
        if (!r.hl) return;
        let cur = toMin(r.time);
        if (cur === null) return;
        if (prev !== null) {
          while (cur + offset < prev) offset += 1440; // 자정 넘김 보정
          gaps.set(r, cur + offset - prev);
        }
        prev = cur + offset;
      });
      return gaps;
    };

    // 본인(강조) 다음 출발: 현재 시각 이후 첫 본인 출발
    const calcNext = () => {
      const now = new Date();
      const nowMin = now.getHours() * 60 + now.getMinutes();
      const list = [];
      let prev = null;
      let offset = 0;
      data.rows.forEach((r) => {
        if (!r.hl) return;
        const cur = toMin(r.time);
        if (cur === null) return;
        if (prev !== null) {
          while (cur + offset < prev) offset += 1440; // 자정 넘김 보정
        }
        prev = cur + offset;
        list.push({ r, t: prev });
      });
      let hit = list.find((x) => x.t >= nowMin);
      if (!hit) hit = list.find((x) => x.t >= nowMin + 1440);
      if (!hit) return null;
      const diff = hit.t >= nowMin + 1440 ? hit.t - nowMin - 1440 : hit.t - nowMin;
      return { row: hit.r, diff };
    };

    // ===== 관리자 권한 판별 & 현재 접속자 모달 =====
    let lastKnownLoginId = "";
    let sessionConnectedAt = "";
    let adminModalTimer = null;

    try {
      lastKnownLoginId = (sessionStorage.getItem(SESSION_LOGIN_ID_KEY) || "").trim();
    } catch (e) {}

    const fmtDateTime = (d = new Date()) => {
      const y = d.getFullYear();
      const m = String(d.getMonth() + 1).padStart(2, "0");
      const day = String(d.getDate()).padStart(2, "0");
      const hh = String(d.getHours()).padStart(2, "0");
      const mm = String(d.getMinutes()).padStart(2, "0");
      const ss = String(d.getSeconds()).padStart(2, "0");
      return `${y}-${m}-${day} ${hh}:${mm}:${ss}`;
    };

    const ID_KEY_RE = /^(user_?id|login_?id|emp_?no|member_?id|driver_?id|sabun|account_?id|user_?name|id|사번)$/i;
    const STORE_KEY_RE = /(user|login|emp|member|driver|auth|account|profile|session|id|사번)/i;

    const findIdInJson = (obj, depth = 0) => {
      if (!obj || typeof obj !== "object" || depth > 4) return "";
      if (Array.isArray(obj)) {
        for (const item of obj) {
          const hit = findIdInJson(item, depth + 1);
          if (hit) return hit;
        }
        return "";
      }
      for (const key of Object.keys(obj)) {
        const val = obj[key];
        if (ID_KEY_RE.test(key) && (typeof val === "string" || typeof val === "number")) {
          const cand = extractIdCandidate(val);
          if (cand) return cand;
        }
      }
      for (const key of Object.keys(obj)) {
        const val = obj[key];
        if (val && typeof val === "object") {
          const hit = findIdInJson(val, depth + 1);
          if (hit) return hit;
        } else if (typeof val === "string" && (val.startsWith("{") || val.startsWith("["))) {
          try {
            const parsed = JSON.parse(val);
            const hit = findIdInJson(parsed, depth + 1);
            if (hit) return hit;
          } catch (e) {}
        }
      }
      return "";
    };

    const detectLoginIdFromStorage = () => {
      const stores = [];
      try { stores.push(sessionStorage); } catch (e) {}
      try { stores.push(localStorage); } catch (e) {}
      for (const st of stores) {
        for (let i = 0; i < st.length; i++) {
          const k = st.key(i) || "";
          if (!k || k.startsWith("bm-")) continue;
          if (!STORE_KEY_RE.test(k)) continue;
          const raw = (st.getItem(k) || "").trim();
          if (!raw) continue;
          if (/^\d{5,10}$/.test(raw)) return raw;
          if (raw.startsWith("{") || raw.startsWith("[")) {
            try {
              const hit = findIdInJson(JSON.parse(raw));
              if (hit) return hit;
            } catch (e) {}
          }
        }
      }
      return "";
    };

    const detectLoginIdFromCookie = () => {
      try {
        const parts = (document.cookie || "").split(";");
        for (const p of parts) {
          const eq = p.indexOf("=");
          if (eq <= 0) continue;
          const k = p.slice(0, eq).trim();
          const v = decodeURIComponent(p.slice(eq + 1).trim());
          if (STORE_KEY_RE.test(k) && /^\d{5,10}$/.test(v)) return v;
        }
      } catch (e) {}
      return "";
    };

    const detectLoginIdFromHeader = () => {
      const sel = 'header, nav, .navbar, .header, .user-info, .profile, [class*="user"], [class*="login"], [class*="member"], [class*="profile"]';
      const nodes = Array.from(document.querySelectorAll(sel));
      for (const el of nodes) {
        if (wrap.contains(el)) continue;
        if (el.closest(".auto-car-grid-datas")) continue;
        const txt = (el.textContent || "").trim();
        if (!txt || txt.length > 120) continue;
        const cand = extractIdCandidate(txt);
        if (cand) return cand;
      }
      return "";
    };

    const getLoginId = (liveRows = data.rows) => {
      if (liveRows && liveRows.length) {
        const hlRow = liveRows.find((r) => r.hl && (r.note || "").trim());
        if (hlRow) {
          const id = extractIdCandidate(hlRow.note);
          if (id) {
            lastKnownLoginId = id;
            saveSessionLoginId(id);
            return id;
          }
        }
      }
      try {
        const saved = (sessionStorage.getItem(SESSION_LOGIN_ID_KEY) || "").trim();
        if (saved) {
          lastKnownLoginId = saved;
          return saved;
        }
      } catch (e) {}
      if (lastKnownLoginId) return lastKnownLoginId;
      const fromStore = detectLoginIdFromStorage() || detectLoginIdFromCookie() || detectLoginIdFromHeader();
      if (fromStore) {
        lastKnownLoginId = fromStore;
        saveSessionLoginId(fromStore);
        return fromStore;
      }
      return "";
    };

    const isAdminUser = (liveRows = data.rows) => getLoginId(liveRows) === ADMIN_ID;

    const updateAdminBtnVisibility = (liveRows = data.rows) => {
      if (!adminBtnEl) return;
      adminBtnEl.style.display = isAdminUser(liveRows) ? "inline-flex" : "none";
    };

    const getCurrentUserBus = (liveRows = data.rows) => {
      if (!liveRows || !liveRows.length) return "";
      const nextInfo = calcNext();
      if (nextInfo && nextInfo.row && nextInfo.row.bus) return nextInfo.row.bus.trim();
      const hlRow = liveRows.find((r) => r.hl && (r.bus || "").trim());
      return hlRow ? hlRow.bus.trim() : "";
    };

    const loadLocalActiveUsers = () => {
      const now = Date.now();
      try {
        const raw = localStorage.getItem(ACTIVE_USERS_STORE_KEY);
        if (!raw) return [];
        const parsed = JSON.parse(raw);
        if (!Array.isArray(parsed)) return [];
        return parsed.filter(
          (u) => u && u.id && typeof u.lastSeenMs === "number" && now - u.lastSeenMs <= ACTIVE_USER_TTL_MS
        );
      } catch (e) {
        return [];
      }
    };

    const saveLocalActiveUsers = (users) => {
      try {
        localStorage.setItem(ACTIVE_USERS_STORE_KEY, JSON.stringify(users));
      } catch (e) {}
    };

    const PRESENCE_SYNC_INTERVAL_MS = 15000; // 서버 전송 최소 간격(15초)
    let lastPresenceSentMs = 0;
    let lastPresenceSig = "";

    const syncPresenceRemote = async (entry, force = false) => {
      if (!PRESENCE_API_URL || !entry || !entry.id) return;
      const sig = `${entry.id}|${entry.route}|${entry.bus}`;
      const nowMs = Date.now();
      if (!force && sig === lastPresenceSig && nowMs - lastPresenceSentMs < PRESENCE_SYNC_INTERVAL_MS) {
        return;
      }
      lastPresenceSig = sig;
      lastPresenceSentMs = nowMs;
      try {
        await gmPostText(PRESENCE_API_URL, {
          action: "heartbeat",
          ...entry,
        });
      } catch (e) {
        // 전송 실패 시 다음 주기 재시도 허용
        lastPresenceSentMs = 0;
      }
    };

    const recordCurrentPresence = (forceRemote = false, sendRemote = true) => {
      const id = getLoginId(data.rows);
      if (!id) return null;
      if (!sessionConnectedAt) sessionConnectedAt = fmtDateTime(new Date());
      const nowMs = Date.now();
      const entry = {
        route: (data.route || DEFAULT_ROUTE).replace(/번\s*$/, "").trim(),
        bus: getCurrentUserBus(data.rows) || "-",
        id,
        connectedAt: sessionConnectedAt,
        lastSeenMs: nowMs,
      };
      const users = loadLocalActiveUsers().filter((u) => u.id !== id);
      users.push(entry);
      users.sort((a, b) => String(b.connectedAt).localeCompare(String(a.connectedAt)));
      saveLocalActiveUsers(users);
      if (sendRemote) syncPresenceRemote(entry, forceRemote);
      return entry;
    };

    const fetchActiveUsers = async () => {
      const entry = recordCurrentPresence(false, false);
      if (PRESENCE_API_URL) {
        try {
          if (entry) {
            await syncPresenceRemote(entry, true);
          }
          const sep = PRESENCE_API_URL.includes("?") ? "&" : "?";
          const text = await gmGetText(`${PRESENCE_API_URL}${sep}t=${Date.now()}`);
          const json = JSON.parse(text);
          const list = Array.isArray(json)
            ? json
            : Array.isArray(json?.users)
            ? json.users
            : Array.isArray(json?.data)
            ? json.data
            : null;
          if (list) return { source: "remote", users: list, error: "" };
          throw new Error("응답 JSON 형식 불일치");
        } catch (e) {
          return {
            source: "local",
            users: loadLocalActiveUsers(),
            error: (e && e.message) ? e.message : String(e),
          };
        }
      }
      return { source: "local", users: loadLocalActiveUsers(), error: "" };
    };

    const closeAdminModal = () => {
      if (adminModalTimer) {
        clearInterval(adminModalTimer);
        adminModalTimer = null;
      }
      const old = wrap.querySelector("#bm-admin-modal");
      if (old) old.remove();
    };

    const openAdminModal = () => {
      if (!isAdminUser(data.rows)) {
        toast("관리자 권한이 없습니다");
        return;
      }
      closeAdminModal();
      const dk = theme === "dark";
      const modal = document.createElement("div");
      modal.id = "bm-admin-modal";
      modal.style.cssText =
        "position:fixed;inset:0;z-index:2147483647;background:rgba(15,23,42,.65);display:flex;align-items:center;justify-content:center;padding:12px;";
      modal.innerHTML = `
        <div style="width:100%;max-width:680px;max-height:80vh;background:${dk ? "#111827" : "#fff"};color:${dk ? "#f1f5f9" : "#0f172a"};border-radius:14px;overflow:hidden;display:flex;flex-direction:column;box-shadow:0 12px 32px rgba(0,0,0,.35);">
          <div style="flex:0 0 auto;display:flex;align-items:center;gap:6px;padding:12px 14px;border-bottom:1px solid ${dk ? "#1f2937" : "#e2e8f0"};">
            <strong style="font-size:15px;margin-right:auto;">현재 접속자 현황</strong>
            <span id="bm-admin-count" style="font-size:12px;font-weight:700;color:${dk ? "#93c5fd" : "#0052cc"};margin-right:4px;">0명</span>
            <button id="bm-admin-refresh" type="button" style="height:28px;padding:0 10px;border:1px solid ${dk ? "#3b82f6" : "#0052cc"};background:${dk ? "#1e3a8a" : "#e8f0fe"};color:${dk ? "#bfdbfe" : "#0052cc"};border-radius:6px;font-size:12px;font-weight:700;cursor:pointer;">새로고침</button>
            <button id="bm-admin-close" type="button" style="height:28px;padding:0 10px;border:none;background:${dk ? "#334155" : "#0f172a"};color:#fff;border-radius:6px;font-size:12px;font-weight:600;cursor:pointer;">닫기</button>
          </div>
          <div style="flex:0 0 auto;display:grid;grid-template-columns:0.45fr 0.65fr 0.95fr 0.9fr 1.45fr;background:${dk ? "#1e293b" : "#bae6fd"};border-bottom:1px solid ${dk ? "#334155" : "#7dd3fc"};font-size:13px;font-weight:800;color:${dk ? "#f1f5f9" : "#000"};text-align:center;">
            <div style="padding:9px 4px;">순번</div>
            <div style="padding:9px 4px;">노선</div>
            <div style="padding:9px 4px;">차량번호</div>
            <div style="padding:9px 4px;">아이디</div>
            <div style="padding:9px 4px;">접속일시</div>
          </div>
          <div id="bm-admin-list" style="flex:1 1 auto;min-height:120px;overflow-y:auto;-webkit-overflow-scrolling:touch;"></div>
          <div id="bm-admin-note" style="flex:0 0 auto;padding:8px 14px;font-size:11.5px;border-top:1px solid ${dk ? "#1f2937" : "#e2e8f0"};background:${dk ? "#0f172a" : "#f8fafc"};color:${dk ? "#94a3b8" : "#64748b"};"></div>
        </div>
      `;
      modal.addEventListener("click", (e) => {
        if (e.target === modal) closeAdminModal();
      });
      wrap.appendChild(modal);

      const listBox = modal.querySelector("#bm-admin-list");
      const countBox = modal.querySelector("#bm-admin-count");
      const noteBox = modal.querySelector("#bm-admin-note");

      const renderUsers = async () => {
        const { source, users, error } = await fetchActiveUsers();
        if (!document.getElementById("bm-admin-modal")) return;
        countBox.textContent = `${users.length}명`;
        if (!users.length) {
          listBox.innerHTML = `<div style="padding:28px;text-align:center;font-size:13px;opacity:0.75;">현재 접속자 정보가 없습니다.</div>`;
        } else {
          listBox.innerHTML = users
            .map(
              (u, idx) => `<div style="display:grid;grid-template-columns:0.45fr 0.65fr 0.95fr 0.9fr 1.45fr;align-items:center;text-align:center;font-size:13px;border-bottom:1px solid ${dk ? "#1f2937" : "#f1f5f9"};font-variant-numeric:tabular-nums;">
                <div style="padding:10px 4px;font-weight:700;">${idx + 1}</div>
                <div style="padding:10px 4px;font-weight:700;">${esc(u.route || "-")}</div>
                <div style="padding:10px 4px;">${esc(u.bus || "-")}</div>
                <div style="padding:10px 4px;font-weight:600;">${esc(u.id || "-")}</div>
                <div style="padding:10px 4px;font-size:12px;">${esc(u.connectedAt || "-")}</div>
              </div>`
            )
            .join("");
        }
        if (source === "remote") {
          noteBox.textContent = "공유 서버(구글 시트) 연동 기준 실시간 접속자 목록입니다.";
        } else if (PRESENCE_API_URL && error) {
          noteBox.textContent = `구글 시트 연동 실패(${error}) — 현재 브라우저 접속 기록만 표시 중입니다.`;
        } else {
          noteBox.textContent = "서버 URL(PRESENCE_API_URL)이 미설정되어 현재 브라우저의 접속 기록만 표시됩니다.";
        }
      };

      modal.querySelector("#bm-admin-refresh").addEventListener("click", renderUsers);
      modal.querySelector("#bm-admin-close").addEventListener("click", closeAdminModal);
      renderUsers();
      adminModalTimer = setInterval(renderUsers, 5000);
    };

    const render = () => {
      wrap.setAttribute("data-only-hl", onlyHl ? "1" : "0");
      updateAdminBtnVisibility(data.rows);
      routeEl.textContent = `${data.route || DEFAULT_ROUTE}번 ▼`;
      const q = qEl.value.trim().toLowerCase();
      const hlRows = onlyHl && data.rows.length ? getMergedHlRows(data.route, data.rows) : [];
      const sourceRows = onlyHl ? hlRows : data.rows;
      const curRouteNo = (data.route || DEFAULT_ROUTE).replace(/번\s*$/, "").trim();
      const activeBuses = liveBusesRoute === curRouteNo ? liveBuses : [];
      const list = sourceRows.filter((r) => {
        if (onlyHl && !r.hl) return false;
        if (!q) return true;
        const pos = findBusPosition(r.bus, activeBuses);
        const posText = pos ? `${pos.stopNm || ""}${pos.dir || ""}` : "";
        return `${r.turn}${r.time}${r.bus}${r.driver}${posText}`.toLowerCase().includes(q);
      });
      const gaps = onlyHl ? calcGaps(hlRows) : new Map();
      const breakMin = getBreakMin();
      const nextInfo = calcNext();
      const nextRow = nextInfo ? nextInfo.row : null;
      const dk = theme === "dark";
      onlyEl.style.background = onlyHl ? (dk ? "#1e3a8a" : "#e8f0fe") : dk ? "#1f2937" : "#fff";
      onlyEl.style.borderColor = onlyHl ? (dk ? "#60a5fa" : "#0052cc") : dk ? "#374151" : "#cbd5e1";
      onlyEl.style.color = onlyHl ? (dk ? "#bfdbfe" : "#0052cc") : dk ? "#cbd5e1" : "#000";
      const createRowEl = () => {
        const rowEl = document.createElement("div");
        rowEl.className = "bm-row bm-grid-cols";
        rowEl.style.cssText =
          "text-align:center;font-size:14.5px;font-variant-numeric:tabular-nums;";
        const cTurn = document.createElement("div");
        cTurn.className = "bm-c-turn";
        cTurn.style.cssText = "padding:10px 2px;font-weight:600;";
        const cTime = document.createElement("div");
        cTime.className = "bm-c-time";
        cTime.style.cssText = "padding:10px 2px;font-weight:700;";
        const cBus = document.createElement("div");
        cBus.className = "bm-c-bus";
        cBus.style.cssText = "padding:10px 2px;";
        const cDriver = document.createElement("div");
        cDriver.className = "bm-c-driver";
        cDriver.style.cssText = "padding:10px 2px;font-weight:600;";
        const cStop = document.createElement("div");
        cStop.className = "bm-c-stop";
        cStop.style.cssText = "padding:8px 3px;min-width:0;";
        cStop.addEventListener("click", (e) => {
          e.stopPropagation();
          const busTxt = rowEl.querySelector(".bm-bus-main")?.textContent?.trim() || "";
          if (busTxt) openBimsMap(busTxt);
        });
        rowEl.append(cTurn, cTime, cBus, cDriver, cStop);
        return rowEl;
      };

      const existingRows = Array.from(listEl.querySelectorAll(":scope > .bm-row"));
      let emptyEl = listEl.querySelector(":scope > .bm-empty");

      if (!list.length) {
        // 가져올/표시할 데이터가 없을 때 기존 행 제거
        existingRows.forEach((el) => el.remove());
        if (!emptyEl) {
          emptyEl = document.createElement("div");
          emptyEl.className = "bm-empty";
          emptyEl.style.cssText = "padding:28px;text-align:center;color:inherit;";
          listEl.appendChild(emptyEl);
        }
        const emptyText = data.rows.length ? "조건에 맞는 배차가 없습니다." : "데이터가 없습니다.";
        if (emptyEl.textContent !== emptyText) emptyEl.textContent = emptyText;
      } else {
        if (emptyEl) emptyEl.remove();

        for (let i = 0; i < list.length; i++) {
          const r = list[i];
          const isNext = r === nextRow;
          let rowEl = existingRows[i];
          if (!rowEl) {
            rowEl = createRowEl();
            listEl.appendChild(rowEl);
          }

          const nextClass = `bm-row bm-grid-cols${r.hl ? " bm-hl" : ""}${isNext ? " bm-next" : ""}`;
          if (rowEl.className !== nextClass) rowEl.className = nextClass;
          rowEl.style.outline = isNext ? "3px solid #f59e0b" : "none";
          rowEl.style.outlineOffset = isNext ? "-3px" : "";
          rowEl.style.borderBottom = `1px solid ${r.hl ? "rgba(255,255,255,.18)" : dk ? "#1f2937" : "#f1f5f9"}`;
          rowEl.style.background = r.hl ? "#0052cc" : dk ? "#111827" : "#fff";
          rowEl.style.color = r.hl ? "#fff" : dk ? "#e5e7eb" : "#000";

          const cTurn = rowEl.children[0];
          const cTime = rowEl.children[1];
          const cBus = rowEl.children[2];
          const cDriver = rowEl.children[3];
          const cStop = rowEl.children[4];

          const turnColor = r.hl ? "#e0ecff" : dk ? "#94a3b8" : "#000";
          if (cTurn.style.color !== turnColor) cTurn.style.color = turnColor;
          if (cTurn.textContent !== r.turn) cTurn.textContent = r.turn;
          if (cTime.textContent !== r.time) cTime.textContent = r.time;
          let busMain = cBus.querySelector(".bm-bus-main");
          if (!busMain) {
            busMain = document.createElement("div");
            busMain.className = "bm-bus-main";
            busMain.style.cursor = "pointer";
            busMain.title = "클릭하여 지도에서 위치 툴팁 보기";
            busMain.addEventListener("click", (e) => {
              e.stopPropagation();
              openBimsMap(busMain.textContent.trim());
            });
            cBus.textContent = "";
            cBus.appendChild(busMain);
          }
          if (busMain.textContent !== r.bus) busMain.textContent = r.bus;
          const driverId = !onlyHl ? (r.note || "").trim() : "";
          let idEl = cBus.querySelector(".bm-driver-id");
          if (driverId) {
            if (!idEl) {
              idEl = document.createElement("div");
              idEl.className = "bm-driver-id";
              idEl.style.cssText =
                "font-size:12px;font-weight:500;margin-top:2px;line-height:1.1;opacity:0.85;";
              cBus.appendChild(idEl);
            }
            const idColor = r.hl ? "#e0ecff" : dk ? "#94a3b8" : "#475569";
            if (idEl.style.color !== idColor) idEl.style.color = idColor;
            if (idEl.textContent !== driverId) idEl.textContent = driverId;
          } else if (idEl) {
            idEl.remove();
          }
          if (cDriver.textContent !== r.driver) cDriver.textContent = r.driver;
          const pos = findBusPosition(r.bus, activeBuses);
          const stopColor = r.hl ? "#e0ecff" : dk ? "#e2e8f0" : "#0f172a";
          const originColor = r.hl ? "#fca5a5" : "#ef4444";
          let nextStopHtml = `<div class="bm-stop-wrap"><span class="bm-stop-name" style="color:${originColor};">기점</span></div>`;
          let nextStopTitle = "";
          if (pos) {
            const stopText = pos.stopNm || (pos.hasCoord ? "운행중" : "정보없음");
            const isOrigin = stopText.trim() === "기점" || stopText.includes("기점");
            const showDir = pos.dir && !(isOrigin && pos.dir === "하행");
            const dirCls = pos.dir === "상행" ? "bm-dir-up" : pos.dir === "하행" ? "bm-dir-dn" : "";
            const dirHtml = showDir ? `<span class="bm-dir-badge ${dirCls}">${esc(pos.dir)}</span>` : "";
            const finalStopColor = isOrigin ? originColor : stopColor;
            nextStopHtml = `<div class="bm-stop-wrap">${dirHtml}<span class="bm-stop-name" style="color:${finalStopColor};">${esc(stopText)}</span></div>`;
            nextStopTitle = `${showDir ? `[${pos.dir}] ` : ""}${stopText}${pos.gpsYm ? ` (${pos.gpsYm})` : ""}`;
          }
          if (cStop.innerHTML !== nextStopHtml) cStop.innerHTML = nextStopHtml;
          if (cStop.title !== nextStopTitle) cStop.title = nextStopTitle;
          const ulTargets = [cTurn, cTime, busMain, cDriver];
          if (!onlyHl && i === 0) {
            const ulColor = r.hl ? "#93c5fd" : dk ? "#3b82f6" : "#0052cc";
            ulTargets.forEach((el) => {
              el.style.textDecoration = "underline";
              el.style.textDecorationColor = ulColor;
              el.style.textDecorationThickness = "2px";
              el.style.textUnderlineOffset = "4px";
            });
          } else {
            ulTargets.forEach((el) => {
              if (el.style.textDecoration) {
                el.style.textDecoration = "";
                el.style.textDecorationColor = "";
                el.style.textDecorationThickness = "";
                el.style.textUnderlineOffset = "";
              }
            });
          }

          const hasGap = onlyHl && r.hl && gaps.has(r);
          let gapEl = rowEl.querySelector(".bm-gap");
          if (hasGap) {
            const gapMin = gaps.get(r);
            const runMin = gapMin - breakMin;
            const depMin = toMin(r.time);
            const arrText = depMin !== null ? fmtClock(depMin - breakMin) : "-";
            const nextGapHtml = `간격 ${fmtHM(gapMin)} - 휴게 ${breakMin} = ${fmtHM(runMin)} · <span style="background:#ef4444;color:#fff;padding:1px 6px;border-radius:4px;font-weight:800;">도착 ${arrText}</span>`;
            if (!gapEl) {
              gapEl = document.createElement("div");
              gapEl.className = "bm-gap";
              gapEl.style.cssText =
                "grid-column:1 / -1;padding:0 8px 9px;font-size:13px;font-weight:600;color:#fde68a;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;text-align:center;";
              rowEl.appendChild(gapEl);
            }
            if (gapEl.innerHTML !== nextGapHtml) gapEl.innerHTML = nextGapHtml;
          } else if (gapEl) {
            gapEl.remove();
          }
        }

        // 줄어든 만큼만 초과 행 제거
        for (let i = list.length; i < existingRows.length; i++) {
          existingRows[i].remove();
        }
      }
    };

    const applyFreshData = (fresh, forceRender = false) => {
      const prevRoute = (data.route || "").trim();
      const nextData = { route: fresh.route || data.route, rows: fresh.rows };
      const nextRoute = (nextData.route || "").trim();
      recordHlHistory(nextData.route, nextData.rows);
      updateAdminBtnVisibility(nextData.rows);
      recordCurrentPresence();
      const sig = dataSig(nextData);
      const changed = sig !== lastSig;
      data = nextData;
      lastSig = sig;
      if (nextRoute && nextRoute !== prevRoute) {
        liveBuses = [];
        liveBusesRoute = "";
        refreshTablePositions(true);
      }
      if (changed || forceRender) {
        render();
      }
      return changed;
    };

    const finishRefresh = () => {
      const st = pendingState;
      clearPendingTimers();
      pendingState = null;
      const fresh = readData();
      applyFreshData(fresh, st ? !st.isAuto : false);
      setRefreshBusy(false);
      if (st && !st.isAuto) {
        toast(st.clicked ? "배차표를 갱신했습니다" : "현재 화면을 다시 읽었습니다");
      }
    };

    const scheduleSettleFinish = () => {
      if (pendingSettleTimer) clearTimeout(pendingSettleTimer);
      pendingSettleTimer = setTimeout(() => {
        if (pendingState) finishRefresh();
      }, REFRESH_DEBOUNCE_MS);
    };

    const refresh = (isAuto = false) => {
      if (isAuto && picking) return;
      clearPendingTimers();

      if (!isAuto) {
        setRefreshBusy(true);
        countdown = AUTO_SEC;
        updateAutoButton();
      }

      const beforeSig = dataSig(readData());
      const clicked = clickSiteRefresh();
      pendingState = { isAuto, clicked, beforeSig };

      if (!clicked) {
        setTimeout(() => {
          if (pendingState) finishRefresh();
        }, 40);
        return;
      }

      // DOM 변경이 감지되면 즉시(60ms 안정화 후) 반영, 변경이 없더라도 최대 700ms 안에 완료
      pendingPollTimer = setInterval(() => {
        if (!pendingState) {
          clearPendingTimers();
          return;
        }
        const curSig = dataSig(readData());
        if (curSig !== pendingState.beforeSig) {
          clearInterval(pendingPollTimer);
          pendingPollTimer = null;
          scheduleSettleFinish();
        }
      }, 60);

      pendingTimer = setTimeout(() => {
        if (pendingState) finishRefresh();
      }, REFRESH_TIMEOUT_MS);
    };

    // 사이트 원본 배차 영역이 바뀌면 주기 대기 없이 즉시 화면에 반영
    const gridObserver = new MutationObserver((mutations) => {
      if (picking) return;
      let outside = false;
      for (let i = 0; i < mutations.length; i++) {
        const t = mutations[i].target;
        if (t && !wrap.contains(t)) {
          outside = true;
          break;
        }
      }
      if (!outside) return;
      if (gridDebounceTimer) clearTimeout(gridDebounceTimer);
      gridDebounceTimer = setTimeout(() => {
        const fresh = readData();
        const sig = dataSig(fresh);
        if (pendingState && sig !== pendingState.beforeSig) {
          scheduleSettleFinish();
        } else if (sig !== lastSig) {
          applyFreshData(fresh, false);
        }
      }, REFRESH_DEBOUNCE_MS);
    });
    gridObserver.observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ["style", "class"],
    });

    // ===== 노선 선택 (사이트의 노선 드롭다운을 대신 조작) =====
    const SITE_ITEM_SEL =
      '.dropdown-menu .dropdown-item, .dropdown-menu li, .dropdown-menu a, .dropdown-menu button, .custom-dropdown-menu li, .custom-dropdown-menu a, .custom-dropdown-menu button, [role="menuitem"], [role="option"]';
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const getSiteToggle = () =>
      document.querySelector(".custom-dropdown-button > button, .dropdown-toggle");
    const collectSiteItems = () => {
      const all = Array.from(document.querySelectorAll(SITE_ITEM_SEL)).filter(
        (el) => !wrap.contains(el) && el.textContent.trim()
      );
      // 다른 항목을 포함하는 상위 요소는 제외(가장 안쪽 요소만)
      const leaf = all.filter((el) => !all.some((o) => o !== el && el.contains(o)));
      const seen = new Set();
      return leaf
        .map((el) => ({ el, text: el.textContent.trim().replace(/\s+/g, " ") }))
        .filter((x) => (seen.has(x.text) ? false : (seen.add(x.text), true)));
    };

    let picking = false;
    const closePicker = () => {
      const old = wrap.querySelector("#bm-picker");
      if (old) old.remove();
    };

    const waitForDataChange = async (beforeSig, maxMs) => {
      const start = Date.now();
      while (Date.now() - start < maxMs) {
        await sleep(60);
        if (dataSig(readData()) !== beforeSig) {
          await sleep(REFRESH_DEBOUNCE_MS);
          return true;
        }
      }
      return false;
    };

    const selectRoute = async (text) => {
      closePicker();
      const tg = getSiteToggle();
      if (!tg) return toast("노선 선택 버튼을 찾지 못했습니다");
      picking = true;
      const beforeSig = dataSig(readData());
      tg.click();
      await sleep(250);
      const hit = collectSiteItems().find((x) => x.text === text);
      if (hit) {
        hit.el.click();
        toast(`${text} 불러오는 중…`);
        await waitForDataChange(beforeSig, ROUTE_WAIT_MAX_MS);
        picking = false;
        applyFreshData(readData(), true);
        countdown = AUTO_SEC;
        updateAutoButton();
        toast(`${text} 불러왔습니다`);
      } else {
        tg.click();
        picking = false;
        toast("해당 노선을 찾지 못했습니다");
      }
    };

    const openRoutePicker = async () => {
      if (picking || wrap.querySelector("#bm-picker")) return;
      const tg = getSiteToggle();
      if (!tg) return toast("노선 선택 버튼을 찾지 못했습니다");
      picking = true;
      tg.click();
      await sleep(250);
      const items = collectSiteItems();
      tg.click(); // 사이트 메뉴 닫기
      picking = false;
      if (!items.length) return toast("노선 목록을 찾지 못했습니다");

      const cur = (data.route || "").trim();
      const bd = document.createElement("div");
      bd.id = "bm-picker";
      bd.style.cssText =
        "position:absolute;inset:0;z-index:5;background:rgba(15,23,42,.45);display:flex;align-items:center;justify-content:center;padding:20px;";
      const card = document.createElement("div");
      card.className = "bm-pk";
      card.style.cssText =
        "background:#fff;border-radius:14px;width:100%;max-width:360px;max-height:70vh;overflow-y:auto;box-shadow:0 10px 30px rgba(0,0,0,.25);";
      const head = document.createElement("div");
      head.textContent = "노선 선택";
      head.className = "bm-pk-h";
      head.style.cssText = "padding:14px 16px;font-weight:800;font-size:15px;border-bottom:1px solid #e2e8f0;";
      card.appendChild(head);
      items.forEach((it) => {
        const b = document.createElement("button");
        b.type = "button";
        b.textContent = it.text;
        b.className = "bm-pk-b";
        const isCur = cur && it.text.split(" ")[0] === cur;
        b.style.cssText =
          "display:block;width:100%;text-align:left;padding:13px 16px;border:none;border-bottom:1px solid #f1f5f9;font-size:14px;cursor:pointer;" +
          (isCur ? "background:#e8f0fe;color:#0052cc;font-weight:800;" : "background:#fff;color:#0f172a;");
        if (isCur) b.classList.add("bm-pk-cur");
        b.addEventListener("click", () => selectRoute(it.text));
        card.appendChild(b);
      });
      bd.appendChild(card);
      bd.addEventListener("click", (e) => {
        if (e.target === bd) closePicker();
      });
      wrap.appendChild(bd);
    };

    qEl.addEventListener("input", render);
    onlyEl.addEventListener("click", () => {
      onlyHl = !onlyHl;
      render();
    });
    adminBtnEl.addEventListener("click", openAdminModal);
    wrap.querySelector("#bm-map").addEventListener("click", () => openBimsMap());
    wrap.querySelector("#bm-jump").addEventListener("click", () => {
      const info = calcNext();
      const t = listEl.querySelector(".bm-next");
      if (!info || !t) {
        toast("남은 본인 출발이 없습니다");
        return;
      }
      t.scrollIntoView({ behavior: "smooth", block: "center" });
      const d = info.diff;
      toast(`다음 출발 ${info.row.time} (${d <= 0 ? "곧 출발" : (d >= 60 ? Math.floor(d / 60) + "시간 " : "") + (d % 60 ? (d % 60) + "분 " : "") + "후"})`);
    });
    routeEl.addEventListener("click", openRoutePicker);
    refreshEl.addEventListener("click", () => refresh(false));

    wrap.querySelector("#bm-close").addEventListener("click", () => {
      closeAdminModal();
      closeMapModal();
      if (tableBimsTimer) {
        clearInterval(tableBimsTimer);
        tableBimsTimer = null;
      }
      clearPendingTimers();
      if (gridDebounceTimer) clearTimeout(gridDebounceTimer);
      gridObserver.disconnect();
      stopAuto();                 // 닫을 때 자동갱신도 정지
      clearTimeout(tTimer);
      wrap.remove();
      dismissed = true;
      ensureFab();
    });

    const applyTheme = (t) => {
      theme = t === "dark" ? "dark" : "white";
      wrap.setAttribute("data-theme", theme);
      wrap.style.background = theme === "dark" ? "#0b1220" : "#fff";
      wrap.style.color = theme === "dark" ? "#e2e8f0" : "#000";
      wrap.querySelectorAll('input[name="bm-theme"]').forEach((r) => {
        r.checked = r.value === theme;
      });
      try {
        localStorage.setItem("bm-theme", theme);
      } catch (e) {}
      render();
    };
    wrap.querySelectorAll('input[name="bm-theme"]').forEach((r) => {
      r.addEventListener("change", () => applyTheme(r.value));
    });
    const autoSelectDefaultRoute = async () => {
      if ((data.route || "").trim() === DEFAULT_ROUTE) return;
      const tg = getSiteToggle();
      if (!tg || picking) return;
      picking = true;
      tg.click();
      await sleep(250);
      const hit = collectSiteItems().find(
        (x) => x.text.split(/\s+/)[0] === DEFAULT_ROUTE
      );
      tg.click(); // 사이트 메뉴 닫기
      picking = false;
      if (hit) {
        await selectRoute(hit.text);
      }
    };

    recordHlHistory(data.route, data.rows);
    updateAdminBtnVisibility(data.rows);
    let latestRemoteVer = "";
    let updateCheckTimer = null;

    const checkScriptUpdate = async () => {
      if (!UPDATE_SCRIPT_URL || !updateBannerEl || !updateTextEl) return;
      try {
        const sep = UPDATE_SCRIPT_URL.includes("?") ? "&" : "?";
        const text = await gmGetText(`${UPDATE_SCRIPT_URL}${sep}t=${Date.now()}`);
        const m = String(text || "").match(/^\/\/\s*@version\s+([^\s]+)/m);
        if (!m || !m[1]) return;
        const remoteVer = m[1].trim();
        if (compareVersions(remoteVer, getScriptVersion()) > 0) {
          latestRemoteVer = remoteVer;
          updateTextEl.textContent = `새 버전 Ver ${remoteVer} 업데이트 가능 (현재 Ver ${getScriptVersion()})`;
          updateBannerEl.style.display = "flex";
        } else {
          updateBannerEl.style.display = "none";
        }
      } catch (e) {}
    };

    if (updateBtnEl) {
      updateBtnEl.addEventListener("click", () => {
        const v = latestRemoteVer || String(Date.now());
        const sep = UPDATE_SCRIPT_URL.includes("?") ? "&" : "?";
        const url = `${UPDATE_SCRIPT_URL}${sep}v=${encodeURIComponent(v)}`;
        window.open(url, "_blank", "noopener,noreferrer");
      });
    }

    recordCurrentPresence();
    applyTheme(theme);
    startAuto(); // 실시간 갱신 자동 시작
    startTableBimsPolling(); // 메인 테이블 정류소/상·하행 자동 갱신
    checkScriptUpdate(); // 서버 새 버전 확인
    updateCheckTimer = setInterval(checkScriptUpdate, UPDATE_CHECK_INTERVAL_MS);
    autoSelectDefaultRoute();
  };

  // SPA 화면 전환/로그인 완료 자동 감지
  setInterval(() => {
    const hasGrid = onDispatchScreen();
    const isOpen = Boolean(document.getElementById(OVERLAY_ID));
    if (hasGrid && !isOpen) {
      if (!dismissed) {
        openOverlay();
      } else {
        ensureFab();
      }
    } else if (!hasGrid && !isOpen) {
      removeFab();
    }
  }, 1500);
})();
