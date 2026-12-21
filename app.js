/* AI 비서실 대시보드 (GitHub Pages 정적 사이트)
 * - Google 로그인 게이트(GIS) → 세션 토큰은 sessionStorage에만 저장
 * - 탭 1: 비서실 지시 (대상 선택 → 1회 질문, 25초 폴링, 화면에 뜨면 즉시 ack)
 * - 탭 2: 에이전트 채팅방 (28초마다 피드 동기화, 3인 말풍선, 회의 n/N 배지)
 * - 비밀값 없음: config.js에는 GOOGLE_CLIENT_ID · RELAY_BASE_URL 공개 값만
 */
(() => {
  "use strict";

  const CONFIG = window.AI_OFFICE_CONFIG || {};
  const RELAY_BASE = String(CONFIG.RELAY_BASE_URL || "").trim().replace(/\/+$/, "");
  const GOOGLE_CLIENT_ID = String(CONFIG.GOOGLE_CLIENT_ID || "").trim();

  const KEYS = {
    token: "ai_office_session_token",
    user: "ai_office_user",
    directiveTarget: "ai_office_directive_target",
    roomMode: "ai_office_room_mode",
    meetingTurns: "ai_office_meeting_turns",
    directTarget: "ai_office_room_direct_target",
  };
  const DIRECT_POLL_MS = 25000;
  const ROOM_POLL_MS = 28000;
  const TURN_OPTIONS = [4, 6, 8];

  const AI = {
    pickle: { name: "피클AI", avatar: "🥒", cls: "pickle" },
    muse: { name: "메타 뮤즈", avatar: "🎨", cls: "muse" },
  };

  const storage = {
    get(key) {
      try { return sessionStorage.getItem(key); } catch (_) { return null; }
    },
    set(key, value) {
      try { sessionStorage.setItem(key, value); } catch (_) { /* 저장 불가 시 무시 */ }
    },
    remove(key) {
      try { sessionStorage.removeItem(key); } catch (_) { /* 무시 */ }
    },
  };

  function parseUser(raw) {
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed.email === "string") return parsed;
    } catch (_) { /* 무시 */ }
    return null;
  }

  function isPlaceholder(value) {
    return !value || value.includes("YOUR_");
  }

  function configIsReady() {
    return !isPlaceholder(GOOGLE_CLIENT_ID) && !isPlaceholder(RELAY_BASE);
  }

  const storedTurns = Number(storage.get(KEYS.meetingTurns));
  const state = {
    token: storage.get(KEYS.token) || "",
    user: parseUser(storage.get(KEYS.user)),
    activeTab: "directive",
    directiveTarget: storage.get(KEYS.directiveTarget) === "pickle" ? "pickle" : "muse",
    roomMode: storage.get(KEYS.roomMode) === "meeting" ? "meeting" : "direct",
    meetingTurns: TURN_OPTIONS.includes(storedTurns) ? storedTurns : 4,
    directTarget: storage.get(KEYS.directTarget) === "pickle" ? "pickle" : "muse",
    feed: [],
    feedLoaded: false,
    ackInFlight: new Set(),
    hiddenIds: new Set(),
    cleanupApplied: false,
    forceScroll: false,
    timers: { directive: null, room: null },
    feedInFlight: false,
    googleInitialized: false,
  };

  const ui = {};

  class ApiError extends Error {
    constructor(status, message) {
      super(message);
      this.name = "ApiError";
      this.status = status;
    }
  }

  // ------------------------------------------------------------------ //
  // DOM helpers
  // ------------------------------------------------------------------ //
  const $ = (id) => document.getElementById(id);

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function showNotice(node, text) {
    if (!node) return;
    node.textContent = text;
    node.hidden = false;
  }

  function hideNotice(node) {
    if (!node) return;
    node.hidden = true;
    node.textContent = "";
  }

  function cacheUi() {
    ui.loginScreen = $("login-screen");
    ui.mainScreen = $("main-screen");
    ui.googleButton = $("google-button");
    ui.loginNotice = $("login-notice");
    ui.userEmail = $("user-email");
    ui.logoutBtn = $("logout-btn");
    ui.tabDirective = $("tab-directive");
    ui.tabRoom = $("tab-room");
    ui.panelDirective = $("panel-directive");
    ui.panelRoom = $("panel-room");
    ui.directiveTargetPills = $("directive-target-pills");
    ui.directiveForm = $("directive-form");
    ui.directiveInput = $("directive-input");
    ui.directiveSend = $("directive-send");
    ui.directiveNotice = $("directive-notice");
    ui.directiveList = $("directive-list");
    ui.directiveEmpty = $("directive-empty");
    ui.roomFeed = $("room-feed");
    ui.roomEmpty = $("room-empty");
    ui.roomCleanupNote = $("room-cleanup-note");
    ui.roomStatus = $("room-status");
    ui.roomNotice = $("room-notice");
    ui.modeDirect = $("mode-direct");
    ui.modeMeeting = $("mode-meeting");
    ui.meetingPillsRow = $("meeting-pills-row");
    ui.directTargetRow = $("direct-target-row");
    ui.modeHint = $("mode-hint");
    ui.roomForm = $("room-form");
    ui.roomInput = $("room-input");
    ui.roomSend = $("room-send");
    ui.tidyBtn = $("tidy-btn");
    ui.undoBtn = $("undo-btn");
    ui.turnPills = Array.from(document.querySelectorAll(".turn-pill"));
    ui.directTargetPills = ui.directTargetRow;
  }

  // ------------------------------------------------------------------ //
  // API
  // ------------------------------------------------------------------ //
  async function api(path, options = {}) {
    const { method = "GET", body, auth = true } = options;
    const headers = { Accept: "application/json" };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (auth && state.token) headers.Authorization = `Bearer ${state.token}`;

    let response;
    try {
      response = await fetch(RELAY_BASE + path, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
    } catch (_) {
      throw new ApiError(0, "서버에 연결할 수 없어요. 잠시 뒤 다시 시도해 주세요.");
    }

    let data = null;
    try { data = await response.json(); } catch (_) { /* JSON 아님 */ }

    if (response.status === 401 && auth) {
      logout("로그인이 만료됐어요. 다시 로그인해 주세요.");
      throw new ApiError(401, "로그인이 만료됐어요.");
    }
    if (!response.ok) {
      let detail = "";
      if (data && typeof data.detail === "string") detail = data.detail;
      else if (data && data.detail) detail = JSON.stringify(data.detail);
      if (response.status === 429) {
        const retry = response.headers.get("Retry-After");
        detail = retry
          ? `요청이 너무 많아요. ${retry}초 뒤에 다시 시도해 주세요.`
          : "요청이 너무 많아요. 잠시 뒤 다시 시도해 주세요.";
      }
      throw new ApiError(response.status, detail || `요청에 실패했어요 (${response.status})`);
    }
    return data;
  }

  // ------------------------------------------------------------------ //
  // 포맷 helpers
  // ------------------------------------------------------------------ //
  function formatTime(iso) {
    if (!iso) return "";
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return "";
    const now = new Date();
    const time = date.toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit" });
    if (date.toDateString() === now.toDateString()) return time;
    return `${date.getMonth() + 1}/${date.getDate()} ${time}`;
  }

  function sourceInfo(item) {
    return item && item.source === "pickle" ? AI.pickle : AI.muse;
  }

  function isMeetingItem(item) {
    return Boolean(item && item.meeting_id);
  }

  // 1턴 머리말([자동 회의 n/m] 주제:)을 떼고 주제 원문만 남긴다.
  function stripMeetingHeader(message, topic) {
    const text = String(message || "");
    const match = text.match(/^\s*\[자동\s*회의\s*\d+\s*\/\s*\d+\]\s*주제\s*:\s*/);
    if (!match) return text;
    const rest = text.slice(match[0].length).trim();
    return rest || String(topic || "");
  }

  function meetingBadgeEl(item) {
    if (!isMeetingItem(item)) return null;
    return el("span", "meeting-badge", `회의 ${item.turn_index}/${item.max_turns}`);
  }

  function buildMeRow(text, badgeEl) {
    const row = el("div", "msg-row me");
    row.appendChild(el("div", "avatar me", "🙂"));
    const col = el("div", "bubble-col");
    const meta = el("div", "msg-meta");
    meta.appendChild(el("span", "name me", "나"));
    if (badgeEl) meta.appendChild(badgeEl);
    col.appendChild(meta);
    col.appendChild(el("div", "bubble bubble-me", text));
    row.appendChild(col);
    return row;
  }

  function buildAiRow(item, info, replyText, pending) {
    const row = el("div", `msg-row ai ${info.cls}`);
    row.appendChild(el("div", `avatar ${info.cls}`, info.avatar));
    const col = el("div", "bubble-col");
    const meta = el("div", "msg-meta");
    meta.appendChild(el("span", `name ${info.cls}`, info.name));
    const badge = meetingBadgeEl(item);
    if (badge) meta.appendChild(badge);
    col.appendChild(meta);
    if (pending) {
      const bubble = el("div", `bubble bubble-${info.cls} bubble-typing`);
      const dots = el("span", "typing-dots");
      dots.append(el("i"), el("i"), el("i"));
      bubble.append(dots, el("span", "", "답변 작성 중"));
      col.appendChild(bubble);
    } else {
      col.appendChild(el("div", `bubble bubble-${info.cls}`, replyText));
    }
    row.appendChild(col);
    return row;
  }

  // ------------------------------------------------------------------ //
  // 렌더: 에이전트 채팅방
  // ------------------------------------------------------------------ //
  function renderRoom() {
    const feedEl = ui.roomFeed;
    const roomVisible = state.activeTab === "room" && !ui.panelRoom.hidden;
    const wasNearBottom =
      roomVisible && feedEl.scrollHeight - feedEl.scrollTop - feedEl.clientHeight < 100;
    feedEl.replaceChildren();

    let visibleCount = 0;
    let hiddenCount = 0;

    for (const item of state.feed) {
      if (!item || !item.id) continue;
      if (state.hiddenIds.has(item.id)) {
        hiddenCount += 1;
        continue;
      }
      visibleCount += 1;

      const info = sourceInfo(item);
      const meeting = isMeetingItem(item);
      const turn = Number(item.turn_index || 1);
      const isRelayTurn = meeting && turn >= 2;

      if (isRelayTurn) {
        // 2턴 이후 중계문은 노란 말풍선 대신 가운데 한 줄 배지로 접는다.
        const pending = item.status === "pending";
        const label = pending
          ? `🤝 회의 ${turn}/${item.max_turns} · ${info.name}에게 전달 중`
          : `🤝 회의 ${turn}/${item.max_turns} · ${info.name} 답변 도착`;
        feedEl.appendChild(el("div", "relay-badge", label));
      } else {
        // 1턴/1회 질문: 내 노란 말풍선(1턴 머리말은 떼고 주제 원문만)
        const text =
          meeting && turn === 1
            ? stripMeetingHeader(item.message, item.topic)
            : item.message;
        const badge = meeting ? el("span", "meeting-badge", `회의 ${turn}/${item.max_turns}`) : null;
        feedEl.appendChild(buildMeRow(text, badge));
      }

      if (item.status === "done" && typeof item.reply === "string" && item.reply.trim()) {
        feedEl.appendChild(buildAiRow(item, info, item.reply, false));
      } else if (item.status === "pending") {
        feedEl.appendChild(buildAiRow(item, info, "", true));
      }
    }

    const empty = visibleCount === 0;
    ui.roomEmpty.hidden = !empty || state.cleanupApplied;
    ui.roomCleanupNote.hidden = !(state.cleanupApplied && hiddenCount > 0);
    ui.undoBtn.disabled = !state.cleanupApplied;

    updateRoomStatus();

    if (state.forceScroll || (visibleCount > 0 && wasNearBottom)) {
      state.forceScroll = false;
      feedEl.scrollTop = feedEl.scrollHeight;
    }
  }

  function updateRoomStatus() {
    const statusEl = ui.roomStatus;
    if (!state.feedLoaded) {
      statusEl.textContent = "대화를 불러오는 중…";
      statusEl.classList.remove("is-waiting");
      return;
    }
    const pending = state.feed
      .filter((item) => item && item.status === "pending")
      .sort((a, b) => String(a.created_at || "").localeCompare(String(b.created_at || "")));
    if (pending.length === 0) {
      statusEl.textContent = "☕ 기다리는 답변이 없어요.";
      statusEl.classList.remove("is-waiting");
      return;
    }
    const item = pending[0];
    const info = sourceInfo(item);
    const meetingPart = isMeetingItem(item)
      ? ` · 회의 ${item.turn_index}/${item.max_turns}`
      : "";
    statusEl.textContent = `⏳ 다음 답변을 기다려요${meetingPart} · ${info.name}`;
    statusEl.classList.add("is-waiting");
  }

  // ------------------------------------------------------------------ //
  // 렌더: 비서실 지시 (1회 질문 목록 + 화면에 띄우면 즉시 ack)
  // ------------------------------------------------------------------ //
  function buildDirectiveCard(item) {
    const info = sourceInfo(item);
    const card = el("article", `directive-card ${item.status}`);

    const head = el("div", "directive-head");
    head.appendChild(el("span", `target-chip ${info.cls}`, `${info.avatar} ${info.name}`));
    const timeEl = el("time", "", formatTime(item.created_at));
    timeEl.dateTime = item.created_at || "";
    head.appendChild(timeEl);
    head.appendChild(
      el(
        "span",
        `status-badge ${item.status}`,
        item.status === "done" ? "답변 도착" : "답변을 기다려요"
      )
    );
    card.appendChild(head);

    card.appendChild(buildMeRow(item.message, null));
    if (item.status === "done" && typeof item.reply === "string" && item.reply.trim()) {
      card.appendChild(buildAiRow(item, info, item.reply, false));
    } else {
      card.appendChild(buildAiRow(item, info, "", true));
    }
    return card;
  }

  function renderDirectives() {
    const directives = state.feed
      .filter((item) => item && item.id && !item.meeting_id)
      .sort((a, b) => String(b.created_at || "").localeCompare(String(a.created_at || "")));

    ui.directiveList.replaceChildren();
    for (const item of directives) {
      ui.directiveList.appendChild(buildDirectiveCard(item));
    }
    ui.directiveEmpty.hidden = directives.length > 0 || !state.feedLoaded;

    // 탭이 화면에 보이고 답변이 렌더된 순간, 아직 ack 안 된 항목을 즉시 ack
    if (state.activeTab === "directive" && !ui.panelDirective.hidden) {
      for (const item of directives) {
        if (item.status === "done" && !item.acked && !state.ackInFlight.has(item.id)) {
          ackItem(item);
        }
      }
    }
  }

  async function ackItem(item) {
    state.ackInFlight.add(item.id);
    try {
      await api("/api/muse-chat/ack", { method: "POST", body: { id: item.id } });
      item.acked = true;
    } catch (_) {
      // 401은 api()가 로그아웃 처리. 그 외 오류는 다음 폴링 때 다시 시도한다.
    } finally {
      state.ackInFlight.delete(item.id);
    }
  }

  // ------------------------------------------------------------------ //
  // 피드 동기화 · 폴링
  // ------------------------------------------------------------------ //
  async function refreshFeed() {
    if (!state.token || state.feedInFlight) return;
    state.feedInFlight = true;
    try {
      const data = await api("/api/agent-chat/feed");
      const items = Array.isArray(data && data.items) ? data.items : [];
      items.sort((a, b) =>
        String(a.created_at || "").localeCompare(String(b.created_at || ""))
      );
      state.feed = items;
      state.feedLoaded = true;
      hideNotice(ui.roomNotice);
      hideNotice(ui.directiveNotice);
      renderRoom();
      renderDirectives();
    } catch (err) {
      if (err && err.status !== 401) {
        showNotice(
          state.activeTab === "directive" ? ui.directiveNotice : ui.roomNotice,
          err.message
        );
      }
    } finally {
      state.feedInFlight = false;
    }
  }

  function stopPolling() {
    if (state.timers.directive) clearInterval(state.timers.directive);
    if (state.timers.room) clearInterval(state.timers.room);
    state.timers.directive = null;
    state.timers.room = null;
  }

  function startPolling() {
    stopPolling();
    // 비서실 지시: 25초 폴링
    state.timers.directive = setInterval(() => {
      if (document.visibilityState === "visible" && state.activeTab === "directive") {
        refreshFeed();
      }
    }, DIRECT_POLL_MS);
    // 에이전트 채팅방: 28초마다 피드 동기화
    state.timers.room = setInterval(() => {
      if (document.visibilityState === "visible" && state.activeTab === "room") {
        refreshFeed();
      }
    }, ROOM_POLL_MS);
  }

  // ------------------------------------------------------------------ //
  // 탭 · 모드 전환
  // ------------------------------------------------------------------ //
  function switchTab(name) {
    if (name !== "directive" && name !== "room") return;
    state.activeTab = name;
    const directive = name === "directive";

    ui.tabDirective.classList.toggle("is-active", directive);
    ui.tabDirective.setAttribute("aria-selected", String(directive));
    ui.tabRoom.classList.toggle("is-active", !directive);
    ui.tabRoom.setAttribute("aria-selected", String(!directive));
    ui.panelDirective.hidden = !directive;
    ui.panelRoom.hidden = directive;

    if (directive) {
      renderDirectives();
      if (state.token) refreshFeed();
    } else {
      // 방을 열면 최신 대화가 보이도록 맨 아래로 스크롤
      state.forceScroll = true;
      renderRoom();
      if (state.token) refreshFeed();
    }
  }

  function applyDirectiveTargetUI() {
    ui.directiveTargetPills.querySelectorAll("[data-target]").forEach((btn) => {
      btn.setAttribute("aria-pressed", String(btn.dataset.target === state.directiveTarget));
    });
    const name = state.directiveTarget === "pickle" ? "피클AI" : "메타 뮤즈";
    ui.directiveInput.placeholder = `${name}에게 1회 질문을 입력하세요`;
  }

  function applyRoomModeUI() {
    const meeting = state.roomMode === "meeting";
    ui.modeDirect.classList.toggle("is-active", !meeting);
    ui.modeDirect.setAttribute("aria-pressed", String(!meeting));
    ui.modeMeeting.classList.toggle("is-active", meeting);
    ui.modeMeeting.setAttribute("aria-pressed", String(meeting));

    ui.meetingPillsRow.hidden = !meeting;
    ui.directTargetRow.hidden = meeting;
    ui.turnPills.forEach((btn) => {
      btn.setAttribute("aria-pressed", String(Number(btn.dataset.turns) === state.meetingTurns));
    });
    ui.directTargetPills.querySelectorAll("[data-direct-target]").forEach((btn) => {
      btn.setAttribute("aria-pressed", String(btn.dataset.directTarget === state.directTarget));
    });

    if (meeting) {
      ui.roomInput.placeholder = `자동 회의 주제를 입력하세요 (${state.meetingTurns}턴)`;
      const minutes = Math.round(state.meetingTurns * 2.5);
      ui.modeHint.textContent = `메타 뮤즈가 시작해 피클AI와 번갈아 답해요 · ${state.meetingTurns}턴이면 약 ${minutes}분 걸려요.`;
    } else {
      const name = state.directTarget === "pickle" ? "피클AI" : "메타 뮤즈";
      ui.roomInput.placeholder = `${name}에게 1회 질문을 입력하세요`;
      ui.modeHint.textContent = "한 번만 답하고 끝나요. 받는 AI를 골라 주세요.";
    }
  }

  // ------------------------------------------------------------------ //
  // 보내기
  // ------------------------------------------------------------------ //
  function setBusy(button, busy) {
    if (busy) {
      button.dataset.label = button.dataset.label || button.textContent;
      button.textContent = "보내는 중";
      button.disabled = true;
    } else {
      button.textContent = button.dataset.label || button.textContent;
      button.disabled = false;
    }
  }

  async function handleDirectiveSend(event) {
    event.preventDefault();
    const message = ui.directiveInput.value.trim();
    if (!message || !state.token) return;
    setBusy(ui.directiveSend, true);
    hideNotice(ui.directiveNotice);
    try {
      await api("/api/muse-chat/send", {
        method: "POST",
        body: { message, meeting_turns: 1, target: state.directiveTarget },
      });
      ui.directiveInput.value = "";
      autoGrow(ui.directiveInput);
      await refreshFeed();
    } catch (err) {
      if (err && err.status !== 401) showNotice(ui.directiveNotice, err.message);
    } finally {
      setBusy(ui.directiveSend, false);
    }
  }

  async function handleRoomSend(event) {
    event.preventDefault();
    const message = ui.roomInput.value.trim();
    if (!message || !state.token) return;
    setBusy(ui.roomSend, true);
    hideNotice(ui.roomNotice);
    const meeting = state.roomMode === "meeting";
    const body = meeting
      ? { message, meeting_turns: state.meetingTurns, target: "muse" }
      : { message, meeting_turns: 1, target: state.directTarget };
    try {
      await api("/api/muse-chat/send", { method: "POST", body });
      ui.roomInput.value = "";
      autoGrow(ui.roomInput);
      state.forceScroll = true;
      await refreshFeed();
    } catch (err) {
      if (err && err.status !== 401) showNotice(ui.roomNotice, err.message);
    } finally {
      setBusy(ui.roomSend, false);
    }
  }

  function autoGrow(textarea) {
    textarea.style.height = "auto";
    textarea.style.height = `${Math.min(textarea.scrollHeight, 120)}px`;
  }

  function autoSubmitOnEnter(textarea, form) {
    textarea.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
        event.preventDefault();
        if (textarea.value.trim()) form.requestSubmit();
      }
    });
    textarea.addEventListener("input", () => autoGrow(textarea));
  }

  // ------------------------------------------------------------------ //
  // 정리 · 되돌리기 (화면에서만 — 서버 기록 불변)
  // ------------------------------------------------------------------ //
  function tidyFeed() {
    state.hiddenIds = new Set(state.feed.map((item) => item && item.id).filter(Boolean));
    state.cleanupApplied = state.hiddenIds.size > 0;
    renderRoom();
  }

  function undoTidy() {
    state.hiddenIds.clear();
    state.cleanupApplied = false;
    state.forceScroll = true;
    renderRoom();
  }

  // ------------------------------------------------------------------ //
  // 로그인 게이트 (Google Identity Services)
  // ------------------------------------------------------------------ //
  function onGoogleCredential(response) {
    hideNotice(ui.loginNotice);
    api("/api/auth/google", {
      method: "POST",
      body: { credential: response.credential },
      auth: false,
    })
      .then((data) => {
        if (!data || typeof data.token !== "string") {
          throw new ApiError(500, "로그인 응답이 올바르지 않아요.");
        }
        state.token = data.token;
        state.user = { email: data.email || "", name: data.name || "" };
        storage.set(KEYS.token, data.token);
        storage.set(KEYS.user, JSON.stringify(state.user));
        enterMain();
      })
      .catch((err) => {
        const message =
          err && err.status === 403
            ? err.message || "허용된 Google 계정이 아니에요."
            : err && err.status === 401
              ? err.message
              : "로그인에 실패했어요. 다시 시도해 주세요.";
        showNotice(ui.loginNotice, message);
      });
  }

  function initGoogleButton() {
    if (!configIsReady()) {
      showNotice(
        ui.loginNotice,
        "config.js에 GOOGLE_CLIENT_ID와 RELAY_BASE_URL 두 값을 채우면 로그인 버튼이 나타나요."
      );
      return;
    }
    if (!(window.google && window.google.accounts && window.google.accounts.id)) return;
    try {
      if (!state.googleInitialized) {
        window.google.accounts.id.initialize({
          client_id: GOOGLE_CLIENT_ID,
          callback: onGoogleCredential,
          auto_select: false,
          cancel_on_tap_outside: true,
        });
        state.googleInitialized = true;
      }
      ui.googleButton.replaceChildren();
      window.google.accounts.id.renderButton(ui.googleButton, {
        type: "standard",
        theme: "outline",
        size: "large",
        text: "signin_with",
        shape: "pill",
        logo_alignment: "left",
        locale: "ko",
      });
    } catch (_) {
      showNotice(ui.loginNotice, "Google 로그인 버튼을 초기화하지 못했어요. 새로고침해 주세요.");
    }
  }

  function waitForGoogleScript() {
    let attempts = 0;
    const timer = setInterval(() => {
      attempts += 1;
      const loaded = Boolean(window.google && window.google.accounts && window.google.accounts.id);
      if (loaded) {
        clearInterval(timer);
        if (!ui.loginScreen.hidden) initGoogleButton();
      } else if (attempts > 150) {
        clearInterval(timer);
        if (!ui.loginScreen.hidden && configIsReady()) {
          showNotice(
            ui.loginNotice,
            "Google 로그인 스크립트를 불러오지 못했어요. 새로고침하거나 네트워크를 확인해 주세요."
          );
        }
      }
    }, 100);
  }

  // ------------------------------------------------------------------ //
  // 화면 전환
  // ------------------------------------------------------------------ //
  function showLogin(noticeText) {
    stopPolling();
    ui.mainScreen.hidden = true;
    ui.loginScreen.hidden = false;
    if (noticeText) showNotice(ui.loginNotice, noticeText);
    else hideNotice(ui.loginNotice);
    initGoogleButton();
  }

  function enterMain() {
    ui.loginScreen.hidden = true;
    ui.mainScreen.hidden = false;
    ui.userEmail.textContent = state.user && state.user.email ? state.user.email : "";
    applyDirectiveTargetUI();
    applyRoomModeUI();
    switchTab(state.activeTab);
    startPolling();
  }

  function logout(noticeText) {
    state.token = "";
    state.user = null;
    state.feed = [];
    state.feedLoaded = false;
    state.hiddenIds = new Set();
    state.cleanupApplied = false;
    state.ackInFlight.clear();
    state.forceScroll = false;
    storage.remove(KEYS.token);
    storage.remove(KEYS.user);
    ui.roomFeed.replaceChildren();
    ui.directiveList.replaceChildren();
    ui.roomEmpty.hidden = false;
    ui.roomCleanupNote.hidden = true;
    ui.directiveEmpty.hidden = false;
    ui.undoBtn.disabled = true;
    ui.userEmail.textContent = "";
    ui.roomStatus.textContent = "대화를 불러오는 중…";
    ui.roomStatus.classList.remove("is-waiting");
    showLogin(noticeText || "");
  }

  // ------------------------------------------------------------------ //
  // 이벤트 · 시작
  // ------------------------------------------------------------------ //
  function bindEvents() {
    ui.tabDirective.addEventListener("click", () => switchTab("directive"));
    ui.tabRoom.addEventListener("click", () => switchTab("room"));
    ui.logoutBtn.addEventListener("click", () => logout(""));

    ui.directiveForm.addEventListener("submit", handleDirectiveSend);
    ui.roomForm.addEventListener("submit", handleRoomSend);
    autoSubmitOnEnter(ui.directiveInput, ui.directiveForm);
    autoSubmitOnEnter(ui.roomInput, ui.roomForm);

    ui.directiveTargetPills.addEventListener("click", (event) => {
      const btn = event.target.closest("[data-target]");
      if (!btn) return;
      state.directiveTarget = btn.dataset.target === "pickle" ? "pickle" : "muse";
      storage.set(KEYS.directiveTarget, state.directiveTarget);
      applyDirectiveTargetUI();
    });

    ui.modeDirect.addEventListener("click", () => {
      state.roomMode = "direct";
      storage.set(KEYS.roomMode, "direct");
      applyRoomModeUI();
      ui.roomInput.focus();
    });
    ui.modeMeeting.addEventListener("click", () => {
      state.roomMode = "meeting";
      storage.set(KEYS.roomMode, "meeting");
      applyRoomModeUI();
      ui.roomInput.focus();
    });

    ui.turnPills.forEach((btn) => {
      btn.addEventListener("click", () => {
        const turns = Number(btn.dataset.turns);
        if (!TURN_OPTIONS.includes(turns)) return;
        state.meetingTurns = turns;
        storage.set(KEYS.meetingTurns, String(turns));
        applyRoomModeUI();
      });
    });

    ui.directTargetPills.querySelectorAll("[data-direct-target]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.directTarget = btn.dataset.directTarget === "pickle" ? "pickle" : "muse";
        storage.set(KEYS.directTarget, state.directTarget);
        applyRoomModeUI();
      });
    });

    ui.tidyBtn.addEventListener("click", tidyFeed);
    ui.undoBtn.addEventListener("click", undoTidy);

    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible" && state.token) refreshFeed();
    });
  }

  function boot() {
    cacheUi();
    bindEvents();
    applyDirectiveTargetUI();
    applyRoomModeUI();

    if (!configIsReady()) {
      showLogin("");
      ui.tabDirective.setAttribute("aria-selected", "true");
      return;
    }
    if (state.token) {
      enterMain();
    } else {
      showLogin("");
    }
    waitForGoogleScript();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();
