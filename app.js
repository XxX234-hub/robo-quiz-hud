// ==========================================================================
// ROBO-HUD // 全能训练仓核心控制器
// ==========================================================================
(() => {
  const STORAGE_KEY = 'robo_hud_state_v1';
  const CUSTOM_BANK_KEY = 'robo_hud_custom_bank_v1';

  const RANKS = [
    { lv: 1, name: '见习装调员', xp: 0 },
    { lv: 2, name: '传感器技师', xp: 150 },
    { lv: 3, name: 'SLAM 导航官', xp: 450 },
    { lv: 4, name: 'ROS 控制专家', xp: 900 },
    { lv: 5, name: '系统联调总师', xp: 1600 },
    { lv: 6, name: '首席机器人指挥官', xp: 2600 }
  ];

  // 默认持久化状态
  const defaultState = () => ({
    records: {},      // { [id]: { lastCorrect: bool, attempts: n, wrongCount: n, lastAnswer: str } }
    wrongIds: [],     // 错题本 ID 列表
    starIds: [],      // 收藏 ID 列表
    xp: 0,
    maxCombo: 0,
    lastSeqId: 1,
    examHistory: [],  // [{ date, score, total, correct, durationSec, modeName }]
    prefs: {
      muted: false,
      lowMotion: false,
      autoNext: true,
      autoClearWrong: true,
      tts: false
    }
  });

  let state = loadState();
  let questions = loadBank();

  // 运行时会话状态
  let activeTab = 'train';      // train | exam | wrong | study | analytics | bank
  let trainMode = 'seq';        // seq | random | wrong | exam
  let deck = [];                // 当前题目队列
  let deckIdx = 0;              // 当前题索引
  let currentCombo = 0;
  let answeredMap = {};         // 当前会话已作答记录 { [qId]: choice }
  let autoNextTimer = null;

  // 模拟考状态
  let examConfig = { count: 50, minutes: 45, name: '标准模拟卷 (50题 / 45分钟)' };
  let examRunning = false;
  let examSubmitted = false;
  let examStartTs = 0;
  let examRemainSec = 0;
  let examTimerHandle = null;

  // 筛选器状态
  let filters = {
    sector: 'ALL',
    type: 'ALL',
    diff: 'ALL',
    status: 'ALL'
  };

  // ========================================================================
  // 存储与题库加载
  // ========================================================================
  function loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return defaultState();
      const parsed = JSON.parse(raw);
      return {
        ...defaultState(),
        ...parsed,
        prefs: { ...defaultState().prefs, ...(parsed.prefs || {}) }
      };
    } catch {
      return defaultState();
    }
  }

  function saveState() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch (e) {
      console.warn('localStorage save failed:', e);
    }
  }

  function loadBank() {
    try {
      const raw = localStorage.getItem(CUSTOM_BANK_KEY);
      if (raw) {
        const arr = JSON.parse(raw);
        if (Array.isArray(arr) && arr.length > 0) return arr;
      }
    } catch {}
    return window.DEFAULT_QUESTIONS.slice();
  }

  function getSectorKey(code = '') {
    const parts = String(code).split('-');
    return parts.length >= 2 ? `${parts[0]}-${parts[1]}` : 'A-A';
  }

  function getSectorInfo(code = '') {
    const key = getSectorKey(code);
    return window.ROBO_EXAM_META.sectors[key] || { name: key, short: key, color: '#00f0ff' };
  }

  // ========================================================================
  // Toast 通知
  // ========================================================================
  function toast(msg, type = 'info') {
    const box = document.getElementById('toast-container');
    if (!box) return;
    const el = document.createElement('div');
    el.className = `toast ${type}`;
    el.textContent = msg;
    box.appendChild(el);
    setTimeout(() => {
      el.style.opacity = '0';
      el.style.transform = 'translateX(20px)';
      el.style.transition = 'all 0.25s ease';
      setTimeout(() => el.remove(), 260);
    }, 2400);
  }

  // ========================================================================
  // 遥测侧栏 & 段位渲染
  // ========================================================================
  function updateTelemetry() {
    const total = questions.length;
    const recValues = Object.values(state.records);
    const doneCount = recValues.length;
    const okCount = recValues.filter((r) => r.lastCorrect).length;
    const acc = doneCount > 0 ? Math.round((okCount / doneCount) * 100) : 0;

    // 段位计算
    let curRank = RANKS[0];
    let nextRank = RANKS[1];
    for (let i = 0; i < RANKS.length; i++) {
      if (state.xp >= RANKS[i].xp) {
        curRank = RANKS[i];
        nextRank = RANKS[i + 1] || null;
      }
    }
    const pct = nextRank
      ? Math.min(100, Math.round(((state.xp - curRank.xp) / (nextRank.xp - curRank.xp)) * 100))
      : 100;

    setText('rank-name', curRank.name);
    setText('rank-lv', `LV.${curRank.lv}`);
    setText('xp-current', `${state.xp} XP`);
    setText('xp-next', nextRank ? `距下一级 ${nextRank.xp - state.xp} XP` : 'MAX LEVEL');
    const xpFill = document.getElementById('xp-bar-fill');
    if (xpFill) xpFill.style.width = pct + '%';

    setText('stat-done', `${doneCount}/${total}`);
    setText('stat-acc', `${acc}%`);
    setText('stat-wrong', String(state.wrongIds.length));
    setText('stat-star', String(state.starIds.length));
    setText('nav-wrong-count', String(state.wrongIds.length));
    setText('bank-total-count', String(total));

    // 连击显示
    const comboBox = document.getElementById('combo-widget');
    const comboNum = document.getElementById('combo-num');
    if (comboNum) comboNum.textContent = `${currentCombo}x`;
    setText('combo-max', `最高 ${state.maxCombo}x`);
    if (comboBox) comboBox.classList.toggle('hot', currentCombo >= 5);
    document.body.classList.toggle('overdrive', currentCombo >= 5 && !state.prefs.lowMotion);
  }

  function setText(id, val) {
    const el = document.getElementById(id);
    if (el) el.textContent = val;
  }

  // ========================================================================
  // 题目筛选与队列构建
  // ========================================================================
  function getFilteredQuestions() {
    return questions.filter((q) => {
      if (filters.sector !== 'ALL' && getSectorKey(q.code) !== filters.sector) return false;
      if (filters.type !== 'ALL' && q.type !== filters.type) return false;
      if (filters.diff !== 'ALL' && String(q.diff) !== String(filters.diff)) return false;
      if (filters.status === 'UNSEEN' && state.records[q.id]) return false;
      if (filters.status === 'WRONG' && !state.wrongIds.includes(q.id)) return false;
      if (filters.status === 'STAR' && !state.starIds.includes(q.id)) return false;
      return true;
    });
  }

  function shuffle(arr) {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }

  function startTrainSession(mode = 'seq', jumpToId = null) {
    clearAutoNext();
    stopExamTimer();
    examRunning = false;
    examSubmitted = false;
    trainMode = mode;
    answeredMap = {};

    let list = [];
    if (mode === 'wrong') {
      list = questions.filter((q) => state.wrongIds.includes(q.id));
    } else {
      list = getFilteredQuestions();
      if (mode === 'random') list = shuffle(list);
    }

    deck = list;
    if (jumpToId !== null) {
      const idx = deck.findIndex((q) => q.id === jumpToId);
      deckIdx = idx >= 0 ? idx : 0;
    } else if (mode === 'seq' && filters.sector === 'ALL' && filters.type === 'ALL' && filters.diff === 'ALL' && filters.status === 'ALL') {
      const idx = deck.findIndex((q) => q.id === state.lastSeqId);
      deckIdx = idx >= 0 ? idx : 0;
    } else {
      deckIdx = 0;
    }

    switchView('train');
    renderQuizCard(true);
  }

  // ========================================================================
  // 模拟考系统
  // ========================================================================
  function startMockExam() {
    clearAutoNext();
    stopExamTimer();
    trainMode = 'exam';
    examRunning = true;
    examSubmitted = false;
    answeredMap = {};

    // 按题库真实单选/判断比例智能抽题
    const singles = shuffle(questions.filter((q) => q.type === '单选题'));
    const judges = shuffle(questions.filter((q) => q.type === '判断题'));
    const targetCount = Math.min(examConfig.count, questions.length);
    const singleRatio = singles.length / Math.max(1, questions.length);
    const singleTarget = Math.min(singles.length, Math.round(targetCount * singleRatio));
    const judgeTarget = Math.min(judges.length, targetCount - singleTarget);

    deck = [...singles.slice(0, singleTarget), ...judges.slice(0, judgeTarget)];
    if (deck.length < targetCount) {
      const used = new Set(deck.map((q) => q.id));
      for (const q of shuffle(questions)) {
        if (!used.has(q.id)) {
          deck.push(q);
          if (deck.length >= targetCount) break;
        }
      }
    }
    deckIdx = 0;
    examStartTs = Date.now();
    examRemainSec = examConfig.minutes * 60;

    switchView('train');
    updateExamTimerUI();
    examTimerHandle = setInterval(() => {
      examRemainSec--;
      updateExamTimerUI();
      if (examRemainSec <= 0) {
        submitMockExam(true);
      }
    }, 1000);

    window.RoboAudio.switchCard();
    toast(`模拟考已启动：${deck.length} 题 / ${examConfig.minutes} 分钟`, 'ok');
    renderQuizCard(true);
  }

  function stopExamTimer() {
    if (examTimerHandle) {
      clearInterval(examTimerHandle);
      examTimerHandle = null;
    }
    const badge = document.getElementById('exam-timer');
    if (badge) {
      badge.classList.remove('show', 'danger');
    }
  }

  function updateExamTimerUI() {
    const badge = document.getElementById('exam-timer');
    if (!badge) return;
    if (!examRunning) {
      badge.classList.remove('show');
      return;
    }
    badge.classList.add('show');
    const m = Math.floor(Math.max(0, examRemainSec) / 60);
    const s = Math.max(0, examRemainSec) % 60;
    badge.textContent = `⏱ ${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
    badge.classList.toggle('danger', examRemainSec <= 180);
  }

  function submitMockExam(autoTimeout = false) {
    if (!examRunning) return;
    if (!autoTimeout) {
      const unanswered = deck.filter((q) => answeredMap[q.id] === undefined).length;
      if (unanswered > 0 && !confirm(`还有 ${unanswered} 道题尚未作答，确定现在交卷评分吗？`)) {
        return;
      }
    }
    stopExamTimer();
    examRunning = false;
    examSubmitted = true;

    const durationSec = Math.max(1, Math.round((Date.now() - examStartTs) / 1000));
    let correct = 0;
    const wrongList = [];
    const sectorStats = {};

    deck.forEach((q) => {
      const sec = getSectorKey(q.code);
      if (!sectorStats[sec]) sectorStats[sec] = { total: 0, ok: 0 };
      sectorStats[sec].total++;

      const userAns = answeredMap[q.id];
      const isOk = userAns === q.ans;
      if (isOk) {
        correct++;
        sectorStats[sec].ok++;
      } else {
        wrongList.push(q);
      }
      if (userAns !== undefined) {
        recordAnswer(q, isOk, userAns, true);
      }
    });

    const score = Math.round((correct / Math.max(1, deck.length)) * 100);
    state.xp += Math.round(score * 0.8);
    state.examHistory.unshift({
      date: new Date().toLocaleString(),
      score,
      total: deck.length,
      correct,
      durationSec,
      modeName: examConfig.name
    });
    state.examHistory = state.examHistory.slice(0, 20);
    saveState();
    updateTelemetry();

    window.RoboAudio.fanfare();
    if (score >= 60) {
      window.RoboFX.burstSuccess(window.innerWidth * 0.5, window.innerHeight * 0.35, 8);
    }

    renderExamReport({ score, correct, total: deck.length, durationSec, sectorStats, wrongList, autoTimeout });
    switchView('exam');
  }

  function renderExamReport(rep) {
    const setupEl = document.getElementById('exam-setup-panel');
    const reportEl = document.getElementById('exam-report-panel');
    if (setupEl) setupEl.style.display = 'none';
    if (reportEl) reportEl.style.display = 'block';

    const passed = rep.score >= 60;
    const min = Math.floor(rep.durationSec / 60);
    const sec = rep.durationSec % 60;
    const circumference = 2 * Math.PI * 58;
    const offset = circumference * (1 - rep.score / 100);

    let sectorHtml = '';
    Object.keys(rep.sectorStats).forEach((k) => {
      const s = rep.sectorStats[k];
      const info = window.ROBO_EXAM_META.sectors[k] || { name: k, color: '#00f0ff' };
      const rate = Math.round((s.ok / s.total) * 100);
      sectorHtml += `
        <div class="sector-bar-item">
          <div class="sector-bar-head">
            <span>${info.name} (${k})</span>
            <span style="font-family:var(--font-mono);color:${info.color}">${s.ok}/${s.total} (${rate}%)</span>
          </div>
          <div class="sector-bar-track">
            <div class="sector-bar-fill" style="width:${rate}%;background:${info.color}"></div>
          </div>
        </div>
      `;
    });

    reportEl.innerHTML = `
      <div class="panel-title">
        <span><span class="dot"></span>模拟考诊断报告 // DIAGNOSTIC REPORT</span>
        <span style="color:${passed ? 'var(--green)' : 'var(--red)'}">${passed ? 'PASSED · 合格' : 'FAILED · 待强化'}</span>
      </div>
      <div class="report-hero">
        <div class="score-ring">
          <svg viewBox="0 0 140 140">
            <circle cx="70" cy="70" r="58" fill="none" stroke="rgba(255,255,255,0.08)" stroke-width="10"/>
            <circle cx="70" cy="70" r="58" fill="none" stroke="${passed ? '#00ff9d' : '#ff3b5c'}" stroke-width="10"
              stroke-linecap="round" stroke-dasharray="${circumference}" stroke-dashoffset="${offset}"/>
          </svg>
          <div class="score-text">
            <div class="score-num" style="color:${passed ? 'var(--green)' : 'var(--red)'}">${rep.score}</div>
            <div class="score-sub">总分 100</div>
          </div>
        </div>
        <div>
          <h3 style="font-size:1.15rem;margin-bottom:8px;">${rep.autoTimeout ? '考试时间已到，系统已自动交卷' : '模拟考核已完成'}</h3>
          <p style="color:var(--text-dim);font-size:0.9rem;line-height:1.6;">
            本次共作答 <strong style="color:var(--text-main)">${rep.total}</strong> 题，答对 <strong style="color:var(--green)">${rep.correct}</strong> 题，错题/未答 <strong style="color:var(--red)">${rep.wrongList.length}</strong> 题，用时 <strong style="color:var(--cyan)">${min}分${sec}秒</strong>。获得经验值 <strong style="color:var(--amber)">+${Math.round(rep.score * 0.8)} XP</strong>。
          </p>
          <div class="btn-group" style="margin-top:16px;">
            <button class="cyber-btn primary" id="btn-exam-again">再来一套模拟卷</button>
            ${rep.wrongList.length > 0 ? `<button class="cyber-btn danger" id="btn-review-exam-wrong">复盘本卷错题 (${rep.wrongList.length})</button>` : ''}
            <button class="cyber-btn ghost" id="btn-back-exam-setup">返回考场设置</button>
          </div>
        </div>
      </div>
      <div class="hud-panel" style="background:rgba(4,10,22,0.5);">
        <div class="panel-title"><span><span class="dot"></span>各考评点掌握度拆解</span></div>
        <div class="sector-bars">${sectorHtml}</div>
      </div>
    `;

    document.getElementById('btn-exam-again')?.addEventListener('click', startMockExam);
    document.getElementById('btn-back-exam-setup')?.addEventListener('click', () => {
      reportEl.style.display = 'none';
      setupEl.style.display = 'block';
    });
    document.getElementById('btn-review-exam-wrong')?.addEventListener('click', () => {
      trainMode = 'wrong';
      deck = rep.wrongList;
      deckIdx = 0;
      answeredMap = {};
      switchView('train');
      renderQuizCard(true);
    });
  }

  // ========================================================================
  // 答题核心交互与动效反馈
  // ========================================================================
  function clearAutoNext() {
    if (autoNextTimer) {
      clearTimeout(autoNextTimer);
      autoNextTimer = null;
    }
  }

  function recordAnswer(q, isOk, userChoice, silent = false) {
    const prev = state.records[q.id] || { lastCorrect: false, attempts: 0, wrongCount: 0, lastAnswer: '' };
    prev.attempts++;
    prev.lastCorrect = isOk;
    prev.lastAnswer = userChoice;
    if (!isOk) {
      prev.wrongCount++;
      if (!state.wrongIds.includes(q.id)) state.wrongIds.push(q.id);
    }
    state.records[q.id] = prev;

    if (!silent) {
      if (isOk) {
        currentCombo++;
        if (currentCombo > state.maxCombo) state.maxCombo = currentCombo;
        state.xp += 10 + Math.min(20, currentCombo * 2);
        if (state.prefs.autoClearWrong && trainMode === 'wrong') {
          state.wrongIds = state.wrongIds.filter((id) => id !== q.id);
        }
      } else {
        currentCombo = 0;
      }
      if (trainMode === 'seq') state.lastSeqId = q.id;
      saveState();
      updateTelemetry();
    }
  }

  function handleOptionSelect(choice, evt) {
    const q = deck[deckIdx];
    if (!q) return;

    // 模拟考模式：只记录选择，不立即判对错
    if (trainMode === 'exam' && examRunning) {
      answeredMap[q.id] = choice;
      window.RoboAudio.click();
      renderQuizCard(false);
      if (state.prefs.autoNext && deckIdx < deck.length - 1) {
        clearAutoNext();
        autoNextTimer = setTimeout(() => goNext(), 260);
      }
      return;
    }

    // 已经答过当前题则不重复计分
    if (answeredMap[q.id] !== undefined) return;
    answeredMap[q.id] = choice;

    const isOk = choice === q.ans;
    recordAnswer(q, isOk, choice, false);

    // 获取点击位置触发粒子爆发
    const rect = evt?.currentTarget?.getBoundingClientRect();
    const fxX = rect ? rect.left + rect.width * 0.5 : window.innerWidth * 0.55;
    const fxY = rect ? rect.top + rect.height * 0.5 : window.innerHeight * 0.5;

    const card = document.getElementById('quiz-card');
    if (isOk) {
      const gainXp = 10 + Math.min(20, currentCombo * 2);
      window.RoboAudio.correct(currentCombo);
      window.RoboFX.burstSuccess(fxX, fxY, currentCombo);
      window.RoboFX.spawnCallout(
        fxX,
        fxY - 12,
        currentCombo >= 5 ? `COMBO ${currentCombo}x! +${gainXp} XP` : `+${gainXp} XP`,
        currentCombo >= 5
      );
      if (card) {
        card.classList.remove('shake-error');
        card.classList.add('flash-correct');
      }
      const comboNum = document.getElementById('combo-num');
      if (comboNum) {
        comboNum.classList.remove('combo-pop');
        void comboNum.offsetWidth;
        comboNum.classList.add('combo-pop');
      }
    } else {
      window.RoboAudio.wrong();
      window.RoboFX.burstError(fxX, fxY);
      if (card) {
        card.classList.remove('flash-correct', 'shake-error');
        void card.offsetWidth;
        card.classList.add('shake-error');
      }
      const vig = document.getElementById('alert-vignette');
      if (vig && !state.prefs.lowMotion) {
        vig.classList.remove('active');
        void vig.offsetWidth;
        vig.classList.add('active');
      }
    }

    renderQuizCard(false);

    if (isOk && state.prefs.autoNext && deckIdx < deck.length - 1) {
      clearAutoNext();
      autoNextTimer = setTimeout(() => goNext(), 680);
    }
  }

  function goPrev() {
    clearAutoNext();
    if (deckIdx > 0) {
      deckIdx--;
      window.RoboAudio.switchCard();
      renderQuizCard(true);
    }
  }

  function goNext() {
    clearAutoNext();
    if (deckIdx < deck.length - 1) {
      deckIdx++;
      window.RoboAudio.switchCard();
      renderQuizCard(true);
    } else if (trainMode === 'exam' && examRunning) {
      toast('已是最后一题，可点击右上角「交卷评分」', 'ok');
    } else {
      toast('已完成当前队列全部题目！', 'ok');
      window.RoboAudio.fanfare();
    }
  }

  function renderQuizCard(animateEnter = false) {
    const modeLabels = {
      seq: '顺序训练 · SEQUENTIAL',
      random: '随机突击 · BLITZ RANDOM',
      wrong: '错题攻坚 · ERROR LAB',
      exam: '限时模拟考 · MOCK EXAM'
    };
    setText('session-mode-tag', modeLabels[trainMode] || '训练舱');

    const submitExamBtn = document.getElementById('btn-submit-exam');
    if (submitExamBtn) {
      submitExamBtn.style.display = (trainMode === 'exam' && examRunning) ? 'inline-flex' : 'none';
    }

    const total = deck.length;
    const emptyEl = document.getElementById('empty-deck-box');
    const cardWrap = document.getElementById('card-perspective');

    if (total === 0) {
      setText('session-counter', '0 / 0');
      const fill = document.getElementById('session-progress-fill');
      if (fill) fill.style.width = '0%';
      if (emptyEl) emptyEl.style.display = 'block';
      if (cardWrap) cardWrap.style.display = 'none';
      return;
    }

    if (emptyEl) emptyEl.style.display = 'none';
    if (cardWrap) cardWrap.style.display = 'block';

    const q = deck[deckIdx];
    const progressPct = Math.round(((deckIdx + 1) / total) * 100);
    setText('session-counter', `${deckIdx + 1} / ${total}`);
    const fill = document.getElementById('session-progress-fill');
    if (fill) fill.style.width = progressPct + '%';

    const card = document.getElementById('quiz-card');
    if (animateEnter && card) {
      card.classList.remove('card-enter', 'flash-correct', 'shake-error');
      void card.offsetWidth;
      card.classList.add('card-enter');
    }

    const secInfo = getSectorInfo(q.code);
    const rec = state.records[q.id];
    const isStarred = state.starIds.includes(q.id);
    const isInWrong = state.wrongIds.includes(q.id);

    // 题目头部元信息
    setText('q-id-label', `NO.${String(q.id).padStart(3, '0')}`);
    const typeEl = document.getElementById('q-type-badge');
    if (typeEl) {
      typeEl.textContent = q.type;
      typeEl.className = `badge ${q.type === '单选题' ? 'type-single' : 'type-judge'}`;
    }
    setText('q-code-badge', `${q.code} · ${secInfo.short}`);
    setText('q-diff-badge', `难度 ${'★'.repeat(q.diff)}${'☆'.repeat(Math.max(0, 4 - q.diff))}`);

    const wrongBadge = document.getElementById('q-wrong-badge');
    if (wrongBadge) {
      if (rec && rec.wrongCount > 0) {
        wrongBadge.style.display = 'inline-block';
        wrongBadge.textContent = `历史错 ${rec.wrongCount} 次`;
      } else {
        wrongBadge.style.display = 'none';
      }
    }

    const starBtn = document.getElementById('btn-star-q');
    if (starBtn) {
      starBtn.classList.toggle('starred', isStarred);
      starBtn.textContent = isStarred ? '★ 已收藏' : '☆ 收藏';
    }

    const removeWrongBtn = document.getElementById('btn-remove-wrong');
    if (removeWrongBtn) {
      removeWrongBtn.style.display = isInWrong ? 'inline-flex' : 'none';
    }

    const userChoice = answeredMap[q.id];

    // 题干括号科幻填空槽高亮渲染
    const stemEl = document.getElementById('q-stem');
    if (stemEl) {
      const safeStem = escapeHtml(q.q);
      const isShowAns = !(trainMode === 'exam' && examRunning) && userChoice !== undefined;
      const fillText = isShowAns ? q.ans : '&nbsp;&nbsp;&nbsp;';
      const fillCls = isShowAns ? (userChoice === q.ans ? 'filled-ok' : 'filled-err') : '';
      stemEl.innerHTML = safeStem.replace(/[（(]\s*[）)]/g, `<span class="blank-slot ${fillCls}">${fillText}</span>`);
    }

    // 模拟考实时答题卡渲染
    const examNavPanel = document.getElementById('exam-nav-panel');
    const examNavGrid = document.getElementById('exam-nav-grid');
    if (examNavPanel && examNavGrid) {
      if (trainMode === 'exam' && examRunning) {
        examNavPanel.classList.add('show');
        const ansCount = deck.filter((item) => answeredMap[item.id] !== undefined).length;
        setText('exam-answered-stat', `已答 ${ansCount} / ${deck.length}`);
        examNavGrid.innerHTML = '';
        deck.forEach((item, idx) => {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'exam-nav-cell';
          if (answeredMap[item.id] !== undefined) btn.classList.add('answered');
          if (idx === deckIdx) btn.classList.add('current');
          btn.textContent = String(idx + 1);
          btn.addEventListener('click', () => {
            deckIdx = idx;
            window.RoboAudio.click();
            renderQuizCard(true);
          });
          examNavGrid.appendChild(btn);
        });
      } else {
        examNavPanel.classList.remove('show');
      }
    }

    // 语音读题（开启时在切题后朗读）
    if (animateEnter && state.prefs.tts && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
      const readText = q.q.replace(/[（(]\s*[）)]/g, '，括号，') +
        (q.type === '单选题' ? '。' + q.opts.map((o, i) => `${['A', 'B', 'C', 'D', 'E'][i]}、${o}`).join('；') : '。判断题，正确还是错误？');
      const utter = new SpeechSynthesisUtterance(readText);
      utter.lang = 'zh-CN';
      utter.rate = 1.12;
      window.speechSynthesis.speak(utter);
    }

    // 渲染选项
    const optList = document.getElementById('options-list');
    const isJudge = q.type === '判断题';
    optList.className = `options-list ${isJudge ? 'judge-grid' : ''}`;
    optList.innerHTML = '';

    const letters = ['A', 'B', 'C', 'D', 'E'];
    const items = isJudge
      ? [
          { key: '正确', label: 'T', text: '正确 (True)' },
          { key: '错误', label: 'F', text: '错误 (False)' }
        ]
      : q.opts.map((txt, idx) => ({ key: letters[idx], label: letters[idx], text: txt }));

    items.forEach((item) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'opt-btn';

      let stateIcon = '';
      if (trainMode === 'exam' && examRunning) {
        if (userChoice === item.key) btn.classList.add('selected');
      } else if (userChoice !== undefined) {
        btn.disabled = true;
        if (item.key === q.ans) {
          btn.classList.add('correct');
          stateIcon = '✓';
        } else if (item.key === userChoice) {
          btn.classList.add('wrong');
          stateIcon = '✕';
        } else {
          btn.classList.add('dimmed');
        }
      }

      btn.innerHTML = `
        <span class="opt-key">${item.label}</span>
        <span class="opt-text">${escapeHtml(item.text)}</span>
        <span class="opt-state-icon">${stateIcon}</span>
      `;
      btn.addEventListener('click', (e) => handleOptionSelect(item.key, e));
      optList.appendChild(btn);
    });

    // 答题结果反馈条 & 智能考点速记提示
    const banner = document.getElementById('answer-banner');
    const tipBox = document.getElementById('smart-tip-box');
    if (banner) {
      if (trainMode === 'exam' && examRunning) {
        banner.className = 'answer-banner';
        if (tipBox) tipBox.className = 'smart-tip-box';
      } else if (userChoice !== undefined) {
        const isOk = userChoice === q.ans;
        banner.className = `answer-banner show ${isOk ? 'ok' : 'err'}`;
        banner.innerHTML = `
          <div class="banner-main">
            <span class="banner-status">${isOk ? 'TARGET LOCKED · 回答正确' : 'ALERT · 回答错误'}</span>
            <span>标准答案：<strong style="color:var(--green);font-family:var(--font-mono);font-size:1.05rem;">${q.ans}</strong>${!isOk ? `　｜　你的选择：<strong style="color:var(--red)">${userChoice}</strong>` : ''}</span>
          </div>
          <span style="font-size:0.78rem;color:var(--text-dim);">考评模块：${secInfo.name} (${q.code})</span>
        `;
        if (tipBox) {
          const sameCodeCount = questions.filter((item) => item.code === q.code).length;
          tipBox.className = 'smart-tip-box show';
          tipBox.innerHTML = `
            <span>💡 <strong>考点速记 [${secInfo.name}]</strong>：${secInfo.desc || '服务机器人五级核心知识点'} · 考评点 <code>${q.code}</code> 共收录 ${sameCodeCount} 题</span>
            <button type="button" class="tool-btn" id="btn-drill-same-sector">专攻本模块 →</button>
          `;
          document.getElementById('btn-drill-same-sector')?.addEventListener('click', () => {
            filters.sector = getSectorKey(q.code);
            filters.status = 'ALL';
            syncFilterUI();
            startTrainSession('seq');
            toast(`已切换至「${secInfo.name}」专项突破！`, 'ok');
          });
        }
      } else {
        banner.className = 'answer-banner';
        if (tipBox) tipBox.className = 'smart-tip-box';
      }
    }

    // 翻页按钮状态
    const prevBtn = document.getElementById('btn-prev');
    const nextBtn = document.getElementById('btn-next');
    if (prevBtn) prevBtn.disabled = deckIdx === 0;
    if (nextBtn) nextBtn.textContent = deckIdx === total - 1 ? '完成本组 →' : '下一题 →';
  }

  // ========================================================================
  // 背题速览视图
  // ========================================================================
  function renderStudyView() {
    const keyword = (document.getElementById('study-search')?.value || '').trim().toLowerCase();
    const secFilter = document.getElementById('study-sector')?.value || 'ALL';
    const listEl = document.getElementById('study-list');
    if (!listEl) return;

    const matched = questions.filter((q) => {
      if (secFilter !== 'ALL' && getSectorKey(q.code) !== secFilter) return false;
      if (!keyword) return true;
      return (
        q.q.toLowerCase().includes(keyword) ||
        q.code.toLowerCase().includes(keyword) ||
        String(q.id) === keyword ||
        q.opts.some((o) => o.toLowerCase().includes(keyword))
      );
    });

    setText('study-count-label', `共检索到 ${matched.length} 题`);

    const letters = ['A', 'B', 'C', 'D', 'E'];
    listEl.innerHTML = matched.slice(0, 120).map((q) => {
      const optsHtml = q.type === '单选题'
        ? q.opts.map((o, i) => {
            const isAns = letters[i] === q.ans;
            return `<div style="margin-top:4px;font-size:0.86rem;color:${isAns ? 'var(--green)' : 'var(--text-dim)'};font-weight:${isAns ? '700' : '400'}">${letters[i]}. ${escapeHtml(o)} ${isAns ? '✓' : ''}</div>`;
          }).join('')
        : '';
      return `
        <div class="study-item">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:6px;">
            <div style="display:flex;gap:8px;align-items:center;">
              <span class="q-id">NO.${String(q.id).padStart(3, '0')}</span>
              <span class="badge ${q.type === '单选题' ? 'type-single' : 'type-judge'}">${q.type}</span>
              <span class="badge code">${q.code}</span>
            </div>
            <button class="tool-btn" data-jump-id="${q.id}">进入单题训练 →</button>
          </div>
          <div style="font-size:0.98rem;font-weight:600;line-height:1.55;">${escapeHtml(q.q)}</div>
          ${optsHtml}
          <div class="study-ans-pill">标准答案：${q.ans}</div>
        </div>
      `;
    }).join('') + (matched.length > 120 ? `<div style="text-align:center;color:var(--text-dim);padding:12px;font-size:0.82rem;">已显示前 120 题，请输入关键词缩小检索范围</div>` : '');

    listEl.querySelectorAll('[data-jump-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = Number(btn.getAttribute('data-jump-id'));
        filters = { sector: 'ALL', type: 'ALL', diff: 'ALL', status: 'ALL' };
        syncFilterUI();
        startTrainSession('seq', id);
      });
    });
  }

  // ========================================================================
  // HUD 战情仪表盘（动态 SVG 六维雷达图 + 300 题全景矩阵）
  // ========================================================================
  function renderAnalyticsView() {
    const sectors = window.ROBO_EXAM_META.sectors;
    const keys = Object.keys(sectors);
    const stats = keys.map((k) => {
      const qs = questions.filter((q) => getSectorKey(q.code) === k);
      const done = qs.filter((q) => state.records[q.id]).length;
      const ok = qs.filter((q) => state.records[q.id]?.lastCorrect).length;
      const mastery = qs.length > 0 ? Math.round((ok / qs.length) * 100) : 0;
      const acc = done > 0 ? Math.round((ok / done) * 100) : 0;
      return { key: k, info: sectors[k], total: qs.length, done, ok, mastery, acc };
    });

    // 1. 绘制动态 SVG 六维雷达图
    const radarEl = document.getElementById('radar-svg-wrap');
    if (radarEl) {
      const size = 280;
      const cx = size / 2;
      const cy = size / 2;
      const R = 96;
      const n = stats.length;

      let gridPolys = '';
      for (let level = 1; level <= 4; level++) {
        const r = (R / 4) * level;
        const pts = stats.map((_, i) => {
          const ang = (Math.PI * 2 * i) / n - Math.PI / 2;
          return `${(cx + Math.cos(ang) * r).toFixed(1)},${(cy + Math.sin(ang) * r).toFixed(1)}`;
        }).join(' ');
        gridPolys += `<polygon points="${pts}" fill="none" stroke="rgba(0,240,255,0.16)" stroke-width="1"/>`;
      }

      let axes = '';
      let labels = '';
      const dataPts = [];
      stats.forEach((s, i) => {
        const ang = (Math.PI * 2 * i) / n - Math.PI / 2;
        const x2 = cx + Math.cos(ang) * R;
        const y2 = cy + Math.sin(ang) * R;
        axes += `<line x1="${cx}" y1="${cy}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" stroke="rgba(0,240,255,0.18)" stroke-width="1"/>`;

        const lx = cx + Math.cos(ang) * (R + 24);
        const ly = cy + Math.sin(ang) * (R + 20);
        labels += `<text x="${lx.toFixed(1)}" y="${ly.toFixed(1)}" fill="#eaf6ff" font-size="11" text-anchor="middle" dominant-baseline="middle">${s.info.short}</text>`;

        const valR = Math.max(10, (s.mastery / 100) * R);
        dataPts.push(`${(cx + Math.cos(ang) * valR).toFixed(1)},${(cy + Math.sin(ang) * valR).toFixed(1)}`);
      });

      const dots = dataPts.map((pt, i) => {
        const [x, y] = pt.split(',');
        return `<circle cx="${x}" cy="${y}" r="4" fill="${stats[i].info.color}" stroke="#040812" stroke-width="1.5"/>`;
      }).join('');

      radarEl.innerHTML = `
        <svg viewBox="0 0 ${size} ${size}" width="280" height="280">
          ${gridPolys}
          ${axes}
          <polygon points="${dataPts.join(' ')}" fill="rgba(0,240,255,0.22)" stroke="#00f0ff" stroke-width="2"/>
          ${dots}
          ${labels}
        </svg>
      `;
    }

    // 2. 各模块进度条
    const barsEl = document.getElementById('analytics-sector-bars');
    if (barsEl) {
      barsEl.innerHTML = stats.map((s) => `
        <div class="sector-bar-item">
          <div class="sector-bar-head">
            <span><strong>${s.info.name}</strong> <span style="color:var(--text-muted);font-size:0.75rem;">(${s.key} · ${s.total}题)</span></span>
            <span style="font-family:var(--font-mono);color:${s.info.color}">掌握 ${s.ok}/${s.total} (${s.mastery}%)</span>
          </div>
          <div class="sector-bar-track">
            <div class="sector-bar-fill" style="width:${s.mastery}%;background:${s.info.color}"></div>
          </div>
        </div>
      `).join('');
    }

    // 3. 300 题全景矩阵热力图
    const matrixEl = document.getElementById('matrix-grid');
    if (matrixEl) {
      matrixEl.innerHTML = '';
      const frag = document.createDocumentFragment();
      questions.forEach((q) => {
        const cell = document.createElement('button');
        cell.type = 'button';
        cell.className = 'matrix-cell';
        const rec = state.records[q.id];
        if (rec) {
          cell.classList.add(rec.lastCorrect ? 'done-ok' : 'done-err');
        }
        if (state.starIds.includes(q.id)) cell.classList.add('is-star');
        if (deck[deckIdx]?.id === q.id) cell.classList.add('current');
        cell.textContent = q.id;
        cell.title = `第 ${q.id} 题 [${q.type}] ${q.code}\n${q.q.slice(0, 42)}...`;
        cell.addEventListener('click', () => {
          filters = { sector: 'ALL', type: 'ALL', diff: 'ALL', status: 'ALL' };
          syncFilterUI();
          startTrainSession('seq', q.id);
        });
        frag.appendChild(cell);
      });
      matrixEl.appendChild(frag);
    }

    // 4. 模拟考历史记录
    const histEl = document.getElementById('exam-history-list');
    if (histEl) {
      if (state.examHistory.length === 0) {
        histEl.innerHTML = '<div style="color:var(--text-muted);font-size:0.84rem;">暂无模拟考记录，前往「模拟考场」开启首次考核。</div>';
      } else {
        histEl.innerHTML = state.examHistory.map((h) => `
          <div style="display:flex;justify-content:space-between;align-items:center;padding:8px 12px;border-radius:8px;background:rgba(255,255,255,0.03);border:1px solid var(--border-dim);font-size:0.82rem;">
            <div>
              <strong style="color:${h.score >= 60 ? 'var(--green)' : 'var(--red)'};font-family:var(--font-mono);font-size:1rem;margin-right:10px;">${h.score}分</strong>
              <span>${h.modeName}</span>
            </div>
            <div style="color:var(--text-dim);font-family:var(--font-mono);">${h.correct}/${h.total} · ${h.date}</div>
          </div>
        `).join('');
      }
    }
  }

  // ========================================================================
  // 导入 / 导出中心（JSON / CSV）
  // ========================================================================
  function downloadFile(filename, content, mime = 'application/json') {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  function exportProgressJSON() {
    downloadFile(`robo-hud-progress-${Date.now()}.json`, JSON.stringify(state, null, 2));
    toast('已导出学习进度与错题备份 (JSON)', 'ok');
  }

  function exportWrongCSV() {
    const wrongQs = questions.filter((q) => state.wrongIds.includes(q.id));
    if (wrongQs.length === 0) {
      toast('当前错题本为空，无需导出', 'info');
      return;
    }
    const header = ['序号', '题型', '考评点代码', '难易程度', '试题', '选项A', '选项B', '选项C', '选项D', '答案'];
    const rows = wrongQs.map((q) => [
      q.id, q.type, q.code, q.diff, q.q,
      q.opts[0] || '', q.opts[1] || '', q.opts[2] || '', q.opts[3] || '', q.ans
    ].map((cell) => `"${String(cell).replace(/"/g, '""')}"`).join(','));
    const csv = '\uFEFF' + [header.join(','), ...rows].join('\n');
    downloadFile(`robo-wrong-questions-${wrongQs.length}.csv`, csv, 'text/csv;charset=utf-8');
    toast(`已导出 ${wrongQs.length} 道错题为 CSV 表格`, 'ok');
  }

  function parseCSV(text) {
    const rows = [];
    let row = [];
    let field = '';
    let inQuotes = false;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (inQuotes) {
        if (ch === '"' && text[i + 1] === '"') {
          field += '"';
          i++;
        } else if (ch === '"') {
          inQuotes = false;
        } else {
          field += ch;
        }
      } else {
        if (ch === '"') inQuotes = true;
        else if (ch === ',') { row.push(field.trim()); field = ''; }
        else if (ch === '\n' || ch === '\r') {
          if (ch === '\r' && text[i + 1] === '\n') i++;
          row.push(field.trim());
          if (row.some((c) => c !== '')) rows.push(row);
          row = [];
          field = '';
        } else field += ch;
      }
    }
    if (field || row.length) {
      row.push(field.trim());
      if (row.some((c) => c !== '')) rows.push(row);
    }
    return rows;
  }

  function handleImportFile(file) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const text = String(reader.result || '').replace(/^\uFEFF/, '');
      try {
        if (file.name.endsWith('.json')) {
          const data = JSON.parse(text);
          // 判断是进度备份还是题库数组
          if (Array.isArray(data) && data.length > 0 && data[0].q && data[0].ans) {
            questions = data.map((item, idx) => ({
              id: Number(item.id) || idx + 1,
              type: item.type || (item.opts && item.opts.length ? '单选题' : '判断题'),
              code: item.code || 'A-A-A-001',
              diff: Number(item.diff) || 2,
              q: String(item.q),
              opts: Array.isArray(item.opts) ? item.opts : [],
              ans: String(item.ans).trim()
            }));
            localStorage.setItem(CUSTOM_BANK_KEY, JSON.stringify(questions));
            toast(`成功导入新题库：共 ${questions.length} 题！`, 'ok');
            updateTelemetry();
            startTrainSession('seq');
          } else if (data && data.records) {
            state = { ...defaultState(), ...data, prefs: { ...defaultState().prefs, ...(data.prefs || {}) } };
            saveState();
            updateTelemetry();
            toast('学习进度备份已恢复！', 'ok');
          } else {
            throw new Error('JSON 格式不匹配');
          }
        } else if (file.name.endsWith('.csv')) {
          const rows = parseCSV(text);
          if (rows.length < 2) throw new Error('CSV 行数不足');
          const imported = [];
          for (let i = 1; i < rows.length; i++) {
            const r = rows[i];
            if (!r[4] || !r[r.length - 1]) continue;
            const opts = [r[5], r[6], r[7], r[8], r[9]].filter((o) => o && o.trim() !== '');
            const ans = r[10] || r[r.length - 1];
            imported.push({
              id: Number(r[0]) || imported.length + 1,
              type: r[1] || (opts.length ? '单选题' : '判断题'),
              code: r[2] || 'A-A-A-001',
              diff: Number(r[3]) || 2,
              q: r[4],
              opts,
              ans: ans.trim()
            });
          }
          if (imported.length === 0) throw new Error('未解析出有效试题');
          questions = imported;
          localStorage.setItem(CUSTOM_BANK_KEY, JSON.stringify(questions));
          toast(`成功导入 CSV 题库：共 ${questions.length} 题！`, 'ok');
          updateTelemetry();
          startTrainSession('seq');
        } else {
          toast('请上传 .csv 或 .json 格式文件', 'err');
        }
      } catch (err) {
        toast('导入失败：' + err.message, 'err');
      }
    };
    reader.readAsText(file, 'utf-8');
  }

  // ========================================================================
  // 视图切换与事件绑定
  // ========================================================================
  function switchView(tab) {
    activeTab = tab;
    document.querySelectorAll('.nav-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.tab === tab);
    });
    document.querySelectorAll('.view-section').forEach((sec) => {
      sec.classList.toggle('active', sec.id === `view-${tab}`);
    });

    if (tab === 'study') renderStudyView();
    if (tab === 'analytics') renderAnalyticsView();
  }

  function syncFilterUI() {
    const sel = document.getElementById('filter-sector');
    if (sel) sel.value = filters.sector;
    document.querySelectorAll('[data-filter-type]').forEach((b) => {
      b.classList.toggle('active', b.dataset.filterType === filters.type);
    });
    document.querySelectorAll('[data-filter-diff]').forEach((b) => {
      b.classList.toggle('active', b.dataset.filterDiff === filters.diff);
    });
    document.querySelectorAll('[data-filter-status]').forEach((b) => {
      b.classList.toggle('active', b.dataset.filterStatus === filters.status);
    });
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function bindEvents() {
    // 顶部导航
    document.querySelectorAll('.nav-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        window.RoboAudio.click();
        const tab = btn.dataset.tab;
        if (tab === 'train') {
          if (trainMode === 'wrong' || trainMode === 'exam') startTrainSession('seq');
          else switchView('train');
        } else if (tab === 'wrong') {
          startTrainSession('wrong');
          document.querySelectorAll('.nav-btn').forEach((b) => b.classList.toggle('active', b.dataset.tab === 'wrong'));
        } else if (tab === 'exam') {
          if (!examRunning) {
            const setupEl = document.getElementById('exam-setup-panel');
            const reportEl = document.getElementById('exam-report-panel');
            if (setupEl) setupEl.style.display = 'block';
            if (reportEl) reportEl.style.display = 'none';
            switchView('exam');
          } else {
            switchView('train');
          }
        } else {
          switchView(tab);
        }
      });
    });

    // 顶部静音、读题与护眼模式开关
    const ttsBtn = document.getElementById('btn-tts');
    const muteBtn = document.getElementById('btn-mute');
    const motionBtn = document.getElementById('btn-low-motion');

    function syncHeaderToggles() {
      window.RoboAudio.setMuted(state.prefs.muted);
      window.RoboFX.setLowMotion(state.prefs.lowMotion);
      if (ttsBtn) {
        ttsBtn.classList.toggle('on', state.prefs.tts);
        ttsBtn.textContent = state.prefs.tts ? '🗣 读题开' : '🗣 读题';
      }
      if (muteBtn) {
        muteBtn.classList.toggle('on', !state.prefs.muted);
        muteBtn.textContent = state.prefs.muted ? '🔇 静音' : '🔊 音效';
      }
      if (motionBtn) {
        motionBtn.classList.toggle('warn', state.prefs.lowMotion);
        motionBtn.textContent = state.prefs.lowMotion ? '🛡 护眼模式' : '⚡ 满血特效';
      }
    }
    syncHeaderToggles();

    ttsBtn?.addEventListener('click', () => {
      state.prefs.tts = !state.prefs.tts;
      saveState();
      syncHeaderToggles();
      if (!state.prefs.tts && 'speechSynthesis' in window) window.speechSynthesis.cancel();
      toast(state.prefs.tts ? '语音读题已开启（切题自动朗读）' : '语音读题已关闭', 'info');
    });

    muteBtn?.addEventListener('click', () => {
      state.prefs.muted = !state.prefs.muted;
      saveState();
      syncHeaderToggles();
      if (!state.prefs.muted) window.RoboAudio.click();
    });

    motionBtn?.addEventListener('click', () => {
      state.prefs.lowMotion = !state.prefs.lowMotion;
      saveState();
      syncHeaderToggles();
      toast(state.prefs.lowMotion ? '已切换至护眼低动效模式' : '已开启满血科幻特效模式', 'info');
    });

    // 自动切题与错题自动移出开关
    const autoNextCb = document.getElementById('toggle-auto-next');
    if (autoNextCb) {
      autoNextCb.checked = state.prefs.autoNext;
      autoNextCb.addEventListener('change', () => {
        state.prefs.autoNext = autoNextCb.checked;
        saveState();
      });
    }
    const autoClearWrongCb = document.getElementById('toggle-auto-clear-wrong');
    if (autoClearWrongCb) {
      autoClearWrongCb.checked = state.prefs.autoClearWrong;
      autoClearWrongCb.addEventListener('change', () => {
        state.prefs.autoClearWrong = autoClearWrongCb.checked;
        saveState();
      });
    }

    // #题号直达跳转
    function handleJump() {
      const inp = document.getElementById('jump-input');
      const id = Number(inp?.value);
      if (!id || id < 1 || id > questions.length) {
        toast(`请输入 1 ~ ${questions.length} 之间的题号`, 'err');
        return;
      }
      filters = { sector: 'ALL', type: 'ALL', diff: 'ALL', status: 'ALL' };
      syncFilterUI();
      startTrainSession('seq', id);
      inp.value = '';
      toast(`已定位至第 ${id} 题`, 'ok');
    }
    document.getElementById('btn-jump-go')?.addEventListener('click', handleJump);
    document.getElementById('jump-input')?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') handleJump();
    });

    // 侧栏筛选器
    document.getElementById('filter-sector')?.addEventListener('change', (e) => {
      filters.sector = e.target.value;
      startTrainSession(trainMode === 'random' ? 'random' : 'seq');
    });
    document.querySelectorAll('[data-filter-type]').forEach((b) => {
      b.addEventListener('click', () => {
        filters.type = b.dataset.filterType;
        syncFilterUI();
        startTrainSession(trainMode === 'random' ? 'random' : 'seq');
      });
    });
    document.querySelectorAll('[data-filter-diff]').forEach((b) => {
      b.addEventListener('click', () => {
        filters.diff = b.dataset.filterDiff;
        syncFilterUI();
        startTrainSession(trainMode === 'random' ? 'random' : 'seq');
      });
    });
    document.querySelectorAll('[data-filter-status]').forEach((b) => {
      b.addEventListener('click', () => {
        filters.status = b.dataset.filterStatus;
        syncFilterUI();
        startTrainSession(trainMode === 'random' ? 'random' : 'seq');
      });
    });

    document.getElementById('btn-mode-seq')?.addEventListener('click', () => {
      window.RoboAudio.click();
      startTrainSession('seq');
    });
    document.getElementById('btn-mode-random')?.addEventListener('click', () => {
      window.RoboAudio.click();
      startTrainSession('random');
      toast('已开启随机突击洗牌模式！', 'ok');
    });

    // 答题卡按钮
    document.getElementById('btn-prev')?.addEventListener('click', goPrev);
    document.getElementById('btn-next')?.addEventListener('click', goNext);
    document.getElementById('btn-submit-exam')?.addEventListener('click', () => submitMockExam(false));

    document.getElementById('btn-star-q')?.addEventListener('click', () => {
      const q = deck[deckIdx];
      if (!q) return;
      const idx = state.starIds.indexOf(q.id);
      if (idx >= 0) {
        state.starIds.splice(idx, 1);
        toast('已取消收藏');
      } else {
        state.starIds.push(q.id);
        toast('已加入收藏夹 ★', 'ok');
      }
      window.RoboAudio.click();
      saveState();
      updateTelemetry();
      renderQuizCard(false);
    });

    document.getElementById('btn-remove-wrong')?.addEventListener('click', () => {
      const q = deck[deckIdx];
      if (!q) return;
      state.wrongIds = state.wrongIds.filter((id) => id !== q.id);
      saveState();
      updateTelemetry();
      toast(`第 ${q.id} 题已移出错题本`, 'ok');
      if (trainMode === 'wrong') {
        deck.splice(deckIdx, 1);
        if (deckIdx >= deck.length) deckIdx = Math.max(0, deck.length - 1);
        renderQuizCard(true);
      } else {
        renderQuizCard(false);
      }
    });

    document.getElementById('btn-reset-filters')?.addEventListener('click', () => {
      filters = { sector: 'ALL', type: 'ALL', diff: 'ALL', status: 'ALL' };
      syncFilterUI();
      startTrainSession('seq');
    });

    // 模拟考场预设选择
    document.querySelectorAll('.exam-option-card').forEach((card) => {
      card.addEventListener('click', () => {
        document.querySelectorAll('.exam-option-card').forEach((c) => c.classList.remove('active'));
        card.classList.add('active');
        examConfig = {
          count: Number(card.dataset.count),
          minutes: Number(card.dataset.minutes),
          name: card.dataset.name
        };
        window.RoboAudio.click();
      });
    });
    document.getElementById('btn-start-exam')?.addEventListener('click', startMockExam);

    // 背题速览搜索
    document.getElementById('study-search')?.addEventListener('input', renderStudyView);
    document.getElementById('study-sector')?.addEventListener('change', renderStudyView);

    // 题库管理导入导出
    document.getElementById('btn-export-progress')?.addEventListener('click', exportProgressJSON);
    document.getElementById('btn-export-wrong-csv')?.addEventListener('click', exportWrongCSV);
    document.getElementById('btn-restore-default-bank')?.addEventListener('click', () => {
      localStorage.removeItem(CUSTOM_BANK_KEY);
      questions = window.DEFAULT_QUESTIONS.slice();
      updateTelemetry();
      startTrainSession('seq');
      toast('已恢复内置 300 题五级官方题库', 'ok');
    });
    document.getElementById('btn-clear-progress')?.addEventListener('click', () => {
      if (confirm('确定要清空所有刷题记录、错题本、收藏和经验值吗？此操作不可撤销。')) {
        state = defaultState();
        currentCombo = 0;
        saveState();
        updateTelemetry();
        startTrainSession('seq');
        toast('学习记录已重置', 'info');
      }
    });

    const dropzone = document.getElementById('import-dropzone');
    const fileInput = document.getElementById('import-file-input');
    dropzone?.addEventListener('click', () => fileInput?.click());
    dropzone?.addEventListener('dragover', (e) => {
      e.preventDefault();
      dropzone.classList.add('dragover');
    });
    dropzone?.addEventListener('dragleave', () => dropzone.classList.remove('dragover'));
    dropzone?.addEventListener('drop', (e) => {
      e.preventDefault();
      dropzone.classList.remove('dragover');
      handleImportFile(e.dataTransfer.files[0]);
    });
    fileInput?.addEventListener('change', (e) => {
      handleImportFile(e.target.files[0]);
      fileInput.value = '';
    });

    // 全局键盘快捷键
    window.addEventListener('keydown', (e) => {
      if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA' || e.target.tagName === 'SELECT') return;
      if (activeTab !== 'train' || deck.length === 0) return;

      const q = deck[deckIdx];
      const key = e.key.toUpperCase();

      if (e.key === 'ArrowLeft') { e.preventDefault(); goPrev(); return; }
      if (e.key === 'ArrowRight' || e.key === ' ' || e.key === 'Enter') {
        e.preventDefault();
        goNext();
        return;
      }
      if (key === 'S') {
        e.preventDefault();
        document.getElementById('btn-star-q')?.click();
        return;
      }

      if (q.type === '判断题') {
        if (key === '1' || key === 'T' || key === 'Y') handleOptionSelect('正确');
        else if (key === '2' || key === 'F' || key === 'N') handleOptionSelect('错误');
      } else {
        const map = { '1': 'A', '2': 'B', '3': 'C', '4': 'D', 'A': 'A', 'B': 'B', 'C': 'C', 'D': 'D' };
        const choice = map[key];
        if (choice && q.opts[['A', 'B', 'C', 'D'].indexOf(choice)]) {
          handleOptionSelect(choice);
        }
      }
    });
  }

  // 启动初始化
  window.addEventListener('DOMContentLoaded', () => {
    window.RoboFX.init();
    window.RoboFX.bindCardTilt(document.getElementById('quiz-card'));
    bindEvents();
    updateTelemetry();
    startTrainSession('seq');
  });
})();
