// ==UserScript==
// @name         태진여객_자동배차_자동실행
// @namespace    https://gateapp.busanbus.or.kr/
// @version      1.15.24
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
// @connect      firestore.googleapis.com
// @updateURL    https://woojiwoong.github.io/BUS_system_DB/AutoJS/Busanbus_Dispatch_Auto_User.user.js
// @downloadURL  https://woojiwoong.github.io/BUS_system_DB/AutoJS/Busanbus_Dispatch_Auto_User.user.js
// ==/UserScript==

(function () {
  "use strict";

  const OVERLAY_ID = "bm-dispatch-overlay";
  const SCRIPT_VER = "1.15.24";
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
  const SESSION_ADMIN_PIN_KEY = "bm-admin-pin-verified";
  const FIREBASE_PROJECT_ID = "bus-manage-bb7cd";
  const FIREBASE_API_KEY = "AIzaSyAy9KNZBUbVrQ_8GdtWBPlQSjEEyIj3EpU";
  const FIRESTORE_PIN_DOC_PATH = "config/SECRET_CODE";
  const FIRESTORE_PIN_FIELD = "PIN_CODE";
  const FIRESTORE_ANCHOR_DOC_PATH = "config/OFF_ANCHOR";
  const FIRESTORE_ANCHOR_FIELD = "GROUP1_START_DATE";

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
  const findSitePasswordInput = (root = document) => {
    const pws = Array.from(root.querySelectorAll('input[type="password"]'));
    return pws.find((el) => !el.closest(`#${OVERLAY_ID}`)) || null;
  };

  const findLoginInputValue = (root = document) => {
    const pw = findSitePasswordInput(root);
    if (!pw) return "";
    const scope = pw.closest("form") || root;
    const inputs = Array.from(
      scope.querySelectorAll('input[type="text"], input[type="tel"], input[type="number"], input[type="search"], input:not([type])')
    );
    for (const el of inputs) {
      if (el.disabled || el.readOnly || el.closest(`#${OVERLAY_ID}`)) continue;
      const cand = extractIdCandidate(el.value);
      if (cand) return cand;
    }
    return "";
  };

  const captureLoginField = (el) => {
    if (!el || el.tagName !== "INPUT" || el.closest(`#${OVERLAY_ID}`)) return;
    const t = (el.type || "text").toLowerCase();
    if (t === "password" || t === "checkbox" || t === "radio" || t === "hidden") return;
    if (!findSitePasswordInput(document)) return;
    const cand = extractIdCandidate(el.value);
    if (cand) pendingLoginInputId = cand;
  };

  const commitLoginFormCapture = (target) => {
    if (target && target.closest && target.closest(`#${OVERLAY_ID}`)) return;
    const form = target && target.closest ? target.closest("form") : null;
    const captured =
      findLoginInputValue(form || document) ||
      (pendingLoginInputId ? extractIdCandidate(pendingLoginInputId) : "");
    if (captured) {
      loggedOutAtMs = 0;
      saveSessionLoginId(captured);
    }
  };

  ["input", "change", "blur"].forEach((evt) => {
    document.addEventListener(evt, (e) => captureLoginField(e.target), true);
  });

  document.addEventListener(
    "submit",
    (e) => {
      if (!findSitePasswordInput(document)) return;
      commitLoginFormCapture(e.target);
    },
    true
  );

  ["pointerdown", "click"].forEach((evt) => {
    document.addEventListener(
      evt,
      (e) => {
        if (!findSitePasswordInput(document)) return;
        const btn = e.target && e.target.closest ? e.target.closest('button, input[type="submit"], a[role="button"]') : null;
        if (btn) commitLoginFormCapture(btn);
      },
      true
    );
  });

  document.addEventListener(
    "keydown",
    (e) => {
      if (e.key !== "Enter") return;
      if (!findSitePasswordInput(document)) return;
      commitLoginFormCapture(e.target);
    },
    true
  );
  const ACTIVE_USERS_STORE_KEY = "bm-active-users";
  const ACTIVE_USER_TTL_MS = 2 * 60 * 60 * 1000; // 로컬 접속자 유지 시간(2시간)
  const PRESENCE_HEARTBEAT_MS = 60 * 1000; // 생존 신호(ping) 전송 주기(1분)
  const PRESENCE_API_URL = "https://script.google.com/macros/s/AKfycbxW8IdUpyIcE0cboohSLdyV5XvAFlarRccSpNvSz59JXG-E9BBPSpuYcTJWeKmJwjwpbg/exec"; // 선택: 다중 기기 실시간 접속자 조회용 서버 API URL

  let lastPresenceEntry = null;
  let lastLeaveSentAt = 0;
  let loggedOutAtMs = 0;

  const removeLocalActiveUser = (id) => {
    const clean = String(id || "").trim();
    if (!clean) return;
    try {
      const raw = localStorage.getItem(ACTIVE_USERS_STORE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return;
      localStorage.setItem(
        ACTIVE_USERS_STORE_KEY,
        JSON.stringify(parsed.filter((u) => String(u && u.id || "").trim() !== clean))
      );
    } catch (e) {}
  };

  const sendPresenceLeave = (reason = "logout", clearSession = false) => {
    const nowMs = Date.now();
    let id = (lastPresenceEntry && lastPresenceEntry.id) || "";
    if (!id) {
      try {
        id = (sessionStorage.getItem(SESSION_LOGIN_ID_KEY) || "").trim();
      } catch (e) {}
    }
    if (!id || id === ADMIN_ID) return;
    if (reason === "pagehide" && nowMs - lastLeaveSentAt < 2000) return;
    lastLeaveSentAt = nowMs;
    const payload = {
      action: reason === "logout" ? "logout" : "pagehide",
      id,
      route: (lastPresenceEntry && lastPresenceEntry.route) || DEFAULT_ROUTE,
      bus: (lastPresenceEntry && lastPresenceEntry.bus) || "-",
      driver: (lastPresenceEntry && lastPresenceEntry.driver) || "-",
      connectedAt: (lastPresenceEntry && lastPresenceEntry.connectedAt) || "",
      reason,
      lastSeenMs: nowMs,
    };
    if (PRESENCE_API_URL) {
      const dataStr = JSON.stringify(payload);
      const isLogout = reason === "logout";
      const sep = PRESENCE_API_URL.includes("?") ? "&" : "?";
      const getLogoutUrl = `${PRESENCE_API_URL}${sep}action=logout&id=${encodeURIComponent(id)}&t=${nowMs}`;
      if (isLogout) {
        // Google Apps Script 302 리다이렉트에서 sendBeacon이 유실되는 문제 방지: GM_xmlhttpRequest(POST + GET) 우선 전송
        try {
          if (typeof GM_xmlhttpRequest === "function") {
            GM_xmlhttpRequest({
              method: "POST",
              url: PRESENCE_API_URL,
              data: dataStr,
              headers: { "Content-Type": "text/plain;charset=utf-8" },
              timeout: 8000,
              onerror: () => {
                GM_xmlhttpRequest({ method: "GET", url: getLogoutUrl, timeout: 8000 });
              },
            });
            GM_xmlhttpRequest({ method: "GET", url: getLogoutUrl, timeout: 8000 });
          } else if (typeof fetch === "function") {
            fetch(PRESENCE_API_URL, {
              method: "POST",
              headers: { "Content-Type": "text/plain;charset=utf-8" },
              body: dataStr,
              keepalive: true,
            }).catch(() => fetch(getLogoutUrl, { keepalive: true }).catch(() => {}));
          }
        } catch (e) {}
      } else {
        let sent = false;
        try {
          if (navigator && typeof navigator.sendBeacon === "function") {
            const blob = new Blob([dataStr], { type: "text/plain;charset=UTF-8" });
            sent = navigator.sendBeacon(PRESENCE_API_URL, blob);
          }
        } catch (e) {}
        if (!sent) {
          try {
            if (typeof GM_xmlhttpRequest === "function") {
              GM_xmlhttpRequest({
                method: "POST",
                url: PRESENCE_API_URL,
                data: dataStr,
                headers: { "Content-Type": "text/plain;charset=utf-8" },
                timeout: 5000,
              });
            }
          } catch (e) {}
        }
      }
    }
    if (reason === "logout" || clearSession) {
      loggedOutAtMs = Date.now();
      removeLocalActiveUser(id);
      lastPresenceEntry = null;
      if (clearSession) {
        pendingLoginInputId = "";
        try {
          sessionStorage.removeItem(SESSION_LOGIN_ID_KEY);
          sessionStorage.removeItem(SESSION_ADMIN_PIN_KEY);
        } catch (e) {}
      }
    }
  };

  // 로그아웃 버튼 클릭 감지 (텍스트·aria-label·title 포함 매칭)
  document.addEventListener(
    "click",
    (e) => {
      const btn = e.target && e.target.closest ? e.target.closest('button, a, [role="button"]') : null;
      if (!btn) return;
      const txt = `${btn.textContent || ""} ${btn.getAttribute("aria-label") || ""} ${btn.getAttribute("title") || ""}`
        .replace(/\s+/g, "")
        .toLowerCase();
      if (txt.includes("로그아웃") || txt.includes("logout")) {
        sendPresenceLeave("logout", true);
      }
    },
    true
  );

  // 탭 닫기·화면 이탈 시 sendBeacon 종료 보조 신호
  window.addEventListener("pagehide", () => {
    sendPresenceLeave("pagehide", false);
  });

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
      'position:fixed;top:0;right:0;bottom:0;left:0;overflow:hidden;z-index:2147483647;background:#f1f5f9;display:flex;flex-direction:column;font-family:-apple-system,BlinkMacSystemFont,"Apple SD Gothic Neo","Noto Sans KR",sans-serif;color:#0f172a;';

    wrap.innerHTML = `
      <style>
        #${OVERLAY_ID}, #${OVERLAY_ID} * { box-sizing: border-box; }
        #${OVERLAY_ID} { overflow: hidden; overscroll-behavior: none; }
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
          margin: 0 auto;
          min-width: 0;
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
          font-size: clamp(13.5px, 3.9vw, 15.5px);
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
          display: none !important;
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
        #${OVERLAY_ID}[data-is-pc="1"] #bm-admin-btn,
        #${OVERLAY_ID}[data-is-pc="1"] #bm-cal-anchor-save {
          display: none !important;
        }
        #${OVERLAY_ID}[data-is-admin="1"] #bm-admin-btn {
          display: inline-flex !important;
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
        #${OVERLAY_ID} #bm-update-close {
          width: 24px;
          height: 24px;
          padding: 0;
          border: none;
          border-radius: 6px;
          background: rgba(20, 83, 45, 0.14);
          color: inherit;
          font-size: 15px;
          font-weight: 800;
          line-height: 1;
          cursor: pointer;
          flex-shrink: 0;
        }
        #${OVERLAY_ID}[data-theme="dark"] #bm-update-close {
          background: rgba(220, 252, 231, 0.16);
        }
        #${OVERLAY_ID} .bm-ver {
          cursor: pointer;
          text-decoration: underline dotted;
          text-underline-offset: 2px;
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
          height: 36px;
          padding: 0 clamp(12px, 3.5vw, 18px);
          border: none;
          background: #0f172a;
          color: #fff;
          border-radius: 8px;
          font-size: clamp(12.5px, 3.4vw, 13.5px);
          font-weight: 700;
          cursor: pointer;
          flex-shrink: 0;
          white-space: nowrap;
        }
        #${OVERLAY_ID} .bm-hrow-2 {
          gap: 5px;
        }
        #${OVERLAY_ID} .bm-hrow-2 #bm-refresh,
        #${OVERLAY_ID} .bm-hrow-2 #bm-only,
        #${OVERLAY_ID} .bm-hrow-2 #bm-line-btn,
        #${OVERLAY_ID} .bm-hrow-2 #bm-map,
        #${OVERLAY_ID} .bm-hrow-2 #bm-close {
          flex: 1 1 0;
          min-width: 0;
          height: 33px;
          padding: 0 4px;
          font-size: clamp(11px, 3vw, 13px);
        }
        #${OVERLAY_ID} .bm-hrow-3 {
          gap: 5px;
          flex-wrap: nowrap;
          min-width: 0;
        }
        #${OVERLAY_ID} .bm-q-wrap {
          flex: 1 1 0;
          min-width: 0;
          display: flex;
          align-items: center;
          gap: 5px;
        }
        @media (max-width: 480px) {
          #${OVERLAY_ID} .bm-hrow-3 {
            flex-wrap: wrap;
            row-gap: 6px;
            justify-content: space-between;
          }
          #${OVERLAY_ID} .bm-hrow-3 .bm-q-wrap {
            flex: 1 1 100%;
            width: 100%;
          }
        }
        #${OVERLAY_ID} .bm-hrow-3 .bm-status {
          flex-shrink: 0;
          gap: 3px;
        }
        #${OVERLAY_ID} .bm-hrow-3 #bm-live {
          font-size: 10.5px;
          gap: 3px;
        }
        #${OVERLAY_ID} .bm-hrow-3 .bm-theme {
          flex-shrink: 0;
          font-size: 10.5px;
          gap: 4px;
        }
        #${OVERLAY_ID} .bm-hrow-3 .bm-theme input[type="radio"] {
          width: 13px;
          height: 13px;
        }
        #${OVERLAY_ID} .bm-font-ctrl {
          display: inline-flex;
          align-items: center;
          gap: 3px;
          flex-shrink: 0;
          font-size: clamp(10.5px, 2.8vw, 11.5px);
          font-weight: 700;
          color: #334155;
        }
        #${OVERLAY_ID}[data-theme="dark"] .bm-font-ctrl {
          color: #e2e8f0;
        }
        #${OVERLAY_ID} .bm-font-btn {
          width: 22px;
          height: 22px;
          padding: 0;
          border: 1px solid #cbd5e1;
          border-radius: 6px;
          background: #f8fafc;
          color: #0f172a;
          font-size: 13px;
          font-weight: 800;
          line-height: 1;
          cursor: pointer;
          display: inline-flex;
          align-items: center;
          justify-content: center;
        }
        #${OVERLAY_ID}[data-theme="dark"] .bm-font-btn {
          background: #1e293b;
          border-color: #475569;
          color: #f8fafc;
        }
        #${OVERLAY_ID} #bm-font-val {
          min-width: 26px;
          text-align: center;
          font-variant-numeric: tabular-nums;
          font-weight: 800;
          font-size: 11px;
        }
        #${OVERLAY_ID} #bm-q {
          flex: 1 1 0;
          min-width: 0;
          height: 32px;
          padding: 0 10px;
          border: 1px solid #cbd5e1;
          border-radius: 8px;
          font-size: 16px;
          outline: none;
          touch-action: manipulation;
        }
        #${OVERLAY_ID} #bm-q::placeholder {
          font-size: 14px;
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
          border: 1px solid #dc2626;
          background: #ef4444;
          color: #fff;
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
          min-width: 0;
          display: flex;
          flex-direction: column;
          width: 100%;
          max-width: 960px;
          margin: 0 auto;
          overflow-x: hidden;
          overscroll-behavior-x: none;
          padding: 10px 12px max(10px, env(safe-area-inset-bottom));
        }
        @media (max-width: 375px) {
          #${OVERLAY_ID} .bm-top { padding: max(8px, env(safe-area-inset-top)) 8px 8px; }
          #${OVERLAY_ID} .bm-top-inner { gap: 7px; }
          #${OVERLAY_ID} .bm-hrow-2 { gap: 3px; }
          #${OVERLAY_ID} #bm-refresh,
          #${OVERLAY_ID} #bm-close { height: 34px; padding: 0 11px; font-size: 12px; }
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
          pointer-events: auto;
          cursor: pointer;
          user-select: none;
          -webkit-user-select: none;
          white-space: nowrap;
        }
        #${OVERLAY_ID} .bm-credit:active {
          transform: translateX(-50%) scale(0.97);
        }
        #${OVERLAY_ID}[data-theme="dark"] .bm-credit {
          color: #94a3b8;
          background: rgba(15, 23, 42, 0.82);
          border-color: rgba(148, 163, 184, 0.25);
        }
        #${OVERLAY_ID} .bm-grid-cols {
          display: grid;
          grid-template-columns: minmax(0, 0.46fr) minmax(0, 0.76fr) minmax(0, 0.88fr) minmax(0, 0.50fr) minmax(0, 0.62fr) minmax(0, 0.44fr) minmax(0, 1.04fr);
          column-gap: 4px;
          align-items: center;
          width: 100%;
          max-width: 100%;
          overflow-x: hidden;
        }
        #${OVERLAY_ID} .bm-grid-cols > div {
          min-width: 0;
          overflow: hidden;
        }
        #${OVERLAY_ID} .bm-row {
          min-height: 51px;
          width: 100%;
          max-width: 100%;
          touch-action: pan-y;
          font-size: var(--bm-font-px, 14.5px) !important;
        }
        #${OVERLAY_ID} .bm-stop-name {
          font-size: max(10px, calc(var(--bm-font-px, 14.5px) - 3px));
        }
        #${OVERLAY_ID} .bm-h-signal {
          position: relative;
          display: flex;
          flex-direction: column;
          align-items: center;
          justify-content: center;
          gap: 2px;
          cursor: pointer;
          user-select: none;
          -webkit-user-select: none;
        }
        #${OVERLAY_ID} .bm-h-signal-sub {
          display: none;
          font-size: 9.5px;
          font-weight: 700;
          line-height: 1.1;
          white-space: nowrap;
        }
        #${OVERLAY_ID} .bm-c-signal {
          display: flex;
          align-items: center;
          justify-content: center;
          min-height: 35px;
        }
        #${OVERLAY_ID} .bm-bus-main {
          font-weight: 800;
        }
        #${OVERLAY_ID} .bm-sig-yellow {
          width: 14px;
          height: 14px;
          border-radius: 50%;
          background: radial-gradient(circle at 35% 35%, #fef08a 0%, #facc15 45%, #ca8a04 100%);
          border: 1px solid #854d0e;
          box-shadow: 0 0 6px rgba(250, 204, 21, 0.7);
          display: inline-block;
          flex-shrink: 0;
        }
        #${OVERLAY_ID} .bm-sig-green {
          width: 14px;
          height: 14px;
          border-radius: 50%;
          background: radial-gradient(circle at 35% 35%, #bfdbfe 0%, #3b82f6 45%, #1d4ed8 100%);
          border: 1px solid #1e40af;
          box-shadow: 0 0 6px rgba(59, 130, 246, 0.7);
          display: inline-block;
          flex-shrink: 0;
        }
        #${OVERLAY_ID} .bm-sig-tip {
          position: fixed;
          z-index: 2147483647;
          min-width: 156px;
          padding: 10px 12px;
          border-radius: 10px;
          background: #ffffff;
          color: #0f172a;
          border: 1px solid #cbd5e1;
          box-shadow: 0 10px 28px rgba(15, 23, 42, 0.28);
          display: flex;
          flex-direction: column;
          gap: 7px;
          font-size: 12.5px;
          font-weight: 700;
          line-height: 1.25;
          text-align: left;
        }
        #${OVERLAY_ID}[data-theme="dark"] .bm-sig-tip {
          background: #1e293b;
          color: #f1f5f9;
          border-color: #475569;
          box-shadow: 0 10px 28px rgba(0, 0, 0, 0.55);
        }
        #${OVERLAY_ID} .bm-sig-tip-row {
          display: flex;
          align-items: center;
          gap: 8px;
          white-space: nowrap;
        }
        #${OVERLAY_ID} .bm-stop-name.bm-stop-origin {
          font-size: inherit;
          font-weight: 600;
        }
        #${OVERLAY_ID} .bm-stop-name.bm-stop-origin-first {
          font-size: inherit;
          font-weight: 800;
          overflow: visible;
          padding-bottom: 2px;
          color: #166534;
          border-bottom: 2px solid #166534;
          text-decoration: none;
        }
        #${OVERLAY_ID}[data-theme="dark"] .bm-stop-name.bm-stop-origin-first {
          color: #4ade80;
          border-bottom-color: #4ade80;
        }
        #${OVERLAY_ID} .bm-hl .bm-stop-name.bm-stop-origin-first {
          color: #bbf7d0;
          border-bottom-color: #bbf7d0;
        }
        #${OVERLAY_ID} .bm-tl-icon {
          display: inline-flex;
          align-items: center;
          justify-content: center;
          gap: 3px;
          padding: 3px 5px;
          border-radius: 999px;
          background: #1e293b;
          border: 1px solid #334155;
        }
        #${OVERLAY_ID} .bm-tl-dot {
          width: 7px;
          height: 7px;
          border-radius: 50%;
          display: inline-block;
        }
        @keyframes bmSigBlink {
          0%, 100% { opacity: 1; box-shadow: 0 0 7px rgba(239, 68, 68, 0.85); }
          50% { opacity: 0.2; box-shadow: 0 0 2px rgba(239, 68, 68, 0.15); }
        }
        #${OVERLAY_ID} .bm-sig-red {
          width: 14px;
          height: 14px;
          border-radius: 50%;
          background: radial-gradient(circle at 35% 35%, #fca5a5 0%, #ef4444 45%, #b91c1c 100%);
          border: 1px solid #7f1d1d;
          box-shadow: 0 0 6px rgba(239, 68, 68, 0.7);
          display: inline-block;
        }
        #${OVERLAY_ID} .bm-c-signal .bm-sig-red {
          animation: bmSigBlink 1s ease-in-out infinite;
        }
        @keyframes bmStartPulse {
          0%, 100% { opacity: 1; box-shadow: 0 0 10px rgba(34, 197, 94, 0.78), inset 0 1px 0 rgba(255, 255, 255, 0.35); }
          50% { opacity: 0.42; box-shadow: 0 0 3px rgba(34, 197, 94, 0.2), inset 0 1px 0 rgba(255, 255, 255, 0.15); }
        }
        #${OVERLAY_ID} .bm-sig-start {
          display: inline-flex;
          align-items: center;
          justify-content: center;
          padding: 3px 7px;
          border-radius: 999px;
          font-size: 10.5px;
          font-weight: 800;
          letter-spacing: 0.04em;
          line-height: 1.1;
          color: #ffffff;
          background: linear-gradient(135deg, #22c55e 0%, #15803d 100%);
          border: 1px solid #86efac;
          white-space: nowrap;
          animation: bmStartPulse 1.1s ease-in-out infinite;
        }
        #${OVERLAY_ID}[data-theme="dark"] .bm-sig-start {
          background: linear-gradient(135deg, #16a34a 0%, #166534 100%);
          border-color: #4ade80;
          color: #f0fdf4;
        }
        #${OVERLAY_ID} .bm-sig-wait {
          display: inline-flex;
          align-items: center;
          justify-content: center;
          padding: 3px 7px;
          border-radius: 999px;
          font-size: 10.5px;
          font-weight: 700;
          letter-spacing: 0.03em;
          line-height: 1.1;
          color: #475569;
          background: #e2e8f0;
          border: 1px solid #cbd5e1;
          white-space: nowrap;
        }
        #${OVERLAY_ID}[data-theme="dark"] .bm-sig-wait {
          color: #cbd5e1;
          background: #1e293b;
          border-color: #475569;
        }
        #${OVERLAY_ID} .bm-hl .bm-sig-wait {
          color: #e0f2fe;
          background: rgba(255, 255, 255, 0.2);
          border-color: rgba(255, 255, 255, 0.45);
        }
        #${OVERLAY_ID} .bm-stop-wrap {
          display: flex;
          flex-direction: column;
          align-items: center;
          justify-content: center;
          text-align: center;
          gap: 2px;
          min-width: 0;
          line-height: 1.15;
          cursor: pointer;
        }
        #${OVERLAY_ID} .bm-stop-wrap.is-origin {
          align-items: center;
          text-align: center;
        }
        #${OVERLAY_ID} .bm-dir-badge {
          display: inline-flex;
          align-items: center;
          justify-content: center;
          padding: 3px 7px;
          border-radius: 999px;
          border: 1px solid transparent;
          font-size: 10.5px;
          font-weight: 800;
          letter-spacing: 0.04em;
          line-height: 1.1;
          color: #fff;
          white-space: nowrap;
        }
        #${OVERLAY_ID} .bm-dir-up { background: #2563eb; }
        #${OVERLAY_ID} .bm-dir-dn { background: #059669; }
        #${OVERLAY_ID} .bm-dir-gray { background: #e2e8f0; color: #475569; border-color: #cbd5e1; }
        #${OVERLAY_ID}[data-theme="dark"] .bm-dir-gray { background: #1e293b; color: #cbd5e1; border-color: #475569; }
        #${OVERLAY_ID} .bm-hl .bm-dir-up { background: #1d4ed8; box-shadow: inset 0 0 0 1px rgba(255,255,255,.65); }
        #${OVERLAY_ID} .bm-hl .bm-dir-dn { background: #059669; box-shadow: inset 0 0 0 1px rgba(255,255,255,.65); }
        #${OVERLAY_ID} .bm-hl .bm-dir-gray { background: rgba(255, 255, 255, 0.2); color: #e0f2fe; border-color: rgba(255, 255, 255, 0.45); }
        #${OVERLAY_ID} .bm-stop-meta { display: inline-flex; align-items: center; justify-content: center; gap: 3px; flex-wrap: nowrap; max-width: 100%; }
        #${OVERLAY_ID} .bm-stop-gap { display: inline-flex; align-items: center; justify-content: center; width: 84px; max-width: 100%; height: 17px; padding: 0 5px; box-sizing: border-box; border-radius: 999px; font-size: 9.5px; font-weight: 800; line-height: 1; font-variant-numeric: tabular-nums; background: #fef3c7; color: #92400e; border: 1px solid #f59e0b; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
        #${OVERLAY_ID}[data-theme="dark"] .bm-stop-gap { background: #451a03; color: #fde68a; border-color: #d97706; }
        #${OVERLAY_ID} .bm-hl .bm-stop-gap { background: #facc15; color: #0f172a; border-color: #fde047; }
        #${OVERLAY_ID} .bm-time-main { display: inline-flex; align-items: baseline; justify-content: center; gap: 1px; white-space: nowrap; }
        #${OVERLAY_ID} .bm-time-diff { font-size: 10.5px; font-weight: 700; line-height: 1.1; color: #0369a1; white-space: nowrap; }
        #${OVERLAY_ID}[data-theme="dark"] .bm-time-diff { color: #7dd3fc; }
        #${OVERLAY_ID} .bm-hl .bm-time-diff { color: #fde68a; }
        #${OVERLAY_ID} .bm-ready-tip { display: inline-block; margin-left: 4px; padding: 1px 5px; border-radius: 6px; font-size: 9.5px; font-weight: 800; line-height: 1.25; background: #166534; color: #fff; white-space: nowrap; vertical-align: middle; }
        #${OVERLAY_ID}[data-theme="dark"] .bm-ready-tip { background: #15803d; color: #ecfdf5; }
        #${OVERLAY_ID} .bm-hl .bm-ready-tip { background: #dcfce7; color: #14532d; }
        #${OVERLAY_ID} .bm-stop-top { display: inline-flex; align-items: center; justify-content: center; gap: 3px; max-width: 100%; min-width: 0; }
        #${OVERLAY_ID} .bm-ready-row { grid-column: 1 / -1; display: flex; justify-content: center; align-items: center; padding: 0 8px 7px; }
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
          grid-template-columns: minmax(0, 0.7fr) minmax(0, 1fr) minmax(0, 1fr) minmax(0, 1.15fr);
        }
        #${OVERLAY_ID}[data-only-hl="1"] .bm-h-dir,
        #${OVERLAY_ID}[data-only-hl="1"] .bm-c-dir,
        #${OVERLAY_ID}[data-only-hl="1"] .bm-h-stop,
        #${OVERLAY_ID}[data-only-hl="1"] .bm-c-stop,
        #${OVERLAY_ID}[data-only-hl="1"] .bm-h-signal,
        #${OVERLAY_ID}[data-only-hl="1"] .bm-c-signal {
          display: none !important;
        }
        @media (max-width: 390px) {
          #${OVERLAY_ID} .bm-grid-cols {
            grid-template-columns: minmax(0, 0.44fr) minmax(0, 0.74fr) minmax(0, 0.86fr) minmax(0, 0.50fr) minmax(0, 0.60fr) minmax(0, 0.44fr) minmax(0, 1.00fr);
          }
          #${OVERLAY_ID}[data-only-hl="1"] .bm-grid-cols {
            grid-template-columns: minmax(0, 0.7fr) minmax(0, 1fr) minmax(0, 1fr) minmax(0, 1.15fr);
          }
          #${OVERLAY_ID} .bm-row { font-size: var(--bm-font-px, 13.5px) !important; }
          #${OVERLAY_ID} .bm-stop-name { font-size: max(9.5px, calc(var(--bm-font-px, 13.5px) - 3px)); }
        }
        #${OVERLAY_ID} #bm-list { padding-bottom: 34px; width: 100%; max-width: 100%; overflow-y: auto; overflow-x: hidden; overscroll-behavior-x: none; touch-action: pan-y; -webkit-overflow-scrolling: touch; scrollbar-gutter: stable; }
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
        #${OVERLAY_ID}[data-theme="dark"] .bm-pk{background:#e0f2fe!important;border:1px solid #7dd3fc!important;}
        #${OVERLAY_ID}[data-theme="dark"] .bm-pk-h{background:#bae6fd!important;color:#0f172a!important;border-color:#7dd3fc!important;}
        #${OVERLAY_ID}[data-theme="dark"] .bm-pk-b{background:#e0f2fe!important;color:#0f172a!important;border-color:#bae6fd!important;}
        #${OVERLAY_ID}[data-theme="dark"] .bm-pk-b.bm-pk-cur{background:#0284c7!important;color:#fff!important;}
        #${OVERLAY_ID}[data-theme="white"] .bm-top{background:#fff!important;}
        #${OVERLAY_ID}[data-theme="white"] .bm-card{background:#fff!important;}
        #${OVERLAY_ID}[data-theme="white"] .bm-title,
        #${OVERLAY_ID}[data-theme="white"] .bm-theme,
        #${OVERLAY_ID}[data-theme="white"] #bm-q{color:#000!important;}
        #${OVERLAY_ID}[data-theme="white"] #bm-q{background:#fff!important;}
        #${OVERLAY_ID}[data-theme="white"] .bm-pk{background:#e0f2fe!important;border:1px solid #7dd3fc!important;}
        #${OVERLAY_ID}[data-theme="white"] .bm-pk-h{background:#bae6fd!important;color:#000!important;border-color:#7dd3fc!important;}
        #${OVERLAY_ID}[data-theme="white"] .bm-pk-b:not(.bm-pk-cur){background:#e0f2fe!important;color:#000!important;border-color:#bae6fd!important;}
        #${OVERLAY_ID}[data-theme="white"] .bm-pk-b.bm-pk-cur{background:#0284c7!important;color:#fff!important;}

        @keyframes bmBusPulse {
          0%, 100% { box-shadow: 0 0 0 0 rgba(250, 204, 21, 0.7); }
          50% { box-shadow: 0 0 0 7px rgba(250, 204, 21, 0); }
        }
        #${OVERLAY_ID} .bm-lm-card {
          width: 100%;
          max-width: 900px;
          height: 84vh;
          max-height: 820px;
          border-radius: 16px;
          overflow: hidden;
          display: flex;
          flex-direction: column;
          box-shadow: 0 20px 50px rgba(0, 0, 0, 0.45);
          background: #f8fafc;
          color: #0f172a;
          border: 2px solid #0284c7;
        }
        #${OVERLAY_ID}[data-theme="dark"] .bm-lm-card {
          background: #0b1120;
          color: #f1f5f9;
          border-color: #38bdf8;
        }
        #${OVERLAY_ID} .bm-lm-head {
          flex: 0 0 auto;
          display: flex;
          align-items: center;
          gap: 8px;
          padding: 12px 14px;
          background: linear-gradient(135deg, #0284c7, #0052cc);
          color: #fff;
        }
        #${OVERLAY_ID} .bm-lm-bar {
          flex: 0 0 auto;
          display: flex;
          align-items: center;
          justify-content: space-between;
          flex-wrap: wrap;
          gap: 8px;
          padding: 8px 14px;
          background: #e0f2fe;
          border-bottom: 1px solid #bae6fd;
        }
        #${OVERLAY_ID}[data-theme="dark"] .bm-lm-bar {
          background: #0f172a;
          border-bottom-color: #1e293b;
        }
        #${OVERLAY_ID} .bm-lm-tabs {
          display: inline-flex;
          gap: 4px;
          background: rgba(15, 23, 42, 0.08);
          padding: 3px;
          border-radius: 999px;
        }
        #${OVERLAY_ID}[data-theme="dark"] .bm-lm-tabs {
          background: rgba(148, 163, 184, 0.14);
        }
        #${OVERLAY_ID} .bm-lm-tab {
          border: none;
          background: transparent;
          color: #334155;
          font-size: 12px;
          font-weight: 700;
          padding: 4px 11px;
          border-radius: 999px;
          cursor: pointer;
          white-space: nowrap;
        }
        #${OVERLAY_ID}[data-theme="dark"] .bm-lm-tab {
          color: #94a3b8;
        }
        #${OVERLAY_ID} .bm-lm-tab.active {
          background: #0284c7;
          color: #fff;
          box-shadow: 0 2px 6px rgba(2, 132, 199, 0.35);
        }
        #${OVERLAY_ID} .bm-lm-stats {
          display: flex;
          align-items: center;
          flex-wrap: wrap;
          gap: 6px;
          font-size: 11.5px;
          font-weight: 700;
        }
        #${OVERLAY_ID} .bm-lm-pill {
          display: inline-flex;
          align-items: center;
          gap: 4px;
          padding: 3px 9px;
          border-radius: 999px;
          background: #fff;
          color: #0f172a;
          border: 1px solid #bae6fd;
          white-space: nowrap;
        }
        #${OVERLAY_ID}[data-theme="dark"] .bm-lm-pill {
          background: #1e293b;
          color: #e2e8f0;
          border-color: #334155;
        }
        #${OVERLAY_ID} .bm-lm-body {
          flex: 1 1 auto;
          min-height: 0;
          overflow-y: auto;
          -webkit-overflow-scrolling: touch;
          padding: 16px 14px 24px;
        }
        /* Serpentine (wide) */
        #${OVERLAY_ID} .bm-sn-row {
          position: relative;
          display: grid;
          grid-template-columns: repeat(5, minmax(0, 1fr));
          padding: 44px 10px 26px;
        }
        #${OVERLAY_ID} .bm-sn-line {
          position: absolute;
          top: 52px;
          left: 10%;
          right: 10%;
          height: 8px;
          border-radius: 999px;
          z-index: 0;
        }
        #${OVERLAY_ID} .bm-sn-uturn {
          position: absolute;
          top: 52px;
          bottom: -56px;
          width: 26px;
          border: 8px solid #0284c7;
          z-index: 0;
          pointer-events: none;
        }
        #${OVERLAY_ID} .bm-sn-uturn.right {
          right: 10%;
          margin-right: -22px;
          border-left: none;
          border-radius: 0 28px 28px 0;
        }
        #${OVERLAY_ID} .bm-sn-uturn.left {
          left: 10%;
          margin-left: -22px;
          border-right: none;
          border-radius: 28px 0 0 28px;
        }
        #${OVERLAY_ID} .bm-sn-cell {
          position: relative;
          display: flex;
          flex-direction: column;
          align-items: center;
          z-index: 1;
          min-width: 0;
          padding: 0 4px;
        }
        #${OVERLAY_ID} .bm-sn-buses {
          position: absolute;
          bottom: calc(100% + 4px);
          left: 50%;
          transform: translateX(-50%);
          display: flex;
          flex-direction: column;
          align-items: center;
          gap: 3px;
          z-index: 3;
        }
        #${OVERLAY_ID} .bm-sn-node {
          width: 16px;
          height: 16px;
          border-radius: 50%;
          background: #fff;
          border: 3.5px solid #2563eb;
          box-shadow: 0 0 0 2px rgba(37, 99, 235, 0.15);
          flex-shrink: 0;
        }
        #${OVERLAY_ID}[data-theme="dark"] .bm-sn-node {
          background: #0f172a;
        }
        #${OVERLAY_ID} .bm-sn-node.dn { border-color: #059669; box-shadow: 0 0 0 2px rgba(5, 150, 105, 0.2); }
        #${OVERLAY_ID} .bm-sn-node.turn { width: 20px; height: 20px; margin-top: -2px; border-color: #f59e0b; background: #fef3c7; }
        #${OVERLAY_ID} .bm-sn-node.active { transform: scale(1.22); }
        #${OVERLAY_ID} .bm-sn-name {
          margin-top: 8px;
          font-size: 11.5px;
          font-weight: 700;
          text-align: center;
          line-height: 1.28;
          color: #1e293b;
          word-break: keep-all;
          overflow-wrap: anywhere;
          max-width: 100%;
        }
        #${OVERLAY_ID}[data-theme="dark"] .bm-sn-name { color: #cbd5e1; }
        #${OVERLAY_ID} .bm-sn-turn-tag {
          margin-top: 3px;
          padding: 1px 6px;
          border-radius: 999px;
          background: #f59e0b;
          color: #000;
          font-size: 9.5px;
          font-weight: 800;
        }
        /* Bus chip */
        #${OVERLAY_ID} .bm-bus-chip {
          display: inline-flex;
          align-items: center;
          gap: 3px;
          padding: 3px 7px;
          border-radius: 8px;
          font-size: 11.5px;
          font-weight: 800;
          color: #fff;
          background: linear-gradient(135deg, #2563eb, #1d4ed8);
          border: 1.5px solid rgba(255,255,255,0.45);
          box-shadow: 0 4px 10px rgba(0, 0, 0, 0.28);
          cursor: pointer;
          white-space: nowrap;
          line-height: 1.1;
          transition: transform 0.12s ease;
        }
        #${OVERLAY_ID} .bm-bus-chip:hover { transform: scale(1.06); }
        #${OVERLAY_ID} .bm-bus-chip.dn {
          background: linear-gradient(135deg, #10b981, #047857);
        }
        #${OVERLAY_ID} .bm-bus-chip.mine {
          background: linear-gradient(135deg, #facc15, #f59e0b);
          color: #0f172a;
          border-color: #b45309;
          animation: bmBusPulse 1.8s infinite;
        }
        #${OVERLAY_ID} .bm-low-tag {
          padding: 1px 4px;
          border-radius: 4px;
          background: rgba(255,255,255,0.92);
          color: #0369a1;
          font-size: 9.5px;
          font-weight: 900;
          line-height: 1.1;
        }
        #${OVERLAY_ID} .bm-bus-chip.dn .bm-low-tag { color: #047857; }
        #${OVERLAY_ID} .bm-bus-chip.mine .bm-low-tag { background: #0f172a; color: #fde047; }
        /* Vertical timeline (mobile) */
        #${OVERLAY_ID} .bm-vt-list {
          display: flex;
          flex-direction: column;
        }
        #${OVERLAY_ID} .bm-vt-item {
          position: relative;
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 10px;
          padding: 11px 10px 11px 32px;
          border-bottom: 1px solid rgba(148, 163, 184, 0.18);
          min-height: 46px;
        }
        #${OVERLAY_ID} .bm-vt-item.has-bus {
          background: rgba(37, 99, 235, 0.08);
          border-radius: 8px;
        }
        #${OVERLAY_ID}[data-theme="dark"] .bm-vt-item.has-bus {
          background: rgba(56, 189, 248, 0.11);
        }
        #${OVERLAY_ID} .bm-vt-item.turn-row {
          background: rgba(245, 158, 11, 0.14);
          border-radius: 8px;
        }
        #${OVERLAY_ID} .bm-vt-spine {
          position: absolute;
          left: 13px;
          top: 0;
          bottom: 0;
          width: 4px;
          background: #2563eb;
        }
        #${OVERLAY_ID} .bm-vt-spine.dn { background: #059669; }
        #${OVERLAY_ID} .bm-vt-node {
          position: absolute;
          left: 8px;
          top: 50%;
          transform: translateY(-50%);
          width: 14px;
          height: 14px;
          border-radius: 50%;
          background: #fff;
          border: 3px solid #2563eb;
          z-index: 2;
        }
        #${OVERLAY_ID}[data-theme="dark"] .bm-vt-node { background: #0f172a; }
        #${OVERLAY_ID} .bm-vt-node.dn { border-color: #059669; }
        #${OVERLAY_ID} .bm-vt-node.turn { border-color: #f59e0b; background: #fef3c7; width: 16px; height: 16px; left: 7px; }
        #${OVERLAY_ID} .bm-vt-name-wrap {
          display: flex;
          align-items: center;
          gap: 6px;
          min-width: 0;
          flex: 1 1 auto;
        }
        #${OVERLAY_ID} .bm-vt-name {
          font-size: 13.5px;
          font-weight: 700;
          color: #0f172a;
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
        }
        #${OVERLAY_ID}[data-theme="dark"] .bm-vt-name { color: #f1f5f9; }
        #${OVERLAY_ID} .bm-vt-eta {
          display: inline-flex;
          align-items: center;
          padding: 2px 6px;
          border-radius: 6px;
          background: #fef3c7;
          color: #92400e;
          border: 1px solid #f59e0b;
          font-size: 11.5px;
          font-weight: 800;
          line-height: 1.15;
          white-space: nowrap;
          flex-shrink: 0;
          font-variant-numeric: tabular-nums;
        }
        #${OVERLAY_ID}[data-theme="dark"] .bm-vt-eta {
          background: #451a03;
          color: #fde68a;
          border-color: #d97706;
        }
        #${OVERLAY_ID} .bm-vt-buses {
          display: flex;
          align-items: center;
          flex-wrap: wrap;
          justify-content: flex-end;
          gap: 4px;
          flex-shrink: 0;
        }
        #${OVERLAY_ID} .bm-lm-empty {
          padding: 36px 16px;
          text-align: center;
          font-size: 13.5px;
          opacity: 0.78;
        }
        #${OVERLAY_ID} #bm-line-btn {
          height: 34px;
          padding: 0 clamp(7px, 2.2vw, 10px);
          border-radius: 8px;
          font-size: clamp(12.5px, 3vw, 14px);
          font-weight: 800;
          cursor: pointer;
          flex-shrink: 0;
          white-space: nowrap;
          border: 1px solid #7dd3fc;
          background: #e0f2fe;
          color: #0369a1;
        }
        #${OVERLAY_ID}[data-theme="dark"] #bm-line-btn {
          background: #0c4a6e !important;
          color: #bae6fd !important;
          border-color: #38bdf8 !important;
        }
        @media (max-width: 420px) {
          #${OVERLAY_ID} #bm-only,
          #${OVERLAY_ID} #bm-line-btn,
          #${OVERLAY_ID} #bm-map {
            padding: 0 7px;
            font-size: 12px;
          }
        }


        /* ===== 1:1 승무원 채팅 & 안 읽음 배지 ===== */
        #${OVERLAY_ID} .bm-c-driver {
          display: flex;
          align-items: center;
          justify-content: center;
          cursor: pointer;
          position: relative;
          min-width: 0;
          min-height: 36px;
          overflow: hidden;
        }
        #${OVERLAY_ID} .bm-c-driver:active {
          opacity: 0.72;
        }
        #${OVERLAY_ID} .bm-driver-name {
          display: inline-block;
          min-width: 0;
          max-width: 100%;
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
        }
        #${OVERLAY_ID} #bm-chat-status {
          display: inline-flex;
          align-items: center;
          justify-content: center;
          height: 22px;
          padding: 0 7px;
          border-radius: 999px;
          font-size: 10.5px;
          font-weight: 800;
          letter-spacing: -0.2px;
          white-space: nowrap;
          flex-shrink: 0;
          border: 1px solid #cbd5e1;
          background: #e2e8f0;
          color: #475569;
        }
        #${OVERLAY_ID}[data-theme="dark"] #bm-chat-status {
          background: #1e293b;
          border-color: #475569;
          color: #94a3b8;
        }
        #${OVERLAY_ID} #bm-chat-status.is-on {
          background: #dcfce7;
          border-color: #22c55e;
          color: #166534;
        }
        #${OVERLAY_ID}[data-theme="dark"] #bm-chat-status.is-on {
          background: #14532d;
          border-color: #22c55e;
          color: #bbf7d0;
        }
        #${OVERLAY_ID} .bm-online-dot {
          position: absolute;
          left: 3px;
          top: 50%;
          transform: translateY(-50%);
          width: 7px;
          height: 7px;
          border-radius: 50%;
          background: #22c55e;
          box-shadow: 0 0 5px rgba(34, 197, 94, 0.75);
          pointer-events: none;
          z-index: 2;
        }
        #${OVERLAY_ID} .bm-chat-badge {
          position: absolute;
          right: 2px;
          top: 2px;
          display: inline-flex;
          align-items: center;
          justify-content: center;
          min-width: 15px;
          height: 15px;
          padding: 0 4px;
          border-radius: 999px;
          background: #ef4444;
          color: #fff;
          font-size: 9.5px;
          font-weight: 800;
          line-height: 1;
          box-shadow: 0 1px 4px rgba(239, 68, 68, 0.5);
          font-variant-numeric: tabular-nums;
          pointer-events: none;
          z-index: 3;
          animation: bmChatBadgePop .2s ease-out;
        }
        @keyframes bmChatBadgePop {
          from { transform: scale(0.6); opacity: 0.4; }
          to { transform: scale(1); opacity: 1; }
        }
        #${OVERLAY_ID} .bm-chat-card {
          pointer-events: auto;
          width: 236px;
          max-width: 100%;
          height: min(35vh, 260px);
          border-radius: 11px;
          overflow: hidden;
          display: flex;
          flex-direction: column;
          box-shadow: 0 10px 28px rgba(0, 0, 0, 0.36);
          background: #bacee0;
          color: #191919;
          border: 1.5px solid #93b4d0;
        }
        #${OVERLAY_ID}[data-theme="dark"] .bm-chat-card {
          background: #141e2e;
          color: #f1f5f9;
          border-color: #334155;
        }
        #${OVERLAY_ID} .bm-chat-head {
          flex: 0 0 auto;
          display: flex;
          flex-direction: column;
          gap: 4px;
          padding: 6px 8px;
          background: #a9bdce;
          border-bottom: 1px solid rgba(15, 23, 42, 0.09);
        }
        #${OVERLAY_ID} .bm-chat-head-top {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 5px;
          min-width: 0;
        }
        #${OVERLAY_ID} .bm-chat-warn {
          padding: 3px 5px;
          border-radius: 5px;
          background: #fef2f2;
          color: #b91c1c;
          border: 1px solid #fca5a5;
          font-size: 10px;
          font-weight: 800;
          line-height: 1.25;
          text-align: center;
          letter-spacing: -0.2px;
        }
        #${OVERLAY_ID}[data-theme="dark"] .bm-chat-warn {
          background: #450a0a;
          color: #fecaca;
          border-color: #ef4444;
        }
        #${OVERLAY_ID}[data-theme="dark"] .bm-chat-head {
          background: #0f172a;
          border-bottom-color: #1e293b;
        }
        #${OVERLAY_ID} .bm-chat-title-wrap {
          display: flex;
          flex-direction: column;
          min-width: 0;
          gap: 1px;
        }
        #${OVERLAY_ID} .bm-chat-title {
          font-size: 12.5px;
          font-weight: 800;
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
        }
        #${OVERLAY_ID} .bm-chat-sub {
          font-size: 10px;
          font-weight: 600;
          opacity: 0.72;
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
        }
        #${OVERLAY_ID} .bm-chat-close {
          height: 22px;
          padding: 0 7px;
          border: none;
          border-radius: 6px;
          background: rgba(15, 23, 42, 0.14);
          color: inherit;
          font-size: 11px;
          font-weight: 800;
          cursor: pointer;
          flex-shrink: 0;
        }
        #${OVERLAY_ID}[data-theme="dark"] .bm-chat-close {
          background: #334155;
          color: #f8fafc;
        }
        #${OVERLAY_ID} .bm-chat-body {
          flex: 1 1 auto;
          min-height: 0;
          overflow-y: auto;
          -webkit-overflow-scrolling: touch;
          padding: 6px 7px 8px;
          display: flex;
          flex-direction: column;
          gap: 5px;
        }
        #${OVERLAY_ID} .bm-chat-empty {
          margin: auto;
          padding: 20px 14px;
          text-align: center;
          font-size: 12.5px;
          font-weight: 600;
          opacity: 0.68;
          line-height: 1.45;
        }
        #${OVERLAY_ID} .bm-chat-day {
          align-self: center;
          padding: 3px 10px;
          margin: 4px 0;
          border-radius: 999px;
          background: rgba(15, 23, 42, 0.16);
          color: #fff;
          font-size: 10.5px;
          font-weight: 700;
        }
        #${OVERLAY_ID}[data-theme="dark"] .bm-chat-day {
          background: rgba(148, 163, 184, 0.18);
          color: #cbd5e1;
        }
        #${OVERLAY_ID} .bm-msg-row {
          display: flex;
          flex-direction: column;
          max-width: 82%;
          gap: 2px;
        }
        #${OVERLAY_ID} .bm-msg-row.mine {
          align-self: flex-end;
          align-items: flex-end;
        }
        #${OVERLAY_ID} .bm-msg-row.peer {
          align-self: flex-start;
          align-items: flex-start;
        }
        #${OVERLAY_ID} .bm-msg-sender {
          font-size: 11px;
          font-weight: 700;
          opacity: 0.8;
          padding: 0 4px;
        }
        #${OVERLAY_ID} .bm-msg-line {
          display: flex;
          align-items: flex-end;
          gap: 5px;
        }
        #${OVERLAY_ID} .bm-msg-row.mine .bm-msg-line {
          flex-direction: row-reverse;
        }
        #${OVERLAY_ID} .bm-msg-bubble {
          padding: 5px 8px;
          border-radius: 10px;
          font-size: 11.5px;
          line-height: 1.34;
          word-break: break-word;
          white-space: pre-wrap;
          box-shadow: 0 1px 2px rgba(0, 0, 0, 0.12);
        }
        #${OVERLAY_ID} .bm-msg-row.mine .bm-msg-bubble {
          background: #fee500;
          color: #191919;
          border-top-right-radius: 4px;
        }
        #${OVERLAY_ID} .bm-msg-row.peer .bm-msg-bubble {
          background: #ffffff;
          color: #111827;
          border-top-left-radius: 4px;
        }
        #${OVERLAY_ID}[data-theme="dark"] .bm-msg-row.peer .bm-msg-bubble {
          background: #273449;
          color: #f8fafc;
        }
        #${OVERLAY_ID} .bm-msg-time {
          font-size: 10px;
          font-weight: 600;
          opacity: 0.65;
          white-space: nowrap;
          flex-shrink: 0;
          font-variant-numeric: tabular-nums;
        }
        #${OVERLAY_ID} .bm-chat-foot {
          flex: 0 0 auto;
          display: flex;
          align-items: flex-end;
          gap: 4px;
          padding: 5px 6px max(5px, env(safe-area-inset-bottom));
          background: #ffffff;
          border-top: 1px solid #cbd5e1;
        }
        #${OVERLAY_ID}[data-theme="dark"] .bm-chat-foot {
          background: #0f172a;
          border-top-color: #1e293b;
        }
        #${OVERLAY_ID} .bm-chat-input {
          flex: 1 1 auto;
          min-width: 0;
          min-height: 28px;
          max-height: 64px;
          padding: 5px 7px;
          border: 1px solid #cbd5e1;
          border-radius: 7px;
          background: #f8fafc;
          color: #0f172a;
          font-size: 12.5px;
          line-height: 1.35;
          font-family: inherit;
          resize: none;
          outline: none;
          touch-action: manipulation;
        }
        #${OVERLAY_ID}[data-theme="dark"] .bm-chat-input {
          background: #1e293b;
          color: #f8fafc;
          border-color: #334155;
        }
        #${OVERLAY_ID} .bm-chat-send {
          flex: 0 0 auto;
          height: 28px;
          padding: 0 9px;
          border: none;
          border-radius: 7px;
          background: #fee500;
          color: #191919;
          font-size: 11.5px;
          font-weight: 800;
          cursor: pointer;
          white-space: nowrap;
        }
        #${OVERLAY_ID} .bm-chat-send:disabled {
          opacity: 0.45;
          cursor: default;
        }

      </style>
      <div class="bm-top">
        <div class="bm-top-inner">
          <div class="bm-hrow bm-hrow-1">
            <div class="bm-hrow-1-left">
              <button id="bm-route" type="button"></button>
              <strong class="bm-title">태진여객_자동배차_관리시스템</strong>
            </div>
            <div class="bm-hrow-1-right">
              <span class="bm-ver" title="클릭하여 업데이트 확인">Ver ${esc(getScriptVersion())}</span>
              <button id="bm-admin-btn" type="button">관리자</button>
            </div>
          </div>
          <div id="bm-update-banner" role="alert">
            <span id="bm-update-text" style="flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">새 버전이 있습니다</span>
            <button id="bm-update-btn" type="button">지금 업데이트</button>
            <button id="bm-update-close" type="button" aria-label="업데이트 알림 닫기">×</button>
          </div>
          <div class="bm-hrow bm-hrow-2">
            <button id="bm-refresh" type="button">휴무스케쥴표</button>
            <button id="bm-only" type="button">도착시간</button>
            <button id="bm-line-btn" type="button">노선도</button>
            <button id="bm-map" type="button">위치지도</button>
            <button id="bm-close" type="button">닫기</button>
          </div>
          <div class="bm-hrow bm-hrow-3">
            <div class="bm-q-wrap">
              <input id="bm-q" type="text" placeholder="회차·시간·차량·승무원·정류소 검색">
              <span id="bm-chat-status" title="현재 채팅 가능 승무원 0명">채팅 OFF</span>
            </div>
            <button id="bm-jump" type="button">다음출발</button>
            <div class="bm-status">
              <span id="bm-live"><span class="bm-live-dot"></span>실시간 갱신중</span>
              <span id="bm-countdown">${AUTO_SEC}</span>
            </div>
            <div class="bm-font-ctrl" title="배차표 글자 크기 조절">
              <button id="bm-font-dec" class="bm-font-btn" type="button" aria-label="글자 작게">−</button>
              <span id="bm-font-val">14.5</span>
              <button id="bm-font-inc" class="bm-font-btn" type="button" aria-label="글자 크게">+</button>
            </div>
            <div class="bm-theme">
              <label><input type="radio" name="bm-theme" value="white">Light</label>
              <label><input type="radio" name="bm-theme" value="dark">Dark</label>
            </div>
          </div>
        </div>
      </div>
      <div class="bm-body">
        <div class="bm-card" style="flex:1 1 auto;min-height:0;width:100%;max-width:100%;display:flex;flex-direction:column;background:#fff;border:1px solid #e2e8f0;border-radius:12px;overflow:hidden;touch-action:pan-y;overscroll-behavior-x:none;">
          <div class="bm-grid-cols" style="flex:0 0 auto;background:#e2e8f0;border-bottom:1px solid #cbd5e1;font-weight:900;font-size:13px;color:#000;text-align:center;scrollbar-gutter:stable;overflow-y:hidden;">
            <div style="padding:10px 2px;">회차</div>
            <div style="padding:10px 2px;">출발시간</div>
            <div style="padding:10px 2px;">차량번호</div>
            <div class="bm-h-signal" style="padding:6px 2px;" title="클릭하여 신호등 기준 보기"><span class="bm-tl-icon" aria-label="신호등"><span class="bm-tl-dot" style="background:#ef4444;"></span><span class="bm-tl-dot" style="background:#facc15;"></span><span class="bm-tl-dot" style="background:#3b82f6;"></span></span><span class="bm-h-signal-sub">(5분이하)</span></div>
            <div style="padding:10px 2px;">승무원</div>
            <div class="bm-h-dir" style="padding:10px 2px;white-space:nowrap;">방향</div>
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
    const isPc = (() => {
      const ua = navigator.userAgent || "";
      const isMobileUa = /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini|Mobile/i.test(ua);
      const isIPadOs = navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1;
      return !isMobileUa && !isIPadOs;
    })();
    wrap.setAttribute("data-is-pc", isPc ? "1" : "0");
    const adminBtnEl = wrap.querySelector("#bm-admin-btn");
    const creditEl = wrap.querySelector(".bm-credit");
    const verEl = wrap.querySelector(".bm-ver");
    const chatStatusEl = wrap.querySelector("#bm-chat-status");
    const updateBannerEl = wrap.querySelector("#bm-update-banner");
    const updateTextEl = wrap.querySelector("#bm-update-text");
    const updateBtnEl = wrap.querySelector("#bm-update-btn");
    const updateCloseEl = wrap.querySelector("#bm-update-close");
    const signalHeaderEl = wrap.querySelector(".bm-h-signal");

    let signalTipTimer = null;
    const closeSignalTip = () => {
      if (signalTipTimer) {
        clearTimeout(signalTipTimer);
        signalTipTimer = null;
      }
      const old = wrap.querySelector("#bm-sig-tip");
      if (old) old.remove();
    };

    const toggleSignalTip = (e) => {
      e.stopPropagation();
      const existing = wrap.querySelector("#bm-sig-tip");
      if (existing) {
        closeSignalTip();
        return;
      }
      const tip = document.createElement("div");
      tip.id = "bm-sig-tip";
      tip.className = "bm-sig-tip";
      tip.innerHTML = `
        <div class="bm-sig-tip-row"><span class="bm-sig-red" style="flex-shrink:0;"></span><span>5분 이하</span></div>
        <div class="bm-sig-tip-row"><span class="bm-sig-green"></span><span>6분~10분</span></div>
        <div class="bm-sig-tip-row"><span class="bm-sig-yellow"></span><span>11분 이상</span></div>
      `;
      tip.addEventListener("click", (ev) => ev.stopPropagation());
      wrap.appendChild(tip);
      const rect = signalHeaderEl.getBoundingClientRect();
      const tipW = tip.offsetWidth || 156;
      const left = Math.max(8, Math.min(window.innerWidth - tipW - 8, rect.left + rect.width / 2 - tipW / 2));
      const top = Math.min(window.innerHeight - tip.offsetHeight - 8, rect.bottom + 6);
      tip.style.left = `${left}px`;
      tip.style.top = `${top}px`;
      signalTipTimer = setTimeout(closeSignalTip, 3000);
    };

    if (signalHeaderEl) {
      signalHeaderEl.addEventListener("click", toggleSignalTip);
    }
    wrap.addEventListener("click", (e) => {
      closeSignalTip();
      const chatModal = wrap.querySelector("#bm-chat-modal");
      if (chatModal && !chatModal.contains(e.target) && !(e.target && e.target.closest && e.target.closest(".bm-c-driver"))) {
        closeDriverChatModal();
      }
    });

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
    let presenceHeartbeatTimer = null;
    let onPresenceReturnRef = null;
    let liveBuses = [];
    let liveBusesRoute = "";
    // 타코 방식(1번): 정류소별 차량 통과 시각 실측 저장소 (뒤차가 앞차 기록을 덮어쓰지 않도록 차량별 분리 저장)
    const stopPassTimes = new Map(); // key: route|dir|bstopidx -> Map<normBusKey, ts>
    const busLastStop = new Map(); // key: route|normBusKey -> bstopidx
    const STOP_PASS_TTL_MS = 90 * 60 * 1000;
    const normPassBusKey = (busNo) => {
      const s = String(busNo || "").trim();
      const d = s.replace(/\D/g, "");
      return d.length >= 4 ? d.slice(-4) : s;
    };

    const recordLiveBusTracking = (routeNo, buses) => {
      const nowMs = Date.now();
      for (const [k, busMap] of stopPassTimes) {
        if (!(busMap instanceof Map)) {
          stopPassTimes.delete(k);
          continue;
        }
        for (const [bk, ts] of busMap) {
          if (!ts || nowMs - ts > STOP_PASS_TTL_MS) busMap.delete(bk);
        }
        if (busMap.size === 0) stopPassTimes.delete(k);
      }
      (buses || []).forEach((b) => {
        const busKey = normPassBusKey(b.carNo || b.busNo || b.bus || "");
        if (!busKey) return;
        const dir = String(b.dir || "").trim();
        if (Number.isFinite(b.bstopidx)) {
          const lastIdxKey = `${routeNo}|${busKey}`;
          const prevIdx = busLastStop.get(lastIdxKey);
          if (prevIdx !== b.bstopidx) {
            busLastStop.set(lastIdxKey, b.bstopidx);
            const passKey = `${routeNo}|${dir}|${b.bstopidx}`;
            let busMap = stopPassTimes.get(passKey);
            if (!busMap) {
              busMap = new Map();
              stopPassTimes.set(passKey, busMap);
            }
            busMap.set(busKey, nowMs);
          }
        }
      });
    };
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

    const gmRequest = ({ method = "GET", url, body = null, headers = {}, timeout = 10000 }) =>
      new Promise((resolve, reject) => {
        const dataStr = body === null ? undefined : (typeof body === "string" ? body : JSON.stringify(body));
        if (typeof GM_xmlhttpRequest === "function") {
          GM_xmlhttpRequest({
            method,
            url,
            data: dataStr,
            headers,
            timeout,
            onload: (res) => {
              if (res.status >= 200 && res.status < 300) {
                resolve({ status: res.status, text: res.responseText || "" });
              } else {
                reject(new Error(`HTTP ${res.status}`));
              }
            },
            onerror: () => reject(new Error("네트워크 오류")),
            ontimeout: () => reject(new Error("요청 시간 초과")),
          });
        } else {
          fetch(url, {
            method,
            headers,
            body: dataStr,
          })
            .then(async (r) => {
              const text = await r.text();
              if (!r.ok) throw new Error(`HTTP ${r.status}`);
              return { status: r.status, text };
            })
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
      const stopMap = new Map();
      const buses = [];
      items.forEach((it, idx) => {
        const lat = parseFloat(xmlText(it, ["lat", "gpsy", "gpslati", "nodey", "y"]));
        const lng = parseFloat(xmlText(it, ["lin", "lon", "gpsx", "lng", "gpslong", "nodex", "x"]));
        const carNo = xmlText(it, ["carno", "vehicleno", "busno"]);
        const stopNm = xmlText(it, ["bstopnm", "nodenm", "stopname"]);
        const gpsYm = xmlText(it, ["gpsym", "gpstm"]);
        const rp = xmlText(it, ["rpoint"]).toUpperCase();
        const isTurnaround = rp === "1" || rp === "Y" || (Boolean(rp) && rp !== "0" && Number(rp) > 0);
        const lowRaw = xmlText(it, ["lowplate", "lowbus"]).toUpperCase();
        const isLowFloor = lowRaw === "1" || lowRaw === "Y" || lowRaw === "TRUE";
        const bidxRaw = parseInt(xmlText(it, ["bstopidx"]), 10);
        const bidx = Number.isFinite(bidxRaw) ? bidxRaw : idx;
        let dir = "";
        if (turnaroundIdx >= 0) {
          dir = bidx <= turnaroundIdx ? "상행" : "하행";
        }
        const hasCoord = Number.isFinite(lat) && Number.isFinite(lng) && lat > 30 && lng > 120;
        if (!stopMap.has(bidx)) {
          stopMap.set(bidx, { bstopidx: bidx, stopNm, dir, isTurnaround, buses: [] });
        } else if (isTurnaround) {
          stopMap.get(bidx).isTurnaround = true;
        }
        if (carNo || hasCoord) {
          const busObj = { lat, lng, carNo, stopNm, gpsYm, dir, hasCoord, isLowFloor, bstopidx: bidx };
          buses.push(busObj);
          stopMap.get(bidx).buses.push(busObj);
        }
      });
      const stops = Array.from(stopMap.values()).sort((a, b) => a.bstopidx - b.bstopidx);
      const sampleTags = items[0]
        ? Array.from(items[0].children).map((c) => c.localName || c.tagName).slice(0, 12).join(",")
        : "";
      return { buses, stops, rawCount: items.length, sampleTags };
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
        recordLiveBusTracking(routeNo, liveBuses);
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
      refreshTablePositions(true);
      tableBimsTimer = setInterval(() => refreshTablePositions(false), BIMS_POLL_MS);
    };

    const buildKakaoMapUrl = (b) => {
      const shortNo = (b.carNo || "").replace(/\D/g, "").slice(-4) || b.carNo || "버스";
      const label = b.stopNm ? `${shortNo} (${b.stopNm})` : shortNo;
      return `https://map.kakao.com/link/map/${encodeURIComponent(label)},${b.lat},${b.lng}`;
    };


    let lineModalTimer = null;
    const closeLineModal = () => {
      if (lineModalTimer) {
        clearInterval(lineModalTimer);
        lineModalTimer = null;
      }
      const old = wrap.querySelector("#bm-line-modal");
      if (old) old.remove();
    };

    const openRouteLineModal = async () => {
      closeLineModal();
      const routeNo = (data.route || DEFAULT_ROUTE).replace(/번\s*$/, "").trim();
      const myBusRaw = getCurrentUserBus(data.rows);
      const myDigits = String(myBusRaw || "").replace(/\D/g, "");
      const myShort = myDigits.length >= 4 ? myDigits.slice(-4) : myDigits;
      let activeDirFilter = "all";
      let cachedStops = [];
      let cachedBuses = [];
      let isLineFetching = false;

      const modal = document.createElement("div");
      modal.id = "bm-line-modal";
      modal.style.cssText =
        "position:fixed;inset:0;z-index:2147483647;background:rgba(15,23,42,.72);backdrop-filter:blur(3px);-webkit-backdrop-filter:blur(3px);display:flex;align-items:center;justify-content:center;padding:10px;";
      modal.innerHTML = `
        <div class="bm-lm-card">
          <div class="bm-lm-head">
            <span style="display:inline-flex;align-items:center;padding:3px 10px;border-radius:999px;background:rgba(255,255,255,.22);font-size:13px;font-weight:900;letter-spacing:.02em;white-space:nowrap;flex-shrink:0;">${esc(routeNo)}번</span>
            <strong style="font-size:15px;margin-right:auto;white-space:nowrap;">실시간 노선도</strong>
            <button id="bm-lm-mine" type="button" style="display:none;align-items:center;justify-content:center;text-align:center;line-height:1;height:28px;padding:0 10px;border:none;border-radius:6px;background:#facc15;color:#0f172a;font-size:12px;font-weight:900;cursor:pointer;white-space:nowrap;">내 버스</button>
            <button id="bm-lm-refresh" type="button" style="height:28px;padding:0 10px;border:1px solid rgba(255,255,255,.45);border-radius:8px;background:rgba(255,255,255,.16);color:#fff;font-size:12px;font-weight:700;cursor:pointer;white-space:nowrap;">새로고침</button>
            <button id="bm-lm-close" type="button" style="height:28px;padding:0 10px;border:none;border-radius:8px;background:rgba(15,23,42,.65);color:#fff;font-size:12px;font-weight:700;cursor:pointer;white-space:nowrap;">닫기</button>
          </div>
          <div class="bm-lm-bar">
            <div class="bm-lm-tabs">
              <button type="button" class="bm-lm-tab active" data-dir="all">전체</button>
              <button type="button" class="bm-lm-tab" data-dir="상행">상행</button>
              <button type="button" class="bm-lm-tab" data-dir="하행">하행</button>
            </div>
            <div class="bm-lm-stats" id="bm-lm-stats">
              <span class="bm-lm-pill">불러오는 중…</span>
            </div>
          </div>
          <div class="bm-lm-body" id="bm-lm-body">
            <div class="bm-lm-empty">실시간 노선 데이터를 불러오는 중입니다…</div>
          </div>
        </div>
      `;
      modal.addEventListener("click", (e) => {
        if (e.target === modal) closeLineModal();
      });
      wrap.appendChild(modal);

      const statsEl = modal.querySelector("#bm-lm-stats");
      const bodyEl = modal.querySelector("#bm-lm-body");
      const mineBtn = modal.querySelector("#bm-lm-mine");
      const tabBtns = Array.from(modal.querySelectorAll(".bm-lm-tab"));

      const isMyBusItem = (b) => {
        if (!myBusRaw) return false;
        const c = String(b.carNo || "").trim();
        const cd = c.replace(/\D/g, "");
        return Boolean(
          (c && (c === myBusRaw || c.includes(myBusRaw))) ||
          (myShort && cd && (cd.endsWith(myShort) || cd.includes(myShort)))
        );
      };

      const renderBusChip = (b) => {
        const shortNo = (b.carNo || "").replace(/\D/g, "").slice(-4) || b.carNo || "버스";
        const mine = isMyBusItem(b);
        const cls = `bm-bus-chip${b.dir === "하행" ? " dn" : ""}${mine ? " mine" : ""}`;
        const lowHtml = b.isLowFloor ? `<span class="bm-low-tag">저상</span>` : "";
        const title = `${b.carNo || shortNo}${b.isLowFloor ? " (저상)" : ""}${b.dir ? ` · ${b.dir}` : ""}${b.stopNm ? ` · ${b.stopNm}` : ""}`;
        return `<button type="button" class="${cls}" data-car="${esc(b.carNo || shortNo)}" data-mine="${mine ? "1" : "0"}" title="${esc(title)}">${lowHtml}<span>${esc(shortNo)}</span></button>`;
      };

      const renderDiagram = () => {
        if (!document.getElementById("bm-line-modal")) return;
        const filteredStops = cachedStops.filter((st) => {
          if (activeDirFilter === "all") return true;
          return st.dir === activeDirFilter || st.isTurnaround;
        });

        if (!filteredStops.length) {
          bodyEl.innerHTML = `<div class="bm-lm-empty">표시할 정류소 정보가 없습니다.</div>`;
          return;
        }

        const hasMine = cachedBuses.some(isMyBusItem);
        mineBtn.style.display = hasMine ? "inline-flex" : "none";

        const ETA_TRIP_STORE_KEY = "bm-eta-active-trip";
        const loadEtaTrip = () => {
          try {
            const raw = localStorage.getItem(ETA_TRIP_STORE_KEY);
            const obj = raw ? JSON.parse(raw) : null;
            return obj && typeof obj === "object" ? obj : null;
          } catch (e) {
            return null;
          }
        };
        const saveEtaTrip = (trip) => {
          try {
            if (trip) localStorage.setItem(ETA_TRIP_STORE_KEY, JSON.stringify(trip));
            else localStorage.removeItem(ETA_TRIP_STORE_KEY);
          } catch (e) {}
        };
        const isAtOriginStop = (pos) => {
          if (!pos) return true;
          const nm = String(pos.stopNm || "").trim();
          return !nm || nm.includes("기점");
        };

        const todayKey = getTodayKey();
        const normRouteKey = String(routeNo || "").replace(/번\s*$/, "").trim();
        let activeTrip = loadEtaTrip();
        if (activeTrip && (activeTrip.date !== todayKey || activeTrip.route !== normRouteKey)) {
          activeTrip = null;
          saveEtaTrip(null);
        }

        // 현재 본인 버스 위치 확인 (activeTrip.bus 우선)
        const trackBusNo = (activeTrip && activeTrip.bus) || myBusRaw || "";
        const myBusPos = trackBusNo ? findBusPosition(trackBusNo, cachedBuses) : null;
        const myBusOutOnRoad = Boolean(myBusPos && !isAtOriginStop(myBusPos));

        // 1) 이미 출발해 운행 중인 기록이 있다면 한 바퀴 돌아 기점 도착 전까지 유지
        if (activeTrip) {
          if (myBusOutOnRoad) {
            if (!activeTrip.hasLeftOrigin || !activeTrip.hasTurned) {
              activeTrip.hasLeftOrigin = true;
              if (myBusPos && myBusPos.dir === "하행") activeTrip.hasTurned = true;
              saveEtaTrip(activeTrip);
            }
          } else if (activeTrip.hasLeftOrigin) {
            // 기점에 다시 돌아왔을 때만 종료(출발 직후 3분 이내 GPS 튐은 무시)
            const elapsedMs = Date.now() - Number(activeTrip.startedAtMs || 0);
            if (elapsedMs >= 3 * 60 * 1000) {
              activeTrip = null;
              saveEtaTrip(null);
            }
          }
        }

        // 2) 활성 운행이 없으면 현재 강조행(본인 다음 출발 또는 당일 누적 강조행)에서 새로 설정
        const nextHlInfo = calcNext();
        const liveHlRow =
          (nextHlInfo && nextHlInfo.row) ||
          (data.rows && data.rows.find((r) => r.hl && String(r.time || "").trim())) ||
          null;
        if (!activeTrip && liveHlRow) {
          const depStr = String(liveHlRow.time || "").trim();
          const depM = toMin(depStr);
          if (depM !== null) {
            activeTrip = {
              date: todayKey,
              route: normRouteKey,
              depTime: depStr,
              depMin: depM,
              bus: String(liveHlRow.bus || myBusRaw || "").trim(),
              hasLeftOrigin: myBusOutOnRoad,
              hasTurned: Boolean(myBusPos && myBusPos.dir === "하행"),
              startedAtMs: Date.now(),
            };
            saveEtaTrip(activeTrip);
          }
        } else if (!activeTrip) {
          // 메인 표에서 강조행이 방금 사라졌더라도 당일 이력 + 버스가 운행 중이면 복원 유지
          const mergedHl = getMergedHlRows(routeNo, data.rows);
          const lastHl = mergedHl && mergedHl.length ? mergedHl[mergedHl.length - 1] : null;
          if (lastHl && String(lastHl.time || "").trim()) {
            const lastBusPos = findBusPosition(lastHl.bus || myBusRaw, cachedBuses);
            if (lastBusPos && !isAtOriginStop(lastBusPos)) {
              const depStr = String(lastHl.time || "").trim();
              const depM = toMin(depStr);
              if (depM !== null) {
                activeTrip = {
                  date: todayKey,
                  route: normRouteKey,
                  depTime: depStr,
                  depMin: depM,
                  bus: String(lastHl.bus || myBusRaw || "").trim(),
                  hasLeftOrigin: true,
                  hasTurned: lastBusPos.dir === "하행",
                  startedAtMs: Date.now() - 5 * 60 * 1000,
                };
                saveEtaTrip(activeTrip);
              }
            }
          }
        } else if (activeTrip && !activeTrip.hasLeftOrigin && liveHlRow) {
          // 아직 기점 출발 전이면 최신 강조행 출발시간으로 동기화
          const depStr = String(liveHlRow.time || "").trim();
          const depM = toMin(depStr);
          if (depM !== null && (depStr !== activeTrip.depTime || liveHlRow.bus !== activeTrip.bus)) {
            activeTrip.depTime = depStr;
            activeTrip.depMin = depM;
            activeTrip.bus = String(liveHlRow.bus || activeTrip.bus || "").trim();
            saveEtaTrip(activeTrip);
          }
        }

        const baseDepTime = activeTrip ? String(activeTrip.depTime || "").trim() : "";
        const baseDepMin = activeTrip && Number.isFinite(activeTrip.depMin) ? activeTrip.depMin : null;
        const UP_ETA_OFFSETS = [
          { match: (nm) => nm.includes("개금역") || nm.includes("개금초등학교"), min: 20 },
          { match: (nm) => nm.includes("서부터미널") || nm.includes("사상역"), min: 30 },
          { match: (nm) => nm.includes("구명역"), min: 50 },
          { match: (nm) => nm.includes("주공입구"), min: 60 },
          { match: (nm) => nm.includes("만덕역"), min: 70 },
        ];

        const rowsHtml = filteredStops
          .map((st, idx) => {
            const isDn = st.dir === "하행";
            const nodeCls = `bm-vt-node${st.isTurnaround ? " turn" : isDn ? " dn" : ""}`;
            const itemCls = `bm-vt-item${st.buses.length ? " has-bus" : ""}${st.isTurnaround ? " turn-row" : ""}`;
            const spineStyle =
              idx === 0
                ? "top:50%;"
                : idx === filteredStops.length - 1
                ? "bottom:50%;"
                : "";
            const turnTag = st.isTurnaround
              ? `<span class="bm-sn-turn-tag" style="margin-top:0;flex-shrink:0;">회차</span>`
              : "";
            const stopNmStr = String(st.stopNm || "");
            const etaRule =
              baseDepMin !== null && st.dir === "상행"
                ? UP_ETA_OFFSETS.find((rule) => rule.match(stopNmStr))
                : null;
            const etaTag = etaRule
              ? `<span class="bm-vt-eta">${esc(baseDepTime)}+${etaRule.min}=${esc(fmtClock(baseDepMin + etaRule.min))} 도착</span>`
              : "";
            const busesHtml = st.buses.length
              ? `<div class="bm-vt-buses">${st.buses.map(renderBusChip).join("")}</div>`
              : "";
            return `
              <div class="${itemCls}">
                <div class="bm-vt-spine${isDn ? " dn" : ""}" style="${spineStyle}"></div>
                <div class="${nodeCls}"></div>
                <div class="bm-vt-name-wrap">
                  <span class="bm-vt-name">${esc(st.stopNm || "-")}</span>
                  ${etaTag}
                  ${turnTag}
                </div>
                ${busesHtml}
              </div>
            `;
          })
          .join("");
        bodyEl.innerHTML = `<div class="bm-vt-list">${rowsHtml}</div>`;

        bodyEl.querySelectorAll(".bm-bus-chip").forEach((btn) => {
          btn.addEventListener("click", (e) => {
            e.stopPropagation();
            const car = btn.getAttribute("data-car") || "";
            if (car) openBimsMap(car);
          });
        });
      };

      const loadLineData = async () => {
        if (isLineFetching) return;
        const key = getBimsKey();
        if (!key) {
          bodyEl.innerHTML = `<div class="bm-lm-empty">공공데이터포털 BIMS 인증키가 없습니다.</div>`;
          return;
        }
        isLineFetching = true;
        try {
          const lineId = await fetchRouteLineId(routeNo, key);
          if (!lineId || !document.getElementById("bm-line-modal")) return;
          const res = await fetchBusPositions(lineId, key);
          if (!document.getElementById("bm-line-modal")) return;
          cachedStops = res.stops || [];
          cachedBuses = res.buses || [];
          liveBuses = cachedBuses;
          liveBusesRoute = routeNo;
          render();

          const upCnt = cachedBuses.filter((b) => b.dir === "상행").length;
          const dnCnt = cachedBuses.filter((b) => b.dir === "하행").length;
          const lowCnt = cachedBuses.filter((b) => b.isLowFloor).length;
          const nowStr = new Date().toLocaleTimeString("ko-KR", { hour12: false });
          statsEl.innerHTML = `
            <span class="bm-lm-pill">운행 <b>${cachedBuses.length}</b>대</span>
            <span class="bm-lm-pill" style="color:#2563eb;">상행 ${upCnt}</span>
            <span class="bm-lm-pill" style="color:#059669;">하행 ${dnCnt}</span>
            ${lowCnt ? `<span class="bm-lm-pill" style="color:#0284c7;">저상 ${lowCnt}</span>` : ""}
            <span class="bm-lm-pill" style="opacity:.8;">${esc(nowStr)}</span>
          `;
          renderDiagram();
        } catch (err) {
          if (!document.getElementById("bm-line-modal")) return;
          statsEl.innerHTML = `<span class="bm-lm-pill" style="color:#ef4444;">조회 실패</span>`;
          if (!cachedStops.length) {
            bodyEl.innerHTML = `<div class="bm-lm-empty">노선도 조회 실패: ${esc(err.message || err)}</div>`;
          }
        } finally {
          isLineFetching = false;
        }
      };

      tabBtns.forEach((btn) => {
        btn.addEventListener("click", () => {
          activeDirFilter = btn.getAttribute("data-dir") || "all";
          tabBtns.forEach((b) => b.classList.toggle("active", b === btn));
          renderDiagram();
        });
      });

      mineBtn.addEventListener("click", () => {
        const el = bodyEl.querySelector('.bm-bus-chip[data-mine="1"]');
        if (el) el.scrollIntoView({ behavior: "smooth", block: "center" });
        else toast("현재 노선도에 내 버스가 없습니다");
      });

      modal.querySelector("#bm-lm-refresh").addEventListener("click", loadLineData);
      modal.querySelector("#bm-lm-close").addEventListener("click", closeLineModal);

      await loadLineData();
      lineModalTimer = setInterval(loadLineData, 10000);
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
        <div style="width:100%;max-width:720px;height:78vh;background:${dk ? "#111827" : "#fff"};color:${dk ? "#f1f5f9" : "#0f172a"};border:2px solid ${dk ? "#3b82f6" : "#0052cc"};border-radius:14px;overflow:hidden;display:flex;flex-direction:column;box-shadow:0 12px 32px rgba(0,0,0,.35);">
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

    const setRefreshBusy = (_busy) => {
      refreshEl.textContent = "휴무스케쥴표";
      refreshEl.style.opacity = "1";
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

    const sortHlRows = (rows) =>
      rows.sort((a, b) => {
        const ma = toMin(a.time);
        const mb = toMin(b.time);
        if (ma !== null && mb !== null && ma !== mb) return ma - mb;
        const ta = parseInt(a.turn, 10);
        const tb = parseInt(b.turn, 10);
        if (!Number.isNaN(ta) && !Number.isNaN(tb) && ta !== tb) return ta - tb;
        return 0;
      });

    const getStoredDriverFallback = (bucket) => {
      if (!bucket) return "";
      const keys = Object.keys(bucket);
      for (let i = keys.length - 1; i >= 0; i--) {
        const row = bucket[keys[i]];
        const d = row && (row.driver || "").trim();
        if (d) return d;
      }
      return "";
    };

    const normHlRoute = (route) => String(route || "").replace(/번\s*$/, "").trim();

    const recordHlHistory = (route, rows) => {
      const rk = normHlRoute(route);
      if (!rk) return;
      const store = loadHlStore();
      if (!store.routes[rk]) store.routes[rk] = {};
      if (!store.meta || typeof store.meta !== "object") store.meta = {};
      if (!store.meta[rk]) store.meta[rk] = { lastKey: "", lastSeenInLive: false };
      if (!rows || !rows.some((r) => r.hl)) {
        // 메인 테이블에 강조행이 없어도 기존 당일 도착시간 누적 내역은 삭제하지 않고 유지
        if (!lastKnownDriver && store.lastDriver) lastKnownDriver = String(store.lastDriver).trim();
        return;
      }
      const liveHl = rows.find((r) => r.hl && (r.driver || "").trim());
      let dirty = false;
      if (liveHl) {
        const drvName = liveHl.driver.trim();
        if (lastKnownDriver !== drvName) lastKnownDriver = drvName;
        if (store.lastDriver !== drvName) {
          store.lastDriver = drvName;
          dirty = true;
        }
      }
      const bucket = store.routes[rk];
      const meta = store.meta[rk];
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
      const activeDriver = lastKnownDriver || getStoredDriverFallback(bucket);
      if (activeDriver) {
        const driverRows = sortHlRows(
          Object.values(bucket).filter((row) => row && (row.driver || "").trim() === activeDriver)
        );
        if (driverRows.length > 0) {
          const lastHl = driverRows[driverRows.length - 1];
          const lastKey = hlRowKey(lastHl);
          const lastInLive = rows.some(
            (lr) => lr.turn === lastHl.turn && lr.time === lastHl.time
          );
          const hasAnyLiveHl = rows.some(
            (lr) => lr.hl && (lr.driver || "").trim() === activeDriver
          );
          if (lastInLive) {
            if (meta.lastKey !== lastKey || !meta.lastSeenInLive) {
              meta.lastKey = lastKey;
              meta.lastSeenInLive = true;
              dirty = true;
            }
          }
        }
      }
      if (dirty) saveHlStore();
    };

    const getMergedHlRows = (route, liveRows) => {
      const rk = normHlRoute(route);
      const store = loadHlStore();
      const bucket = (rk && store.routes[rk]) || {};
      const storedDriver = (store.lastDriver || "").trim();
      const activeDriver =
        (liveRows && liveRows.length ? getCurrentDriver(liveRows) : "") ||
        lastKnownDriver ||
        storedDriver ||
        getStoredDriverFallback(bucket);
      if (!activeDriver) return [];
      const map = new Map();
      Object.keys(bucket).forEach((k) => {
        const row = bucket[k];
        if (row && (row.driver || "").trim() === activeDriver) {
          map.set(hlRowKey(row), { ...row, driver: activeDriver, hl: true });
        }
      });
      (liveRows || []).forEach((r) => {
        if (r.hl && (r.driver || "").trim() === activeDriver) {
          map.set(hlRowKey(r), r);
        }
      });
      return sortHlRows(Array.from(map.values()));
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

    const getRealLoginId = () => {
      // 1순위: 로그인 화면에서 실제 입력·저장된 세션 아이디
      try {
        const saved = (sessionStorage.getItem(SESSION_LOGIN_ID_KEY) || "").trim();
        if (saved) {
          lastKnownLoginId = saved;
          return saved;
        }
        lastKnownLoginId = "";
      } catch (e) {}
      // 2순위: 사이트 스토리지/쿠키/헤더 영역 (세션 저장소를 덮어쓰지 않음)
      const fromStore = detectLoginIdFromStorage() || detectLoginIdFromCookie() || detectLoginIdFromHeader();
      if (fromStore) {
        lastKnownLoginId = fromStore;
        return fromStore;
      }
      return "";
    };

    const getLoginId = (liveRows = data.rows) => {
      const realId = getRealLoginId();
      if (realId) return realId;
      // 3순위: 배차표 강조행의 비고(note) 컬럼 (참고용, 세션 저장소를 덮어쓰지 않음)
      if (liveRows && liveRows.length) {
        const hlRow = liveRows.find((r) => r.hl && (r.note || "").trim());
        if (hlRow) {
          const id = extractIdCandidate(hlRow.note);
          if (id) return id;
        }
      }
      return "";
    };

    let adminPinVerified = false;
    let adminBtnHiddenByDblClick = false;
    try {
      adminPinVerified = sessionStorage.getItem(SESSION_ADMIN_PIN_KEY) === "1";
    } catch (e) {}

    const isAdminUser = (liveRows = data.rows) =>
      adminPinVerified || String(getLoginId(liveRows) || "").trim() === ADMIN_ID;

    const updateAdminBtnVisibility = (liveRows = data.rows) => {
      const show = !isPc && !adminBtnHiddenByDblClick && isAdminUser(liveRows);
      wrap.setAttribute("data-is-admin", show ? "1" : "0");
      if (!adminBtnEl) return;
      adminBtnEl.hidden = !show;
      if (show) {
        adminBtnEl.style.setProperty("display", "inline-flex", "important");
      } else {
        adminBtnEl.style.setProperty("display", "none", "important");
      }
    };

    const matchPinValue = (dbVal, targetPin, depth = 0) => {
      if (dbVal === null || typeof dbVal === "undefined" || depth > 4) return false;
      if (typeof dbVal === "string" || typeof dbVal === "number") {
        return String(dbVal).trim() === targetPin;
      }
      if (Array.isArray(dbVal)) {
        return dbVal.some((item) => matchPinValue(item, targetPin, depth + 1));
      }
      if (typeof dbVal === "object") {
        for (const [k, v] of Object.entries(dbVal)) {
          if (String(k).trim() === targetPin && v === true) return true;
          if (matchPinValue(v, targetPin, depth + 1)) return true;
        }
      }
      return false;
    };

    const unwrapFirestoreValue = (v) => {
      if (!v || typeof v !== "object") return null;
      if ("stringValue" in v) return v.stringValue;
      if ("integerValue" in v) return String(v.integerValue);
      if ("doubleValue" in v) return String(v.doubleValue);
      if ("booleanValue" in v) return v.booleanValue;
      if ("nullValue" in v) return null;
      if (v.arrayValue && Array.isArray(v.arrayValue.values)) {
        return v.arrayValue.values.map(unwrapFirestoreValue);
      }
      if (v.mapValue && v.mapValue.fields) {
        const out = {};
        for (const [k, fv] of Object.entries(v.mapValue.fields)) {
          out[k] = unwrapFirestoreValue(fv);
        }
        return out;
      }
      return null;
    };

    const verifyAdminPinWithDb = async (pinCode) => {
      const cleanPin = String(pinCode || "").trim();
      const url = `https://firestore.googleapis.com/v1/projects/${FIREBASE_PROJECT_ID}/databases/(default)/documents/${FIRESTORE_PIN_DOC_PATH}?key=${encodeURIComponent(FIREBASE_API_KEY)}&t=${Date.now()}`;
      const resText = await gmGetText(url);
      let json;
      try {
        json = JSON.parse(resText);
      } catch (e) {
        throw new Error("Firestore 응답 JSON 파싱 실패");
      }
      if (json && json.error) {
        throw new Error(json.error.message || String(json.error.status || "Firestore 오류"));
      }
      const rawField = json?.fields?.[FIRESTORE_PIN_FIELD];
      if (typeof rawField === "undefined") {
        return { matched: false, msg: "config/SECRET_CODE 문서에 PIN_CODE 필드가 없습니다." };
      }
      const pinVal = unwrapFirestoreValue(rawField);
      return { matched: matchPinValue(pinVal, cleanPin), msg: "" };
    };

    const closeAdminPinModal = () => {
      const old = wrap.querySelector("#bm-pin-modal");
      if (old) old.remove();
    };

    const openAdminPinModal = () => {
      const isAdminBtnVisible =
        Boolean(adminBtnEl) &&
        !adminBtnEl.hidden &&
        getComputedStyle(adminBtnEl).display !== "none";
      if (isAdminBtnVisible) {
        closeAdminPinModal();
        toast("이미 관리자예요");
        return;
      }
      closeAdminPinModal();
      const dk = theme === "dark";
      const modal = document.createElement("div");
      modal.id = "bm-pin-modal";
      modal.style.cssText =
        "position:fixed;inset:0;z-index:2147483647;background:rgba(15,23,42,.65);display:flex;align-items:center;justify-content:center;padding:16px;";
      modal.innerHTML = `
        <div style="width:100%;max-width:320px;background:${dk ? "#111827" : "#fff"};color:${dk ? "#f1f5f9" : "#0f172a"};border:1px solid ${dk ? "#334155" : "#e2e8f0"};border-radius:14px;overflow:hidden;box-shadow:0 12px 32px rgba(0,0,0,.35);">
          <div style="padding:14px 16px 10px;font-size:15px;font-weight:800;border-bottom:1px solid ${dk ? "#1f2937" : "#e2e8f0"};">관리자 PIN 인증</div>
          <form id="bm-pin-form" style="padding:14px 16px;display:flex;flex-direction:column;gap:10px;">
            <input id="bm-pin-input" type="password" inputmode="numeric" autocomplete="off" placeholder="PIN_CODE 입력" style="width:100%;height:38px;padding:0 12px;border:1px solid ${dk ? "#475569" : "#cbd5e1"};border-radius:8px;background:${dk ? "#0f172a" : "#fff"};color:${dk ? "#f8fafc" : "#0f172a"};font-size:16px;outline:none;touch-action:manipulation;">
            <div id="bm-pin-err" style="min-height:16px;font-size:12px;font-weight:600;color:#ef4444;"></div>
            <div style="display:flex;gap:8px;justify-content:flex-end;">
              <button id="bm-pin-cancel" type="button" style="height:34px;padding:0 14px;border:1px solid ${dk ? "#475569" : "#cbd5e1"};background:${dk ? "#1f2937" : "#f8fafc"};color:${dk ? "#e2e8f0" : "#334155"};border-radius:8px;font-size:13px;font-weight:700;cursor:pointer;">취소</button>
              <button id="bm-pin-submit" type="submit" style="height:34px;padding:0 16px;border:none;background:#0052cc;color:#fff;border-radius:8px;font-size:13px;font-weight:700;cursor:pointer;">확인</button>
            </div>
          </form>
        </div>
      `;
      modal.addEventListener("click", (e) => {
        if (e.target === modal) closeAdminPinModal();
      });
      wrap.appendChild(modal);

      const formEl = modal.querySelector("#bm-pin-form");
      const inputEl = modal.querySelector("#bm-pin-input");
      const errEl = modal.querySelector("#bm-pin-err");
      const cancelBtn = modal.querySelector("#bm-pin-cancel");
      const submitBtn = modal.querySelector("#bm-pin-submit");

      cancelBtn.addEventListener("click", closeAdminPinModal);
      inputEl.addEventListener("keydown", (e) => {
        if (e.key === "Escape") closeAdminPinModal();
      });

      formEl.addEventListener("submit", async (e) => {
        e.preventDefault();
        const pin = (inputEl.value || "").trim();
        if (!pin) {
          errEl.textContent = "PIN_CODE를 입력해주세요.";
          inputEl.focus();
          return;
        }
        errEl.textContent = "";
        submitBtn.disabled = true;
        submitBtn.textContent = "확인 중…";
        try {
          const result = await verifyAdminPinWithDb(pin);
          if (!document.getElementById("bm-pin-modal")) return;
          if (result.matched) {
            adminPinVerified = true;
            adminBtnHiddenByDblClick = false;
            try {
              sessionStorage.setItem(SESSION_ADMIN_PIN_KEY, "1");
            } catch (err) {}
            updateAdminBtnVisibility();
            closeAdminPinModal();
            toast("관리자 버튼이 활성화되었습니다");
          } else {
            errEl.textContent = result.msg || "PIN_CODE가 일치하지 않습니다.";
            inputEl.select();
          }
        } catch (err) {
          if (!document.getElementById("bm-pin-modal")) return;
          errEl.textContent = `DB 확인 실패: ${(err && err.message) ? err.message : err}`;
        } finally {
          if (document.getElementById("bm-pin-modal")) {
            submitBtn.disabled = false;
            submitBtn.textContent = "확인";
          }
        }
      });

      setTimeout(() => inputEl.focus(), 20);
    };

    const getCurrentUserBus = (liveRows = data.rows) => {
      if (!liveRows || !liveRows.length) return "";
      const nextInfo = calcNext();
      if (nextInfo && nextInfo.row && nextInfo.row.bus) return nextInfo.row.bus.trim();
      const hlRow = liveRows.find((r) => r.hl && (r.bus || "").trim());
      return hlRow ? hlRow.bus.trim() : "";
    };

    const isSameBusNo = (a, b) => {
      const sa = String(a || "").trim();
      const sb = String(b || "").trim();
      if (!sa || !sb || sa === "-" || sb === "-") return false;
      if (sa === sb || sa.includes(sb) || sb.includes(sa)) return true;
      const da = sa.replace(/\D/g, "");
      const db = sb.replace(/\D/g, "");
      if (da.length >= 4 && db.length >= 4) {
        return da.slice(-4) === db.slice(-4);
      }
      return false;
    };

    const findHlDriverById = (userId, liveRows = data.rows) => {
      const targetId = String(userId || "").trim();
      if (!targetId || !liveRows || !liveRows.length) return "";
      const hit = liveRows.find(
        (r) => r.hl && (r.driver || "").trim() && (r.driver || "").trim() !== "-" && extractIdCandidate(r.note) === targetId
      );
      return hit ? hit.driver.trim() : "";
    };

    const findDriverByBus = (busNo, liveRows = data.rows) => {
      if (!liveRows || !liveRows.length) return "";
      const hlMatch = liveRows.find(
        (r) => r.hl && (r.driver || "").trim() && (r.driver || "").trim() !== "-" && isSameBusNo(r.bus, busNo)
      );
      return hlMatch ? hlMatch.driver.trim() : "";
    };

    const findBestDriver = (userId, busNo, remoteDriver, liveRows = data.rows) => {
      const rDrv = String(remoteDriver || "").trim();
      if (rDrv && rDrv !== "-") return rDrv;
      const hlById = findHlDriverById(userId, liveRows);
      if (hlById) return hlById;
      const hlByBus = findDriverByBus(busNo, liveRows);
      if (hlByBus) return hlByBus;
      return "";
    };

    const getCurrentUserDriver = (liveRows = data.rows) => {
      if (!liveRows || !liveRows.length) return getCurrentDriver(liveRows) || "";
      const myBus = getCurrentUserBus(liveRows);
      if (myBus) {
        const hlByBus = liveRows.find((r) => r.hl && (r.driver || "").trim() && (r.driver || "").trim() !== "-" && isSameBusNo(r.bus, myBus));
        if (hlByBus) return hlByBus.driver.trim();
      }
      const anyHl = liveRows.find((r) => r.hl && (r.driver || "").trim() && (r.driver || "").trim() !== "-");
      if (anyHl) return anyHl.driver.trim();
      return getCurrentDriver(liveRows) || "";
    };

    const fmtAdminDateTime = (raw) => {
      if (!raw) return "-";
      const s = String(raw).trim();
      if (!s || s === "-") return "-";
      let d = null;
      const isoMatch = s.match(/^(\d{4})[-./](\d{1,2})[-./](\d{1,2})[\sT](\d{1,2}):(\d{2})(?::(\d{2}))?/);
      if (isoMatch) {
        d = new Date(
          Number(isoMatch[1]),
          Number(isoMatch[2]) - 1,
          Number(isoMatch[3]),
          Number(isoMatch[4]),
          Number(isoMatch[5]),
          Number(isoMatch[6] || 0)
        );
      } else {
        const parsed = new Date(s);
        if (!Number.isNaN(parsed.getTime())) d = parsed;
      }
      if (d && !Number.isNaN(d.getTime())) {
        const days = ["일", "월", "화", "수", "목", "금", "토"];
        const y = d.getFullYear();
        const mo = String(d.getMonth() + 1).padStart(2, "0");
        const day = String(d.getDate()).padStart(2, "0");
        const hh = String(d.getHours()).padStart(2, "0");
        const mm = String(d.getMinutes()).padStart(2, "0");
        const ss = String(d.getSeconds()).padStart(2, "0");
        const wd = days[d.getDay()];
        return `${y}. ${mo}. ${day} ${hh}:${mm}:${ss} (${wd})`;
      }
      return s.replace(/\s*GMT.*$/i, "").trim();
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
      if (!PRESENCE_API_URL || !entry || !entry.id || String(entry.id).trim() === ADMIN_ID) return;
      const sig = `${entry.id}|${entry.driver}|${entry.route}|${entry.bus}`;
      const nowMs = Date.now();
      if (!force && sig === lastPresenceSig && nowMs - lastPresenceSentMs < PRESENCE_SYNC_INTERVAL_MS) {
        return;
      }
      lastPresenceSig = sig;
      lastPresenceSentMs = nowMs;
      try {
        await gmPostText(PRESENCE_API_URL, {
          action: "ping",
          ...entry,
        });
      } catch (e) {
        // 전송 실패 시 다음 주기 재시도 허용
        lastPresenceSentMs = 0;
      }
    };

    const recordCurrentPresence = (forceRemote = false, sendRemote = true) => {
      if (loggedOutAtMs && Date.now() - loggedOutAtMs < 10000) return null;
      const id = getRealLoginId();
      if (!id || id === ADMIN_ID) return null;
      if (!sessionConnectedAt) sessionConnectedAt = fmtDateTime(new Date());
      const nowMs = Date.now();
      const entry = {
        route: (data.route || DEFAULT_ROUTE).replace(/번\s*$/, "").trim(),
        bus: getCurrentUserBus(data.rows) || "-",
        id,
        driver: getCurrentUserDriver(data.rows) || "-",
        connectedAt: sessionConnectedAt,
        lastSeenMs: nowMs,
      };
      lastPresenceEntry = entry;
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
          const text = await gmGetText(`${PRESENCE_API_URL}${sep}action=list&adminId=${encodeURIComponent(ADMIN_ID)}&t=${Date.now()}`);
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
        "position:fixed;inset:0;z-index:2147483647;background:rgba(15,23,42,.65);display:flex;align-items:center;justify-content:center;padding:8px;";
      modal.innerHTML = `
        <div style="width:100%;max-width:920px;max-height:90vh;background:${dk ? "#e2e8f0" : "#fff"};color:#0f172a;border:2px solid ${dk ? "#64748b" : "#7dd3fc"};border-radius:14px;overflow:hidden;display:flex;flex-direction:column;box-shadow:0 12px 32px rgba(0,0,0,.35);">
          <div style="flex:0 0 auto;padding:6px 8px;border-bottom:1px solid ${dk ? "#cbd5e1" : "#e2e8f0"};">
            <div style="display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:2px;background:${dk ? "#cbd5e1" : "#e2e8f0"};padding:3px;border-radius:8px;">
              <button id="bm-admin-tab-active" type="button" style="height:28px;padding:0 2px;border:none;border-radius:6px;font-size:10.5px;font-weight:800;letter-spacing:-0.4px;cursor:pointer;white-space:nowrap;overflow:visible;min-width:0;background:#0052cc;color:#fff;">현재접속(<span id="bm-cnt-active">0</span>)</button>
              <button id="bm-admin-tab-today" type="button" style="height:28px;padding:0 2px;border:none;border-radius:6px;font-size:10.5px;font-weight:800;letter-spacing:-0.4px;cursor:pointer;white-space:nowrap;overflow:visible;min-width:0;background:transparent;color:#334155;">오늘접속(<span id="bm-cnt-today">0</span>)</button>
              <button id="bm-admin-tab-logs" type="button" style="height:28px;padding:0 2px;border:none;border-radius:6px;font-size:10.5px;font-weight:800;letter-spacing:-0.4px;cursor:pointer;white-space:nowrap;overflow:visible;min-width:0;background:transparent;color:#334155;">접속로그(<span id="bm-cnt-logs">0</span>)</button>
              <button id="bm-admin-tab-installed" type="button" style="height:28px;padding:0 2px;border:none;border-radius:6px;font-size:10.5px;font-weight:800;letter-spacing:-0.4px;cursor:pointer;white-space:nowrap;overflow:visible;min-width:0;background:transparent;color:#334155;">설치기사(<span id="bm-cnt-installed">0</span>)</button>
            </div>
          </div>
          <div id="bm-admin-pane-active" style="flex:0 1 auto;max-height:58vh;min-height:240px;overflow-y:auto;overflow-x:auto;-webkit-overflow-scrolling:touch;overscroll-behavior:contain;">
            <div style="width:100%;">
              <div style="position:sticky;top:0;z-index:2;display:grid;grid-template-columns:minmax(28px,0.5fr) minmax(38px,0.65fr) minmax(52px,0.9fr) minmax(62px,1.05fr) minmax(48px,0.85fr) minmax(96px,1.7fr);background:${dk ? "#cbd5e1" : "#bae6fd"};border-bottom:1px solid ${dk ? "#94a3b8" : "#7dd3fc"};font-size:11.5px;font-weight:800;color:#000;text-align:center;white-space:nowrap;height:34px;align-items:center;">
                <div style="padding:0 2px;min-width:0;overflow:hidden;">순번</div>
                <div style="padding:0 2px;min-width:0;overflow:hidden;">노선</div>
                <div style="padding:0 2px;min-width:0;overflow:hidden;">차량</div>
                <div style="padding:0 2px;min-width:0;overflow:hidden;">ID</div>
                <div style="padding:0 2px;min-width:0;overflow:hidden;">승무원</div>
                <div style="padding:0 2px;min-width:0;overflow:hidden;">접속일시</div>
              </div>
              <div id="bm-admin-list"></div>
            </div>
          </div>
          <div id="bm-admin-pane-today" style="display:none;flex:0 1 auto;max-height:58vh;min-height:240px;overflow-y:auto;overflow-x:auto;-webkit-overflow-scrolling:touch;overscroll-behavior:contain;">
            <div style="width:100%;">
              <div style="position:sticky;top:0;z-index:2;display:grid;grid-template-columns:minmax(28px,0.5fr) minmax(38px,0.65fr) minmax(52px,0.9fr) minmax(62px,1.05fr) minmax(48px,0.85fr) minmax(96px,1.7fr);background:${dk ? "#cbd5e1" : "#bae6fd"};border-bottom:1px solid ${dk ? "#94a3b8" : "#7dd3fc"};font-size:11.5px;font-weight:800;color:#000;text-align:center;white-space:nowrap;height:34px;align-items:center;">
                <div style="padding:0 2px;min-width:0;overflow:hidden;">순번</div>
                <div style="padding:0 2px;min-width:0;overflow:hidden;">노선</div>
                <div style="padding:0 2px;min-width:0;overflow:hidden;">차량</div>
                <div style="padding:0 2px;min-width:0;overflow:hidden;">ID</div>
                <div style="padding:0 2px;min-width:0;overflow:hidden;">승무원</div>
                <div style="padding:0 2px;min-width:0;overflow:hidden;">최근접속일시</div>
              </div>
              <div id="bm-admin-today-list"></div>
            </div>
          </div>
          <div id="bm-admin-pane-logs" style="display:none;flex:0 1 auto;max-height:58vh;min-height:240px;overflow-y:auto;overflow-x:auto;-webkit-overflow-scrolling:touch;overscroll-behavior:contain;">
            <div style="width:100%;">
              <div style="position:sticky;top:0;z-index:2;display:grid;grid-template-columns:minmax(84px,1.55fr) minmax(38px,0.62fr) minmax(36px,0.58fr) minmax(46px,0.8fr) minmax(56px,0.95fr) minmax(44px,0.78fr) minmax(84px,1.55fr);background:${dk ? "#cbd5e1" : "#bae6fd"};border-bottom:1px solid ${dk ? "#94a3b8" : "#7dd3fc"};font-size:11px;font-weight:800;color:#000;text-align:center;white-space:nowrap;height:34px;align-items:center;">
                <div style="padding:0 2px;min-width:0;overflow:hidden;">기록일시</div>
                <div style="padding:0 2px;min-width:0;overflow:hidden;">구분</div>
                <div style="padding:0 2px;min-width:0;overflow:hidden;">노선</div>
                <div style="padding:0 2px;min-width:0;overflow:hidden;">차량</div>
                <div style="padding:0 2px;min-width:0;overflow:hidden;">ID</div>
                <div style="padding:0 2px;min-width:0;overflow:hidden;">승무원</div>
                <div style="padding:0 2px;min-width:0;overflow:hidden;">접속일시</div>
              </div>
              <div id="bm-admin-logs-list"></div>
            </div>
          </div>
          <div id="bm-admin-pane-installed" style="display:none;flex:0 1 auto;max-height:58vh;min-height:240px;overflow-y:auto;overflow-x:auto;-webkit-overflow-scrolling:touch;overscroll-behavior:contain;">
            <div style="width:100%;">
              <div style="position:sticky;top:0;z-index:2;display:grid;grid-template-columns:minmax(32px,0.55fr) minmax(46px,0.75fr) minmax(60px,1fr) minmax(68px,1.1fr) minmax(60px,1fr);background:${dk ? "#cbd5e1" : "#bae6fd"};border-bottom:1px solid ${dk ? "#94a3b8" : "#7dd3fc"};font-size:11.5px;font-weight:800;color:#000;text-align:center;white-space:nowrap;height:34px;align-items:center;">
                <div style="padding:0 2px;min-width:0;overflow:hidden;">순번</div>
                <div style="padding:0 2px;min-width:0;overflow:hidden;">노선</div>
                <div style="padding:0 2px;min-width:0;overflow:hidden;">차량</div>
                <div style="padding:0 2px;min-width:0;overflow:hidden;">ID</div>
                <div style="padding:0 2px;min-width:0;overflow:hidden;">승무원</div>
              </div>
              <div id="bm-admin-installed-list"></div>
            </div>
          </div>
          <div id="bm-admin-note" style="flex:0 0 auto;padding:6px 12px;font-size:11px;border-top:1px solid ${dk ? "#cbd5e1" : "#e2e8f0"};background:${dk ? "#d1d5db" : "#f8fafc"};color:${dk ? "#334155" : "#64748b"};"></div>
        </div>
      `;
      modal.addEventListener("click", (e) => {
        if (e.target === modal) closeAdminModal();
      });
      wrap.appendChild(modal);

      const listBox = modal.querySelector("#bm-admin-list");
      const todayBox = modal.querySelector("#bm-admin-today-list");
      const logsBox = modal.querySelector("#bm-admin-logs-list");
      const installedBox = modal.querySelector("#bm-admin-installed-list");
      const paneActive = modal.querySelector("#bm-admin-pane-active");
      const paneToday = modal.querySelector("#bm-admin-pane-today");
      const paneLogs = modal.querySelector("#bm-admin-pane-logs");
      const paneInstalled = modal.querySelector("#bm-admin-pane-installed");
      const tabActiveBtn = modal.querySelector("#bm-admin-tab-active");
      const tabTodayBtn = modal.querySelector("#bm-admin-tab-today");
      const tabLogsBtn = modal.querySelector("#bm-admin-tab-logs");
      const tabInstalledBtn = modal.querySelector("#bm-admin-tab-installed");
      const cntActiveEl = modal.querySelector("#bm-cnt-active");
      const cntTodayEl = modal.querySelector("#bm-cnt-today");
      const cntLogsEl = modal.querySelector("#bm-cnt-logs");
      const cntInstalledEl = modal.querySelector("#bm-cnt-installed");
      const noteBox = modal.querySelector("#bm-admin-note");
      let activeTab = "active";

      const updateTabUI = () => {
        const isAct = activeTab === "active";
        const isToday = activeTab === "today";
        const isLogs = activeTab === "logs";
        const isInst = activeTab === "installed";
        paneActive.style.display = isAct ? "block" : "none";
        paneToday.style.display = isToday ? "block" : "none";
        paneLogs.style.display = isLogs ? "block" : "none";
        paneInstalled.style.display = isInst ? "block" : "none";
        tabActiveBtn.style.background = isAct ? "#0052cc" : "transparent";
        tabActiveBtn.style.color = isAct ? "#fff" : "#334155";
        tabTodayBtn.style.background = isToday ? "#0052cc" : "transparent";
        tabTodayBtn.style.color = isToday ? "#fff" : "#334155";
        tabLogsBtn.style.background = isLogs ? "#0052cc" : "transparent";
        tabLogsBtn.style.color = isLogs ? "#fff" : "#334155";
        tabInstalledBtn.style.background = isInst ? "#0052cc" : "transparent";
        tabInstalledBtn.style.color = isInst ? "#fff" : "#334155";
      };

      const dateKeyFromRaw = (raw) => {
        const s = String(raw || "").trim();
        if (!s || s === "-") return "";
        const m = s.match(/^(\d{4})[-./](\d{1,2})[-./](\d{1,2})/);
        if (m) return `${m[1]}-${String(m[2]).padStart(2, "0")}-${String(m[3]).padStart(2, "0")}`;
        const d = new Date(s);
        if (!Number.isNaN(d.getTime())) return getTodayKey(d);
        return "";
      };

      const renderTodayUsers = async () => {
        const todayKey = getTodayKey(new Date());
        const ALLOWED_LOG_ROUTES = new Set(["169", "160", "169-1", "46"]);
        const normalizeLogRoute = (val) => {
          const s = String(val || "").replace(/^'+/, "").replace(/번$/g, "").trim();
          if (!s || s === "-") return "";
          if (ALLOWED_LOG_ROUTES.has(s)) return s;
          const m = s.match(/(?:^|[^\d-])(169-1|169|160|46)(?:$|[^\d-])/);
          return m ? m[1] : "";
        };
        const renderTodayRows = (rows, noteMsg) => {
          if (!document.getElementById("bm-admin-modal") || activeTab !== "today") return;
          if (cntTodayEl) cntTodayEl.textContent = String(rows.length);
          if (!rows.length) {
            todayBox.innerHTML = `<div style="padding:28px;text-align:center;font-size:13px;opacity:0.75;">오늘(${esc(todayKey)}) 접속한 사용자가 없습니다.</div>`;
          } else {
            todayBox.innerHTML = rows
              .map((u, idx) => {
                const displayDriver = findBestDriver(u.id, u.bus, u.driver, data.rows) || "-";
                return `<div style="display:grid;grid-template-columns:minmax(28px,0.5fr) minmax(38px,0.65fr) minmax(52px,0.9fr) minmax(62px,1.05fr) minmax(48px,0.85fr) minmax(96px,1.7fr);align-items:center;text-align:center;font-size:11.5px;height:36px;border-bottom:1px solid ${dk ? "#cbd5e1" : "#f1f5f9"};font-variant-numeric:tabular-nums;white-space:nowrap;">
                  <div style="padding:0 2px;font-weight:700;min-width:0;overflow:hidden;text-overflow:ellipsis;">${idx + 1}</div>
                  <div style="padding:0 2px;font-weight:700;min-width:0;overflow:hidden;text-overflow:ellipsis;">${esc(u.route || "-")}</div>
                  <div style="padding:0 2px;min-width:0;overflow:hidden;text-overflow:ellipsis;">${esc(u.bus || "-")}</div>
                  <div style="padding:0 2px;font-weight:600;min-width:0;overflow:hidden;text-overflow:ellipsis;">${esc(u.id || "-")}</div>
                  <div style="padding:0 2px;font-weight:600;min-width:0;overflow:hidden;text-overflow:ellipsis;">${esc(displayDriver)}</div>
                  <div style="padding:0 2px;font-size:10.5px;min-width:0;overflow:hidden;text-overflow:ellipsis;">${esc(fmtAdminDateTime(u.connectedAt || u.loggedAt))}</div>
                </div>`;
              })
              .join("");
          }
          noteBox.textContent = noteMsg;
        };

        if (PRESENCE_API_URL) {
          try {
            const sep = PRESENCE_API_URL.includes("?") ? "&" : "?";
            const text = await gmGetText(`${PRESENCE_API_URL}${sep}action=logs&adminId=${encodeURIComponent(ADMIN_ID)}&limit=500&t=${Date.now()}`);
            const json = JSON.parse(text);
            if (!document.getElementById("bm-admin-modal") || activeTab !== "today") return;
            if (!json || json.ok === false || !Array.isArray(json.logs)) {
              throw new Error((json && json.error) || "응답 형식 불일치");
            }
            const byId = new Map();
            json.logs.forEach((lg) => {
              const uid = String(lg && lg.id || "").trim();
              if (!uid || uid === ADMIN_ID) return;
              const nr = normalizeLogRoute(lg.route);
              if (!nr) return;
              const dkLog = dateKeyFromRaw(lg.connectedAt) || dateKeyFromRaw(lg.loggedAt);
              if (dkLog !== todayKey) return;
              if (!byId.has(uid)) {
                byId.set(uid, { ...lg, id: uid, route: nr });
              }
            });
            renderTodayRows(Array.from(byId.values()), `구글 시트 접속로그 기준 오늘(${todayKey}) 접속자(중복 제거)입니다.`);
            return;
          } catch (e) {
            // 서버 조회 실패 시 로컬 기록 fallback
          }
        }
        let localToday = [];
        try {
          const raw = localStorage.getItem(ACTIVE_USERS_STORE_KEY);
          const parsed = raw ? JSON.parse(raw) : [];
          if (Array.isArray(parsed)) {
            localToday = parsed.filter((u) => {
              const uid = String(u && u.id || "").trim();
              return uid && uid !== ADMIN_ID && dateKeyFromRaw(u.connectedAt) === todayKey;
            });
          }
        } catch (e) {}
        renderTodayRows(localToday, `현재 브라우저 기준 오늘(${todayKey}) 접속 기록입니다.`);
      };

      const renderLogs = async () => {
        if (!PRESENCE_API_URL) {
          if (cntLogsEl) cntLogsEl.textContent = "0";
          logsBox.innerHTML = `<div style="padding:28px;text-align:center;font-size:13px;opacity:0.75;">서버 URL(PRESENCE_API_URL)이 미설정되어 있습니다.</div>`;
          noteBox.textContent = "접속로그는 구글 시트 연동 시에만 조회됩니다.";
          return;
        }
        try {
          const sep = PRESENCE_API_URL.includes("?") ? "&" : "?";
          const text = await gmGetText(`${PRESENCE_API_URL}${sep}action=logs&adminId=${encodeURIComponent(ADMIN_ID)}&limit=100&t=${Date.now()}`);
          const json = JSON.parse(text);
          if (!document.getElementById("bm-admin-modal")) return;
          if (!json || json.ok === false || !Array.isArray(json.logs)) {
            throw new Error((json && json.error) || "접속로그 응답 형식 불일치");
          }
          const ALLOWED_LOG_ROUTES = new Set(["169", "160", "169-1", "46"]);
          const normalizeLogRoute = (val) => {
            const s = String(val || "").replace(/^'+/, "").replace(/번$/g, "").trim();
            if (!s || s === "-") return "";
            if (ALLOWED_LOG_ROUTES.has(s)) return s;
            const m = s.match(/(?:^|[^\d-])(169-1|169|160|46)(?:$|[^\d-])/);
            return m ? m[1] : "";
          };
          const logs = json.logs
            .map((lg) => {
              if (String(lg.id || "").trim() === ADMIN_ID) return null;
              const nr = normalizeLogRoute(lg.route);
              return nr ? { ...lg, route: nr } : null;
            })
            .filter(Boolean);
          if (cntLogsEl) cntLogsEl.textContent = String(logs.length);
          if (!logs.length) {
            logsBox.innerHTML = `<div style="padding:28px;text-align:center;font-size:13px;opacity:0.75;">저장된 접속로그가 없습니다.</div>`;
          } else {
            logsBox.innerHTML = logs
              .map((lg) => {
                const isJoin = String(lg.type || "").trim() === "접속";
                const typeBadge = `<span style="display:inline-block;padding:1px 6px;border-radius:999px;font-size:10.5px;font-weight:800;background:${isJoin ? "#dcfce7" : "#fee2e2"};color:${isJoin ? "#166534" : "#991b1b"};">${esc(lg.type || "-")}</span>`;
                const lgDriver = findBestDriver(lg.id, lg.bus, lg.driver, data.rows) || "-";
                const lgRoute = lg.route || "-";
                return `<div style="display:grid;grid-template-columns:minmax(84px,1.55fr) minmax(38px,0.62fr) minmax(36px,0.58fr) minmax(46px,0.8fr) minmax(56px,0.95fr) minmax(44px,0.78fr) minmax(84px,1.55fr);align-items:center;text-align:center;font-size:11px;height:36px;border-bottom:1px solid ${dk ? "#cbd5e1" : "#f1f5f9"};font-variant-numeric:tabular-nums;white-space:nowrap;">
                  <div style="padding:0 2px;font-size:10px;min-width:0;overflow:hidden;text-overflow:ellipsis;">${esc(fmtAdminDateTime(lg.loggedAt))}</div>
                  <div style="padding:0 1px;min-width:0;overflow:hidden;">${typeBadge}</div>
                  <div style="padding:0 2px;font-weight:700;min-width:0;overflow:hidden;text-overflow:ellipsis;">${esc(lgRoute)}</div>
                  <div style="padding:0 2px;min-width:0;overflow:hidden;text-overflow:ellipsis;">${esc(lg.bus || "-")}</div>
                  <div style="padding:0 2px;font-weight:600;min-width:0;overflow:hidden;text-overflow:ellipsis;">${esc(lg.id || "-")}</div>
                  <div style="padding:0 2px;font-weight:600;min-width:0;overflow:hidden;text-overflow:ellipsis;">${esc(lgDriver)}</div>
                  <div style="padding:0 2px;font-size:10px;min-width:0;overflow:hidden;text-overflow:ellipsis;">${esc(fmtAdminDateTime(lg.connectedAt))}</div>
                </div>`;
              })
              .join("");
          }
          noteBox.textContent = "구글 시트 접속로그 최근 100건 (최신순) 입니다.";
        } catch (e) {
          if (!document.getElementById("bm-admin-modal")) return;
          if (cntLogsEl) cntLogsEl.textContent = "0";
          logsBox.innerHTML = `<div style="padding:28px;text-align:center;font-size:13px;color:#dc2626;">접속로그 조회 실패: ${esc((e && e.message) ? e.message : e)}</div>`;
          noteBox.textContent = "Apps Script(gas_active_users_Code.gs)를 새 버전으로 배포했는지 확인해 주세요.";
        }
      };

      const renderUsers = async () => {
        const { source, users: rawUsers, error } = await fetchActiveUsers();
        const users = (rawUsers || []).filter((u) => String(u && u.id || "").trim() !== ADMIN_ID);
        if (!document.getElementById("bm-admin-modal") || activeTab !== "active") return;
        if (cntActiveEl) cntActiveEl.textContent = String(users.length);
        if (!users.length) {
          listBox.innerHTML = `<div style="padding:28px;text-align:center;font-size:13px;opacity:0.75;">현재 접속자 정보가 없습니다.</div>`;
        } else {
          const driverUpdates = [];
          listBox.innerHTML = users
            .map((u, idx) => {
              const uid = String(u.id || "").trim();
              const remoteRoute = String(u.route || "").trim();
              const remoteBus = String(u.bus || "").trim();
              const remoteDriver = String(u.driver || u.name || u.crew || "").trim();
              const matchedDriver = findHlDriverById(uid, data.rows) || findDriverByBus(remoteBus, data.rows);
              const displayRoute = remoteRoute || "-";
              const displayBus = remoteBus || "-";
              const displayDriver = findBestDriver(uid, remoteBus, remoteDriver, data.rows) || "-";
              const hasRealField = (v) => Boolean(v && String(v).trim() && String(v).trim() !== "-");
              const needsSync =
                (hasRealField(displayDriver) && !hasRealField(remoteDriver)) ||
                (hasRealField(displayRoute) && !hasRealField(remoteRoute)) ||
                (hasRealField(displayBus) && !hasRealField(remoteBus));
              if (source === "remote" && uid && uid !== ADMIN_ID && needsSync) {
                driverUpdates.push({
                  id: uid,
                  route: hasRealField(displayRoute) ? displayRoute : "",
                  bus: hasRealField(displayBus) ? displayBus : "",
                  driver: hasRealField(displayDriver) ? displayDriver : "",
                });
              }
              return `<div style="display:grid;grid-template-columns:minmax(28px,0.5fr) minmax(38px,0.65fr) minmax(52px,0.9fr) minmax(62px,1.05fr) minmax(48px,0.85fr) minmax(96px,1.7fr);align-items:center;text-align:center;font-size:11.5px;height:36px;border-bottom:1px solid ${dk ? "#cbd5e1" : "#f1f5f9"};font-variant-numeric:tabular-nums;white-space:nowrap;">
                <div style="padding:0 2px;font-weight:700;min-width:0;overflow:hidden;text-overflow:ellipsis;">${idx + 1}</div>
                <div style="padding:0 2px;font-weight:700;min-width:0;overflow:hidden;text-overflow:ellipsis;">${esc(displayRoute)}</div>
                <div style="padding:0 2px;min-width:0;overflow:hidden;text-overflow:ellipsis;">${esc(displayBus)}</div>
                <div style="padding:0 2px;font-weight:600;min-width:0;overflow:hidden;text-overflow:ellipsis;">${esc(uid || "-")}</div>
                <div style="padding:0 2px;font-weight:600;min-width:0;overflow:hidden;text-overflow:ellipsis;">${esc(displayDriver)}</div>
                <div style="padding:0 2px;font-size:10.5px;min-width:0;overflow:hidden;text-overflow:ellipsis;">${esc(fmtAdminDateTime(u.connectedAt))}</div>
              </div>`;
            })
            .join("");
          if (driverUpdates.length && PRESENCE_API_URL) {
            gmPostText(PRESENCE_API_URL, {
              action: "sync_drivers",
              adminId: ADMIN_ID,
              updates: driverUpdates,
            }).catch(() => {});
          }
        }
        if (source === "remote") {
          noteBox.textContent = "공유 서버(구글 시트) 연동 기준 실시간 접속자 목록입니다.";
        } else if (PRESENCE_API_URL && error) {
          noteBox.textContent = `구글 시트 연동 실패(${error}) — 현재 브라우저 접속 기록만 표시 중입니다.`;
        } else {
          noteBox.textContent = "서버 URL(PRESENCE_API_URL)이 미설정되어 현재 브라우저의 접속 기록만 표시됩니다.";
        }
      };

      const renderInstalledDrivers = async () => {
        if (!PRESENCE_API_URL) {
          if (cntInstalledEl) cntInstalledEl.textContent = "0";
          installedBox.innerHTML = `<div style="padding:28px;text-align:center;font-size:13px;opacity:0.75;">서버 URL(PRESENCE_API_URL)이 미설정되어 있습니다.</div>`;
          noteBox.textContent = "설치기사는 구글 시트 접속로그 연동 시에만 조회됩니다.";
          return;
        }
        const ALLOWED_LOG_ROUTES = new Set(["169", "160", "169-1", "46"]);
        const normalizeLogRoute = (val) => {
          const s = String(val || "").replace(/^'+/, "").replace(/번$/g, "").trim();
          if (!s || s === "-") return "";
          if (ALLOWED_LOG_ROUTES.has(s)) return s;
          const m = s.match(/(?:^|[^\d-])(169-1|169|160|46)(?:$|[^\d-])/);
          return m ? m[1] : "";
        };
        const hasReal = (v) => {
          const s = String(v || "").replace(/^'+/, "").trim();
          return Boolean(s && s !== "-");
        };
        try {
          const sep = PRESENCE_API_URL.includes("?") ? "&" : "?";
          const text = await gmGetText(`${PRESENCE_API_URL}${sep}action=logs&adminId=${encodeURIComponent(ADMIN_ID)}&limit=1000&t=${Date.now()}`);
          const json = JSON.parse(text);
          if (!document.getElementById("bm-admin-modal") || activeTab !== "installed") return;
          if (!json || json.ok === false || !Array.isArray(json.logs)) {
            throw new Error((json && json.error) || "접속로그 응답 형식 불일치");
          }
          const byId = new Map();
          json.logs.forEach((lg) => {
            const uid = String(lg && lg.id || "").trim();
            if (!uid || uid === ADMIN_ID) return;
            const nr = normalizeLogRoute(lg.route);
            if (!nr || !hasReal(lg.bus)) return;
            const drv = String(lg.driver || "").trim();
            if (!byId.has(uid)) {
              byId.set(uid, {
                route: nr,
                bus: String(lg.bus || "-").trim(),
                id: uid,
                driver: hasReal(drv) ? drv : "-",
              });
            } else {
              const cur = byId.get(uid);
              if (!hasReal(cur.driver) && hasReal(drv)) cur.driver = drv;
            }
          });
          const rows = Array.from(byId.values());
          if (cntInstalledEl) cntInstalledEl.textContent = String(rows.length);
          if (!rows.length) {
            installedBox.innerHTML = `<div style="padding:28px;text-align:center;font-size:13px;opacity:0.75;">저장된 설치기사 정보가 없습니다.</div>`;
          } else {
            installedBox.innerHTML = rows
              .map((u, idx) => {
                const displayDriver = findBestDriver(u.id, u.bus, u.driver, data.rows) || "-";
                return `<div style="display:grid;grid-template-columns:minmax(32px,0.55fr) minmax(46px,0.75fr) minmax(60px,1fr) minmax(68px,1.1fr) minmax(60px,1fr);align-items:center;text-align:center;font-size:11.5px;height:36px;border-bottom:1px solid ${dk ? "#cbd5e1" : "#f1f5f9"};font-variant-numeric:tabular-nums;white-space:nowrap;">
                  <div style="padding:0 2px;font-weight:700;min-width:0;overflow:hidden;text-overflow:ellipsis;">${idx + 1}</div>
                  <div style="padding:0 2px;font-weight:700;min-width:0;overflow:hidden;text-overflow:ellipsis;">${esc(u.route || "-")}</div>
                  <div style="padding:0 2px;min-width:0;overflow:hidden;text-overflow:ellipsis;">${esc(u.bus || "-")}</div>
                  <div style="padding:0 2px;font-weight:600;min-width:0;overflow:hidden;text-overflow:ellipsis;">${esc(u.id || "-")}</div>
                  <div style="padding:0 2px;font-weight:600;min-width:0;overflow:hidden;text-overflow:ellipsis;">${esc(displayDriver)}</div>
                </div>`;
              })
              .join("");
          }
          noteBox.textContent = "구글 시트 접속로그 기준 ID 중복 제거 목록입니다.";
        } catch (e) {
          if (!document.getElementById("bm-admin-modal") || activeTab !== "installed") return;
          if (cntInstalledEl) cntInstalledEl.textContent = "0";
          installedBox.innerHTML = `<div style="padding:28px;text-align:center;font-size:13px;color:#dc2626;">설치기사 조회 실패: ${esc((e && e.message) ? e.message : e)}</div>`;
          noteBox.textContent = "Apps Script(gas_active_users_Code.gs)를 새 버전으로 배포했는지 확인해 주세요.";
        }
      };

      const refreshCurrentTab = () => {
        if (activeTab === "active") renderUsers();
        else if (activeTab === "today") renderTodayUsers();
        else if (activeTab === "installed") renderInstalledDrivers();
        else renderLogs();
      };
      tabActiveBtn.addEventListener("click", () => {
        if (activeTab === "active") return;
        activeTab = "active";
        updateTabUI();
        renderUsers();
      });
      tabTodayBtn.addEventListener("click", () => {
        if (activeTab === "today") return;
        activeTab = "today";
        updateTabUI();
        renderTodayUsers();
      });
      tabLogsBtn.addEventListener("click", () => {
        if (activeTab === "logs") return;
        activeTab = "logs";
        updateTabUI();
        renderLogs();
      });
      tabInstalledBtn.addEventListener("click", () => {
        if (activeTab === "installed") return;
        activeTab = "installed";
        updateTabUI();
        renderInstalledDrivers();
      });
      updateTabUI();
      renderUsers();
      adminModalTimer = setInterval(refreshCurrentTab, 10000);
    };

    const render = () => {
      if (isPc) onlyHl = false;
      wrap.setAttribute("data-only-hl", onlyHl ? "1" : "0");
      updateAdminBtnVisibility(data.rows);
      updateChatStatusBadge();
      routeEl.textContent = `${data.route || DEFAULT_ROUTE}번 ▼`;
      const q = qEl.value.trim().toLowerCase();
      const hlRows = onlyHl ? getMergedHlRows(data.route, data.rows) : [];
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
      onlyEl.style.background = onlyHl ? "#b91c1c" : "#ef4444";
      onlyEl.style.borderColor = onlyHl ? "#fca5a5" : "#dc2626";
      onlyEl.style.color = "#fff";
      const createRowEl = () => {
        const rowEl = document.createElement("div");
        rowEl.className = "bm-row bm-grid-cols";
        rowEl.style.cssText =
          "text-align:center;font-size:14.5px;font-variant-numeric:tabular-nums;";
        const cTurn = document.createElement("div");
        cTurn.className = "bm-c-turn";
        cTurn.style.cssText = "padding:9px 2px;font-weight:600;";
        const cTime = document.createElement("div");
        cTime.className = "bm-c-time";
        cTime.style.cssText = "padding:9px 2px;font-weight:700;";
        const cBus = document.createElement("div");
        cBus.className = "bm-c-bus";
        cBus.style.cssText = "padding:9px 2px;";
        const cSignal = document.createElement("div");
        cSignal.className = "bm-c-signal";
        cSignal.style.cssText = "padding:9px 2px;";
        const cDriver = document.createElement("div");
        cDriver.className = "bm-c-driver";
        cDriver.style.cssText = "padding:9px 2px;font-weight:600;";
        cDriver.addEventListener("click", (e) => {
          e.stopPropagation();
          const tName = rowEl.dataset.driverName || cDriver.querySelector(".bm-driver-name")?.textContent?.trim() || "";
          const tId = rowEl.dataset.driverId || "";
          if (!tName && !tId) return;
          openDriverChatModal({ targetId: tId, targetName: tName });
        });
        const cDir = document.createElement("div");
        cDir.className = "bm-c-dir";
        cDir.style.cssText = "padding:9px 2px;display:flex;align-items:center;justify-content:center;min-width:0;overflow:hidden;";
        const cStop = document.createElement("div");
        cStop.className = "bm-c-stop";
        cStop.style.cssText = "padding:5px 2px;min-width:0;overflow:hidden;";
        cStop.addEventListener("click", (e) => {
          e.stopPropagation();
          const busTxt = rowEl.querySelector(".bm-bus-main")?.textContent?.trim() || "";
          if (busTxt) openBimsMap(busTxt);
        });
        rowEl.append(cTurn, cTime, cBus, cSignal, cDriver, cDir, cStop);
        return rowEl;
      };

      const existingRows = Array.from(listEl.querySelectorAll(":scope > .bm-row"));
      let emptyEl = listEl.querySelector(":scope > .bm-empty");

      if (!list.length) {
        // 가져올/표시할 데이터가 없을 때 기존 행 제거
        existingRows.forEach((el) => el.remove());
        const oldOuterBox = listEl.querySelector(":scope > .bm-next-same-box");
        if (oldOuterBox) oldOuterBox.remove();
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

        let prevActivePos = null;
        let prevDepMin = null;
        let outerNextInfo = null;
        let originFirstMarked = false;
        for (let i = 0; i < list.length; i++) {
          const r = list[i];
          const isNext = r === nextRow;
          let rowEl = existingRows[i];
          if (!rowEl) {
            rowEl = createRowEl();
            listEl.appendChild(rowEl);
          }

          const rowHl = r.hl && !isPc;
          const nextClass = `bm-row bm-grid-cols${rowHl ? " bm-hl" : ""}${isNext ? " bm-next" : ""}`;
          if (rowEl.className !== nextClass) rowEl.className = nextClass;
          const showNextBox = isNext && !isPc;
          rowEl.style.outline = showNextBox ? "3px solid #f59e0b" : "none";
          rowEl.style.outlineOffset = showNextBox ? "-3px" : "";
          rowEl.style.borderBottom = `1px solid ${rowHl ? "rgba(255,255,255,.18)" : dk ? "#1f2937" : "#f1f5f9"}`;
          rowEl.style.background = rowHl ? "#0052cc" : dk ? "#111827" : "#fff";
          rowEl.style.color = rowHl ? "#fff" : dk ? "#e5e7eb" : "#000";

          const cTurn = rowEl.children[0];
          const cTime = rowEl.children[1];
          const cBus = rowEl.children[2];
          const cSignal = rowEl.children[3];
          const cDriver = rowEl.children[4];
          const cDir = rowEl.children[5];
          const cStop = rowEl.children[6];

          const turnColor = rowHl ? "#e0ecff" : dk ? "#94a3b8" : "#000";
          if (cTurn.style.color !== turnColor) cTurn.style.color = turnColor;
          if (cTurn.textContent !== r.turn) cTurn.textContent = r.turn;
          let timeMain = cTime.querySelector(".bm-time-main");
          let timeTextEl = cTime.querySelector(".bm-time-text");
          if (!timeMain || !timeTextEl) {
            timeMain = document.createElement("div");
            timeMain.className = "bm-time-main";
            timeTextEl = document.createElement("span");
            timeTextEl.className = "bm-time-text";
            timeMain.appendChild(timeTextEl);
            cTime.textContent = "";
            cTime.appendChild(timeMain);
          }
          if (timeTextEl.textContent !== r.time) timeTextEl.textContent = r.time;
          const curDepMin = toMin(r.time);
          let timeDiffEl = timeMain.querySelector(".bm-time-diff");
          if (false && !onlyHl && curDepMin !== null && prevDepMin !== null) {
            let dMin = curDepMin - prevDepMin;
            while (dMin < 0) dMin += 1440;
            if (dMin > 720) dMin = prevDepMin - curDepMin;
            const absD = Math.abs(dMin);
            const diffTxt = absD === 0 ? "동시" : (absD >= 60 ? `${Math.floor(absD / 60)}시간${absD % 60 ? `${absD % 60}분` : ""}` : `${absD}분`);
            if (!timeDiffEl) {
              timeDiffEl = document.createElement("span");
              timeDiffEl.className = "bm-time-diff";
              timeMain.appendChild(timeDiffEl);
            }
            const label = absD === 0 ? `(${diffTxt})` : `(+${diffTxt})`;
            if (timeDiffEl.textContent !== label) timeDiffEl.textContent = label;
          } else if (timeDiffEl) {
            timeDiffEl.remove();
          }
          if (curDepMin !== null) prevDepMin = curDepMin;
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
            const idColor = rowHl ? "#e0ecff" : dk ? "#94a3b8" : "#475569";
            if (idEl.style.color !== idColor) idEl.style.color = idColor;
            if (idEl.textContent !== driverId) idEl.textContent = driverId;
          } else if (idEl) {
            idEl.remove();
          }
          const rawDriverName = (r.driver || "").trim();
          const rawDriverNoteId = extractIdCandidate(r.note) || (r.note || "").trim();
          rowEl.dataset.driverName = rawDriverName;
          rowEl.dataset.driverId = rawDriverNoteId;
          const chatPeerKey = makeChatKey(rawDriverNoteId, rawDriverName);
          const myChatInfo = getMyChatIdentity();
          const isSelfDriver = Boolean(chatPeerKey && myChatInfo.key && chatPeerKey === myChatInfo.key);
          const unreadCnt = !isSelfDriver && chatPeerKey ? (chatUnreadMap.get(chatPeerKey) || 0) : 0;
          const isOnlineDriver = !isSelfDriver && chatPeerKey && chatOnlineSet.has(chatPeerKey);
          let driverNameEl = cDriver.querySelector(".bm-driver-name");
          if (!driverNameEl) {
            driverNameEl = document.createElement("span");
            driverNameEl.className = "bm-driver-name";
            cDriver.textContent = "";
            cDriver.appendChild(driverNameEl);
          }
          let onlineDotEl = cDriver.querySelector(".bm-online-dot");
          if (isOnlineDriver) {
            if (!onlineDotEl) {
              onlineDotEl = document.createElement("span");
              onlineDotEl.className = "bm-online-dot";
              cDriver.insertBefore(onlineDotEl, driverNameEl);
            }
          } else if (onlineDotEl) {
            onlineDotEl.remove();
          }
          if (driverNameEl.textContent !== r.driver) driverNameEl.textContent = r.driver;
          let chatBadgeEl = cDriver.querySelector(".bm-chat-badge");
          if (unreadCnt > 0) {
            const badgeTxt = unreadCnt > 99 ? "99+" : String(unreadCnt);
            if (!chatBadgeEl) {
              chatBadgeEl = document.createElement("span");
              chatBadgeEl.className = "bm-chat-badge";
              cDriver.appendChild(chatBadgeEl);
            }
            if (chatBadgeEl.textContent !== badgeTxt) chatBadgeEl.textContent = badgeTxt;
          } else if (chatBadgeEl) {
            chatBadgeEl.remove();
          }
          cDriver.title = isSelfDriver
            ? "본인"
            : (rawDriverName ? `${rawDriverName} 승무원과 1:1 채팅${isOnlineDriver ? " · 접속 중" : ""}${unreadCnt > 0 ? ` (안 읽음 ${unreadCnt})` : ""}` : "");
          const pos = findBusPosition(r.bus, activeBuses);
          const stopColor = rowHl ? "#e0ecff" : dk ? "#e2e8f0" : "#0f172a";
          const originColor = rowHl ? "#fca5a5" : "#ef4444";
          const originFirstGreen = rowHl ? "#bbf7d0" : dk ? "#4ade80" : "#166534";
          let nextDirHtml = "";
          let nextDirTitle = "";
          let nextStopHtml = "";
          let nextStopTitle = "";
          let curEstMin = null;
          let isOriginRow = false;
          if (!onlyHl && i === 0) {
            originFirstMarked = true;
            nextStopHtml = `<div class="bm-stop-wrap is-origin"><span class="bm-stop-name bm-stop-origin-first" style="color:${originFirstGreen};">출발준비</span></div>`;
            nextStopTitle = "출발준비";
            if (pos && Number.isFinite(pos.bstopidx)) {
              prevActivePos = { pos, bus: r.bus };
            }
          } else if (!pos) {
            isOriginRow = true;
            const isFirstOrigin = !originFirstMarked;
            if (isFirstOrigin) originFirstMarked = true;
            const cls = isFirstOrigin ? "bm-stop-name bm-stop-origin-first" : "bm-stop-name bm-stop-origin";
            const col = isFirstOrigin ? originFirstGreen : originColor;
            const originLabel = isFirstOrigin ? "출발준비" : "기점";
            nextStopHtml = `<div class="bm-stop-wrap is-origin"><span class="${cls}" style="color:${col};">${originLabel}</span></div>`;
          } else {
            const stopText = pos.stopNm || (pos.hasCoord ? "운행중" : "정보없음");
            const isOrigin = stopText.trim() === "기점" || stopText.includes("기점");
            if (isOrigin) isOriginRow = true;
            const showDir = pos.dir && !(isOrigin && pos.dir === "하행");
            const dirCls = pos.dir === "상행" ? "bm-dir-up" : pos.dir === "하행" ? "bm-dir-dn" : "";
            const dirHtml = showDir ? `<span class="bm-dir-badge ${dirCls}">${esc(pos.dir)}</span>` : "";
            nextDirHtml = dirHtml;
            nextDirTitle = showDir ? pos.dir : "";
            let gapBadgeHtml = "";
            let gapTitleText = "";
            if (!isOrigin && prevActivePos && Number.isFinite(pos.bstopidx) && Number.isFinite(prevActivePos.pos.bstopidx)) {
              const stopDiff = Math.abs(prevActivePos.pos.bstopidx - pos.bstopidx);
              let estMin = null;
              let distKmText = "";
              let estSource = "";
              if (stopDiff === 0) {
                estMin = 0;
                estSource = "동일정류소";
              } else {
                const passKey = `${curRouteNo}|${String(pos.dir || "").trim()}|${pos.bstopidx}`;
                const busMap = stopPassTimes.get(passKey);
                const aheadKey = normPassBusKey(prevActivePos.pos.carNo || prevActivePos.pos.busNo || prevActivePos.pos.bus || prevActivePos.bus || "");
                const aheadTs = busMap && aheadKey ? busMap.get(aheadKey) : null;
                const passDiffMs = aheadTs ? Date.now() - aheadTs : 0;
                if (aheadTs && passDiffMs >= 30000 && passDiffMs <= 60 * 60 * 1000) {
                  estMin = Math.max(1, Math.round(passDiffMs / 60000));
                  estSource = "통과실측";
                } else if (pos.hasCoord && prevActivePos.pos.hasCoord) {
                  const toRad = (deg) => (deg * Math.PI) / 180;
                  const dLat = toRad(prevActivePos.pos.lat - pos.lat);
                  const dLng = toRad(prevActivePos.pos.lng - pos.lng);
                  const a =
                    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
                    Math.cos(toRad(pos.lat)) *
                      Math.cos(toRad(prevActivePos.pos.lat)) *
                      Math.sin(dLng / 2) *
                      Math.sin(dLng / 2);
                  const distKm = 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
                  distKmText = `약 ${distKm.toFixed(1)}km`;
                  // 도로 우회계수 1.3, 시내버스 평균속도 18km/h 기준 즉시 추정
                  estMin = Math.max(1, Math.round(((distKm * 1.3) / 18) * 60));
                  estSource = `거리추정 ${distKmText}`;
                } else {
                  // 좌표 없을 때 정류소당 평균 1.5분 기준 즉시 추정
                  estMin = Math.max(1, Math.round(stopDiff * 1.5));
                  estSource = "정류소추정";
                }
              }
              curEstMin = estMin;
              const gapLabel = stopDiff === 0
                ? "동일정류소"
                : estSource === "통과실측"
                ? `${stopDiff}정류소·${estMin}분`
                : `${stopDiff}정류소·약${estMin}분`;
              gapBadgeHtml = `<span class="bm-stop-gap">${gapLabel}</span>`;
              gapTitleText = stopDiff === 0
                ? ` · 앞차(${prevActivePos.bus || "-"})와 동일정류소`
                : ` · 앞차(${prevActivePos.bus || "-"})와 ${stopDiff}정류소 (${estSource} ${estMin}분)`;
            }
            const metaHtml = !isOrigin && gapBadgeHtml ? `<div class="bm-stop-meta">${gapBadgeHtml}</div>` : "";
            let finalStopColor = stopColor;
            let stopNameCls = "bm-stop-name";
            let displayStopText = stopText;
            if (isOrigin) {
              const isFirstOrigin = !originFirstMarked;
              if (isFirstOrigin) {
                originFirstMarked = true;
                displayStopText = "출발준비";
              }
              stopNameCls = isFirstOrigin ? "bm-stop-name bm-stop-origin-first" : "bm-stop-name bm-stop-origin";
              finalStopColor = isFirstOrigin ? originFirstGreen : originColor;
            }
            nextStopHtml = `<div class="bm-stop-wrap${isOrigin ? " is-origin" : ""}"><span class="${stopNameCls}" style="color:${finalStopColor};">${esc(displayStopText)}</span>${metaHtml}</div>`;
            nextStopTitle = isOrigin
              ? `${displayStopText}${pos.gpsYm ? ` (${pos.gpsYm})` : ""}`
              : `${showDir ? `[${pos.dir}] ` : ""}${displayStopText}${gapTitleText}${pos.gpsYm ? ` (${pos.gpsYm})` : ""}`;
            if (!isOrigin && Number.isFinite(pos.bstopidx)) {
              prevActivePos = { pos, bus: r.bus };
            }
          }
          const isFirstRowSignal = !onlyHl && i === 0;
          if (isFirstRowSignal) {
            nextDirHtml = `<span class="bm-dir-badge bm-dir-up">상행</span>`;
            nextDirTitle = "상행";
          } else if (isOriginRow) {
            nextDirHtml = `<span class="bm-dir-badge bm-dir-gray">상행</span>`;
            nextDirTitle = "상행 (기점)";
          }
          const nextSignalHtml = isFirstRowSignal
            ? `<span class="bm-sig-start" aria-label="출발">출발</span>`
            : isOriginRow
            ? `<span class="bm-sig-wait" aria-label="대기">대기</span>`
            : curEstMin === null
            ? ""
            : curEstMin <= 5
            ? `<span class="bm-sig-red" aria-label="앞차 간격 5분 이하"></span>`
            : curEstMin <= 10
            ? `<span class="bm-sig-green" aria-label="앞차 간격 6분~10분"></span>`
            : `<span class="bm-sig-yellow" aria-label="앞차 간격 11분 이상"></span>`;
          const nextSignalTitle = isFirstRowSignal
            ? "다음 출발 차량"
            : isOriginRow
            ? "기점 대기"
            : curEstMin === null
            ? ""
            : curEstMin <= 5
            ? (curEstMin === 0 ? "동일정류소 (5분 이하)" : `앞차 간격 약 ${curEstMin}분 (5분 이하)`)
            : curEstMin <= 10
            ? `앞차 간격 약 ${curEstMin}분 (6분~10분)`
            : `앞차 간격 약 ${curEstMin}분 (11분 이상)`;
          if (cSignal.innerHTML !== nextSignalHtml) cSignal.innerHTML = nextSignalHtml;
          if (cSignal.title !== nextSignalTitle) cSignal.title = nextSignalTitle;
          if (cDir.innerHTML !== nextDirHtml) cDir.innerHTML = nextDirHtml;
          if (cDir.title !== nextDirTitle) cDir.title = nextDirTitle;
          if (cStop.innerHTML !== nextStopHtml) cStop.innerHTML = nextStopHtml;
          if (cStop.title !== nextStopTitle) cStop.title = nextStopTitle;
          const ulTargets = [cTurn, timeMain, busMain, cDriver];
          if (!onlyHl && i === 0) {
            const firstGreen = rowHl ? "#bbf7d0" : dk ? "#4ade80" : "#166534";
            ulTargets.forEach((el) => {
              el.style.color = firstGreen;
              el.style.fontWeight = "800";
              el.style.textDecoration = "underline";
              el.style.textDecorationColor = firstGreen;
              el.style.textDecorationThickness = "2px";
              el.style.textUnderlineOffset = "4px";
            });
          } else {
            ulTargets.forEach((el) => {
              if (el.style.color && el !== cTurn) el.style.color = "";
              if (el.style.fontWeight && el !== cTurn && el !== cDriver) el.style.fontWeight = "";
              if (el.style.textDecoration) {
                el.style.textDecoration = "";
                el.style.textDecorationColor = "";
                el.style.textDecorationThickness = "";
                el.style.textUnderlineOffset = "";
              }
            });
            if (cDriver.style.fontWeight !== "600") cDriver.style.fontWeight = "600";
          }

          const curGapMin = onlyHl && r.hl && gaps.has(r) ? gaps.get(r) : null;
          let sameNextInfo = null;
          if (onlyHl && r.hl && i === list.length - 1 && (r.bus || "").trim()) {
            const curDepM = toMin(r.time);
            const sameBreakMin = Math.max(0, breakMin - 5); // 평일 25 / 토요일 30 / 일·공휴일 35
            const curKey = hlRowKey(r);
            let curIdxInAll = data.rows.indexOf(r);
            if (curIdxInAll < 0) {
              curIdxInAll = data.rows.findIndex((row) => hlRowKey(row) === curKey);
            }
            if (curDepM !== null) {
              const startIdx = curIdxInAll >= 0 ? curIdxInAll + 1 : 0;
              for (let j = startIdx; j < data.rows.length; j++) {
                const cand = data.rows[j];
                if (!isSameBusNo(cand.bus, r.bus)) continue;
                const candDepM = toMin(cand.time);
                if (candDepM === null) continue;
                if (curIdxInAll < 0 && hlRowKey(cand) === curKey) continue;
                let sg = candDepM - curDepM;
                while (sg < 0) sg += 1440;
                if (curIdxInAll < 0 && (sg === 0 || sg > 720)) continue;
                sameNextInfo = {
                  row: cand,
                  gapMin: sg,
                  breakMin: sameBreakMin,
                  runMin: sg - sameBreakMin,
                  arrText: fmtClock(candDepM - sameBreakMin),
                };
                break;
              }
            }
          }
          if (sameNextInfo) outerNextInfo = sameNextInfo;
          const hasGap = curGapMin !== null;
          let gapEl = rowEl.querySelector(".bm-gap");
          if (hasGap) {
            const runMin = curGapMin - breakMin;
            const depMin = toMin(r.time);
            const arrText = depMin !== null ? fmtClock(depMin - breakMin) : "-";
            const nextGapHtml = `간격 ${fmtHM(curGapMin)} - 휴게 ${breakMin} = ${fmtHM(runMin)} · <span style="background:#ef4444;color:#fff;padding:1px 6px;border-radius:4px;font-weight:800;">도착시간 ${arrText}</span>`;
            if (!gapEl) {
              gapEl = document.createElement("div");
              gapEl.className = "bm-gap";
              gapEl.style.cssText =
                "grid-column:1 / -1;padding:0 8px 9px;font-size:12.5px;font-weight:600;color:#fde68a;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;text-align:center;";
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
        let outerBox = listEl.querySelector(":scope > .bm-next-same-box");
        if (onlyHl && outerNextInfo) {
          const sr = outerNextInfo.row;
          const boxHtml = `다음(${esc(sr.turn || "-")}회 ${esc(sr.time || "")}) 간격 ${fmtHM(outerNextInfo.gapMin)} - 휴게 ${outerNextInfo.breakMin} = ${fmtHM(outerNextInfo.runMin)} · <span style="background:#16a34a;color:#fff;padding:1px 6px;border-radius:4px;font-weight:800;">도착시간 ${outerNextInfo.arrText}</span>`;
          if (!outerBox) {
            outerBox = document.createElement("div");
            outerBox.className = "bm-next-same-box";
          }
          outerBox.style.cssText = `margin:10px 8px 6px;padding:8px 10px;border:1.5px solid ${dk ? "#4ade80" : "#16a34a"};border-radius:10px;background:${dk ? "rgba(22,163,74,0.18)" : "#dcfce7"};color:${dk ? "#dcfce7" : "#14532d"};font-size:12px;font-weight:700;text-align:center;white-space:nowrap;overflow-x:auto;`;
          if (outerBox.innerHTML !== boxHtml) outerBox.innerHTML = boxHtml;
          listEl.appendChild(outerBox);
        } else if (outerBox) {
          outerBox.remove();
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
        "background:#e0f2fe;border:1px solid #7dd3fc;border-radius:14px;width:100%;max-width:360px;max-height:70vh;overflow-y:auto;box-shadow:0 10px 30px rgba(0,0,0,.25);";
      const head = document.createElement("div");
      head.textContent = "노선 선택";
      head.className = "bm-pk-h";
      head.style.cssText = "padding:14px 16px;font-weight:800;font-size:15px;background:#bae6fd;color:#0f172a;border-bottom:1px solid #7dd3fc;";
      card.appendChild(head);
      items.forEach((it) => {
        const b = document.createElement("button");
        b.type = "button";
        b.textContent = it.text;
        b.className = "bm-pk-b";
        const isCur = cur && it.text.split(" ")[0] === cur;
        b.style.cssText =
          "display:block;width:100%;text-align:left;padding:13px 16px;border:none;border-bottom:1px solid #bae6fd;font-size:14px;cursor:pointer;" +
          (isCur ? "background:#0284c7;color:#fff;font-weight:800;" : "background:#e0f2fe;color:#0f172a;");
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
    if (creditEl) {
      let creditClickTimer = null;
      creditEl.addEventListener("click", () => {
        if (creditClickTimer) {
          clearTimeout(creditClickTimer);
          creditClickTimer = null;
          adminBtnHiddenByDblClick = true;
          closeAdminPinModal();
          updateAdminBtnVisibility();
          toast("관리자 버튼이 숨겨졌습니다");
          return;
        }
        creditClickTimer = setTimeout(() => {
          creditClickTimer = null;
          openAdminPinModal();
        }, 280);
      });
    }
    wrap.querySelector("#bm-line-btn").addEventListener("click", () => openRouteLineModal());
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
    const OFF_DAYS_STORE_KEY = "bm-off-days";
    const OFF_GROUP_STORE_KEY = "bm-off-group";
    const OFF_ANCHOR_STORE_KEY = "bm-off-anchor-date";
    const DEFAULT_OFF_ANCHOR = "2026-12-16"; // 기본 기준일: 2026-12-16 = 1조 휴무

    const loadOffAnchorDate = () => {
      try {
        const s = (localStorage.getItem(OFF_ANCHOR_STORE_KEY) || "").trim();
        if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
      } catch (e) {}
      return DEFAULT_OFF_ANCHOR;
    };
    const saveOffAnchorDate = (dateStr) => {
      try {
        localStorage.setItem(OFF_ANCHOR_STORE_KEY, dateStr);
      } catch (e) {}
    };
    const fetchSharedOffAnchorDate = async () => {
      try {
        const url = `https://firestore.googleapis.com/v1/projects/${FIREBASE_PROJECT_ID}/databases/(default)/documents/${FIRESTORE_ANCHOR_DOC_PATH}?key=${encodeURIComponent(FIREBASE_API_KEY)}&t=${Date.now()}`;
        const resText = await gmGetText(url);
        const json = JSON.parse(resText);
        const remote = String(json?.fields?.[FIRESTORE_ANCHOR_FIELD]?.stringValue || "").trim();
        if (/^\d{4}-\d{2}-\d{2}$/.test(remote)) {
          saveOffAnchorDate(remote);
          return remote;
        }
      } catch (e) {}
      return null;
    };
    const saveSharedOffAnchorDate = (dateStr) => {
      const url = `https://firestore.googleapis.com/v1/projects/${FIREBASE_PROJECT_ID}/databases/(default)/documents/${FIRESTORE_ANCHOR_DOC_PATH}?updateMask.fieldPaths=${encodeURIComponent(FIRESTORE_ANCHOR_FIELD)}&key=${encodeURIComponent(FIREBASE_API_KEY)}`;
      const body = JSON.stringify({
        fields: {
          [FIRESTORE_ANCHOR_FIELD]: { stringValue: dateStr },
        },
      });
      return new Promise((resolve, reject) => {
        if (typeof GM_xmlhttpRequest === "function") {
          GM_xmlhttpRequest({
            method: "PATCH",
            url,
            headers: { "Content-Type": "application/json" },
            data: body,
            timeout: 10000,
            onload: (res) => {
              if (res.status >= 200 && res.status < 300) resolve(true);
              else reject(new Error(`HTTP ${res.status}`));
            },
            onerror: () => reject(new Error("네트워크 오류")),
            ontimeout: () => reject(new Error("시간 초과")),
          });
          return;
        }
        fetch(url, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body,
        })
          .then((res) => (res.ok ? resolve(true) : reject(new Error(`HTTP ${res.status}`))))
          .catch((e) => reject(e));
      });
    };
    const parseUtcDateMs = (dateStr) => {
      const m = String(dateStr || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
      if (!m) return Date.UTC(2026, 0, 1);
      return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    };
    const getOffGroupForDate = (year, monthZeroIdx, day, anchorStr = loadOffAnchorDate()) => {
      const diffDays = Math.floor((Date.UTC(year, monthZeroIdx, day) - parseUtcDateMs(anchorStr)) / 86400000);
      return (((diffDays % 6) + 6) % 6) + 1; // 1 ~ 6
    };
    const loadOffGroup = () => {
      try {
        const v = Number(localStorage.getItem(OFF_GROUP_STORE_KEY) || "0");
        return v >= 1 && v <= 6 ? v : 0; // 0 = 전체(1~6조)
      } catch (e) {
        return 0;
      }
    };
    const saveOffGroup = (g) => {
      try {
        localStorage.setItem(OFF_GROUP_STORE_KEY, String(g));
      } catch (e) {}
    };
    const OFF_WORK_SEQ_STORE_KEY = "bm-off-work-seq";
    const OFF_WORK_SHIFT_STORE_KEY = "bm-off-work-shift";
    const clampWorkSeq = (v) => {
      const n = parseInt(v, 10);
      if (Number.isNaN(n)) return 1;
      return Math.min(29, Math.max(1, n));
    };
    const loadWorkSeq = () => {
      try {
        const raw = localStorage.getItem(OFF_WORK_SEQ_STORE_KEY);
        return raw ? clampWorkSeq(raw) : 1;
      } catch (e) {
        return 1;
      }
    };
    const saveWorkSeq = (v) => {
      try {
        localStorage.setItem(OFF_WORK_SEQ_STORE_KEY, String(clampWorkSeq(v)));
      } catch (e) {}
    };
    const loadWorkShift = () => {
      try {
        return localStorage.getItem(OFF_WORK_SHIFT_STORE_KEY) === "오후" ? "오후" : "오전";
      } catch (e) {
        return "오전";
      }
    };
    const saveWorkShift = (s) => {
      try {
        localStorage.setItem(OFF_WORK_SHIFT_STORE_KEY, s === "오후" ? "오후" : "오전");
      } catch (e) {}
    };
    const getOffDaysUserId = () => String(getRealLoginId() || getLoginId(data.rows) || "").trim();
    const getOffDaysStorageKey = (uid = getOffDaysUserId()) =>
      uid ? `${OFF_DAYS_STORE_KEY}:${uid}` : OFF_DAYS_STORE_KEY;
    const loadOffDays = (key = getOffDaysStorageKey()) => {
      try {
        const raw = localStorage.getItem(key);
        const arr = raw ? JSON.parse(raw) : [];
        return new Set(Array.isArray(arr) ? arr.filter((v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v))) : []);
      } catch (e) {
        return new Set();
      }
    };
    const saveOffDays = (setObj, key = getOffDaysStorageKey()) => {
      try {
        localStorage.setItem(key, JSON.stringify(Array.from(setObj).sort()));
      } catch (e) {}
    };
    // ===== 승무원 1:1 양방향 채팅 (Firestore REST + 안 읽음 배지) =====
    const CHAT_COLLECTION = "chats";
    const CHAT_ROOM_POLL_MS = 2500;   // 채팅창 열려 있을 때 메시지 갱신 주기(2.5초)
    const CHAT_UNREAD_POLL_MS = 20000; // 배차표에서 안 읽음 배지 확인 주기(20초)
    const CHAT_READ_STORE_KEY = "bm-chat-last-read";
    const ONLINE_COLLECTION = "online";
    const ONLINE_HEARTBEAT_MS = 60000; // 내 접속 상태 갱신 주기(1분)
    const ONLINE_POLL_MS = 30000;      // 다른 승무원 접속 상태 조회 주기(30초)
    const ONLINE_TTL_MS = 150000;      // 최근 2.5분 내 활동 시 접속 중으로 표시
    let chatOnlineSet = new Set();     // online peerKey set
    let onlineHeartbeatTimer = null;
    let onlinePollTimer = null;
    let isFetchingOnline = false;
    let chatUnreadMap = new Map(); // peerKey -> unread count
    let chatUnreadTimer = null;
    let chatRoomTimer = null;
    let activeChatRoomId = "";
    let activeChatPeerKey = "";
    let chatUnreadLoadedOnce = false;
    let lastUnreadToastSig = "";
    let isFetchingChatUnread = false;

    const makeChatKey = (idVal, nameVal) => {
      const cleanId = extractIdCandidate(idVal) || String(idVal || "").trim();
      if (cleanId && cleanId !== "-") return `id:${cleanId}`;
      const cleanName = String(nameVal || "").trim();
      if (cleanName && cleanName !== "-") return `name:${cleanName}`;
      return "";
    };

    const safeChatFieldSuffix = (key) =>
      String(key || "").replace(/[^a-zA-Z0-9]/g, (ch) => `_${ch.charCodeAt(0).toString(16)}`);

    const makeChatRoomId = (aKey, bKey) => {
      const pair = [String(aKey || ""), String(bKey || "")].sort();
      return pair.map((k) => encodeURIComponent(k).replace(/%/g, "_")).join("__");
    };

    const getMyChatIdentity = () => {
      const myId = String(getRealLoginId() || getLoginId(data.rows) || "").trim();
      const myName = String(getCurrentUserDriver(data.rows) || "").trim() || (myId ? `기사(${myId})` : "");
      return {
        id: myId,
        name: myName || "나",
        key: makeChatKey(myId, myName),
      };
    };

    const loadLocalChatReads = () => {
      try {
        const raw = localStorage.getItem(CHAT_READ_STORE_KEY);
        const obj = raw ? JSON.parse(raw) : {};
        return obj && typeof obj === "object" ? obj : {};
      } catch (e) {
        return {};
      }
    };

    const saveLocalChatRead = (roomId, tsMs) => {
      if (!roomId) return;
      try {
        const map = loadLocalChatReads();
        const prev = Number(map[roomId] || 0);
        if (tsMs >= prev) {
          map[roomId] = tsMs;
          localStorage.setItem(CHAT_READ_STORE_KEY, JSON.stringify(map));
        }
      } catch (e) {}
    };

    const firestoreDocBase = () =>
      `https://firestore.googleapis.com/v1/projects/${FIREBASE_PROJECT_ID}/databases/(default)/documents`;

    const firestoreRunQueryUrl = () =>
      `https://firestore.googleapis.com/v1/projects/${FIREBASE_PROJECT_ID}/databases/(default)/documents:runQuery?key=${encodeURIComponent(FIREBASE_API_KEY)}`;

    const firestoreCommitUrl = () =>
      `https://firestore.googleapis.com/v1/projects/${FIREBASE_PROJECT_ID}/databases/(default)/documents:commit?key=${encodeURIComponent(FIREBASE_API_KEY)}`;

    const fmtChatClock = (tsMs) => {
      if (!tsMs) return "";
      const d = new Date(tsMs);
      if (Number.isNaN(d.getTime())) return "";
      const hh = String(d.getHours()).padStart(2, "0");
      const mm = String(d.getMinutes()).padStart(2, "0");
      return `${hh}:${mm}`;
    };

    const fmtChatDay = (tsMs) => {
      if (!tsMs) return "";
      const d = new Date(tsMs);
      if (Number.isNaN(d.getTime())) return "";
      const days = ["일", "월", "화", "수", "목", "금", "토"];
      return `${d.getFullYear()}년 ${d.getMonth() + 1}월 ${d.getDate()}일 (${days[d.getDay()]})`;
    };

    const markChatRoomRead = async (roomId, myKey, readTsMs = Date.now()) => {
      if (!roomId || !myKey) return;
      saveLocalChatRead(roomId, readTsMs);
      const safeMy = safeChatFieldSuffix(myKey);
      const unreadField = `unread_${safeMy}`;
      const lastReadField = `lastRead_${safeMy}`;
      const url = `${firestoreDocBase()}/${CHAT_COLLECTION}/${encodeURIComponent(roomId)}?updateMask.fieldPaths=${encodeURIComponent(unreadField)}&updateMask.fieldPaths=${encodeURIComponent(lastReadField)}&key=${encodeURIComponent(FIREBASE_API_KEY)}`;
      try {
        await gmRequest({
          method: "PATCH",
          url,
          headers: { "Content-Type": "application/json" },
          body: {
            fields: {
              [unreadField]: { integerValue: "0" },
              [lastReadField]: { integerValue: String(readTsMs) },
            },
          },
        });
      } catch (e) {
        // 방 문서가 아직 없으면 무시
      }
    };

    const refreshChatUnreadCounts = async () => {
      if (isFetchingChatUnread) return;
      const me = getMyChatIdentity();
      if (!me.key) return;
      isFetchingChatUnread = true;
      try {
        const res = await gmRequest({
          method: "POST",
          url: firestoreRunQueryUrl(),
          headers: { "Content-Type": "application/json" },
          body: {
            structuredQuery: {
              from: [{ collectionId: CHAT_COLLECTION }],
              where: {
                fieldFilter: {
                  field: { fieldPath: "participants" },
                  op: "ARRAY_CONTAINS",
                  value: { stringValue: me.key },
                },
              },
              limit: 100,
            },
          },
        });
        if (!document.getElementById(OVERLAY_ID)) return;
        const rows = JSON.parse(res.text);
        if (!Array.isArray(rows)) return;
        const safeMy = safeChatFieldSuffix(me.key);
        const unreadField = `unread_${safeMy}`;
        const lastReadField = `lastRead_${safeMy}`;
        const localReads = loadLocalChatReads();
        const nextMap = new Map();
        let newlyArrived = null;

        rows.forEach((item) => {
          const doc = item && item.document;
          if (!doc || !doc.name || !doc.fields) return;
          const parts = doc.name.split("/");
          const roomId = parts[parts.length - 1] || "";
          const fields = doc.fields;
          const participants = Array.isArray(fields.participants?.arrayValue?.values)
            ? fields.participants.arrayValue.values.map((v) => String(v.stringValue || "")).filter(Boolean)
            : [];
          const peerKey = participants.find((p) => p !== me.key) || "";
          if (!peerKey) return;
          if (activeChatRoomId && roomId === activeChatRoomId) return;

          const lastAt = Number(fields.lastAt?.integerValue || 0);
          const lastSenderKey = String(fields.lastSenderKey?.stringValue || "");
          const lastSenderName = String(fields.lastSenderName?.stringValue || "승무원");
          const lastText = String(fields.lastText?.stringValue || "");
          const remoteReadAt = Number(fields[lastReadField]?.integerValue || 0);
          const localReadAt = Number(localReads[roomId] || 0);
          const effectiveReadAt = Math.max(remoteReadAt, localReadAt);
          let cnt = Number(fields[unreadField]?.integerValue || 0);
          if (lastSenderKey && lastSenderKey !== me.key && lastAt > effectiveReadAt) {
            if (cnt <= 0) cnt = 1;
          } else if (lastAt <= effectiveReadAt) {
            cnt = 0;
          }
          if (cnt > 0) {
            nextMap.set(peerKey, (nextMap.get(peerKey) || 0) + cnt);
            const sig = `${roomId}|${lastAt}`;
            if (chatUnreadLoadedOnce && lastSenderKey !== me.key && lastAt > effectiveReadAt && sig !== lastUnreadToastSig) {
              if (!newlyArrived || lastAt > newlyArrived.lastAt) {
                newlyArrived = { sig, lastAt, senderName: lastSenderName, text: lastText };
              }
            }
          }
        });

        let changed = nextMap.size !== chatUnreadMap.size;
        if (!changed) {
          for (const [k, v] of nextMap) {
            if (chatUnreadMap.get(k) !== v) {
              changed = true;
              break;
            }
          }
        }
        chatUnreadMap = nextMap;
        chatUnreadLoadedOnce = true;
        if (changed) render();
        if (newlyArrived) {
          lastUnreadToastSig = newlyArrived.sig;
          const preview = newlyArrived.text.length > 22 ? `${newlyArrived.text.slice(0, 22)}…` : newlyArrived.text;
          toast(`💬 ${newlyArrived.senderName}: ${preview}`);
        }
      } catch (e) {
        // 규칙 미적용/네트워크 오류 시 기존 화면 유지
      } finally {
        isFetchingChatUnread = false;
      }
    };

    const publishMyOnlineStatus = async (isLeaving = false) => {
      const me = getMyChatIdentity();
      if (!me.key) return;
      const docId = safeChatFieldSuffix(me.key);
      const lastSeen = isLeaving ? 0 : Date.now();
      const url = `${firestoreDocBase()}/${ONLINE_COLLECTION}/${encodeURIComponent(docId)}?updateMask.fieldPaths=key&updateMask.fieldPaths=name&updateMask.fieldPaths=lastSeen&key=${encodeURIComponent(FIREBASE_API_KEY)}`;
      try {
        await gmRequest({
          method: "PATCH",
          url,
          headers: { "Content-Type": "application/json" },
          body: {
            fields: {
              key: { stringValue: me.key },
              name: { stringValue: me.name || "" },
              lastSeen: { integerValue: String(lastSeen) },
            },
          },
          timeout: 6000,
        });
      } catch (e) {
        // 규칙 미적용/네트워크 오류 시 무시
      }
    };

    const refreshOnlineStatuses = async () => {
      if (isFetchingOnline) return;
      isFetchingOnline = true;
      try {
        const url = `${firestoreDocBase()}/${ONLINE_COLLECTION}?pageSize=200&key=${encodeURIComponent(FIREBASE_API_KEY)}&t=${Date.now()}`;
        const res = await gmRequest({ method: "GET", url, timeout: 8000 });
        if (!document.getElementById(OVERLAY_ID)) return;
        const json = JSON.parse(res.text || "{}");
        const docs = Array.isArray(json.documents) ? json.documents : [];
        const nowMs = Date.now();
        const nextSet = new Set();
        docs.forEach((d) => {
          const f = d && d.fields;
          if (!f) return;
          const k = String(f.key?.stringValue || "").trim();
          const lastSeen = Number(f.lastSeen?.integerValue || 0);
          if (k && lastSeen > 0 && nowMs - lastSeen <= ONLINE_TTL_MS) {
            nextSet.add(k);
          }
        });
        let changed = nextSet.size !== chatOnlineSet.size;
        if (!changed) {
          for (const k of nextSet) {
            if (!chatOnlineSet.has(k)) {
              changed = true;
              break;
            }
          }
        }
        chatOnlineSet = nextSet;
        updateChatStatusBadge();
        if (changed) render();
      } catch (e) {
        // 규칙 미적용/네트워크 오류 시 기존 화면 유지
      } finally {
        isFetchingOnline = false;
      }
    };

    const updateChatStatusBadge = () => {
      if (!chatStatusEl) return;
      const me = getMyChatIdentity();
      let cnt = 0;
      for (const k of chatOnlineSet) {
        if (k && k !== me.key) cnt += 1;
      }
      const isOn = cnt > 0;
      chatStatusEl.textContent = isOn ? "채팅 ON" : "채팅 OFF";
      chatStatusEl.classList.toggle("is-on", isOn);
      chatStatusEl.title = isOn ? `현재 채팅 가능 승무원 ${cnt}명` : "현재 접속 중인 다른 승무원이 없습니다";
    };

    const startOnlineStatusPolling = () => {
      if (onlineHeartbeatTimer) {
        clearInterval(onlineHeartbeatTimer);
        onlineHeartbeatTimer = null;
      }
      if (onlinePollTimer) {
        clearInterval(onlinePollTimer);
        onlinePollTimer = null;
      }
      publishMyOnlineStatus(false);
      refreshOnlineStatuses();
      onlineHeartbeatTimer = setInterval(() => publishMyOnlineStatus(false), ONLINE_HEARTBEAT_MS);
      onlinePollTimer = setInterval(refreshOnlineStatuses, ONLINE_POLL_MS);
    };

    const startChatUnreadPolling = () => {
      if (chatUnreadTimer) {
        clearInterval(chatUnreadTimer);
        chatUnreadTimer = null;
      }
      refreshChatUnreadCounts();
      chatUnreadTimer = setInterval(refreshChatUnreadCounts, CHAT_UNREAD_POLL_MS);
    };

    const closeDriverChatModal = () => {
      if (chatRoomTimer) {
        clearInterval(chatRoomTimer);
        chatRoomTimer = null;
      }
      activeChatRoomId = "";
      activeChatPeerKey = "";
      const old = wrap.querySelector("#bm-chat-modal");
      if (old) old.remove();
    };

    const openDriverChatModal = async ({ targetId = "", targetName = "" }) => {
      const me = getMyChatIdentity();
      if (!me.key) {
        toast("로그인 아이디 확인 후 채팅할 수 있습니다");
        return;
      }
      const peerKey = makeChatKey(targetId, targetName);
      if (!peerKey) {
        toast("상대 승무원 정보를 확인하지 못했습니다");
        return;
      }
      if (peerKey === me.key) {
        toast("본인과는 채팅할 수 없습니다");
        return;
      }
      closeDriverChatModal();
      const roomId = makeChatRoomId(me.key, peerKey);
      activeChatRoomId = roomId;
      activeChatPeerKey = peerKey;
      const displayPeer = targetName || targetId || "승무원";
      const isPeerOnline = chatOnlineSet.has(peerKey);
      const subPeer = `${isPeerOnline ? "● 접속 중" : "오프라인"}${targetId ? ` · 사번 ${targetId}` : ""}`;

      if (chatUnreadMap.has(peerKey)) {
        chatUnreadMap.delete(peerKey);
        render();
      }

      const modal = document.createElement("div");
      modal.id = "bm-chat-modal";
      modal.style.cssText =
        "position:fixed;left:10px;bottom:max(40px,calc(env(safe-area-inset-bottom) + 34px));max-width:calc(100% - 20px);z-index:2147483647;pointer-events:none;display:flex;align-items:flex-end;justify-content:flex-start;";
      modal.innerHTML = `
        <div class="bm-chat-card" role="dialog" aria-label="${esc(displayPeer)} 1:1 채팅">
          <div class="bm-chat-head">
            <div class="bm-chat-head-top">
              <div class="bm-chat-title-wrap">
                <div class="bm-chat-title">${esc(displayPeer)}</div>
                <div class="bm-chat-sub">${esc(subPeer)}</div>
              </div>
              <button id="bm-chat-close" class="bm-chat-close" type="button">닫기</button>
            </div>
            <div class="bm-chat-warn">⚠ 운행중에는 절대 채팅을 하지 마세요</div>
          </div>
          <div id="bm-chat-body" class="bm-chat-body">
            <div class="bm-chat-empty">대화 내용을 불러오는 중…</div>
          </div>
          <form id="bm-chat-form" class="bm-chat-foot">
            <textarea id="bm-chat-input" class="bm-chat-input" rows="1" placeholder="메시지 입력…"></textarea>
            <button id="bm-chat-send" class="bm-chat-send" type="submit">전송</button>
          </form>
        </div>
      `;
      modal.addEventListener("click", (e) => {
        if (e.target === modal) closeDriverChatModal();
      });
      wrap.appendChild(modal);

      const bodyEl = modal.querySelector("#bm-chat-body");
      const formEl = modal.querySelector("#bm-chat-form");
      const inputEl = modal.querySelector("#bm-chat-input");
      const sendBtn = modal.querySelector("#bm-chat-send");
      modal.querySelector("#bm-chat-close").addEventListener("click", closeDriverChatModal);

      let lastRenderSig = "";
      let isPollingMsgs = false;
      let isSending = false;
      let loadedOnce = false;
      let lastMarkedReadAt = 0;

      const resizeInput = () => {
        inputEl.style.height = "auto";
        inputEl.style.height = `${Math.min(64, Math.max(28, inputEl.scrollHeight))}px`;
      };
      inputEl.addEventListener("input", resizeInput);
      inputEl.addEventListener("keydown", (e) => {
        if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
          e.preventDefault();
          if (typeof formEl.requestSubmit === "function") formEl.requestSubmit();
          else formEl.dispatchEvent(new Event("submit", { cancelable: true }));
        }
      });

      const renderMessages = (msgs, forceBottom = false) => {
        if (!document.getElementById("bm-chat-modal") || activeChatRoomId !== roomId) return;
        const sig = msgs.map((m) => `${m.id}|${m.createdAt}|${m.text}`).join(";");
        if (sig === lastRenderSig && !forceBottom) return;
        const nearBottom = !loadedOnce || (bodyEl.scrollHeight - bodyEl.scrollTop - bodyEl.clientHeight < 90);
        lastRenderSig = sig;
        if (!msgs.length) {
          bodyEl.innerHTML = `<div class="bm-chat-empty">아직 대화가 없습니다.<br>아래 입력창에 첫 메시지를 보내 보세요.</div>`;
          return;
        }
        let html = "";
        let prevDay = "";
        msgs.forEach((m) => {
          const dayTxt = fmtChatDay(m.createdAt);
          if (dayTxt && dayTxt !== prevDay) {
            prevDay = dayTxt;
            html += `<div class="bm-chat-day">${esc(dayTxt)}</div>`;
          }
          const isMine = m.senderKey === me.key;
          const cls = isMine ? "mine" : "peer";
          const senderHtml = !isMine ? `<div class="bm-msg-sender">${esc(m.senderName || displayPeer)}</div>` : "";
          html += `<div class="bm-msg-row ${cls}">${senderHtml}<div class="bm-msg-line"><div class="bm-msg-bubble">${esc(m.text)}</div><span class="bm-msg-time">${esc(fmtChatClock(m.createdAt))}</span></div></div>`;
        });
        bodyEl.innerHTML = html;
        if (forceBottom || nearBottom) {
          bodyEl.scrollTop = bodyEl.scrollHeight;
        }
      };

      const fetchRoomMessages = async (forceBottom = false) => {
        if (isPollingMsgs || activeChatRoomId !== roomId) return;
        isPollingMsgs = true;
        try {
          const url = `${firestoreDocBase()}/${CHAT_COLLECTION}/${encodeURIComponent(roomId)}/messages?pageSize=120&key=${encodeURIComponent(FIREBASE_API_KEY)}&t=${Date.now()}`;
          const res = await gmRequest({ method: "GET", url });
          if (!document.getElementById("bm-chat-modal") || activeChatRoomId !== roomId) return;
          const json = JSON.parse(res.text || "{}");
          const docs = Array.isArray(json.documents) ? json.documents : [];
          const msgs = docs
            .map((d) => {
              const f = d.fields || {};
              const parts = String(d.name || "").split("/");
              return {
                id: parts[parts.length - 1] || "",
                senderKey: String(f.senderKey?.stringValue || ""),
                senderName: String(f.senderName?.stringValue || ""),
                text: String(f.text?.stringValue || ""),
                createdAt: Number(f.createdAt?.integerValue || 0),
              };
            })
            .filter((m) => m.text !== "")
            .sort((a, b) => a.createdAt - b.createdAt);

          renderMessages(msgs, forceBottom);
          const newest = msgs.length ? msgs[msgs.length - 1] : null;
          if (!loadedOnce || (newest && newest.createdAt > lastMarkedReadAt)) {
            const markTs = Math.max(Date.now(), newest ? newest.createdAt : 0);
            lastMarkedReadAt = markTs;
            markChatRoomRead(roomId, me.key, markTs);
          }
          loadedOnce = true;
        } catch (err) {
          if (!loadedOnce && document.getElementById("bm-chat-modal")) {
            bodyEl.innerHTML = `<div class="bm-chat-empty">메시지를 불러오지 못했습니다.<br><small>${esc((err && err.message) ? err.message : err)}</small></div>`;
          }
        } finally {
          isPollingMsgs = false;
        }
      };

      const sendChatMessage = async (text) => {
        const clean = String(text || "").trim();
        if (!clean || isSending) return;
        isSending = true;
        sendBtn.disabled = true;
        const nowMs = Date.now();
        try {
          const msgUrl = `${firestoreDocBase()}/${CHAT_COLLECTION}/${encodeURIComponent(roomId)}/messages?key=${encodeURIComponent(FIREBASE_API_KEY)}`;
          await gmRequest({
            method: "POST",
            url: msgUrl,
            headers: { "Content-Type": "application/json" },
            body: {
              fields: {
                senderKey: { stringValue: me.key },
                senderName: { stringValue: me.name },
                text: { stringValue: clean },
                createdAt: { integerValue: String(nowMs) },
              },
            },
          });

          const safeMy = safeChatFieldSuffix(me.key);
          const safePeer = safeChatFieldSuffix(peerKey);
          const docName = `projects/${FIREBASE_PROJECT_ID}/databases/(default)/documents/${CHAT_COLLECTION}/${roomId}`;
          try {
            await gmRequest({
              method: "POST",
              url: firestoreCommitUrl(),
              headers: { "Content-Type": "application/json" },
              body: {
                writes: [
                  {
                    update: {
                      name: docName,
                      fields: {
                        participants: {
                          arrayValue: {
                            values: [
                              { stringValue: me.key },
                              { stringValue: peerKey },
                            ],
                          },
                        },
                        lastText: { stringValue: clean },
                        lastSenderKey: { stringValue: me.key },
                        lastSenderName: { stringValue: me.name },
                        lastAt: { integerValue: String(nowMs) },
                        [`unread_${safeMy}`]: { integerValue: "0" },
                        [`lastRead_${safeMy}`]: { integerValue: String(nowMs) },
                      },
                    },
                    updateMask: {
                      fieldPaths: [
                        "participants",
                        "lastText",
                        "lastSenderKey",
                        "lastSenderName",
                        "lastAt",
                        `unread_${safeMy}`,
                        `lastRead_${safeMy}`,
                      ],
                    },
                    updateTransforms: [
                      {
                        fieldPath: `unread_${safePeer}`,
                        increment: { integerValue: "1" },
                      },
                    ],
                  },
                ],
              },
            });
          } catch (metaErr) {
            // commit 실패 시에도 메시지는 이미 저장됨
          }

          saveLocalChatRead(roomId, nowMs);
          lastMarkedReadAt = nowMs;
          inputEl.value = "";
          resizeInput();
          await fetchRoomMessages(true);
        } catch (err) {
          toast(`전송 실패: ${(err && err.message) ? err.message : "네트워크 오류"}`);
        } finally {
          isSending = false;
          if (document.getElementById("bm-chat-modal")) {
            sendBtn.disabled = false;
            inputEl.focus();
          }
        }
      };

      formEl.addEventListener("submit", (e) => {
        e.preventDefault();
        sendChatMessage(inputEl.value);
      });

      setTimeout(() => {
        if (document.getElementById("bm-chat-modal")) inputEl.focus();
      }, 40);
      await fetchRoomMessages(true);
      chatRoomTimer = setInterval(() => fetchRoomMessages(false), CHAT_ROOM_POLL_MS);
    };

    const closeOffCalendarModal = () => {
      const old = wrap.querySelector("#bm-off-cal-modal");
      if (old) old.remove();
    };
    const openOffCalendarModal = () => {
      closeOffCalendarModal();
      const dk = theme === "dark";
      const now = new Date();
      const todayKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
      let viewYear = now.getFullYear();
      let viewMonth = now.getMonth();
      let selectedGroup = loadOffGroup(); // 0=전체, 1~6=해당 조
      let workSeq = loadWorkSeq(); // 근무순번 1~29, 기본값 1
      let workShift = loadWorkShift(); // "오전" | "오후"
      let anchorDate = loadOffAnchorDate();
      const canEditAnchor = isAdminUser(data.rows);
      const offDaysUserId = getOffDaysUserId();
      const offDaysKey = getOffDaysStorageKey(offDaysUserId);
      const offDays = loadOffDays(offDaysKey);

      const modal = document.createElement("div");
      modal.id = "bm-off-cal-modal";
      modal.style.cssText =
        "position:fixed;inset:0;z-index:2147483647;background:rgba(15,23,42,.65);display:flex;align-items:center;justify-content:center;padding:12px;";
      modal.innerHTML = `
        <div id="bm-cal-card" style="width:100%;max-width:420px;background:${dk ? "#1e293b" : "#fff"};color:${dk ? "#f8fafc" : "#0f172a"};border:2px solid ${dk ? "#475569" : "#7dd3fc"};border-radius:14px;overflow:hidden;box-shadow:0 12px 32px rgba(0,0,0,.35);display:flex;flex-direction:column;transition:max-width .18s ease,width .18s ease;">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:10px 12px;background:${dk ? "#0f172a" : "#e0f2fe"};border-bottom:1px solid ${dk ? "#334155" : "#bae6fd"};">
            <div style="display:flex;align-items:center;gap:6px;">
              <button id="bm-cal-prev" type="button" style="width:30px;height:30px;border:1px solid ${dk ? "#475569" : "#93c5fd"};border-radius:8px;background:${dk ? "#1e293b" : "#fff"};color:${dk ? "#f8fafc" : "#0f172a"};font-size:13px;font-weight:800;cursor:pointer;">◀</button>
              <div id="bm-cal-title" style="min-width:104px;text-align:center;font-size:15px;font-weight:800;"></div>
              <button id="bm-cal-next" type="button" style="width:30px;height:30px;border:1px solid ${dk ? "#475569" : "#93c5fd"};border-radius:8px;background:${dk ? "#1e293b" : "#fff"};color:${dk ? "#f8fafc" : "#0f172a"};font-size:13px;font-weight:800;cursor:pointer;">▶</button>
            </div>
            <div style="display:flex;align-items:center;gap:6px;">
              <button id="bm-cal-expand" type="button" style="height:30px;padding:0 8px;border:1px solid ${dk ? "#475569" : "#93c5fd"};border-radius:8px;background:${dk ? "#1e293b" : "#fff"};color:${dk ? "#f8fafc" : "#0f172a"};font-size:11.5px;font-weight:700;cursor:pointer;white-space:nowrap;">확대</button>
              <button id="bm-cal-today" type="button" style="height:30px;padding:0 8px;border:1px solid ${dk ? "#475569" : "#93c5fd"};border-radius:8px;background:${dk ? "#1e293b" : "#fff"};color:${dk ? "#f8fafc" : "#0f172a"};font-size:12px;font-weight:700;cursor:pointer;white-space:nowrap;">오늘</button>
              <button id="bm-cal-close" type="button" style="width:30px;height:30px;border:none;border-radius:8px;background:${dk ? "#334155" : "#cbd5e1"};color:${dk ? "#f8fafc" : "#0f172a"};font-size:16px;font-weight:800;cursor:pointer;line-height:1;">×</button>
            </div>
          </div>
          <div id="bm-cal-groups" style="display:grid;grid-template-columns:repeat(7,minmax(0,1fr));gap:3px;padding:8px 8px 4px;background:${dk ? "#1e293b" : "#f8fafc"};border-bottom:1px solid ${dk ? "#334155" : "#e2e8f0"};">
            ${[0, 1, 2, 3, 4, 5, 6]
              .map(
                (g) =>
                  `<button type="button" data-cal-group="${g}" style="height:28px;padding:0 2px;border:1px solid ${dk ? "#475569" : "#cbd5e1"};border-radius:7px;font-size:11.5px;font-weight:800;cursor:pointer;white-space:nowrap;">${g === 0 ? "전체" : `${g}조`}</button>`
              )
              .join("")}
          </div>
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 10px;background:${dk ? "#1e293b" : "#f8fafc"};border-bottom:1px solid ${dk ? "#334155" : "#e2e8f0"};font-size:12px;">
            <div style="display:flex;align-items:center;gap:6px;">
              <span style="font-weight:800;white-space:nowrap;color:${dk ? "#cbd5e1" : "#334155"};">조추첨때 배차순번</span>
              <div style="display:inline-flex;align-items:center;border:1px solid ${dk ? "#475569" : "#cbd5e1"};border-radius:7px;overflow:hidden;background:${dk ? "#0f172a" : "#fff"};">
                <button id="bm-cal-seq-dec" type="button" aria-label="근무순번 감소" style="width:28px;height:28px;border:none;border-right:1px solid ${dk ? "#334155" : "#e2e8f0"};background:transparent;color:${dk ? "#f8fafc" : "#0f172a"};font-size:14px;font-weight:800;cursor:pointer;line-height:1;">−</button>
                <input id="bm-cal-work-seq" type="number" inputmode="numeric" min="1" max="29" value="${workSeq}" aria-label="조추첨때 배차순번 (1~29)" style="width:42px;height:28px;border:none;background:transparent;color:${dk ? "#f8fafc" : "#0f172a"};text-align:center;font-size:16px;font-weight:800;outline:none;font-variant-numeric:tabular-nums;padding:0 2px;-moz-appearance:textfield;">
                <button id="bm-cal-seq-inc" type="button" aria-label="근무순번 증가" style="width:28px;height:28px;border:none;border-left:1px solid ${dk ? "#334155" : "#e2e8f0"};background:transparent;color:${dk ? "#f8fafc" : "#0f172a"};font-size:14px;font-weight:800;cursor:pointer;line-height:1;">+</button>
              </div>
            </div>
            <div id="bm-cal-shift-btns" style="display:inline-flex;align-items:center;gap:3px;padding:2px;border-radius:8px;background:${dk ? "#0f172a" : "#e2e8f0"};border:1px solid ${dk ? "#334155" : "#cbd5e1"};">
              <button type="button" data-cal-shift="오전" style="height:24px;padding:0 10px;border:none;border-radius:6px;font-size:11.5px;font-weight:800;cursor:pointer;white-space:nowrap;">오전</button>
              <button type="button" data-cal-shift="오후" style="height:24px;padding:0 10px;border:none;border-radius:6px;font-size:11.5px;font-weight:800;cursor:pointer;white-space:nowrap;">오후</button>
            </div>
          </div>
          ${
            canEditAnchor
              ? `<div style="display:flex;align-items:center;justify-content:space-between;gap:6px;padding:6px 10px;background:${dk ? "#0f172a" : "#eff6ff"};border-bottom:1px solid ${dk ? "#334155" : "#bfdbfe"};font-size:11.5px;">
                  <label for="bm-cal-anchor" style="font-weight:800;white-space:nowrap;color:${dk ? "#93c5fd" : "#1d4ed8"};">1조 휴무 시작일</label>
                  <div style="display:flex;align-items:center;gap:4px;">
                    <input id="bm-cal-anchor" type="date" value="${anchorDate}" style="height:26px;padding:0 6px;border:1px solid ${dk ? "#475569" : "#93c5fd"};border-radius:6px;background:${dk ? "#1e293b" : "#fff"};color:${dk ? "#f8fafc" : "#0f172a"};font-size:11.5px;">
                    <button id="bm-cal-anchor-save" type="button" style="height:26px;padding:0 8px;border:none;border-radius:6px;background:#0052cc;color:#fff;font-size:11.5px;font-weight:800;cursor:pointer;white-space:nowrap;">적용</button>
                  </div>
                </div>`
              : ""
          }
          <div style="display:grid;grid-template-columns:repeat(7,1fr);text-align:center;font-size:12px;font-weight:800;padding:8px 8px 4px;border-bottom:1px solid ${dk ? "#334155" : "#f1f5f9"};">
            <div style="color:#dc2626;">일</div>
            <div>월</div>
            <div>화</div>
            <div>수</div>
            <div>목</div>
            <div>금</div>
            <div style="color:#2563eb;">토</div>
          </div>
          <div id="bm-cal-grid-wrap" style="overflow:auto;-webkit-overflow-scrolling:touch;max-height:72vh;">
            <div id="bm-cal-grid" style="display:grid;grid-template-columns:repeat(7,1fr);gap:4px;padding:8px;touch-action:pan-y;user-select:none;-webkit-user-select:none;transform-origin:top left;"></div>
          </div>
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:8px 12px;font-size:11px;background:${dk ? "#0f172a" : "#f8fafc"};border-top:1px solid ${dk ? "#334155" : "#e2e8f0"};color:${dk ? "#cbd5e1" : "#475569"};">
            <span id="bm-cal-count" style="font-weight:700;"></span>
            <span>5일 근무 후 다음날 휴무</span>
          </div>
        </div>
      `;

      let isExpanded = false;
      let zoomScale = 1;
      const cardEl = modal.querySelector("#bm-cal-card");
      const expandBtn = modal.querySelector("#bm-cal-expand");
      const titleEl = modal.querySelector("#bm-cal-title");
      const groupsEl = modal.querySelector("#bm-cal-groups");
      const gridWrapEl = modal.querySelector("#bm-cal-grid-wrap");
      const workSeqEl = modal.querySelector("#bm-cal-work-seq");
      const seqDecBtn = modal.querySelector("#bm-cal-seq-dec");
      const seqIncBtn = modal.querySelector("#bm-cal-seq-inc");
      const shiftBtnsEl = modal.querySelector("#bm-cal-shift-btns");
      const gridEl = modal.querySelector("#bm-cal-grid");
      const countEl = modal.querySelector("#bm-cal-count");

      const updateGroupButtons = () => {
        groupsEl.querySelectorAll("button[data-cal-group]").forEach((btn) => {
          const g = Number(btn.getAttribute("data-cal-group"));
          const active = g === selectedGroup;
          btn.style.background = active ? (g === 0 ? "#0052cc" : "#dc2626") : (dk ? "#0f172a" : "#fff");
          btn.style.color = active ? "#fff" : (dk ? "#e2e8f0" : "#334155");
          btn.style.borderColor = active ? (g === 0 ? "#0052cc" : "#dc2626") : (dk ? "#475569" : "#cbd5e1");
        });
      };
      const updateWorkControls = () => {
        if (workSeqEl && String(workSeqEl.value) !== String(workSeq)) {
          workSeqEl.value = String(workSeq);
        }
        if (seqDecBtn) seqDecBtn.style.opacity = workSeq <= 1 ? "0.4" : "1";
        if (seqIncBtn) seqIncBtn.style.opacity = workSeq >= 29 ? "0.4" : "1";
        if (shiftBtnsEl) {
          shiftBtnsEl.querySelectorAll("button[data-cal-shift]").forEach((btn) => {
            const s = btn.getAttribute("data-cal-shift");
            const active = s === workShift;
            btn.style.background = active ? "#0052cc" : "transparent";
            btn.style.color = active ? "#fff" : (dk ? "#cbd5e1" : "#334155");
          });
        }
      };

      const isHolidayDate = (year, monthZeroIdx, day) => {
        const mm = String(monthZeroIdx + 1).padStart(2, "0");
        const dd = String(day).padStart(2, "0");
        return FIXED_HOLIDAYS.has(`${mm}-${dd}`) || EXTRA_HOLIDAYS.has(`${year}-${mm}-${dd}`);
      };

      const getWorkSeqForDate = (year, monthZeroIdx, day) => {
        const startMs = parseUtcDateMs(anchorDate);
        const targetMs = Date.UTC(year, monthZeroIdx, day);
        let seq = clampWorkSeq(workSeq);
        if (targetMs === startMs) return seq;
        if (targetMs > startMs) {
          for (let ms = startMs + 86400000; ms <= targetMs; ms += 86400000) {
            const add = new Date(ms).getUTCDay() === 0 ? 7 : 6;
            seq += add;
            while (seq >= 30) seq = (seq - 30) + 1;
          }
        } else {
          for (let ms = startMs; ms > targetMs; ms -= 86400000) {
            const sub = new Date(ms).getUTCDay() === 0 ? 7 : 6;
            seq -= sub;
            while (seq < 1) seq += 29;
          }
        }
        return seq;
      };

      const getShiftTypeForDate = (year, monthZeroIdx, day, group) => {
        const startMs = parseUtcDateMs(anchorDate);
        const targetMs = Date.UTC(year, monthZeroIdx, day);
        const diffDays = Math.floor((targetMs - startMs) / 86400000) - (group - 1);
        const cycle12 = ((diffDays % 12) + 12) % 12;
        if (cycle12 === 0 || cycle12 === 6) return "조휴무";
        const other = workShift === "오후" ? "오전" : "오후";
        return cycle12 >= 1 && cycle12 <= 5 ? workShift : other;
      };

      const renderCalendar = () => {
        updateGroupButtons();
        updateWorkControls();
        titleEl.textContent = `${viewYear}년 ${viewMonth + 1}월`;
        const firstDay = new Date(viewYear, viewMonth, 1).getDay();
        const lastDate = new Date(viewYear, viewMonth + 1, 0).getDate();
        const prevLastDate = new Date(viewYear, viewMonth, 0).getDate();
        const totalCells = 42; // 6주 고정으로 월 변경 시 모달 높이 동일 유지
        let monthOffCount = 0;

        let html = "";
        for (let i = 0; i < totalCells; i++) {
          let cellYear = viewYear;
          let cellMonth = viewMonth;
          let dayNum = 0;
          let inMonth = true;
          const cellH = isExpanded ? 74 : 56;
          if (i < firstDay || i >= firstDay + lastDate) {
            html += `<div style="height:${cellH}px;" aria-hidden="true"></div>`;
            continue;
          }
          dayNum = i - firstDay + 1;
          const key = `${cellYear}-${String(cellMonth + 1).padStart(2, "0")}-${String(dayNum).padStart(2, "0")}`;
          const dow = i % 7;
          const isSun = dow === 0;
          const isSat = dow === 6;
          const isHol = isHolidayDate(cellYear, cellMonth, dayNum);
          const isSunOrHol = isSun || isHol;
          const isToday = key === todayKey;
          const dayGroup = getOffGroupForDate(cellYear, cellMonth, dayNum, anchorDate);
          const isGroupOff = selectedGroup > 0 && dayGroup === selectedGroup;
          const isManualOff = offDays.has(key);
          const isOff = isGroupOff || isManualOff;
          if (inMonth && isOff) monthOffCount += 1;

          const dayShift = selectedGroup > 0 ? getShiftTypeForDate(cellYear, cellMonth, dayNum, selectedGroup) : "";
          const daySeq = selectedGroup > 0 ? getWorkSeqForDate(cellYear, cellMonth, dayNum) : null;
          const isPm = selectedGroup > 0 && !isGroupOff && dayShift === "오후";

          const isTransparentBg = !isManualOff && !isGroupOff;
          const baseColor = isGroupOff
            ? "#dc2626"
            : isManualOff
            ? "#15803d"
            : isSunOrHol
            ? "#dc2626"
            : isSat
            ? (dk ? "#60a5fa" : "#2563eb")
            : (dk ? "#f8fafc" : "#0f172a");

          const bg = isManualOff
            ? "#dcfce7"
            : isGroupOff
            ? "#fee2e2"
            : "transparent";

          const isAm = selectedGroup > 0 && !isGroupOff && dayShift === "오전";
          const border = isToday
            ? "2px solid #2563eb"
            : isGroupOff || isManualOff
            ? "1px solid #000000"
            : isAm
            ? "1px solid #ffffff"
            : isPm
            ? "1px solid #38bdf8"
            : "1px solid #000000";

          let topRightHtml = "";
          let bottomHtml = "";

          if (selectedGroup > 0) {
            if (isGroupOff) {
              const seqLabel = daySeq !== null ? `[${daySeq}]` : "";
              const subOffLine = isManualOff
                ? `<div style="margin-top:auto;font-size:${isExpanded ? "10px" : "8px"};font-weight:800;color:#15803d;line-height:1.1;">지정휴</div>`
                : "";
              topRightHtml = `<span style="font-size:${isExpanded ? "10px" : "8px"};font-weight:800;color:#dc2626;letter-spacing:-0.5px;">[조휴무]</span>`;
              bottomHtml = `<div style="flex:1 1 auto;width:100%;display:flex;flex-direction:column;align-items:center;gap:1px;line-height:1.1;max-width:100%;overflow:hidden;">
                <span style="font-size:${isExpanded ? "11.5px" : "9.8px"};font-weight:900;color:#dc2626;">${seqLabel}</span>${subOffLine}
              </div>`;
            } else {
              const shiftColor = isTransparentBg && dk
                ? (isPm ? "#7dd3fc" : "#cbd5e1")
                : (isPm ? "#0369a1" : "#334155");
              topRightHtml = `<span style="font-size:${isExpanded ? "10px" : "8px"};font-weight:800;color:${shiftColor};letter-spacing:-0.5px;">[${dayShift}]</span>`;
              const inlineTags = [];
              const bottomTags = [];
              const seqLabel = daySeq !== null ? `[${daySeq}]` : "";
              const isShiftTag = !isSun && isPm && (daySeq === 1 || daySeq === 5 || daySeq === 18);
              const isLastBus =
                (!isSunOrHol && !isSat && daySeq === 28) ||
                (!isSunOrHol && isSat && daySeq === 26) ||
                (isSunOrHol && daySeq === 22) ||
                (isSun && dayShift === "오전" && daySeq === 25);
              const isTwoTrip = isSunOrHol && isPm && (daySeq === 23 || daySeq === 24 || daySeq === 25);
              const isBundle = daySeq !== null && daySeq >= 29;
              if (isShiftTag) bottomTags.push(`<span style="color:#facc15;font-weight:800;">shift</span>`);
              if (isTwoTrip) inlineTags.push(`<span style="color:#0369a1;font-weight:800;">2️⃣탕</span>`);
              if (isManualOff) bottomTags.push(`<span style="color:#15803d;font-weight:800;">지정휴</span>`);
              if (isLastBus) bottomTags.push(`<span style="color:#facc15;font-weight:800;">막차</span>`);
              if (isBundle) bottomTags.push(`<span style="color:#facc15;font-weight:800;">보따리</span>`);
              const bottomTagsHtml = bottomTags.length
                ? `<div style="margin-top:auto;display:flex;flex-wrap:wrap;align-items:center;justify-content:center;gap:2px;font-size:${isExpanded ? "9.5px" : "7.8px"};line-height:1.1;">${bottomTags.join("")}</div>`
                : "";
              bottomHtml = `<div style="flex:1 1 auto;width:100%;display:flex;flex-direction:column;align-items:center;gap:1px;max-width:100%;overflow:hidden;">
                <div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:center;gap:1px;font-size:${isExpanded ? "9.5px" : "7.8px"};line-height:1.1;">
                  <span style="font-size:${isExpanded ? "11.5px" : "9.8px"};font-weight:900;color:${isTransparentBg && dk ? "#f8fafc" : "#0f172a"};">${seqLabel}</span>${inlineTags.join("")}
                </div>
                ${bottomTagsHtml}
              </div>`;
            }
          } else {
            bottomHtml = isManualOff
              ? `<div style="flex:1 1 auto;width:100%;display:flex;flex-direction:column;align-items:center;justify-content:flex-end;"><span style="font-size:9.5px;font-weight:800;line-height:1;color:#15803d;">지정휴</span></div>`
              : `<span style="font-size:9px;font-weight:700;line-height:1;color:#64748b;">${dayGroup}조</span>`;
          }

          html += `<button type="button" data-cal-key="${key}" style="height:${cellH}px;border:${border};border-radius:8px;background:${bg};color:${baseColor};display:flex;flex-direction:column;align-items:center;justify-content:flex-start;gap:${isExpanded ? "5px" : "3px"};cursor:pointer;padding:${isExpanded ? "6px 2px 2px" : "4px 1px 2px"};font-variant-numeric:tabular-nums;opacity:1;overflow:hidden;">
            <div style="display:flex;align-items:baseline;justify-content:center;gap:2px;line-height:1.1;white-space:nowrap;">
              <span style="font-size:${isExpanded ? "14px" : "11.5px"};font-weight:${isToday || isOff ? "800" : "700"};">${dayNum}</span>${topRightHtml}
            </div>
            ${bottomHtml}
          </button>`;
        }
        gridEl.innerHTML = html;
        countEl.textContent = selectedGroup > 0
          ? `${selectedGroup}조 선택 · 이번 달 휴무 ${monthOffCount}일`
          : `전체(1~6조) · 지정휴무 ${monthOffCount}일`;
      };

      const anchorInputEl = modal.querySelector("#bm-cal-anchor");
      const anchorSaveBtn = modal.querySelector("#bm-cal-anchor-save");
      if (anchorInputEl && anchorSaveBtn) {
        anchorSaveBtn.addEventListener("click", async () => {
          const v = (anchorInputEl.value || "").trim();
          if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) {
            toast("올바른 날짜를 선택해 주세요");
            return;
          }
          anchorDate = v;
          saveOffAnchorDate(v);
          renderCalendar();
          anchorSaveBtn.disabled = true;
          try {
            await saveSharedOffAnchorDate(v);
            toast(`1조 휴무 시작일이 전체 사용자에게 적용되었습니다 (${v})`);
          } catch (e) {
            toast(`로컬 적용 완료 (서버 저장 실패: ${e?.message || "권한 확인 필요"})`);
          } finally {
            anchorSaveBtn.disabled = false;
          }
        });
      }
      fetchSharedOffAnchorDate().then((remoteDate) => {
        if (!remoteDate || !wrap.contains(modal)) return;
        if (remoteDate !== anchorDate) {
          anchorDate = remoteDate;
          if (anchorInputEl) anchorInputEl.value = remoteDate;
          renderCalendar();
        }
      });

      groupsEl.addEventListener("click", (e) => {
        const btn = e.target.closest("button[data-cal-group]");
        if (!btn) return;
        selectedGroup = Number(btn.getAttribute("data-cal-group"));
        saveOffGroup(selectedGroup);
        renderCalendar();
      });

      const setWorkSeq = (val) => {
        workSeq = clampWorkSeq(val);
        saveWorkSeq(workSeq);
        renderCalendar();
      };
      if (seqDecBtn) {
        seqDecBtn.addEventListener("click", () => setWorkSeq(workSeq - 1));
      }
      if (seqIncBtn) {
        seqIncBtn.addEventListener("click", () => setWorkSeq(workSeq + 1));
      }
      if (workSeqEl) {
        workSeqEl.addEventListener("change", () => setWorkSeq(workSeqEl.value));
        workSeqEl.addEventListener("blur", () => setWorkSeq(workSeqEl.value));
      }
      if (shiftBtnsEl) {
        shiftBtnsEl.addEventListener("click", (e) => {
          const btn = e.target.closest("button[data-cal-shift]");
          if (!btn) return;
          const nextShift = btn.getAttribute("data-cal-shift");
          if (nextShift !== "오전" && nextShift !== "오후") return;
          workShift = nextShift;
          saveWorkShift(workShift);
          renderCalendar();
        });
      }

      const shiftMonth = (delta) => {
        viewMonth += delta;
        while (viewMonth < 0) {
          viewMonth += 12;
          viewYear -= 1;
        }
        while (viewMonth > 11) {
          viewMonth -= 12;
          viewYear += 1;
        }
        renderCalendar();
      };

      const applyCalZoom = (scale) => {
        zoomScale = Math.min(2.2, Math.max(1, Number(scale) || 1));
        if (zoomScale <= 1.01) {
          zoomScale = 1;
          gridEl.style.width = "";
          gridEl.style.transform = "";
          gridEl.style.touchAction = "pan-y";
        } else {
          gridEl.style.width = `${Math.round(zoomScale * 100)}%`;
          gridEl.style.transform = "";
          gridEl.style.touchAction = "pan-x pan-y";
        }
        if (expandBtn) expandBtn.textContent = (isExpanded || zoomScale > 1.05) ? "축소" : "확대";
      };

      const getTouchDist = (t1, t2) => Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY);

      let swipeStartX = 0;
      let swipeStartY = 0;
      let swipeActive = false;
      let pinchActive = false;
      let pinchStartDist = 0;
      let pinchStartScale = 1;
      let suppressNextGridClick = false;
      const zoomTarget = gridWrapEl || gridEl;
      zoomTarget.addEventListener("touchstart", (e) => {
        if (!e.touches) return;
        if (e.touches.length === 2) {
          swipeActive = false;
          pinchActive = true;
          pinchStartDist = getTouchDist(e.touches[0], e.touches[1]);
          pinchStartScale = zoomScale;
          return;
        }
        if (e.touches.length === 1 && zoomScale <= 1.05) {
          swipeStartX = e.touches[0].clientX;
          swipeStartY = e.touches[0].clientY;
          swipeActive = true;
        }
      }, { passive: true });
      zoomTarget.addEventListener("touchmove", (e) => {
        if (!pinchActive || !e.touches || e.touches.length !== 2 || pinchStartDist <= 0) return;
        e.preventDefault();
        const dist = getTouchDist(e.touches[0], e.touches[1]);
        applyCalZoom(pinchStartScale * (dist / pinchStartDist));
      }, { passive: false });
      zoomTarget.addEventListener("touchend", (e) => {
        if (pinchActive && (!e.touches || e.touches.length < 2)) {
          pinchActive = false;
          suppressNextGridClick = true;
          setTimeout(() => { suppressNextGridClick = false; }, 250);
          return;
        }
        if (!swipeActive || !e.changedTouches || !e.changedTouches.length) return;
        swipeActive = false;
        const dx = e.changedTouches[0].clientX - swipeStartX;
        const dy = e.changedTouches[0].clientY - swipeStartY;
        if (Math.abs(dx) >= 45 && Math.abs(dx) > Math.abs(dy) * 1.2) {
          suppressNextGridClick = true;
          shiftMonth(dx < 0 ? 1 : -1);
          setTimeout(() => { suppressNextGridClick = false; }, 250);
        }
      }, { passive: true });
      zoomTarget.addEventListener("touchcancel", () => {
        swipeActive = false;
        pinchActive = false;
      }, { passive: true });

      gridEl.addEventListener("click", (e) => {
        if (suppressNextGridClick) return;
        const btn = e.target.closest("button[data-cal-key]");
        if (!btn) return;
        const key = btn.getAttribute("data-cal-key");
        if (!key) return;
        if (offDays.has(key)) offDays.delete(key);
        else offDays.add(key);
        saveOffDays(offDays, offDaysKey);
        renderCalendar();
      });

      modal.querySelector("#bm-cal-prev").addEventListener("click", () => shiftMonth(-1));
      modal.querySelector("#bm-cal-next").addEventListener("click", () => shiftMonth(1));
      if (expandBtn && cardEl) {
        expandBtn.addEventListener("click", () => {
          if (isExpanded || zoomScale > 1.05) {
            isExpanded = false;
            applyCalZoom(1);
          } else {
            isExpanded = true;
          }
          cardEl.style.maxWidth = isExpanded ? "98vw" : "420px";
          cardEl.style.width = isExpanded ? "98vw" : "100%";
          cardEl.style.maxHeight = isExpanded ? "94vh" : "";
          cardEl.style.overflowY = isExpanded ? "auto" : "hidden";
          modal.style.padding = isExpanded ? "4px" : "12px";
          expandBtn.textContent = isExpanded ? "축소" : "확대";
          renderCalendar();
        });
      }
      modal.querySelector("#bm-cal-today").addEventListener("click", () => {
        viewYear = now.getFullYear();
        viewMonth = now.getMonth();
        renderCalendar();
      });
      modal.querySelector("#bm-cal-close").addEventListener("click", closeOffCalendarModal);
      modal.addEventListener("click", (e) => {
        if (e.target === modal) closeOffCalendarModal();
      });

      wrap.appendChild(modal);
      renderCalendar();
    };

    refreshEl.addEventListener("click", openOffCalendarModal);

    wrap.querySelector("#bm-close").addEventListener("click", () => {
      closeDriverChatModal();
      closeOffCalendarModal();
      closeAdminPinModal();
      if (chatUnreadTimer) {
        clearInterval(chatUnreadTimer);
        chatUnreadTimer = null;
      }
      if (onlineHeartbeatTimer) {
        clearInterval(onlineHeartbeatTimer);
        onlineHeartbeatTimer = null;
      }
      if (onlinePollTimer) {
        clearInterval(onlinePollTimer);
        onlinePollTimer = null;
      }
      publishMyOnlineStatus(true);
      closeAdminModal();
      closeLineModal();
      closeMapModal();
      if (tableBimsTimer) {
        clearInterval(tableBimsTimer);
        tableBimsTimer = null;
      }
      if (updateCheckTimer) {
        clearInterval(updateCheckTimer);
        updateCheckTimer = null;
      }
      if (presenceHeartbeatTimer) {
        clearInterval(presenceHeartbeatTimer);
        presenceHeartbeatTimer = null;
      }
      if (onPresenceReturnRef) {
        document.removeEventListener("visibilitychange", onPresenceReturnRef);
        window.removeEventListener("focus", onPresenceReturnRef);
        window.removeEventListener("pageshow", onPresenceReturnRef);
        onPresenceReturnRef = null;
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
    const FONT_SIZE_STORE_KEY = "bm-font-size-px";
    const FONT_SIZES = [12, 13, 14, 14.5, 15.5, 16.5, 18];
    const fontDecEl = wrap.querySelector("#bm-font-dec");
    const fontIncEl = wrap.querySelector("#bm-font-inc");
    const fontValEl = wrap.querySelector("#bm-font-val");
    let fontIdx = 3; // 기본 14.5px
    try {
      const savedFs = parseFloat(localStorage.getItem(FONT_SIZE_STORE_KEY) || "");
      const foundIdx = FONT_SIZES.findIndex((s) => s === savedFs);
      if (foundIdx >= 0) fontIdx = foundIdx;
    } catch (e) {}
    const applyFontSize = (idx) => {
      fontIdx = Math.max(0, Math.min(FONT_SIZES.length - 1, idx));
      const px = FONT_SIZES[fontIdx];
      wrap.style.setProperty("--bm-font-px", `${px}px`);
      if (fontValEl) fontValEl.textContent = `${px}`;
      if (fontDecEl) fontDecEl.style.opacity = fontIdx <= 0 ? "0.4" : "1";
      if (fontIncEl) fontIncEl.style.opacity = fontIdx >= FONT_SIZES.length - 1 ? "0.4" : "1";
      try {
        localStorage.setItem(FONT_SIZE_STORE_KEY, String(px));
      } catch (e) {}
    };
    if (fontDecEl) fontDecEl.addEventListener("click", () => applyFontSize(fontIdx - 1));
    if (fontIncEl) fontIncEl.addEventListener("click", () => applyFontSize(fontIdx + 1));
    applyFontSize(fontIdx);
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
    const UPDATE_FALLBACK_URL = "https://raw.githubusercontent.com/woojiwoong/BUS_system_DB/main/AutoJS/Busanbus_Dispatch_Auto_User.user.js";
    let latestRemoteVer = "";
    let dismissedUpdateVer = "";
    let lastUpdateCheckMs = 0;
    let isCheckingUpdate = false;
    let updateCheckTimer = null;

    const showUpdateBanner = (remoteVer, curVer) => {
      if (!updateBannerEl || !updateTextEl) return;
      updateTextEl.textContent = `새 버전 Ver ${remoteVer} 업데이트 가능 (현재 Ver ${curVer})`;
      updateBannerEl.style.setProperty("display", "flex", "important");
    };

    const hideUpdateBanner = () => {
      if (!updateBannerEl) return;
      updateBannerEl.style.setProperty("display", "none", "important");
    };

    const fetchTextWithFallback = async (baseUrl) => {
      const sep = baseUrl.includes("?") ? "&" : "?";
      const url = `${baseUrl}${sep}t=${Date.now()}`;
      let lastErr = null;
      try {
        return await gmGetText(url);
      } catch (e) {
        lastErr = e;
      }
      if (typeof fetch === "function") {
        try {
          const resp = await fetch(url, { cache: "no-store", mode: "cors" });
          if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
          return await resp.text();
        } catch (e) {
          lastErr = e;
        }
      }
      throw lastErr || new Error("스크립트 조회 실패");
    };

    const parseRemoteVersion = (text) => {
      const m = String(text || "").match(/^\s*\/\/\s*@version\s+([^\s]+)/m);
      return m && m[1] ? m[1].trim() : "";
    };

    const checkScriptUpdate = async (manual = false) => {
      if (!UPDATE_SCRIPT_URL || !updateBannerEl || !updateTextEl) return;
      if (isCheckingUpdate) return;
      isCheckingUpdate = true;
      lastUpdateCheckMs = Date.now();
      if (manual) toast("업데이트 확인 중…");
      try {
        const curVer = getScriptVersion();
        const sources = [UPDATE_SCRIPT_URL, UPDATE_FALLBACK_URL];
        let bestRemoteVer = "";
        let fetchedAny = false;
        let lastErr = null;

        for (const src of sources) {
          try {
            const text = await fetchTextWithFallback(src);
            const rv = parseRemoteVersion(text);
            if (!rv) continue;
            fetchedAny = true;
            if (!bestRemoteVer || compareVersions(rv, bestRemoteVer) > 0) {
              bestRemoteVer = rv;
            }
            if (compareVersions(rv, curVer) > 0) break;
          } catch (e) {
            lastErr = e;
          }
        }

        if (!fetchedAny) {
          throw lastErr || new Error("서버 버전 정보를 읽지 못했습니다");
        }

        if (compareVersions(bestRemoteVer, curVer) > 0) {
          latestRemoteVer = bestRemoteVer;
          if (manual || dismissedUpdateVer !== bestRemoteVer) {
            showUpdateBanner(bestRemoteVer, curVer);
          }
          if (manual) toast(`새 버전 Ver ${bestRemoteVer} 발견`);
        } else {
          hideUpdateBanner();
          if (manual) toast(`최신 버전입니다 (Ver ${curVer})`);
        }
      } catch (e) {
        try { console.warn("[BM] 업데이트 확인 실패:", e); } catch (_) {}
        if (manual) {
          toast(`업데이트 확인 실패: ${(e && e.message) ? e.message : "네트워크 오류"}`);
        }
      } finally {
        isCheckingUpdate = false;
      }
    };

    if (updateBtnEl) {
      updateBtnEl.addEventListener("click", () => {
        const v = latestRemoteVer || String(Date.now());
        const sep = UPDATE_SCRIPT_URL.includes("?") ? "&" : "?";
        const url = `${UPDATE_SCRIPT_URL}${sep}v=${encodeURIComponent(v)}`;
        const win = window.open(url, "_blank", "noopener,noreferrer");
        if (!win) {
          toast("업데이트 페이지로 이동합니다");
          window.location.href = url;
        }
      });
    }

    if (updateCloseEl) {
      updateCloseEl.addEventListener("click", () => {
        dismissedUpdateVer = latestRemoteVer || dismissedUpdateVer;
        hideUpdateBanner();
      });
    }

    if (verEl) {
      verEl.addEventListener("click", () => checkScriptUpdate(true));
    }

    onPresenceReturnRef = () => {
      if (document.visibilityState && document.visibilityState !== "visible") return;
      if (!document.getElementById(OVERLAY_ID)) return;
      recordCurrentPresence(true, true);
      refreshChatUnreadCounts();
      publishMyOnlineStatus(false);
      refreshOnlineStatuses();
      if (Date.now() - lastUpdateCheckMs >= 60000) {
        checkScriptUpdate(false);
      }
    };
    document.addEventListener("visibilitychange", onPresenceReturnRef);
    window.addEventListener("focus", onPresenceReturnRef);
    window.addEventListener("pageshow", onPresenceReturnRef);
    presenceHeartbeatTimer = setInterval(() => {
      if (!document.getElementById(OVERLAY_ID)) {
        clearInterval(presenceHeartbeatTimer);
        presenceHeartbeatTimer = null;
        if (onPresenceReturnRef) {
          document.removeEventListener("visibilitychange", onPresenceReturnRef);
          window.removeEventListener("focus", onPresenceReturnRef);
          window.removeEventListener("pageshow", onPresenceReturnRef);
          onPresenceReturnRef = null;
        }
        return;
      }
      recordCurrentPresence(true, true);
    }, PRESENCE_HEARTBEAT_MS);

    recordCurrentPresence(true, true);
    applyTheme(theme);
    startAuto(); // 실시간 갱신 자동 시작
    startTableBimsPolling(); // 메인 테이블 정류소/상·하행 자동 갱신
    startChatUnreadPolling(); // 승무원 1:1 채팅 안 읽음 배지 확인
    startOnlineStatusPolling(); // 승무원 실시간 접속 중(초록 점) 표시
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
    } else if (!hasGrid) {
      if (findSitePasswordInput(document)) {
        if (lastPresenceEntry) {
          sendPresenceLeave("logout", true);
        }
        if (isOpen) {
          const closeBtn = document.querySelector(`#${OVERLAY_ID} #bm-close`);
          if (closeBtn) closeBtn.click();
          else document.getElementById(OVERLAY_ID)?.remove();
          dismissed = false;
        }
      }
      if (!isOpen) removeFab();
    }
  }, 1500);
})();