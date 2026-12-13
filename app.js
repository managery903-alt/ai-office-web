(function () {
  const cfg = window.AI_OFFICE_CONFIG;
  const $ = (id) => document.getElementById(id);
  let mode = sessionStorage.getItem("mode") || "single";
  let turns = parseInt(sessionStorage.getItem("turns") || "4", 10);
  const shownReplies = new Set();

  function token() { return sessionStorage.getItem("session_token"); }

  function showLogin(msg) {
    sessionStorage.removeItem("session_token");
    $("app-screen").classList.add("hidden");
    $("login-screen").classList.remove("hidden");
    if (msg) $("login-error").textContent = msg;
  }

  function showApp() {
    $("login-screen").classList.add("hidden");
    $("app-screen").classList.remove("hidden");
  }

  async function api(path, opts) {
    opts = opts || {};
    opts.headers = Object.assign({ "Content-Type": "application/json" }, opts.headers || {});
    if (token()) opts.headers["Authorization"] = "Bearer " + token();
    const res = await fetch(cfg.RELAY_URL + path, opts);
    if (res.status === 401) { showLogin("로그인이 만료됐어. 다시 로그인해줘."); throw new Error("401"); }
    if (!res.ok) throw new Error(String(res.status));
    return res.json();
  }

  // ---------- Google 로그인 ----------
  window.onGoogleCredential = async function (resp) {
    try {
      const data = await api("/api/auth/google", {
        method: "POST",
        body: JSON.stringify({ id_token: resp.credential }),
      });
      sessionStorage.setItem("session_token", data.session_token);
      showApp();
      pollReplies();
      pollFeed();
    } catch (e) {
      showLogin("로그인에 실패했어. 허용된 계정인지 확인해줘.");
    }
  };

  function initGoogle() {
    if (!window.google || !google.accounts) { setTimeout(initGoogle, 300); return; }
    google.accounts.id.initialize({
      client_id: cfg.GOOGLE_CLIENT_ID,
      callback: window.onGoogleCredential,
    });
    google.accounts.id.renderButton($("google-btn"), { theme: "outline", size: "large" });
  }

  // ---------- 탭 ----------
  function setTab(which) {
    $("tab-office").classList.toggle("active", which === "office");
    $("tab-room").classList.toggle("active", which === "room");
    $("panel-office").classList.toggle("hidden", which !== "office");
    $("panel-room").classList.toggle("hidden", which !== "room");
  }
  $("tab-office").onclick = () => setTab("office");
  $("tab-room").onclick = () => { setTab("room"); pollFeed(); };
  $("logout-btn").onclick = () => showLogin("");

  // ---------- 모드/턴 ----------
  function refreshMode() {
    $("mode-single").classList.toggle("active", mode === "single");
    $("mode-meeting").classList.toggle("active", mode === "meeting");
    $("turns-row").classList.toggle("hidden", mode !== "meeting");
    document.querySelectorAll(".turn-pill").forEach((b) => {
      b.classList.toggle("active", parseInt(b.dataset.turns, 10) === turns);
    });
    $("message-input").placeholder = mode === "meeting"
      ? "회의 주제를 입력해줘 (" + turns + "턴 자동 회의)"
      : "지시를 입력해줘";
    sessionStorage.setItem("mode", mode);
    sessionStorage.setItem("turns", String(turns));
  }
  $("mode-single").onclick = () => { mode = "single"; refreshMode(); };
  $("mode-meeting").onclick = () => { mode = "meeting"; refreshMode(); };
  document.querySelectorAll(".turn-pill").forEach((b) => {
    b.onclick = () => { turns = parseInt(b.dataset.turns, 10); refreshMode(); };
  });

  // ---------- 말풍선 ----------
  function bubble(container, cls, name, text, badge) {
    const div = document.createElement("div");
    div.className = "bubble " + cls;
    if (name) {
      const n = document.createElement("div");
      n.className = "name"; n.textContent = name; div.appendChild(n);
    }
    const t = document.createElement("div");
    t.textContent = text; div.appendChild(t);
    if (badge) {
      const b = document.createElement("div");
      b.className = "meeting-badge"; b.textContent = badge; div.appendChild(b);
    }
    container.appendChild(div);
    container.scrollTop = container.scrollHeight;
    return div;
  }

  function whoOf(item) {
    // source는 "답할 몫"을 뜻한다: web/agent-room=뮤즈, pickle=피클
    return item.source === "pickle"
      ? { cls: "pickle", name: "피클AI" }
      : { cls: "muse", name: "메타 뮤즈" };
  }

  function stripMeetingHeader(msg) {
    return msg.replace(/^\[자동 회의 \d+\/\d+\] 주제: /, "");
  }

  // ---------- 보내기 ----------
  async function send() {
    const input = $("message-input");
    const message = input.value.trim();
    if (!message) return;
    input.value = "";
    bubble($("office-messages"), "me", "나", message);
    $("status-line").textContent = "다음 답변을 기다려요";
    try {
      await api("/api/muse-chat/send", {
        method: "POST",
        body: JSON.stringify({
          message: message,
          target: $("target-select").value,
          meeting_turns: mode === "meeting" ? turns : 1,
        }),
      });
    } catch (e) {
      $("status-line").textContent = "보내기에 실패했어.";
    }
  }
  $("send-btn").onclick = send;
  $("message-input").addEventListener("keydown", (e) => { if (e.key === "Enter") send(); });

  // ---------- 폴링: replies 25초 ----------
  async function pollReplies() {
    if (!token()) return;
    try {
      const replies = await api("/api/muse-chat/replies");
      for (const item of replies) {
        if (shownReplies.has(item.id)) continue;
        shownReplies.add(item.id);
        const who = whoOf(item);
        const badge = item.meeting_id
          ? "회의 " + item.turn_index + "/" + item.meeting_turns : null;
        bubble($("office-messages"), who.cls, who.name, item.reply || "", badge);
        $("status-line").textContent = "";
        api("/api/muse-chat/ack", {
          method: "POST", body: JSON.stringify({ id: item.id }),
        }).catch(() => {});
      }
    } catch (e) { /* 401은 api()에서 처리 */ }
  }
  setInterval(pollReplies, 25000);

  // ---------- 폴링: feed 28초 ----------
  async function pollFeed() {
    if (!token()) return;
    try {
      const items = await api("/api/agent-chat/feed");
      const box = $("room-messages");
      box.innerHTML = "";
      for (const item of items) {
        if (item.meeting_id && item.turn_index > 1) {
          const d = document.createElement("div");
          d.className = "badge";
          const next = item.source === "pickle" ? "피클AI" : "메타 뮤즈";
          d.textContent = "🤝 회의 " + item.turn_index + "/" + item.meeting_turns +
            " · " + next + "에게 전달 중";
          box.appendChild(d);
        } else {
          bubble(box, "me", "나", stripMeetingHeader(item.message),
            item.meeting_id ? "회의 1/" + item.meeting_turns : null);
        }
        if (item.status === "done" && item.reply) {
          const who = whoOf(item);
          bubble(box, who.cls, who.name, item.reply,
            item.meeting_id ? "회의 " + item.turn_index + "/" + item.meeting_turns : null);
        }
      }
    } catch (e) { /* 401은 api()에서 처리 */ }
  }
  setInterval(pollFeed, 28000);

  refreshMode();
  initGoogle();
  if (token()) { showApp(); pollReplies(); pollFeed(); }
})();
