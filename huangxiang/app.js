/* ==========================================================================
   寒夜尋父記｜互動引擎（粵語同步朗讀與彈卡 × 放大鏡 × AI 魔法卡 × 多班保存）
   ========================================================================== */

(function () {
  "use strict";

  const STORAGE_KEY = "huangxiang_find_father_v1";
  const DEFAULT_CLASSES = ["3A 班", "3B 班", "3C 班"];

  // ------------------------------------------------------------------------
  // 1. 全域狀態與多班離線儲存
  // ------------------------------------------------------------------------
  function createBlankClassState() {
    return {
      currentAct: "cover",
      storyFrameIdx: 0,
      visitedFrames: [],
      collectedLooks: [],
      collectedVirtues: [],
      starredPartWords: { body: [], hair: [], face: [], features: [], hands: [], virtue: [] },
      chosenAiSentence: null, // { partId, text }
      customSentences: [
        "爸爸生得濃眉大眼，眼睛總是炯炯有神，就像黑夜裡閃亮的星星。",
        "爸爸看著我時總是眼角帶笑，那雙大眼睛彷彿兩盞溫暖的小燈籠。",
        "爸爸的雙眼炯炯有神，就像會說話的寶石一樣看著我。"
      ],
      writingOrder: "wholeToPart",
      noticeStamped: false
    };
  }

  let store = loadStore();

  function loadStore() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && parsed.classes && parsed.activeClass) return parsed;
      }
    } catch (e) { /* ignore */ }
    const init = {
      activeClass: DEFAULT_CLASSES[0],
      classes: {},
      settings: {
        lang: "zh-HK",
        rate: 0.85,
        sansFont: false,
        largeFont: false,
        storyHighlight: true
      }
    };
    DEFAULT_CLASSES.forEach(c => { init.classes[c] = createBlankClassState(); });
    return init;
  }

  function saveStore() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(store));
    } catch (e) { /* ignore */ }
  }

  function clsState() {
    if (!store.classes[store.activeClass]) {
      store.classes[store.activeClass] = createBlankClassState();
    }
    return store.classes[store.activeClass];
  }

  // ------------------------------------------------------------------------
  // 2. Web Audio API 清脆音效（全離線，無須外部 mp3）
  // ------------------------------------------------------------------------
  let audioCtx = null;
  function getAudioCtx() {
    if (!audioCtx && (window.AudioContext || window.webkitAudioContext)) {
      audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    }
    if (audioCtx && audioCtx.state === "suspended") audioCtx.resume();
    return audioCtx;
  }

  function playChime(kind = "idiom") {
    const ctx = getAudioCtx();
    if (!ctx) return;
    try {
      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.connect(gain);
      gain.connect(ctx.destination);

      if (kind === "idiom") {
        osc.type = "sine";
        osc.frequency.setValueAtTime(660, now);
        osc.frequency.exponentialRampToValueAtTime(990, now + 0.14);
        gain.gain.setValueAtTime(0.12, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.28);
        osc.start(now);
        osc.stop(now + 0.29);
      } else if (kind === "stamp") {
        osc.type = "triangle";
        osc.frequency.setValueAtTime(160, now);
        osc.frequency.exponentialRampToValueAtTime(55, now + 0.22);
        gain.gain.setValueAtTime(0.28, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.28);
        osc.start(now);
        osc.stop(now + 0.3);
      } else if (kind === "magic") {
        [523.25, 659.25, 783.99, 1046.5].forEach((freq, i) => {
          const o = ctx.createOscillator();
          const g = ctx.createGain();
          o.type = "sine";
          o.frequency.setValueAtTime(freq, now + i * 0.06);
          g.gain.setValueAtTime(0.09, now + i * 0.06);
          g.gain.exponentialRampToValueAtTime(0.001, now + i * 0.06 + 0.25);
          o.connect(g);
          g.connect(ctx.destination);
          o.start(now + i * 0.06);
          o.stop(now + i * 0.06 + 0.26);
        });
      }
    } catch (e) { /* ignore */ }
  }

  // ------------------------------------------------------------------------
  // 3. 粵語優先語音引擎（Web Speech API: zh-HK 優先）
  // ------------------------------------------------------------------------
  let speechQueueToken = 0;
  let availableVoices = [];

  function refreshVoices() {
    if (!("speechSynthesis" in window)) return;
    availableVoices = window.speechSynthesis.getVoices() || [];
  }
  if ("speechSynthesis" in window) {
    refreshVoices();
    window.speechSynthesis.onvoiceschanged = refreshVoices;
  }

  function pickVoice(targetLang) {
    refreshVoices();
    if (!availableVoices.length) return null;
    const norm = targetLang.toLowerCase();
    if (norm === "zh-hk") {
      // 優先選香港粵語（如 Microsoft HiuGaai / HiuMaan / WanLung / Sinji / Google 粵語）
      return (
        availableVoices.find(v => /zh[-_]hk/i.test(v.lang) && /natural|online|hiugaai|hiumaan|sinji|google/i.test(v.name)) ||
        availableVoices.find(v => /zh[-_]hk/i.test(v.lang)) ||
        availableVoices.find(v => /yue|cantonese|香港|粵語|粤语/i.test(v.name + " " + v.lang)) ||
        availableVoices.find(v => /zh[-_]tw/i.test(v.lang)) ||
        availableVoices.find(v => /^zh/i.test(v.lang)) ||
        null
      );
    }
    return (
      availableVoices.find(v => /zh[-_]cn/i.test(v.lang) && /natural|online|xiaoxiao|google/i.test(v.name)) ||
      availableVoices.find(v => /zh[-_]cn/i.test(v.lang)) ||
      availableVoices.find(v => /^zh/i.test(v.lang)) ||
      null
    );
  }

  function stopSpeech() {
    speechQueueToken++;
    if ("speechSynthesis" in window) {
      window.speechSynthesis.cancel();
    }
    document.querySelectorAll(".speaking-now").forEach(el => el.classList.remove("speaking-now"));
    const playBtn = document.getElementById("btnPlayNarration");
    if (playBtn) playBtn.textContent = "🔊 粵語朗讀";
  }

  function toSpokenText(text) {
    if (!text) return "";
    if (store.settings.lang === "zh-HK") {
      // 修正香港粵語 TTS 多音字（僅改朗讀音，畫面繁體文字完全不變！）
      // 1. 「被褥／暖被／被窩／被子」的「被」讀 pei5（近「皮」）
      // 2. 「傍晚」的「傍」讀 pong4（同「旁」）
      // 3. 「循循善誘」校正標準港式粵語讀音 ceon4 ceon4 sin6 jau5（近「巡巡善有」）
      // 4. 「長著／長出／長滿／長繭／長大／長輩」的「長」讀 zoeng2（同「掌」，不影響「長髮／長年」coeng4）
      // 5. 「鑽進」保留系統原本正確粵語讀音
      return text
        .replace(/暖熱被褥/g, "暖熱皮褥")
        .replace(/被褥/g, "皮褥")
        .replace(/暖被/g, "暖皮")
        .replace(/被窩/g, "皮窩")
        .replace(/被子/g, "皮子")
        .replace(/傍晚/g, "旁晚")
        .replace(/小黃香/g, "黃香")
        .replace(/循循善誘/g, "巡巡善有")
        .replace(/長著/g, "掌著")
        .replace(/長着/g, "掌着")
        .replace(/長出/g, "掌出")
        .replace(/長滿/g, "掌滿")
        .replace(/長繭/g, "掌繭")
        .replace(/長大/g, "掌大")
        .replace(/長輩/g, "掌輩")
        .replace(/黃香爸爸/g, "黃香 爸爸");
    }
    return text;
  }

  function speakText(text, onEnd) {
    if (!text) return;
    stopSpeech();
    if (!("speechSynthesis" in window)) {
      showToast("此瀏覽器不支援語音朗讀，請使用 Edge 或 Chrome。");
      if (onEnd) onEnd();
      return;
    }
    const myToken = speechQueueToken;
    const utter = new SpeechSynthesisUtterance(toSpokenText(text));
    const voice = pickVoice(store.settings.lang);
    if (voice) {
      utter.voice = voice;
      utter.lang = voice.lang;
    } else {
      utter.lang = store.settings.lang;
    }
    utter.rate = store.settings.rate;
    utter.onend = () => {
      if (myToken === speechQueueToken && onEnd) onEnd();
    };
    utter.onerror = () => {
      if (myToken === speechQueueToken && onEnd) onEnd();
    };
    window.speechSynthesis.speak(utter);
  }

  const RATE_LEVELS = [
    { val: 0.7, label: "很慢 0.7x" },
    { val: 0.85, label: "稍慢 0.85x" },
    { val: 1.0, label: "正常 1.0x" },
    { val: 1.2, label: "較快 1.2x" }
  ];

  function getRateLabel(r) {
    const found = RATE_LEVELS.find(x => Math.abs(x.val - r) < 0.04) || RATE_LEVELS[1];
    return found.label;
  }

  function setTtsLang(lang) {
    store.settings.lang = lang;
    saveStore();
    document.getElementById("btnLangYue").classList.toggle("active", lang === "zh-HK");
    document.getElementById("btnLangMandarin").classList.toggle("active", lang === "zh-CN");
    showToast(lang === "zh-HK" ? "已切換為：香港粵語朗讀" : "已切換為：普通話朗讀");
  }

  function toggleTtsRate() {
    const curIdx = RATE_LEVELS.findIndex(x => Math.abs(x.val - store.settings.rate) < 0.04);
    const next = RATE_LEVELS[(curIdx + 1) % RATE_LEVELS.length];
    store.settings.rate = next.val;
    saveStore();
    document.getElementById("btnSpeedToggle").textContent = next.label;
    showToast("語速已即時切換為：" + next.label);
  }

  // ------------------------------------------------------------------------
  // 4. Toast 與彈窗工具
  // ------------------------------------------------------------------------
  let toastTimer = null;
  function showToast(msg) {
    const el = document.getElementById("toastMsg");
    el.textContent = msg;
    el.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove("show"), 2600);
  }

  function openModal(id) {
    if (id === "classModal") renderClassModal();
    document.getElementById(id).classList.add("open");
  }
  function closeModal(id) {
    document.getElementById(id).classList.remove("open");
  }
  function backdropClose(ev, id) {
    if (ev.target && ev.target.id === id) closeModal(id);
  }

  // ------------------------------------------------------------------------
  // 5. 全場多模式大氣動態引擎（飄雪 / 夏夜螢火蟲 / 黃昏落葉 / 暖塵 / 魔法星塵 / 花瓣）
  // ------------------------------------------------------------------------
  const snowCanvas = document.getElementById("snowCanvas");
  const snowCtx = snowCanvas.getContext("2d");
  let ambientParticles = [];
  let ambientMode = "snow";

  function buildAmbientParticles(mode) {
    const w = snowCanvas.width || window.innerWidth;
    const h = snowCanvas.height || window.innerHeight;
    const count =
      mode === "snow" ? 68 :
      mode === "fireflies" ? 32 :
      mode === "leaves" ? 24 :
      mode === "petals" ? 28 :
      mode === "magic" ? 38 :
      30;

    ambientParticles = Array.from({ length: count }, () => ({
      x: Math.random() * w,
      y: Math.random() * h,
      r: mode === "leaves" ? (6 + Math.random() * 6) : mode === "petals" ? (4.5 + Math.random() * 4.5) : (1.8 + Math.random() * 3.4),
      vy: mode === "fireflies" || mode === "warmdust" || mode === "magic" ? (-0.25 - Math.random() * 0.45) : (0.55 + Math.random() * 1.15),
      vx: mode === "leaves" ? (-0.8 - Math.random() * 0.9) : (-0.35 + Math.random() * 0.7),
      phase: Math.random() * Math.PI * 2,
      rot: Math.random() * Math.PI * 2,
      vrot: (Math.random() - 0.5) * 0.04,
      a: 0.35 + Math.random() * 0.55
    }));
  }

  function initSnow() {
    snowCanvas.width = window.innerWidth;
    snowCanvas.height = window.innerHeight;
    buildAmbientParticles(ambientMode);
  }

  function setAmbientMode(mode) {
    ambientMode = mode || "warmdust";
    buildAmbientParticles(ambientMode);
    snowCanvas.classList.add("visible");
  }

  function renderGlowSpots(containerId, glows) {
    const el = document.getElementById(containerId);
    if (!el) return;
    if (!glows || !glows.length) {
      el.innerHTML = "";
      return;
    }
    el.innerHTML = glows.map((g, i) => `
      <div class="lamp-glow-spot" style="left:${g.x}%;top:${g.y}%;width:${g.size}px;height:${g.size}px;animation-delay:${i * 0.7}s;"></div>
    `).join("");
  }

  function tickSnow() {
    const w = snowCanvas.width;
    const h = snowCanvas.height;
    snowCtx.clearRect(0, 0, w, h);

    for (const p of ambientParticles) {
      p.phase += 0.028;
      p.rot += p.vrot;

      if (ambientMode === "snow") {
        p.y += p.vy;
        p.x += p.vx + Math.sin(p.phase) * 0.45;
        if (p.y > h + 8) { p.y = -8; p.x = Math.random() * w; }
        if (p.x < -8) p.x = w + 8;
        if (p.x > w + 8) p.x = -8;
        snowCtx.beginPath();
        snowCtx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
        snowCtx.fillStyle = `rgba(255, 252, 245, ${p.a})`;
        snowCtx.fill();
      } else if (ambientMode === "fireflies") {
        p.y += p.vy + Math.sin(p.phase) * 0.35;
        p.x += Math.cos(p.phase * 0.8) * 0.55;
        if (p.y < -10) { p.y = h + 10; p.x = Math.random() * w; }
        const pulse = 0.25 + 0.75 * (0.5 + 0.5 * Math.sin(p.phase * 1.6));
        const grad = snowCtx.createRadialGradient(p.x, p.y, 0.5, p.x, p.y, p.r * 3.4);
        grad.addColorStop(0, `rgba(255, 244, 165, ${pulse})`);
        grad.addColorStop(0.45, `rgba(255, 208, 82, ${pulse * 0.45})`);
        grad.addColorStop(1, "rgba(255, 200, 60, 0)");
        snowCtx.beginPath();
        snowCtx.arc(p.x, p.y, p.r * 3.4, 0, Math.PI * 2);
        snowCtx.fillStyle = grad;
        snowCtx.fill();
      } else if (ambientMode === "leaves") {
        p.y += p.vy * 0.85;
        p.x += p.vx + Math.sin(p.phase) * 0.9;
        if (p.y > h + 14 || p.x < -16) {
          p.y = -12;
          p.x = Math.random() * (w + 120);
        }
        snowCtx.save();
        snowCtx.translate(p.x, p.y);
        snowCtx.rotate(p.rot);
        snowCtx.beginPath();
        snowCtx.ellipse(0, 0, p.r, p.r * 0.48, 0, 0, Math.PI * 2);
        snowCtx.fillStyle = `rgba(196, 126, 54, ${p.a * 0.78})`;
        snowCtx.fill();
        snowCtx.restore();
      } else if (ambientMode === "petals") {
        p.y += p.vy * 0.72;
        p.x += Math.sin(p.phase) * 0.8 - 0.25;
        if (p.y > h + 12) { p.y = -12; p.x = Math.random() * w; }
        snowCtx.save();
        snowCtx.translate(p.x, p.y);
        snowCtx.rotate(p.rot);
        snowCtx.beginPath();
        snowCtx.ellipse(0, 0, p.r, p.r * 0.58, 0, 0, Math.PI * 2);
        snowCtx.fillStyle = `rgba(244, 174, 162, ${p.a * 0.65})`;
        snowCtx.fill();
        snowCtx.restore();
      } else if (ambientMode === "magic") {
        p.y += p.vy * 0.95;
        p.x += Math.sin(p.phase) * 0.4;
        if (p.y < -10) { p.y = h + 10; p.x = Math.random() * w; }
        const tw = 0.25 + 0.65 * (0.5 + 0.5 * Math.sin(p.phase * 2));
        snowCtx.beginPath();
        snowCtx.arc(p.x, p.y, p.r * 0.9, 0, Math.PI * 2);
        snowCtx.fillStyle = `rgba(217, 155, 56, ${tw * 0.65})`;
        snowCtx.fill();
      } else {
        // warmdust（宣紙與書房暖金浮塵）
        p.y += p.vy * 0.6;
        p.x += Math.sin(p.phase) * 0.35;
        if (p.y < -10) { p.y = h + 10; p.x = Math.random() * w; }
        const tw = 0.2 + 0.55 * (0.5 + 0.5 * Math.sin(p.phase * 1.4));
        snowCtx.beginPath();
        snowCtx.arc(p.x, p.y, p.r * 1.15, 0, Math.PI * 2);
        snowCtx.fillStyle = `rgba(235, 186, 86, ${tw * 0.55})`;
        snowCtx.fill();
      }
    }
    requestAnimationFrame(tickSnow);
  }
  window.addEventListener("resize", initSnow);
  initSnow();
  tickSnow();

  // ------------------------------------------------------------------------
  // 6. 幕次切換與全域外觀工具
  // ------------------------------------------------------------------------
  function goAct(actId) {
    stopSpeech();
    document.querySelectorAll(".act-screen").forEach(s => s.classList.remove("active"));
    const target = document.getElementById("screen-" + actId);
    if (target) target.classList.add("active");

    document.querySelectorAll(".stage-tab").forEach(btn => {
      btn.classList.toggle("active", btn.dataset.act === actId);
    });

    clsState().currentAct = actId;
    saveStore();

    if (actId === "cover") {
      setAmbientMode("snow");
      updateCoverButton();
    } else if (actId === "act1") {
      renderStoryFrame();
    } else if (actId === "act2") {
      setAmbientMode("warmdust");
      renderMagnifierScene();
    } else if (actId === "act3") {
      setAmbientMode("magic");
      magicRenderPrompt();
      loadOfflineDemoPreset();
    } else if (actId === "act4") {
      setAmbientMode("warmdust");
      renderNoticeAct();
    } else if (actId === "actShowcase") {
      setAmbientMode("petals");
      renderShowcaseAct();
    } else if (actId === "act5") {
      showReunionEnding();
    }
  }

  function startLessonFromCover() {
    goAct("act1");
  }

  function updateCoverButton() {
    const st = clsState();
    const btn = document.getElementById("btnCoverStart");
    const total = st.collectedLooks.length + st.collectedVirtues.length;
    if (total > 0 || st.storyFrameIdx > 0) {
      btn.textContent = `🏮 繼續 ${store.activeClass} 進度（已收 ${total} 詞）`;
    } else {
      btn.textContent = "🏮 點亮燈籠・開始尋父";
    }
  }

  function toggleFontFamily() {
    store.settings.sansFont = !store.settings.sansFont;
    applyAppearanceSettings();
    saveStore();
  }

  function toggleLargeFont() {
    store.settings.largeFont = !store.settings.largeFont;
    applyAppearanceSettings();
    saveStore();
  }

  function applyAppearanceSettings() {
    document.body.classList.toggle("font-sans-mode", !!store.settings.sansFont);
    document.body.classList.toggle("font-large-mode", !!store.settings.largeFont);
    document.getElementById("btnFontFamily").textContent = store.settings.sansFont ? "字：圓黑體" : "字：標楷體";
    const sizeBtn = document.getElementById("btnFontSize");
    sizeBtn.textContent = store.settings.largeFont ? "字號：特大" : "放大字體";
    sizeBtn.classList.toggle("active-toggle", !!store.settings.largeFont);
    document.getElementById("btnLangYue").classList.toggle("active", store.settings.lang === "zh-HK");
    document.getElementById("btnLangMandarin").classList.toggle("active", store.settings.lang === "zh-CN");
    document.getElementById("btnSpeedToggle").textContent = getRateLabel(store.settings.rate);
  }

  function toggleFullscreen() {
    if (!document.fullscreenElement) {
      document.documentElement.requestFullscreen?.().catch(() => {});
    } else {
      document.exitFullscreen?.().catch(() => {});
    }
  }

  // ------------------------------------------------------------------------
  // 7. 詞彙收集與神探線索袋
  // ------------------------------------------------------------------------
  function collectWord(word, type, silent = false) {
    const st = clsState();
    const list = type === "virtue" ? st.collectedVirtues : st.collectedLooks;
    const isNew = !list.includes(word);
    if (isNew) {
      list.push(word);
      saveStore();
      updateClueBagBadge(true);
      if (!silent) playChime("idiom");
    }
    return isNew;
  }

  function updateClueBagBadge(animate = false) {
    const st = clsState();
    const count = st.collectedLooks.length + st.collectedVirtues.length;
    document.getElementById("clueCountBadge").textContent = count;
    if (animate) {
      const btn = document.getElementById("clueBagBtn");
      btn.classList.remove("bump");
      void btn.offsetWidth;
      btn.classList.add("bump");
    }
  }

  function openClueBagModal() {
    const st = clsState();
    document.getElementById("bagClassTitle").textContent = store.activeClass;
    document.getElementById("bagLookCount").textContent = st.collectedLooks.length;
    document.getElementById("bagVirtueCount").textContent = st.collectedVirtues.length;

    const lookGrid = document.getElementById("bagLookGrid");
    lookGrid.innerHTML = st.collectedLooks.length
      ? st.collectedLooks.map(w => `<button type="button" class="vocab-chip" onclick="speakText('${w}')">🔊 ${w}</button>`).join("")
      : `<span style="color:#64748B;">尚未收集外貌詞，請在第一幕聽故事或第二幕放大鏡點擊詞彙！</span>`;

    const virtueGrid = document.getElementById("bagVirtueGrid");
    virtueGrid.innerHTML = st.collectedVirtues.length
      ? st.collectedVirtues.map(w => `<button type="button" class="vocab-chip virtue" onclick="speakText('${w}')">🔊 ${w}</button>`).join("")
      : `<span style="color:#64748B;">尚未收集美德神態詞。</span>`;

    openModal("clueBagModal");
  }

  // ------------------------------------------------------------------------
  // 8. 第一幕〈寒夜尋父記〉情境劇場 ＋ 旁白同步彈出四字詞卡
  // ------------------------------------------------------------------------
  let popupClearTimer = null;

  function showIdiomPopup(word, type, tip) {
    const stage = document.getElementById("idiomPopupStage");
    const isVirtue = type === "virtue";
    stage.innerHTML = `
      <div class="idiom-pop-card ${isVirtue ? "type-virtue" : ""}">
        <span class="idiom-pop-badge">${isVirtue ? "🔵 性格美德" : "🔴 外貌描寫"}</span>
        <span class="idiom-pop-word">${word}</span>
        ${tip ? `<span class="idiom-pop-tip">${tip}</span>` : ""}
      </div>
    `;
    clearTimeout(popupClearTimer);
    popupClearTimer = setTimeout(() => {
      stage.innerHTML = "";
    }, 3200);
  }

  function renderStoryFrame() {
    const st = clsState();
    const frames = window.LESSON_DATA.storyFrames;
    const idx = Math.max(0, Math.min(frames.length - 1, st.storyFrameIdx || 0));
    st.storyFrameIdx = idx;
    if (!st.visitedFrames.includes(idx)) st.visitedFrames.push(idx);
    saveStore();

    const frame = frames[idx];
    setAmbientMode(frame.ambient || "warmdust");
    renderGlowSpots("storyGlowLayer", frame.glows || []);

    // 依每張繪本插畫原本的留白位置自動排入（避開所有物件！）
    const act1El = document.getElementById("screen-act1");
    act1El.classList.remove("layout-left", "layout-left-wide", "layout-left-compact", "layout-right", "layout-bottom", "layout-wall-summer", "layout-split-snow");
    act1El.classList.add("layout-" + (frame.layout || "bottom"));

    const bgLayer = document.getElementById("storyBgLayer");
    const bgSrc = frame.bg + (frame.bg.includes("?") ? "&v=2" : "?v=2");
    bgLayer.classList.remove("bg-fade-pulse");
    void bgLayer.offsetWidth;
    bgLayer.style.backgroundImage = `url("${bgSrc}")`;
    bgLayer.classList.add("bg-fade-pulse");
    bgLayer.dataset.alt = "0";
    document.getElementById("storyAvatar").src = frame.avatar;
    document.getElementById("storySpeakerTag").textContent = frame.speaker;
    document.getElementById("storySceneTitle").textContent = `${frame.chapter}｜${frame.title}`;
    document.getElementById("idiomPopupStage").innerHTML = "";

    // 頂部場次圓鈕
    const pills = document.getElementById("scenePills");
    pills.innerHTML = frames.map((f, i) => `
      <button type="button" class="scene-pill ${i === idx ? "active" : ""} ${st.visitedFrames.includes(i) ? "done" : ""}" onclick="jumpStoryFrame(${i})">
        ${i + 1}. ${f.chapter.split("・")[1] || f.chapter}
      </button>
    `).join("");

    // 亮顯／盲聽切換按鈕
    const modeBtn = document.getElementById("btnHighlightMode");
    const isHL = !!store.settings.storyHighlight;
    modeBtn.className = "mode-switch-btn " + (isHL ? "highlight-on" : "blind-on");
    modeBtn.textContent = isHL ? "✨ 即時彈卡＋紅藍亮顯" : "🎧 盲聽模式（點此揭曉詞語）";

    // 思考橫幅
    const thinkEl = document.getElementById("storyThinkBanner");
    if (frame.thinkPrompt) {
      thinkEl.style.display = "flex";
      thinkEl.innerHTML = `<span>${frame.thinkPrompt}</span><button type="button" class="btn-soft" style="padding:4px 12px;font-size:17px;" onclick="this.parentElement.style.display='none'">收起</button>`;
    } else {
      thinkEl.style.display = "none";
    }

    // 互動彩蛋
    const eggEl = document.getElementById("sceneEasterEgg");
    if (frame.easterEgg) {
      eggEl.style.display = "block";
      eggEl.innerHTML = `<div style="font-weight:bold;font-size:20px;color:#8E251E;">${frame.easterEgg.label}</div>`;
    } else {
      eggEl.style.display = "none";
    }

    // 旁白大字幕區（每段加獨立索引以供同步高亮！支援單鏡專屬字號如齊心兄弟 26px）
    const textEl = document.getElementById("storyDialogueText");
    textEl.className = "dialogue-text " + (isHL ? "highlight-visible" : "highlight-hidden");
    textEl.style.fontSize = frame.fontSize || "";

    const allCollected = new Set([...st.collectedLooks, ...st.collectedVirtues]);
    textEl.innerHTML = frame.segments.map((seg, sIdx) => {
      if (seg.type) {
        const cls = seg.type === "virtue" ? "type-virtue" : "type-look";
        const col = allCollected.has(seg.t) ? "collected" : "";
        return `<span class="speech-seg idiom-token ${cls} ${col}" data-seg="${sIdx}" onclick="onClickStoryIdiom(${sIdx})">${seg.t}</span>`;
      }
      return `<span class="speech-seg" data-seg="${sIdx}">${seg.t}</span>`;
    }).join("");

    // 上一鏡 / 下一鏡按鈕（第一鏡隱藏上一鏡且不佔位，按鈕保持同列對齊）
    document.getElementById("btnPrevFrame").style.display = idx === 0 ? "none" : "inline-flex";
    const nextBtn = document.getElementById("btnNextFrame");
    if (idx === frames.length - 1) {
      nextBtn.textContent = "🔎 打開神探五官放大鏡 ▶";
    } else {
      nextBtn.textContent = "下一鏡 ▶";
    }
  }

  function jumpStoryFrame(i) {
    stopSpeech();
    clsState().storyFrameIdx = i;
    saveStore();
    renderStoryFrame();
  }

  function changeStoryFrame(delta) {
    stopSpeech();
    const frames = window.LESSON_DATA.storyFrames;
    const next = clsState().storyFrameIdx + delta;
    if (next < 0) return;
    if (next >= frames.length) {
      goAct("act2");
      return;
    }
    clsState().storyFrameIdx = next;
    saveStore();
    renderStoryFrame();
  }

  function toggleStoryHighlightMode() {
    store.settings.storyHighlight = !store.settings.storyHighlight;
    saveStore();
    renderStoryFrame();
    showToast(store.settings.storyHighlight ? "已揭曉紅藍四字詞並開啟即時彈卡！" : "已切換為盲聽挑戰模式（隱藏紅藍提示）");
  }

  function onClickStoryIdiom(segIdx) {
    const frame = window.LESSON_DATA.storyFrames[clsState().storyFrameIdx];
    const seg = frame.segments[segIdx];
    if (!seg || !seg.type) return;
    collectWord(seg.t, seg.type);
    if (store.settings.storyHighlight) {
      showIdiomPopup(seg.t, seg.type, seg.tip);
    }
    speakText(seg.t);
    const el = document.querySelector(`#storyDialogueText [data-seg="${segIdx}"]`);
    if (el) el.classList.add("collected");
  }

  function collectAllCurrentFrameClues() {
    const frame = window.LESSON_DATA.storyFrames[clsState().storyFrameIdx];
    let added = 0;
    frame.segments.forEach(seg => {
      if (seg.type && collectWord(seg.t, seg.type, true)) added++;
    });
    playChime("magic");
    store.settings.storyHighlight = true;
    saveStore();
    renderStoryFrame();
    showToast(added > 0 ? `已收錄本場 ${added} 個四字詞至《神探線索袋》！` : "本場四字詞已全部收入《神探線索袋》！");
  }

  function triggerEasterEgg() {
    const frame = window.LESSON_DATA.storyFrames[clsState().storyFrameIdx];
    if (!frame.easterEgg) return;
    if (frame.easterEgg.altBg) {
      const bg = document.getElementById("storyBgLayer");
      const isAlt = bg.dataset.alt === "1";
      bg.style.backgroundImage = `url('${isAlt ? frame.bg : frame.easterEgg.altBg}')`;
      bg.dataset.alt = isAlt ? "0" : "1";
    }
    showToast(frame.easterEgg.text);
    speakText(frame.easterEgg.text);
  }

  // 分段粵語朗讀：每讀到紅／藍四字詞即時高亮並彈出大詞卡！
  function playCurrentStoryNarration() {
    const frame = window.LESSON_DATA.storyFrames[clsState().storyFrameIdx];
    if (!frame) return;
    stopSpeech();

    if (!("speechSynthesis" in window)) {
      showToast("此瀏覽器不支援語音朗讀，請使用 Edge 或 Chrome。");
      return;
    }

    const myToken = speechQueueToken;
    const playBtn = document.getElementById("btnPlayNarration");
    playBtn.textContent = "🔊 正在粵語朗讀中…";

    const voice = pickVoice(store.settings.lang);
    const segs = frame.segments;

    function speakSegmentAt(i) {
      if (myToken !== speechQueueToken) return;
      if (i >= segs.length) {
        document.querySelectorAll(".speaking-now").forEach(el => el.classList.remove("speaking-now"));
        playBtn.textContent = "🔊 粵語朗讀";
        return;
      }

      const seg = segs[i];
      // 若為純標點則快速跳過不產生停頓
      if (/^[，。、：「」！？；\s]+$/.test(seg.t)) {
        speakSegmentAt(i + 1);
        return;
      }

      document.querySelectorAll(".speaking-now").forEach(el => el.classList.remove("speaking-now"));
      const domSeg = document.querySelector(`#storyDialogueText [data-seg="${i}"]`);
      if (domSeg) domSeg.classList.add("speaking-now");

      if (seg.type) {
        collectWord(seg.t, seg.type, !store.settings.storyHighlight);
        if (domSeg) domSeg.classList.add("collected");
        if (store.settings.storyHighlight) {
          showIdiomPopup(seg.t, seg.type, seg.tip);
        }
      }

      const utter = new SpeechSynthesisUtterance(toSpokenText(seg.t));
      const curVoice = pickVoice(store.settings.lang);
      if (curVoice) {
        utter.voice = curVoice;
        utter.lang = curVoice.lang;
      } else {
        utter.lang = store.settings.lang;
      }
      utter.rate = store.settings.rate;
      utter.onend = () => {
        if (myToken === speechQueueToken) speakSegmentAt(i + 1);
      };
      utter.onerror = () => {
        if (myToken === speechQueueToken) speakSegmentAt(i + 1);
      };
      window.speechSynthesis.speak(utter);
    }

    speakSegmentAt(0);
  }

  // ------------------------------------------------------------------------
  // 9. 第二幕：神探五官放大鏡（局部縮放 ＋ 雙手特寫 ＋ 描寫次序動畫）
  // ------------------------------------------------------------------------
  let activePartId = "body";
  let familyExpanded = false;
  let simileAnalyzed = false;

  function renderMagnifierScene() {
    // 繪製爸爸身上 5 個精緻引導線 + 側邊無遮擋標籤（不壓臉孔與眼睛！）
    const pinnedParts = window.LESSON_DATA.bodyParts.filter(p => p.pin && p.dot);
    const linesSvg = document.getElementById("calloutLinesSvg");
    if (linesSvg) {
      linesSvg.innerHTML = pinnedParts.map(p => {
        const dx = p.dot.x;
        const dy = p.dot.y * 1.5;
        const px = p.pin.x;
        const py = p.pin.y * 1.5;
        return `<line x1="${dx}" y1="${dy}" x2="${px}" y2="${py}" stroke="#B87924" stroke-width="0.9" stroke-dasharray="2.2 1.8" opacity="0.88" />`;
      }).join("");
    }

    const hsWrap = document.getElementById("fatherHotspots");
    hsWrap.innerHTML = pinnedParts.map(p => `
        <span class="hotspot-dot ${p.id === activePartId ? "active" : ""}"
          style="left:${p.dot.x}%;top:${p.dot.y}%;"
          onclick="selectBodyPart('${p.id}', true)"
          title="放大觀察：${p.shortName}"></span>
        <button type="button"
          class="hotspot-pin ${p.id === activePartId ? "active" : ""}"
          style="left:${p.pin.x}%;top:${p.pin.y}%;"
          onclick="selectBodyPart('${p.id}', true)">
          🔎 ${p.shortName}
        </button>
      `).join("");

    // 右側 6 個分頁按鈕
    const tabWrap = document.getElementById("partSelectorTabs");
    tabWrap.innerHTML = window.LESSON_DATA.bodyParts.map(p => `
      <button type="button"
        class="part-tab-btn ${p.type === "virtue" ? "virtue-tab" : ""} ${p.id === activePartId ? "active" : ""}"
        onclick="selectBodyPart('${p.id}', true)">
        ${p.name}
      </button>
    `).join("");

    renderPartVocabCard();
  }

  function selectBodyPart(partId, shouldZoom = true) {
    activePartId = partId;
    familyExpanded = false;
    simileAnalyzed = false;
    clearOrderDemo();

    const part = window.LESSON_DATA.bodyParts.find(p => p.id === partId);
    if (!part) return;

    // 切換按鈕高亮
    document.querySelectorAll(".hotspot-pin").forEach(b => {
      b.classList.toggle("active", b.textContent.includes(part.shortName));
    });
    document.querySelectorAll(".hotspot-dot").forEach(d => {
      d.classList.toggle("active", d.title.includes(part.shortName));
    });
    document.querySelectorAll(".part-tab-btn").forEach(b => {
      b.classList.toggle("active", b.textContent.trim() === part.name);
    });

    // 放大鏡縮放動畫
    const zoomLayer = document.getElementById("fatherZoomLayer");
    const lensOverlay = document.getElementById("lensRingOverlay");
    zoomLayer.classList.toggle("virtue-aura", partId === "virtue");

    if (shouldZoom && part.zoom.scale > 1.05) {
      zoomLayer.classList.add("is-zoomed");
      zoomLayer.style.transform = `scale(${part.zoom.scale}) translate(${part.zoom.tx}%, ${part.zoom.ty}%)`;
      lensOverlay.classList.add("zoomed");
    } else {
      zoomLayer.classList.remove("is-zoomed");
      zoomLayer.style.transform = "scale(1) translate(0, 0)";
      lensOverlay.classList.remove("zoomed");
    }

    // 點到「5. 雙手與特徵」彈出古風雙手特寫圖
    const handsCard = document.getElementById("handsCloseupCard");
    handsCard.classList.toggle("visible", !!part.hasHandsCloseup);

    playChime("idiom");
    renderPartVocabCard();
  }

  function resetFatherZoom() {
    const zoomLayer = document.getElementById("fatherZoomLayer");
    zoomLayer.classList.remove("is-zoomed");
    zoomLayer.style.transform = "scale(1) translate(0, 0)";
    zoomLayer.classList.remove("virtue-aura");
    document.getElementById("lensRingOverlay").classList.remove("zoomed");
    document.getElementById("handsCloseupCard").classList.remove("visible");
    clearOrderDemo();
  }

  function renderPartVocabCard() {
    const part = window.LESSON_DATA.bodyParts.find(p => p.id === activePartId);
    if (!part) return;
    const st = clsState();
    const starred = st.starredPartWords[part.id] || [];
    const isVirtue = part.type === "virtue";

    document.getElementById("dadVocabHeading").textContent = isVirtue
      ? "🔵 美德與神態四字詞（工作冊第 6 類・點擊讀粵語）"
      : `🔴 爸爸特寫四字詞（${part.name}・點擊讀粵語並收藏）`;

    const dadGrid = document.getElementById("dadVocabGrid");
    dadGrid.innerHTML = part.dadWords.map(item => {
      const isStar = starred.includes(item.w);
      return `
        <button type="button"
          class="vocab-chip ${isVirtue ? "virtue" : ""} ${isStar ? "starred" : ""}"
          onclick="onClickVocabWord('${part.id}', '${item.w}', '${item.m.replace(/'/g, "")}', '${part.type}')">
          ${isStar ? "★" : "🔊"} ${item.w}
        </button>
      `;
    }).join("");

    // 其他家人拓展詞（點擊展開）
    const famBtn = document.getElementById("btnToggleFamily");
    const famBody = document.getElementById("familyExpandBody");
    famBtn.textContent = familyExpanded
      ? "－ 收起其他家人拓展詞"
      : (isVirtue ? "＋ 展開中華美德故事典故詞" : "＋ 展開其他家人拓展詞（媽媽／老師／長輩適用）");
    famBody.classList.toggle("open", familyExpanded);

    document.getElementById("familyVocabGrid").innerHTML = part.familyWords.map(item => {
      const isStar = starred.includes(item.w);
      return `
        <button type="button"
          class="vocab-chip ${isVirtue ? "virtue" : ""} ${isStar ? "starred" : ""}"
          onclick="onClickVocabWord('${part.id}', '${item.w}', '${item.m.replace(/'/g, "")}', '${part.type}')">
          ${isStar ? "★" : "🔊"} ${item.w}
        </button>
      `;
    }).join("");

    document.getElementById("upgradeHintStrip").innerHTML = `✨ <strong>${part.upgradeTip}</strong>`;

    // 比喻句示範
    renderSimileBox(part);
  }

  function onClickVocabWord(partId, word, meaning, type) {
    const st = clsState();
    if (!st.starredPartWords[partId]) st.starredPartWords[partId] = [];
    if (!st.starredPartWords[partId].includes(word)) {
      st.starredPartWords[partId].push(word);
    }
    collectWord(word, type);
    saveStore();

    document.getElementById("vocabMeaningBox").innerHTML =
      `<strong style="color:${type === "virtue" ? "#1D5A8A" : "#B8332A"};font-size:23px;">【${word}】</strong> ${meaning} <span style="color:#1F6E4A;font-weight:bold;">（已收錄至線索袋 ✓）</span>`;

    speakText(word);
    renderPartVocabCard();
  }

  function toggleFamilyVocab() {
    familyExpanded = !familyExpanded;
    renderPartVocabCard();
  }

  function readAllPartDadWords() {
    const part = window.LESSON_DATA.bodyParts.find(p => p.id === activePartId);
    if (!part) return;
    const text = part.dadWords.map(x => x.w).join("、");
    speakText(text);
  }

  function renderSimileBox(part) {
    const textEl = document.getElementById("simileTextDisplay");
    const noteEl = document.getElementById("simileAnalysisNote");
    const s = part.simile;
    if (!simileAnalyzed) {
      textEl.textContent = s.plain;
      noteEl.style.display = "none";
      document.getElementById("btnAnalyzeSimile").textContent = "🔍 拆解比喻";
    } else {
      const highlighted = s.plain
        .replace(s.connector, `<span class="simile-part-word">${s.connector}</span>`)
        .replace(s.metaphor, `<span class="simile-part-metaphor">${s.metaphor}</span>`);
      textEl.innerHTML = highlighted;
      noteEl.style.display = "block";
      noteEl.innerHTML = `📌 <span class="simile-part-subject">本體：${s.subject}</span> ＋ <span class="simile-part-word">比喻詞：${s.connector}</span> ＋ <span class="simile-part-metaphor">喻體：${s.metaphor}</span>`;
      document.getElementById("btnAnalyzeSimile").textContent = "🔍 還原原句";
    }
  }

  function toggleSimileAnalysis() {
    simileAnalyzed = !simileAnalyzed;
    const part = window.LESSON_DATA.bodyParts.find(p => p.id === activePartId);
    if (part) renderSimileBox(part);
  }

  function speakCurrentSimile() {
    const part = window.LESSON_DATA.bodyParts.find(p => p.id === activePartId);
    if (part) speakText(part.simile.plain);
  }

  // 描寫次序點擊逐步演示引擎（完全無語音！老師按一下顯示一步箭頭＋閃動下一步提示）
  let currentOrderMode = null;
  let currentOrderStep = 0;

  const ORDER_STEPS_CONFIG = {
    wholeToPart: {
      title: "先整體後局部",
      steps: [
        {
          hint: "① 先看全身整體輪廓",
          nextLabel: "✨ 按此顯示 ② 頭髮",
          svg: `
            <ellipse cx="50" cy="70" rx="33" ry="62" pathLength="100" fill="rgba(217,155,56,0.08)" stroke="#D69229" stroke-width="1.5" class="order-path-anim"/>
            <g class="order-step-pop"><circle cx="22" cy="60" r="4.2" fill="#D69229"/><text x="22" y="61.7" text-anchor="middle" fill="#FFF" font-size="4.6" font-weight="bold">1</text></g>
          `
        },
        {
          hint: "② 聚焦頭頂與頭髮",
          nextLabel: "✨ 按此顯示 ③ 五官臉孔",
          svg: `
            <path d="M 22 60 C 16 32, 30 12, 46 13" pathLength="100" fill="none" stroke="#C73C32" stroke-width="1.5" marker-end="url(#goldArrow)" class="order-path-anim"/>
            <g class="order-step-pop"><circle cx="50" cy="13" r="4.2" fill="#C73C32"/><text x="50" y="14.7" text-anchor="middle" fill="#FFF" font-size="4.6" font-weight="bold">2</text></g>
          `
        },
        {
          hint: "③ 細看五官與臉孔",
          nextLabel: "✨ 按此顯示 ④ 雙手特徵",
          svg: `
            <path d="M 52 15 C 63 17, 65 27, 57 34" pathLength="100" fill="none" stroke="#C73C32" stroke-width="1.5" marker-end="url(#goldArrow)" class="order-path-anim"/>
            <g class="order-step-pop"><circle cx="55" cy="36" r="4.2" fill="#C73C32"/><text x="55" y="37.7" text-anchor="middle" fill="#FFF" font-size="4.6" font-weight="bold">3</text></g>
          `
        },
        {
          hint: "④ 最後留心雙手特徵（演示完成）",
          nextLabel: null,
          svg: `
            <path d="M 54 39 C 47 52, 53 70, 69 83" pathLength="100" fill="none" stroke="#C73C32" stroke-width="1.5" marker-end="url(#goldArrow)" class="order-path-anim"/>
            <g class="order-step-pop"><circle cx="71" cy="86" r="4.2" fill="#C73C32"/><text x="71" y="87.7" text-anchor="middle" fill="#FFF" font-size="4.6" font-weight="bold">4</text></g>
          `
        }
      ]
    },
    partToWhole: {
      title: "先局部後整體",
      steps: [
        {
          hint: "① 先抓最難忘的五官焦點",
          nextLabel: "✨ 按此顯示 ② 拉遠看整體",
          svg: `
            <circle cx="50" cy="26" r="13" pathLength="100" fill="rgba(184,51,42,0.10)" stroke="#C73C32" stroke-width="1.5" class="order-path-anim"/>
            <g class="order-step-pop"><circle cx="50" cy="26" r="4.2" fill="#C73C32"/><text x="50" y="27.7" text-anchor="middle" fill="#FFF" font-size="4.6" font-weight="bold">1</text></g>
          `
        },
        {
          hint: "② 再拉遠描寫全身整體（演示完成）",
          nextLabel: null,
          svg: `
            <ellipse cx="50" cy="70" rx="33" ry="62" pathLength="100" fill="rgba(217,155,56,0.06)" stroke="#D69229" stroke-width="1.4" stroke-dasharray="4 2.5" class="order-path-anim"/>
            <path d="M 50 40 C 76 52, 82 88, 55 123" pathLength="100" fill="none" stroke="#D69229" stroke-width="1.6" marker-end="url(#goldArrow)" class="order-path-anim"/>
            <g class="order-step-pop"><circle cx="52" cy="126" r="4.2" fill="#D69229"/><text x="52" y="127.7" text-anchor="middle" fill="#FFF" font-size="4.6" font-weight="bold">2</text></g>
          `
        }
      ]
    },
    topToBottom: {
      title: "先上而下",
      steps: [
        {
          hint: "① 由頭頂頭髮開始看起",
          nextLabel: "✨ 按此顯示 ② 臉孔五官",
          svg: `
            <g class="order-step-pop"><circle cx="50" cy="12" r="4.2" fill="#C73C32"/><text x="50" y="13.7" text-anchor="middle" fill="#FFF" font-size="4.6" font-weight="bold">1</text></g>
          `
        },
        {
          hint: "② 往下看臉孔與五官",
          nextLabel: "✨ 按此顯示 ③ 身形",
          svg: `
            <path d="M 50 16 L 50 26" pathLength="100" fill="none" stroke="#D69229" stroke-width="1.6" marker-end="url(#goldArrow)" class="order-path-anim"/>
            <g class="order-step-pop"><circle cx="50" cy="30" r="4.2" fill="#C73C32"/><text x="50" y="31.7" text-anchor="middle" fill="#FFF" font-size="4.6" font-weight="bold">2</text></g>
          `
        },
        {
          hint: "③ 往下觀察整體身形",
          nextLabel: "✨ 按此顯示 ④ 雙手",
          svg: `
            <path d="M 50 34 L 50 52" pathLength="100" fill="none" stroke="#D69229" stroke-width="1.6" marker-end="url(#goldArrow)" class="order-path-anim"/>
            <g class="order-step-pop"><circle cx="50" cy="56" r="4.2" fill="#C73C32"/><text x="50" y="57.7" text-anchor="middle" fill="#FFF" font-size="4.6" font-weight="bold">3</text></g>
          `
        },
        {
          hint: "④ 最後看到雙手特徵（演示完成）",
          nextLabel: null,
          svg: `
            <path d="M 52 59 L 69 83" pathLength="100" fill="none" stroke="#D69229" stroke-width="1.6" marker-end="url(#goldArrow)" class="order-path-anim"/>
            <g class="order-step-pop"><circle cx="71" cy="86" r="4.2" fill="#C73C32"/><text x="71" y="87.7" text-anchor="middle" fill="#FFF" font-size="4.6" font-weight="bold">4</text></g>
          `
        }
      ]
    }
  };

  function renderCurrentOrderStep() {
    const cfg = ORDER_STEPS_CONFIG[currentOrderMode];
    if (!cfg) return;
    const svg = document.getElementById("orderSvgOverlay");
    const banner = document.getElementById("orderDemoBanner");

    const defs = `
      <defs>
        <marker id="goldArrow" viewBox="0 0 10 10" refX="7" refY="5" markerWidth="4.5" markerHeight="4.5" orient="auto-start-reverse">
          <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#C73C32"></path>
        </marker>
      </defs>
    `;
    // 保留已完成步驟為靜態，只有最新一步播放動畫！
    let bodySvg = "";
    for (let i = 0; i < currentOrderStep; i++) {
      let s = cfg.steps[i].svg;
      if (i < currentOrderStep - 1) {
        s = s.replace(/class="order-path-anim"/g, "").replace(/class="order-step-pop"/g, "");
      }
      bodySvg += s;
    }
    svg.innerHTML = defs + bodySvg;

    const cur = cfg.steps[currentOrderStep - 1];
    const total = cfg.steps.length;
    const nextBtnHtml = cur.nextLabel
      ? `<button type="button" class="btn-next-arrow-pulse" onclick="advanceOrderStep()">${cur.nextLabel} ▶</button>`
      : `<button type="button" class="btn-soft" style="padding:4px 12px;font-size:16px;" onclick="showOrderDemo('${currentOrderMode}', true)">🔄 重播</button>`;

    banner.innerHTML = `<span>🧭 ${cfg.title}（${currentOrderStep}/${total}）：${cur.hint}</span>${nextBtnHtml}`;
    banner.classList.add("visible");
  }

  function showOrderDemo(mode, forceRestart = false) {
    stopSpeech(); // 嚴格確保完全無語音朗讀！
    if (currentOrderMode === mode && !forceRestart) {
      advanceOrderStep();
      return;
    }
    resetFatherZoom();
    currentOrderMode = mode;
    currentOrderStep = 1;
    document.querySelectorAll(".order-mini-btn").forEach(b => {
      b.classList.toggle("active", b.dataset.demo === mode);
    });
    playChime("idiom");
    renderCurrentOrderStep();
  }

  function advanceOrderStep() {
    stopSpeech();
    const cfg = ORDER_STEPS_CONFIG[currentOrderMode];
    if (!cfg) return;
    if (currentOrderStep < cfg.steps.length) {
      currentOrderStep++;
      playChime("idiom");
      renderCurrentOrderStep();
    } else {
      currentOrderStep = 1;
      playChime("idiom");
      renderCurrentOrderStep();
    }
  }

  function clearOrderDemo() {
    currentOrderMode = null;
    currentOrderStep = 0;
    document.getElementById("orderSvgOverlay").innerHTML = "";
    const banner = document.getElementById("orderDemoBanner");
    if (banner) banner.classList.remove("visible");
    document.querySelectorAll(".order-mini-btn").forEach(b => b.classList.remove("active"));
  }

  // ------------------------------------------------------------------------
  // 10. 第三幕：AI 小作家魔法師（完整融入原版 HTML ＋ 離線三選一，無投票）
  // ------------------------------------------------------------------------
  let magicPerson = "爸爸";
  let magicPart = "眼睛";

  function switchAiSubtab(tab) {
    document.getElementById("tabAiMagic").classList.toggle("active", tab === "magic");
    document.getElementById("tabAiOffline").classList.toggle("active", tab === "offline");
    document.getElementById("pane-ai-magic").classList.toggle("active", tab === "magic");
    document.getElementById("pane-ai-offline").classList.toggle("active", tab === "offline");
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function magicGetPromptPlain() {
    const p = magicPerson.trim() || "＿＿＿＿";
    const part = magicPart.trim() || "＿＿＿＿";
    return `你好！我是小三學生，我想寫【人物：${p}】的【部位：${part}】外貌。請用適合三年級的四字詞語和比喻句子，幫我寫 3 個生動又具體的句子。`;
  }

  function magicRenderPrompt() {
    const p = escapeHtml(magicPerson.trim() || "＿＿＿＿");
    const part = escapeHtml(magicPart.trim() || "＿＿＿＿");
    document.getElementById("magicPromptDisplay").innerHTML =
      `「你好！我是小三學生，我想寫<span class="slot-hl">【人物：${p}】</span>的<span class="slot-hl">【部位：${part}】</span>外貌。請用適合三年級的四字詞語和比喻句子，幫我寫 3 個生動又具體的句子。」`;

    const hintBox = document.getElementById("magicVocabHint");
    const v = window.LESSON_DATA.magicVocabMap[magicPart.trim()];
    if (v) {
      hintBox.innerHTML =
        `💡 <strong>「${escapeHtml(magicPart.trim())}」詞彙參考：</strong>` +
        `${v.label}：<span class="tag-abb">${v.w1}</span> ` +
        `四字詞語：<span class="tag-4c">${v.w2}</span>（${v.tip}）`;
    } else {
      hintBox.innerHTML = "💡 點選上方「部位」按鈕，即可查看對應詞語參考！";
    }

    // 同步高亮按鈕狀態
    document.querySelectorAll("[data-mperson], [data-mperson-pill]").forEach(el => {
      const val = el.dataset.mperson || el.dataset.mpersonPill;
      el.classList.toggle("active", val === magicPerson.trim());
    });
    document.querySelectorAll("[data-mpart]").forEach(el => {
      el.classList.toggle("active", el.dataset.mpart === magicPart.trim());
    });
  }

  function magicSelectPerson(name) {
    magicPerson = name;
    document.getElementById("magicPersonInput").value = name;
    magicRenderPrompt();
  }

  function magicSelectPart(part) {
    magicPart = part;
    document.getElementById("magicPartInput").value = part;
    magicRenderPrompt();
  }

  function magicOnCustomInput() {
    magicPerson = document.getElementById("magicPersonInput").value;
    magicPart = document.getElementById("magicPartInput").value;
    magicRenderPrompt();
  }

  function magicResetSelections() {
    magicPerson = "";
    magicPart = "";
    document.getElementById("magicPersonInput").value = "";
    document.getElementById("magicPartInput").value = "";
    magicRenderPrompt();
    const strip = document.getElementById("magicStatusStrip");
    strip.className = "magic-status-strip";
    strip.textContent = "👆 已恢復空白！請重新點選人物與部位。";
  }

  function fallbackCopy(text) {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.left = "-9999px";
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    let ok = false;
    try { ok = document.execCommand("copy"); } catch (e) { ok = false; }
    document.body.removeChild(ta);
    return ok;
  }

  async function magicCopyPrompt(silent = false) {
    const text = magicGetPromptPlain();
    let ok = false;
    if (navigator.clipboard && window.isSecureContext) {
      try { await navigator.clipboard.writeText(text); ok = true; } catch (e) { ok = fallbackCopy(text); }
    } else {
      ok = fallbackCopy(text);
    }

    const btn = document.getElementById("magicCopyBtn");
    const title = document.getElementById("magicCopyTitle");
    const sub = document.getElementById("magicCopySub");
    const strip = document.getElementById("magicStatusStrip");

    if (ok) {
      playChime("idiom");
      btn.classList.add("copied");
      title.textContent = "✅ 已複製！";
      sub.textContent = "請點下方前往 AI";
      if (!magicPerson.trim() || !magicPart.trim()) {
        strip.className = "magic-status-strip warn";
        strip.textContent = "已複製提示詞！提醒：人物或部位仍為「＿＿＿」，貼上後記得填寫再送出。";
      } else {
        strip.className = "magic-status-strip ok";
        strip.textContent = `已複製！【${magicPerson.trim()}／${magicPart.trim()}】提示詞已準備好，請點下方連結貼上！`;
      }
      setTimeout(() => {
        btn.classList.remove("copied");
        title.textContent = "📋 複製";
        sub.textContent = "一鍵複製提示詞";
      }, 2800);
    } else if (!silent) {
      strip.className = "magic-status-strip warn";
      strip.textContent = "請選取上方綠色框內的句子後，按 Ctrl + C 複製。";
    }
  }

  // 分頁 B：全離線三選一（無投票，支援老師自訂輸入）
  let offlinePerspectiveOn = true;
  let customEditMode = false;

  function initOfflineSelect() {
    const sel = document.getElementById("offlinePresetSelect");
    const keys = Object.keys(window.LESSON_DATA.offlineDemos);
    sel.innerHTML = keys.map(k => `<option value="${k}">${window.LESSON_DATA.offlineDemos[k].label}</option>`).join("");
  }

  function formatMarkedSentence(marked) {
    if (!offlinePerspectiveOn) {
      return escapeHtml(marked.replace(/\{[is]:([^}]+)\}/g, "$1"));
    }
    return escapeHtml(marked)
      .replace(/\{i:([^}]+)\}/g, `<span class="hl-idiom-inline">$1</span>`)
      .replace(/\{s:([^}]+)\}/g, `<span class="hl-simile-inline">$1</span>`);
  }

  function loadOfflineDemoPreset(animateReveal = false) {
    const sel = document.getElementById("offlinePresetSelect");
    const key = sel.value || "爸爸_眼睛";
    const demo = window.LESSON_DATA.offlineDemos[key];
    const [pName, partName] = key.split("_");

    document.getElementById("offlinePromptPreview").innerHTML =
      `🪄 <strong>使用提示詞</strong>：「你好！我是小三學生，我想寫<strong>【人物：${pName}】</strong>的<strong>【部位：${partName}】</strong>外貌。請用適合三年級的四字詞語和比喻句子，幫我寫 3 個生動又具體的句子。」`;

    const st = clsState();
    const grid = document.getElementById("threeSentenceGrid");

    if (customEditMode) {
      grid.innerHTML = st.customSentences.map((txt, idx) => `
        <div class="ai-sentence-card">
          <span class="sentence-num-badge">✏️ 老師自訂第 ${idx + 1} 句</span>
          <textarea class="ai-sentence-textarea" oninput="updateCustomSentence(${idx}, this.value)">${escapeHtml(txt)}</textarea>
          <div class="sentence-card-footer">
            <button type="button" class="btn-soft" style="padding:5px 12px;font-size:18px;" onclick="speakText(clsStateCustom(${idx}))">🔊 粵語朗讀</button>
            <button type="button" class="btn-primary" style="padding:6px 14px;font-size:18px;" onclick="chooseSentenceForNotice('${demo.targetPart}', clsStateCustom(${idx}))">📌 選入《尋人啟事》</button>
          </div>
        </div>
      `).join("");
      return;
    }

    grid.innerHTML = demo.sentences.map((s, idx) => {
      const isChosen = st.chosenAiSentence && st.chosenAiSentence.text === s.raw;
      return `
        <div class="ai-sentence-card ${isChosen ? "chosen" : ""}" style="${animateReveal ? `animation: popIdiomIn 0.4s ${idx * 0.14}s both;` : ""}">
          <span class="sentence-num-badge">${isChosen ? "👑 已選為最佳第 " + (idx + 1) + " 句" : "✨ AI 生成・第 " + (idx + 1) + " 句"}</span>
          <div class="ai-sentence-text">${formatMarkedSentence(s.marked)}</div>
          <div class="sentence-card-footer">
            <button type="button" class="btn-soft" style="padding:6px 13px;font-size:18px;" onclick="speakText('${s.raw.replace(/'/g, "")}')">🔊 朗讀</button>
            <button type="button" class="btn-primary" style="padding:6px 14px;font-size:18px;" onclick="chooseSentenceForNotice('${demo.targetPart}', '${s.raw.replace(/'/g, "")}')">
              ${isChosen ? "✅ 已選入啟事" : "📌 選為最佳句子"}
            </button>
          </div>
        </div>
      `;
    }).join("");
  }

  function clsStateCustom(idx) {
    return clsState().customSentences[idx] || "";
  }

  function updateCustomSentence(idx, val) {
    clsState().customSentences[idx] = val;
    saveStore();
  }

  function triggerOfflineMagicReveal() {
    customEditMode = false;
    document.getElementById("btnToggleCustomEdit").textContent = "✏️ 老師自訂輸入句子";
    playChime("magic");
    loadOfflineDemoPreset(true);
    showToast("✨ 已離線生成 3 個生動描寫句，請選出最好的一句！");
  }

  function toggleOfflinePerspective() {
    offlinePerspectiveOn = !offlinePerspectiveOn;
    document.getElementById("btnToggleLensAll").textContent =
      offlinePerspectiveOn ? "🔍 魔法透視鏡：開啟" : "🔍 魔法透視鏡：關閉";
    loadOfflineDemoPreset(false);
  }

  function toggleCustomSentenceMode() {
    customEditMode = !customEditMode;
    document.getElementById("btnToggleCustomEdit").textContent =
      customEditMode ? "📚 返回離線示範句庫" : "✏️ 老師自訂輸入句子";
    loadOfflineDemoPreset(false);
  }

  function chooseSentenceForNotice(partId, text) {
    if (!text || !text.trim()) return;
    clsState().chosenAiSentence = { partId: partId || "features", text: text.trim() };
    saveStore();
    playChime("magic");
    loadOfflineDemoPreset(false);
    showToast("📌 已選定最佳句子！已自動帶入第四幕《尋人啟事》！");
  }

  // 小組倒數計時器
  let timerSec = 300;
  let timerRunning = false;
  let timerHandle = null;

  function renderTimerDisplay() {
    const m = String(Math.floor(timerSec / 60)).padStart(2, "0");
    const s = String(timerSec % 60).padStart(2, "0");
    document.getElementById("timerDisplay").textContent = `${m}:${s}`;
    document.getElementById("btnTimerPause").textContent = timerRunning ? "暫停" : "開始";
  }

  function startGroupTimer(mins) {
    timerSec = mins * 60;
    timerRunning = true;
    clearInterval(timerHandle);
    timerHandle = setInterval(() => {
      if (!timerRunning) return;
      if (timerSec > 0) {
        timerSec--;
        renderTimerDisplay();
      } else {
        timerRunning = false;
        clearInterval(timerHandle);
        renderTimerDisplay();
        playChime("magic");
        showToast("⏱ 小組活動時間到！請停筆準備分享好句子！");
      }
    }, 1000);
    renderTimerDisplay();
  }

  function togglePauseTimer() {
    if (!timerHandle && !timerRunning) {
      startGroupTimer(Math.max(1, Math.round(timerSec / 60)));
      return;
    }
    timerRunning = !timerRunning;
    renderTimerDisplay();
  }

  // QR Code 自訂更換
  function replaceQrImage(ev) {
    const file = ev.target.files && ev.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      document.getElementById("qrCodePreviewImg").src = reader.result;
      showToast("已更換為自訂 QR Code！");
    };
    reader.readAsDataURL(file);
  }

  function restoreDefaultQr() {
    document.getElementById("qrCodePreviewImg").src = "./assets/qrcode_ai_card.png";
    showToast("已恢復工作紙原版 QR Code！");
  }

  // ------------------------------------------------------------------------
  // 11. 第四幕：《尋人啟事》卷軸拼裝 & 課業第一頁對接圖譜
  // ------------------------------------------------------------------------
  function setWritingOrder(orderId) {
    clsState().writingOrder = orderId;
    saveStore();
    playChime("idiom");
    renderNoticeAct();
  }

  function getAssembledNoticeLines() {
    const st = clsState();
    const order = window.LESSON_DATA.writingOrders[st.writingOrder] || window.LESSON_DATA.writingOrders.wholeToPart;
    return order.sequence.map((partId, idx) => {
      const part = window.LESSON_DATA.bodyParts.find(p => p.id === partId);
      const isAiChosen = st.chosenAiSentence && st.chosenAiSentence.partId === partId;
      const bodyText = isAiChosen ? st.chosenAiSentence.text : part.noticeDefault;
      return {
        partId,
        partName: part.shortName,
        connector: order.connectors[idx],
        text: bodyText,
        isAiChosen
      };
    });
  }

  function renderNoticeAct() {
    const st = clsState();
    const order = window.LESSON_DATA.writingOrders[st.writingOrder] || window.LESSON_DATA.writingOrders.wholeToPart;

    document.querySelectorAll(".order-pill").forEach(b => {
      b.classList.toggle("active", b.dataset.order === order.id);
    });
    document.getElementById("orderDescLine").textContent = `📌 ${order.label}：${order.desc}`;

    const lines = getAssembledNoticeLines();
    const listEl = document.getElementById("noticeCardsList");
    listEl.innerHTML = lines.map((line, i) => `
      <div class="notice-line-card" style="animation: popIdiomIn 0.35s ${i * 0.06}s both;">
        <span class="notice-part-badge">${i + 1}. ${line.partName}${line.isAiChosen ? " ✨" : ""}</span>
        <div class="notice-line-text">
          <span class="connector-tag">${line.connector}</span>${escapeHtml(line.text)}
        </div>
        <button type="button" class="btn-soft" style="padding:5px 11px;font-size:17px;" onclick="speakText('${(line.connector + line.text).replace(/'/g, "")}')">🔊</button>
      </div>
    `).join("");

    // 印章狀態
    document.getElementById("noticeSealStamp").classList.toggle("stamped", !!st.noticeStamped);

    // 右側對接《寫作課業（四）》第一頁五大欄位
    const fieldGrid = document.getElementById("workbookFieldGrid");
    const lookParts = window.LESSON_DATA.bodyParts.filter(p => p.type === "look");
    fieldGrid.innerHTML = lookParts.map((p, idx) => {
      const picked = (st.starredPartWords[p.id] || []);
      const defaultSample = p.dadWords.slice(0, 3).map(x => x.w);
      const displayWords = picked.length ? picked : defaultSample;
      return `
        <div class="field-row-card">
          <div class="field-row-head">${idx + 1}. ${p.shortName}欄位 ${picked.length ? `<span style="color:#1F6E4A;font-size:17px;">（本班已選 ${picked.length} 詞）</span>` : `<span style="color:#64748B;font-size:17px;">（參考好詞）</span>`}</div>
          <div class="field-row-words">${displayWords.join("、")}</div>
        </div>
      `;
    }).join("");
  }

  function readFullNoticeAloud() {
    const lines = getAssembledNoticeLines();
    const full = "尋人啟事。尋找九歲黃香的爸爸。" + lines.map(l => l.connector + l.text).join("");
    speakText(full);
  }

  function stampAndPostNotice() {
    clsState().noticeStamped = true;
    saveStore();
    playChime("stamp");
    const stamp = document.getElementById("noticeSealStamp");
    stamp.classList.remove("stamped");
    void stamp.offsetWidth;
    stamp.classList.add("stamped");
    showToast("💮 神探認證印章已蓋下！馬上張貼《尋人啟事》！");
    setTimeout(() => goAct("actShowcase"), 1500);
  }

  // ------------------------------------------------------------------------
  // 11.5 第五幕：教師人像樹狀圖示範 ＋ 3A 學生佳作賞析 ＋ 師生對比
  // ------------------------------------------------------------------------
  let activeShowcaseId = "teacher";

  function selectShowcaseTab(id) {
    stopSpeech();
    activeShowcaseId = id;
    renderShowcaseAct();
  }

  function openLightbox(src, title) {
    document.getElementById("lightboxTitle").textContent = title || "作品大圖檢視";
    document.getElementById("lightboxImg").src = src;
    openModal("lightboxModal");
  }

  function renderShowcaseAct() {
    const items = window.LESSON_DATA.showcaseItems;
    const tabsWrap = document.getElementById("showcaseTabs");
    tabsWrap.innerHTML = items.map(it => `
      <button type="button" class="showcase-tab-btn ${it.id === activeShowcaseId ? "active" : ""}" onclick="selectShowcaseTab('${it.id}')">
        ${it.tabLabel}
      </button>
    `).join("");

    const item = items.find(x => x.id === activeShowcaseId) || items[0];
    const stage = document.getElementById("showcaseStage");

    if (item.id === "compare") {
      stage.innerHTML = `
        <div class="compare-grid">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;">
            <h2 class="showcase-heading">⚖️ ${item.title}</h2>
            <button type="button" class="btn-amber" onclick="speakText('${item.ttsSummary.replace(/'/g, "")}')">🔊 粵語朗讀小結</button>
          </div>

          <div class="compare-two-cols">
            <div class="compare-card">
              <h3>🌳 老師樹狀圖：結構有條理</h3>
              <div class="compare-thumbs">
                <div class="compare-thumb-item" onclick="openLightbox('./assets/showcase_teacher.png', '老師範例：人像圖與樹狀詞彙')">
                  <img src="./assets/showcase_teacher.png" alt="老師樹狀圖" />
                  <span class="compare-thumb-cap">🔍 點擊放大老師樹狀圖</span>
                </div>
              </div>
              <div class="compare-point">✔ <strong>分部位畫樹狀圖</strong>，六個外貌部位一目了然！</div>
              <div class="compare-point">✔ <strong>疊字詞對照四字詞</strong>（烏溜溜 ➔ 烏黑亮麗），輕鬆升級！</div>
              <div class="compare-point" style="color:#1D5A8A;font-weight:bold;">➜ 學習重點：學會分類與描寫次序，選詞更準確！</div>
            </div>

            <div class="compare-card student-side">
              <h3>🌟 3A 同學佳作：觀察真摯動人</h3>
              <div class="compare-thumbs">
                <div class="compare-thumb-item" onclick="openLightbox('./assets/showcase_stu1_mom.png', '高嘉慧《媽媽》(3A)')">
                  <img src="./assets/showcase_stu1_mom.png" alt="高嘉慧" />
                  <span class="compare-thumb-cap">高嘉慧《媽媽》</span>
                </div>
                <div class="compare-thumb-item" onclick="openLightbox('./assets/showcase_stu2_dad.png', '蘇柏熹《爸爸》(3A)')">
                  <img src="./assets/showcase_stu2_dad.png" alt="蘇柏熹" />
                  <span class="compare-thumb-cap">蘇柏熹《爸爸》</span>
                </div>
                <div class="compare-thumb-item" onclick="openLightbox('./assets/showcase_stu3_friend.png', '吳朗廷《梁信行》(3A)')">
                  <img src="./assets/showcase_stu3_friend.png" alt="吳朗廷" />
                  <span class="compare-thumb-cap">吳朗廷《梁信行》</span>
                </div>
              </div>
              <div class="compare-point">✔ <strong>發現生活真實細節</strong>，如爸爸「雙手粗糙、掌心長繭」！</div>
              <div class="compare-point">✔ <strong>詞彙豐富會寫比喻句</strong>，如「像一朵盛開的小花」！</div>
              <div class="compare-point" style="color:#B8332A;font-weight:bold;">➜ 學習重點：真實觀察身邊家人，善用比喻句！</div>
            </div>
          </div>

          <div class="compare-key-banner">
            🔑 互相學習金鑰匙：用老師的「樹狀結構」整理觀察次序 ＋ 同學的「真實細節與比喻句」，寫作就滿分！
          </div>
        </div>
      `;
      return;
    }

    const upgradesHtml = item.upgrades ? `
      <div class="upgrade-ladder-grid">
        ${item.upgrades.map(u => `
          <div class="upgrade-ladder-item" onclick="speakText('${u.part}，由${u.from}升級做${u.to}')">
            <div style="font-size:18px;color:#5C4018;">${u.part}升級</div>
            <span style="color:#1F6E4A;">${u.from}</span> ➔ <span style="color:#B8332A;">${u.to}</span>
          </div>
        `).join("")}
      </div>
    ` : "";

    stage.innerHTML = `
      <div class="showcase-split">
        <div class="showcase-image-panel">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
            <span style="font-size:20px;font-weight:bold;color:#1A2B44;">🖼️ 作品原圖展示</span>
            <button type="button" class="btn-soft" style="padding:4px 12px;font-size:17px;" onclick="openLightbox('${item.img}', '${escapeHtml(item.title)}')">🔍 全屏放大原圖</button>
          </div>
          <div class="showcase-img-wrap" onclick="openLightbox('${item.img}', '${escapeHtml(item.title)}')">
            <img src="${item.img}" alt="${escapeHtml(item.title)}" />
          </div>
          <div style="text-align:center;font-size:18px;color:#5C4A2B;">${item.imgCaption}</div>
        </div>

        <div class="showcase-info-panel">
          <div>
            <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;">
              <h2 class="showcase-heading">${item.title}</h2>
              <button type="button" class="btn-amber" style="padding:7px 16px;font-size:19px;" onclick="speakText('${item.ttsSummary.replace(/'/g, "")}')">🔊 粵語點評</button>
            </div>
            <div style="font-size:20px;color:#66502E;margin-top:4px;font-weight:bold;">${item.subtitle}</div>
          </div>

          <div style="display:flex;flex-direction:column;gap:12px;">
            ${item.highlights.map(h => `
              <div class="showcase-highlight-card ${h.color}">
                <div class="showcase-highlight-title">${h.tag}</div>
                <div class="showcase-highlight-text">${h.text}</div>
              </div>
            `).join("")}
          </div>

          ${upgradesHtml}

          <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;padding-top:4px;">
            <span style="font-size:19px;color:#475061;">💡 點擊左側作品原圖即可全屏放大講評！</span>
            <button type="button" class="btn-navy" style="padding:7px 16px;font-size:19px;" onclick="nextShowcaseItem()">下一個賞析 ▶</button>
          </div>
        </div>
      </div>
    `;
  }

  function nextShowcaseItem() {
    const items = window.LESSON_DATA.showcaseItems;
    const idx = items.findIndex(x => x.id === activeShowcaseId);
    if (idx < items.length - 1) {
      selectShowcaseTab(items[idx + 1].id);
    } else {
      goAct("act5");
    }
  }

  // ------------------------------------------------------------------------
  // 12. 終幕：雪夜重逢與團圓結語
  // ------------------------------------------------------------------------
  function showReunionEnding() {
    setAmbientMode("snow");
    renderGlowSpots("endingGlowLayer", [{ x: 61, y: 31, size: 190 }, { x: 76, y: 48, size: 280 }]);
    document.getElementById("endingBg").style.backgroundImage = "url('./assets/bg_09_reunion.jpg')";
    document.getElementById("endingVignette").className = "ending-vignette reunion-mode";
    document.getElementById("endingReunionView").style.display = "flex";
    document.getElementById("endingFamilyView").style.display = "none";
  }

  function showFamilyEnding() {
    stopSpeech();
    setAmbientMode("warmdust");
    renderGlowSpots("endingGlowLayer", [{ x: 28, y: 65, size: 170 }, { x: 8, y: 45, size: 140 }]);
    document.getElementById("endingBg").style.backgroundImage = "url('./assets/bg_10_family.jpg')";
    document.getElementById("endingVignette").className = "ending-vignette";
    document.getElementById("endingReunionView").style.display = "none";
    document.getElementById("endingFamilyView").style.display = "flex";
    playChime("magic");
  }

  function openSummaryModal() {
    const st = clsState();
    const order = window.LESSON_DATA.writingOrders[st.writingOrder] || window.LESSON_DATA.writingOrders.wholeToPart;
    const body = document.getElementById("summaryModalBody");
    body.innerHTML = `
      <div class="vocab-section-card">
        <strong>🏫 班級：</strong>${store.activeClass}<br/>
        <strong>🔴 已收集外貌四字詞：</strong>${st.collectedLooks.length} 個<br/>
        <strong>🔵 已收集美德神態詞：</strong>${st.collectedVirtues.length} 個<br/>
        <strong>🧭 選用描寫次序：</strong>${order.label}
      </div>
      <div class="vocab-section-card" style="background:#FFF8E8;">
        <strong>✨ 本班精選 AI 優選句：</strong>
        <div style="margin-top:6px;color:#8E251E;font-weight:bold;">
          ${st.chosenAiSentence ? escapeHtml(st.chosenAiSentence.text) : "（尚未在第三幕離線示範區點選佳句）"}
        </div>
      </div>
    `;
    openModal("summaryModal");
  }

  // ------------------------------------------------------------------------
  // 13. 左下角多班級管理
  // ------------------------------------------------------------------------
  function renderClassModal() {
    const grid = document.getElementById("classListGrid");
    grid.innerHTML = Object.keys(store.classes).map(name => `
      <button type="button" class="class-chip-btn ${name === store.activeClass ? "active" : ""}" onclick="switchClass('${escapeHtml(name)}')">
        ${name === store.activeClass ? "✅ " : ""}${escapeHtml(name)}
      </button>
    `).join("");
  }

  function switchClass(name) {
    stopSpeech();
    store.activeClass = name;
    saveStore();
    document.getElementById("currentClassBadge").textContent = name;
    updateClueBagBadge(false);
    closeModal("classModal");
    goAct(clsState().currentAct || "cover");
    showToast(`已切換至 ${name}，並載入該班進度！`);
  }

  function addNewClass() {
    const input = document.getElementById("newClassNameInput");
    const name = input.value.trim();
    if (!name) return;
    if (!store.classes[name]) {
      store.classes[name] = createBlankClassState();
    }
    input.value = "";
    switchClass(name);
  }

  function resetCurrentClassProgress() {
    if (!confirm(`確定要清空「${store.activeClass}」的所有收集詞彙與進度嗎？`)) return;
    store.classes[store.activeClass] = createBlankClassState();
    saveStore();
    updateClueBagBadge(false);
    closeModal("classModal");
    goAct("cover");
    showToast(`已重置 ${store.activeClass} 的所有課堂進度。`);
  }

  // ------------------------------------------------------------------------
  // 14. 掛載全域函數並初始化
  // ------------------------------------------------------------------------
  Object.assign(window, {
    goAct,
    startLessonFromCover,
    toggleFontFamily,
    toggleLargeFont,
    toggleFullscreen,
    setTtsLang,
    toggleTtsRate,
    speakText,
    stopSpeech,
    openModal,
    closeModal,
    backdropClose,
    openClueBagModal,
    jumpStoryFrame,
    changeStoryFrame,
    toggleStoryHighlightMode,
    onClickStoryIdiom,
    collectAllCurrentFrameClues,
    triggerEasterEgg,
    playCurrentStoryNarration,
    selectBodyPart,
    resetFatherZoom,
    onClickVocabWord,
    toggleFamilyVocab,
    readAllPartDadWords,
    toggleSimileAnalysis,
    speakCurrentSimile,
    showOrderDemo,
    advanceOrderStep,
    clearOrderDemo,
    switchAiSubtab,
    magicSelectPerson,
    magicSelectPart,
    magicOnCustomInput,
    magicResetSelections,
    magicCopyPrompt,
    magicGetPromptPlain,
    loadOfflineDemoPreset,
    triggerOfflineMagicReveal,
    toggleOfflinePerspective,
    toggleCustomSentenceMode,
    chooseSentenceForNotice,
    updateCustomSentence,
    clsStateCustom,
    startGroupTimer,
    togglePauseTimer,
    replaceQrImage,
    restoreDefaultQr,
    setWritingOrder,
    readFullNoticeAloud,
    stampAndPostNotice,
    selectShowcaseTab,
    openLightbox,
    nextShowcaseItem,
    showReunionEnding,
    showFamilyEnding,
    openSummaryModal,
    switchClass,
    addNewClass,
    resetCurrentClassProgress
  });

  // 預載全部場次背景圖（確保線上切換即時呈現不黑屏）
  function preloadAllSceneBgs() {
    const urls = new Set([
      "./assets/bg_06_snow_out.jpg?v=2",
      "./assets/bg_09_reunion.jpg?v=2",
      "./assets/bg_10_family.jpg?v=2"
    ]);
    if (window.LESSON_DATA && Array.isArray(window.LESSON_DATA.storyFrames)) {
      window.LESSON_DATA.storyFrames.forEach((f) => {
        if (f.bg) urls.add(f.bg + (f.bg.includes("?") ? "&v=2" : "?v=2"));
        if (f.easterEgg && f.easterEgg.altBg) {
          urls.add(f.easterEgg.altBg + (f.easterEgg.altBg.includes("?") ? "&v=2" : "?v=2"));
        }
      });
    }
    urls.forEach((src) => {
      const img = new Image();
      img.src = src;
    });
  }

  // 啟動初始化
  preloadAllSceneBgs();
  applyAppearanceSettings();
  initOfflineSelect();
  document.getElementById("currentClassBadge").textContent = store.activeClass;
  updateClueBagBadge(false);
  updateCoverButton();
  magicRenderPrompt();
  renderTimerDisplay();
  setAmbientMode("snow");
})();
