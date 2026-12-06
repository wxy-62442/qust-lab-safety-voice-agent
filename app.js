(() => {
  "use strict";

  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));

  const CATEGORY_COLOR = Object.fromEntries(CATEGORIES.map((item) => [item.id, item.color]));
  const ALL_SOURCES = [...SOURCES, ...GENERAL_SOURCES];
  const SOURCE_MAP = Object.fromEntries(ALL_SOURCES.map((item) => [item.id, item]));
  const KNOWLEDGE_MAP = Object.fromEntries(KNOWLEDGE.map((item) => [item.id, item]));

  const state = {
    view: "voice",
    category: "all",
    search: "",
    riskLevel: "1",
    emergencyId: EMERGENCY_SCENARIOS[0].id,
    chatBusy: false,
    voiceBusy: false,
    listening: false,
    speechEnabled: localStorage.getItem("qust-voice-output") !== "off",
    recognition: null,
    lastVoiceAnswer: "",
    lastIntent: null,
    researchRequestId: 0,
    quiz: {
      questions: [],
      index: 0,
      score: 0,
      answered: false,
      mistakes: [],
      active: false
    }
  };

  const VIEW_LABELS = {
    voice: "语音智能体",
    dashboard: "安全概览",
    assistant: "智能问答",
    knowledge: "知识库",
    risk: "风险分级",
    emergency: "应急速查",
    quiz: "安全测评",
    sources: "资料来源"
  };

  const URGENT_TERMS = [
    "溅到眼睛", "溅眼", "化学品进眼", "眼睛受伤", "着火", "火灾", "爆炸", "泄漏",
    "晕倒", "触电", "灼伤", "烧伤", "割伤", "中毒", "呼吸困难", "报警", "呼吸停止",
    "没有反应", "昏迷", "针刺伤", "误服", "催吐", "灭火", "受伤"
  ];

  function escapeHTML(value) {
    return String(value)
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#039;");
  }

  function normalize(text) {
    return String(text)
      .toLowerCase()
      .replace(/[\s，。！？、；：,.!?;:“”"'（）()《》【】\-_/\\]/g, "");
  }

  function getTimeLabel() {
    return new Intl.DateTimeFormat("zh-CN", {
      hour: "2-digit",
      minute: "2-digit",
      hour12: false
    }).format(new Date());
  }

  function toast(message) {
    const node = $("#toast");
    $("#toastText").textContent = message;
    node.classList.add("show");
    window.clearTimeout(toast.timer);
    toast.timer = window.setTimeout(() => node.classList.remove("show"), 2200);
  }

  function showView(view) {
    if (!VIEW_LABELS[view]) return;
    state.view = view;
    $$(".view").forEach((node) => node.classList.toggle("active", node.id === `view-${view}`));
    $$(".nav-item").forEach((node) => node.classList.toggle("active", node.dataset.view === view));
    $("#currentCrumb").textContent = VIEW_LABELS[view];
    document.body.classList.remove("sidebar-open");
    window.scrollTo({ top: 0, behavior: "smooth" });
    if (view === "assistant") {
      window.setTimeout(() => $("#chatInput")?.focus(), 250);
    }
    if (view === "voice") {
      window.setTimeout(() => $("#voiceInput")?.focus(), 250);
    }
  }

  function renderDashboard() {
    const featured = KNOWLEDGE.filter((item) => item.featured).slice(0, 4);
    $("#featuredFaqs").innerHTML = featured.map((item) => `
      <button class="faq-card" type="button" data-knowledge-id="${item.id}">
        <span class="faq-tag">${escapeHTML(item.category)}</span>
        <h4>${escapeHTML(item.title)}</h4>
        <p>${escapeHTML(item.summary)}</p>
      </button>
    `).join("");

    $("#topicStrip").innerHTML = CATEGORIES.filter((item) => item.id !== "all").map((cat) => {
      const count = KNOWLEDGE.filter((item) => item.category === cat.id).length;
      return `
        <button class="topic-chip" type="button" data-topic="${escapeHTML(cat.id)}" style="--topic-color:${cat.color}">
          <span class="topic-dot"></span>
          <span>${escapeHTML(cat.name)}</span>
          <b>${count}</b>
        </button>
      `;
    }).join("");

    $("#knowledgeStat").textContent = KNOWLEDGE.length;
    renderChecklist();
  }

  function getChecklistState() {
    try {
      return JSON.parse(localStorage.getItem("qust-lab-checklist") || "{}");
    } catch {
      return {};
    }
  }

  function renderChecklist() {
    const checked = getChecklistState();
    $("#checklistItems").innerHTML = CHECKLIST.map((item) => `
      <label class="check-item">
        <input type="checkbox" value="${item.id}" ${checked[item.id] ? "checked" : ""}>
        <span class="check-box"></span>
        <span class="check-item-text">${escapeHTML(item.text)}<small>${escapeHTML(item.hint)}</small></span>
      </label>
    `).join("");
    updateChecklistProgress();
  }

  function updateChecklistProgress() {
    const boxes = $$("#checklistItems input");
    const total = boxes.length || CHECKLIST.length;
    const done = boxes.filter((item) => item.checked).length;
    const percent = (done / total) * 100;
    $("#checkProgress").style.setProperty("--progress", `${percent}%`);
    $("#checkProgressText").textContent = `${done}/${total}`;
  }

  function saveChecklist() {
    const checked = {};
    $$("#checklistItems input").forEach((item) => {
      if (item.checked) checked[item.value] = true;
    });
    localStorage.setItem("qust-lab-checklist", JSON.stringify(checked));
    updateChecklistProgress();
    if (Object.keys(checked).length === CHECKLIST.length) {
      toast("今日安全检查全部完成");
    }
  }

  function renderFilterRow() {
    $("#filterRow").innerHTML = CATEGORIES.map((cat) => {
      const count = cat.id === "all"
        ? KNOWLEDGE.length
        : KNOWLEDGE.filter((item) => item.category === cat.id).length;
      return `
        <button class="filter-btn ${state.category === cat.id ? "active" : ""}" type="button" data-category="${escapeHTML(cat.id)}">
          ${escapeHTML(cat.name)} <b>${count}</b>
        </button>
      `;
    }).join("");
  }

  function matchesKnowledge(item, query) {
    if (!query) return true;
    const haystack = normalize([
      item.title,
      item.summary,
      item.category,
      item.detail.join(" "),
      item.tags.join(" "),
      item.keywords.join(" ")
    ].join(" "));
    return normalize(query).split(/\s+/).filter(Boolean).every((part) => haystack.includes(part));
  }

  function renderKnowledge() {
    renderFilterRow();
    const results = KNOWLEDGE.filter((item) => {
      const categoryMatch = state.category === "all" || item.category === state.category;
      return categoryMatch && matchesKnowledge(item, state.search);
    });

    $("#knowledgeCount").textContent = `找到 ${results.length} 条知识`;
    if (!results.length) {
      $("#knowledgeGrid").innerHTML = `
        <div class="empty-state">
          <svg class="icon"><use href="#i-search"></use></svg>
          <strong>没有找到匹配内容</strong>
          <p>尝试搜索“准入”“废液”“气瓶”“洗眼器”等关键词，或切换到全部主题。</p>
        </div>
      `;
      return;
    }

    $("#knowledgeGrid").innerHTML = results.map((item) => {
      const color = CATEGORY_COLOR[item.category] || CATEGORY_COLOR.all;
      const sourceText = item.source.slice(0, 2).join(" · ");
      return `
        <article class="knowledge-card" data-knowledge-id="${item.id}" tabindex="0" style="--card-color:${color}">
          <div class="knowledge-card-top">
            <span class="category-label">${escapeHTML(item.category)}</span>
            ${item.hot ? '<span class="hot-label">高频</span>' : ""}
          </div>
          <h3>${escapeHTML(item.title)}</h3>
          <p>${escapeHTML(item.summary)}</p>
          <div class="knowledge-card-footer">
            <div class="tag-row">
              <span class="tiny-tag">${escapeHTML(sourceText)}</span>
              ${item.tags[0] ? `<span class="tiny-tag">${escapeHTML(item.tags[0])}</span>` : ""}
            </div>
            <span class="card-arrow"><svg class="icon"><use href="#i-arrow"></use></svg></span>
          </div>
        </article>
      `;
    }).join("");
  }

  function getSourceLinks(sourceIds) {
    return sourceIds.map((id) => {
      const source = SOURCE_MAP[id];
      if (!source) return "";
      return `
        <a class="modal-source-link" href="${source.url || "#"}" ${source.url ? 'target="_blank" rel="noopener"' : ""}>
          <span>${escapeHTML(source.title)}</span>
          <span>${escapeHTML(source.id)} ↗</span>
        </a>
      `;
    }).join("");
  }

  function openKnowledge(id) {
    const item = KNOWLEDGE_MAP[id];
    if (!item) return;
    const color = CATEGORY_COLOR[item.category] || CATEGORY_COLOR.all;
    $("#modalCategory").textContent = item.category;
    $("#modalCategory").style.setProperty("--card-color", color);
    $("#modalTitle").textContent = item.title;
    $("#modalBody").innerHTML = `
      <p class="modal-summary">${escapeHTML(item.summary)}</p>
      <ul class="detail-list">
        ${item.detail.map((line) => `<li>${escapeHTML(line)}</li>`).join("")}
      </ul>
      <div class="modal-actions">
        ${item.actions.map((action) => `<span class="answer-action">${escapeHTML(action)}</span>`).join("")}
      </div>
      <div class="modal-source-row">
        <span>依据资料</span>
        <div class="modal-source-links">${getSourceLinks(item.source)}</div>
      </div>
    `;
    openModal();
  }

  function openSource(sourceId) {
    const source = SOURCE_MAP[sourceId];
    if (!source) {
      toast("该依据为校内提炼规则，无独立原文链接");
      return;
    }
    $("#modalCategory").textContent = source.type;
    $("#modalCategory").style.setProperty("--card-color", CATEGORY_COLOR.all);
    $("#modalTitle").textContent = source.title;
    $("#modalBody").innerHTML = `
      <p class="modal-summary">资料来源：${escapeHTML(source.id)}，发布日期/版本：${escapeHTML(source.date)}。</p>
      <ul class="detail-list">
        <li>该资料已用于构建本知识库中的相关制度、操作要求与应急知识。</li>
        <li>本页展示为学习型提炼内容，不替代正式原文；遇到制度更新或歧义，应以学校最新正式文件为准。</li>
        <li>若资料为扫描件，未提取的文字不会被智能体编造。</li>
      </ul>
      <div class="modal-source-row">
        <span>原文入口</span>
        <div class="modal-source-links">${getSourceLinks([source.id])}</div>
      </div>
    `;
    openModal();
  }

  function openModal() {
    $("#knowledgeModal").classList.add("open");
    document.body.style.overflow = "hidden";
  }

  function closeModal() {
    $("#knowledgeModal").classList.remove("open");
    document.body.style.overflow = "";
  }

  function renderSources() {
    $("#sourceTableBody").innerHTML = ALL_SOURCES.map((source) => `
      <tr>
        <td><span class="source-id">${escapeHTML(source.id)}</span></td>
        <td>
          <span class="source-title">${escapeHTML(source.title)}</span>
          <span class="source-type">${escapeHTML(source.type)}</span>
        </td>
        <td>${escapeHTML(source.date)}</td>
        <td>${escapeHTML(source.category)}</td>
        <td>
          ${source.url
            ? `<a class="source-open" href="${source.url}" target="_blank" rel="noopener">查看 <svg class="icon"><use href="#i-arrow"></use></svg></a>`
            : '<span class="source-type">内部整理</span>'}
        </td>
      </tr>
    `).join("");
  }

  function renderRisk() {
    const level = RISK_LEVELS[state.riskLevel];
    const category = $("#labCategory").value;
    const colors = { "1": "#bd3e37", "2": "#d97832", "3": "#d1a038", "4": "#3a7895" };
    const color = colors[state.riskLevel];
    $("#riskResult").style.setProperty("--risk-color", color);
    $("#riskResult").innerHTML = `
      <div class="risk-hero">
        <div class="risk-hero-label">${escapeHTML(category)} · 安全要求速查</div>
        <h2>${escapeHTML(level.name)}</h2>
        <p>${escapeHTML(level.label)}：${escapeHTML(level.intro)}</p>
      </div>
      <div class="risk-metrics">
        <div class="risk-metric">
          <span>准入安全培训</span>
          <b>${escapeHTML(level.training)}</b>
          <small>按分级办法第十九条</small>
        </div>
        <div class="risk-metric">
          <span>后续年度培训</span>
          <b>${escapeHTML(level.annual)}</b>
          <small>之后每年</small>
        </div>
        <div class="risk-metric">
          <span>应急演练</span>
          <b>${escapeHTML(level.drills)}</b>
          <small>含重要危险源演练要求</small>
        </div>
      </div>
      <div class="risk-detail-grid">
        <div class="risk-detail">
          <h3>检查频次</h3>
          <div class="check-frequency">
            <div class="freq-row"><span>学校层面</span><b>${escapeHTML(level.school)}</b></div>
            <div class="freq-row"><span>督导专家</span><b>${escapeHTML(level.expert)}</b></div>
            <div class="freq-row"><span>二级单位</span><b>${escapeHTML(level.dept)}</b></div>
            <div class="freq-row"><span>实验室</span><b>${escapeHTML(level.lab)}</b></div>
          </div>
        </div>
        <div class="risk-detail">
          <h3>本级重点要求</h3>
          <ul class="extra-list">
            ${level.extras.map((item) => `<li>${escapeHTML(item)}</li>`).join("")}
          </ul>
        </div>
      </div>
    `;
  }

  function getEmergencyIcon(icon) {
    const map = {
      eye: "i-eye",
      spill: "i-spill",
      fire: "i-fire",
      gas: "i-gas",
      bolt: "i-bolt",
      waste: "i-waste"
    };
    return map[icon] || "i-siren";
  }

  function renderEmergencyCards() {
    $("#emergencyCards").innerHTML = EMERGENCY_SCENARIOS.map((scenario) => `
      <button class="emergency-card ${scenario.id === state.emergencyId ? "active" : ""}" type="button" data-emergency="${scenario.id}">
        <span class="emergency-card-icon"><svg class="icon"><use href="#${getEmergencyIcon(scenario.icon)}"></use></svg></span>
        <span class="emergency-level">${escapeHTML(scenario.level)}</span>
        <h3>${escapeHTML(scenario.title)}</h3>
        <p>${escapeHTML(scenario.subtitle)}</p>
      </button>
    `).join("");
  }

  function renderEmergencyDetail() {
    const scenario = EMERGENCY_SCENARIOS.find((item) => item.id === state.emergencyId) || EMERGENCY_SCENARIOS[0];
    $("#emergencyDetail").innerHTML = `
      <div class="emergency-detail-head">
        <div>
          <h2>${escapeHTML(scenario.title)}</h2>
          <p>${escapeHTML(scenario.subtitle)} · 先确保自身安全，无法控制时立即撤离并报警</p>
        </div>
        <button class="detail-source" type="button" data-source-id="${scenario.source[0]}">依据 ${escapeHTML(scenario.source.join(" / "))}</button>
      </div>
      <div class="emergency-detail-body">
        <ol class="step-list">
          ${scenario.steps.map((step, index) => `
            <li class="step-item">
              <span class="step-number">${String(index + 1).padStart(2, "0")}</span>
              <p>${escapeHTML(step)}</p>
            </li>
          `).join("")}
        </ol>
        <div class="dont-card">
          <h3><svg class="icon" style="width:14px;height:14px"><use href="#i-alert"></use></svg>不要这样做</h3>
          <ul>${scenario.donts.map((item) => `<li>${escapeHTML(item)}</li>`).join("")}</ul>
        </div>
      </div>
    `;
  }

  function renderAssistantSuggestions() {
    $("#assistantSuggestions").innerHTML = SUGGESTED_QUESTIONS.slice(0, 5).map((question) => `
      <button class="suggestion-chip" type="button" data-question="${escapeHTML(question)}">${escapeHTML(question)}</button>
    `).join("");
  }

  function sourceTags(sourceIds) {
    return sourceIds.map((id) => `
      <button class="source-tag" type="button" data-source-id="${id}">${escapeHTML(id)}</button>
    `).join("");
  }

  function addChatMessage(role, html, quickReplies = []) {
    const row = document.createElement("div");
    row.className = `chat-message ${role}`;
    row.innerHTML = `
      <div class="message-avatar">
        <svg class="icon"><use href="#${role === "user" ? "i-user" : "i-shield"}"></use></svg>
      </div>
      <div class="message-body">
        <div class="message-bubble">${html}</div>
        <div class="message-time">${getTimeLabel()}</div>
      </div>
    `;
    $("#chatMessages").appendChild(row);
    if (quickReplies.length) {
      const quick = document.createElement("div");
      quick.className = "quick-replies";
      quick.innerHTML = quickReplies.map((item) => `
        <button class="quick-reply" type="button" data-question="${escapeHTML(item)}">${escapeHTML(item)}</button>
      `).join("");
      $("#chatMessages").appendChild(quick);
    }
    $("#chatMessages").scrollTop = $("#chatMessages").scrollHeight;
    return row;
  }

  function showTyping() {
    const row = document.createElement("div");
    row.className = "chat-message";
    row.id = "typingMessage";
    row.innerHTML = `
      <div class="message-avatar"><svg class="icon"><use href="#i-shield"></use></svg></div>
      <div class="message-body">
        <div class="message-bubble"><span class="typing"><i></i><i></i><i></i></span></div>
      </div>
    `;
    $("#chatMessages").appendChild(row);
    $("#chatMessages").scrollTop = $("#chatMessages").scrollHeight;
  }

  function renderWelcomeMessage() {
    addChatMessage(
      "assistant",
      `
        <div class="answer-title">你好，我是青科安全助手</div>
        <p class="answer-lead">我可以根据已收录的校内资料，回答实验准入、危化品、危废、气瓶、风险分级和应急处置问题，并给出依据编号。</p>
        <p class="answer-lead" style="margin-bottom:0">如果是正在发生的紧急情况，请先停止危险源、疏散并拨打 119 / 120，不要只依赖聊天回答。</p>
      `,
      ["怎样获得实验室准入资格？", "废液桶最多能装多少？", "洗眼器平时检查什么？"]
    );
  }

  function getIntentBoost(query) {
    const boosts = [];
    const rules = [
      { terms: ["准入资格", "怎么准入", "进入实验室", "新生", "通过考试"], ids: ["K001", "K003"] },
      { terms: ["多少分", "合格线", "考试时间", "考多久", "考什么"], ids: ["K002"] },
      { terms: ["培训多少", "多少学时", "演练几次"], ids: ["K007"] },
      { terms: ["检查频次", "多久检查", "每周检查", "每月检查"], ids: ["K008"] },
      { terms: ["废液", "废液桶", "能装多少", "装多满", "75", "三分之二"], ids: ["K017", "K020"] },
      { terms: ["眼睛", "溅眼", "洗眼", "进眼里"], ids: ["K049", "K031"] },
      { terms: ["泄漏", "打翻", "洒了", "试剂洒"], ids: ["K032"] },
      { terms: ["一氧化碳", "燃气", "闻到", "气体泄漏", "报警"], ids: ["K052", "K033"] },
      { terms: ["着火", "火灾", "起火", "先灭火"], ids: ["K053", "K034"] },
      { terms: ["触电", "电击"], ids: ["K055", "K035"] },
      { terms: ["离开实验室", "关水", "关电", "关气", "四防四关"], ids: ["K036"] },
      { terms: ["无人值守", "过夜", "夜间实验"], ids: ["K037"] },
      { terms: ["重大隐患", "还能实验", "继续实验"], ids: ["K010"] },
      { terms: ["气瓶", "钢瓶", "总阀", "用完关阀"], ids: ["K021", "K022"] },
      { terms: ["烘箱", "马弗炉", "加热设备"], ids: ["K023"] },
      { terms: ["吃东西", "喝水", "饮食", "睡觉", "吸烟"], ids: ["K028"] },
      { terms: ["通风柜", "通风橱"], ids: ["K014"] },
      { terms: ["插座", "接线板", "漏电保护", "大功率"], ids: ["K026"] },
      { terms: ["个人防护", "实验服", "护目镜", "手套"], ids: ["K027", "K025"] },
      { terms: ["消防通道", "逃生", "疏散路线"], ids: ["K029"] },
      { terms: ["灭火器", "急救箱"], ids: ["K041"] },
      { terms: ["风险评估", "实验前准备"], ids: ["K038"] },
      { terms: ["危险废物转运", "入库单", "转运", "送贮"], ids: ["K044"] },
      { terms: ["过期试剂", "废试剂", "废药品"], ids: ["K019"] },
      { terms: ["碎玻璃", "空瓶", "枪头", "离心管"], ids: ["K018"] },
      { terms: ["安全信息牌", "门口牌子"], ids: ["K009"] },
      { terms: ["易制毒", "易制爆", "管控化学品"], ids: ["K069", "K012"] },
      { terms: ["冰箱", "冷藏"], ids: ["K015"] },
      { terms: ["标签", "无名瓶"], ids: ["K013"] },
      { terms: ["机械", "车床", "钻床", "手套卷入"], ids: ["K025"] },
      { terms: ["压力容器", "特种设备", "持证"], ids: ["K024"] },
      { terms: ["谁负责", "责任人", "责任书"], ids: ["K068", "K046"] },
      { terms: ["氢气", "氢气发生器"], ids: ["K047"] },
      { terms: ["危险工艺", "化工工艺"], ids: ["K048"] },
      { terms: ["灼伤", "溅到皮肤", "溅到眼睛", "中和"], ids: ["K049", "K031"] },
      { terms: ["氢氟酸", "HF", "氟化物"], ids: ["K050"] },
      { terms: ["误服", "吃进", "喝进", "催吐"], ids: ["K051"] },
      { terms: ["吸入", "气体中毒", "硫化氢", "一氧化碳", "窒息"], ids: ["K052"] },
      { terms: ["起火", "火灾", "灭火方式", "用什么灭火"], ids: ["K053", "K034"] },
      { terms: ["钠", "钾", "白磷", "金属火灾"], ids: ["K054"] },
      { terms: ["断肢", "断指", "出血", "玻璃刺伤"], ids: ["K056"] },
      { terms: ["烫伤", "烧伤", "冻伤", "水泡"], ids: ["K057"] },
      { terms: ["针刺伤", "锐器伤", "职业暴露"], ids: ["K058"] },
      { terms: ["感染性", "生物溢出", "气溶胶"], ids: ["K059"] },
      { terms: ["水银", "温度计打碎", "汞"], ids: ["K060"] },
      { terms: ["混装", "相容性", "硫化物", "氰化物"], ids: ["K061"] },
      { terms: ["有机溶剂", "防爆冰箱", "静电"], ids: ["K062"] },
      { terms: ["过氧化物", "四氢呋喃", "乙醚"], ids: ["K063"] },
      { terms: ["急救箱", "急救药箱", "应急物资"], ids: ["K064"] },
      { terms: ["CPR", "AED", "心肺复苏", "胸外按压"], ids: ["K065", "K055"] },
      { terms: ["没有标签", "未知化学品", "不确定物质"], ids: ["K066"] },
      { terms: ["撤离", "停止实验", "什么时候撤"], ids: ["K067"] },
      { terms: ["责任体系", "三级联动", "党政同责", "专管员"], ids: ["K068", "K046"] },
      { terms: ["双人双锁", "全过程管控", "管制化学品"], ids: ["K069", "K012"] },
      { terms: ["事故分级", "严重事故", "一般事故", "关闭几天", "上报时限", "追责"], ids: ["K070", "K010"] },
      { terms: ["准入制度", "取消准入", "外来人员准入", "承诺书"], ids: ["K071", "K001", "K004"] },
      { terms: ["管理标准", "检查标准", "66项", "20项", "每日自查"], ids: ["K072"] },
      { terms: ["高风险项目", "项目审核", "实验备案", "项目风险评估"], ids: ["K073", "K005"] },
      { terms: ["五到位", "闭环管理", "检查台账"], ids: ["K074", "K010"] }
    ];
    rules.forEach((rule) => {
      if (rule.terms.some((term) => query.includes(normalize(term)))) {
        rule.ids.forEach((id) => boosts.push(id));
      }
    });
    return boosts;
  }

  function rankKnowledge(question) {
    const query = normalize(question);
    const boosts = getIntentBoost(query);
    return KNOWLEDGE.map((item) => {
      let score = 0;
      const title = normalize(item.title);
      const summary = normalize(item.summary);
      const tags = item.tags.map(normalize);
      const keywords = item.keywords.map(normalize);
      const detail = normalize(item.detail.join(""));

      if (title === query) score += 40;
      if (title.includes(query) || query.includes(title)) score += 18;
      keywords.forEach((keyword) => {
        if (query.includes(keyword)) score += 7 + Math.min(keyword.length, 8);
        if (keyword.includes(query) && query.length >= 2) score += 4;
      });
      tags.forEach((tag) => {
        if (query.includes(tag)) score += 4;
      });
      if (summary.includes(query) && query.length >= 3) score += 5;
      if (detail.includes(query) && query.length >= 3) score += 3;
      const boostIndex = boosts.indexOf(item.id);
      if (boostIndex >= 0) score += 30 - boostIndex;

      return { item, score };
    }).sort((a, b) => b.score - a.score);
  }

  function buildAssistantAnswer(question) {
    const ranked = rankKnowledge(question);
    const best = ranked[0];
    if (!best || best.score < 6) {
      return {
        html: `
          <div class="answer-title">暂时没有找到直接依据</div>
          <p class="answer-lead">我目前收录了准入考试、风险分级、危化品、危险废物、气体与设备、消防应急和日常规范等内容。</p>
          <p class="answer-lead">可以换一种问法，或提供“化学品名称 + 操作场景”，例如：“少量乙醇洒在台面上怎么办？”</p>
          <div class="answer-note">涉及正在发生的人身伤害、火灾、爆炸或无法控制的泄漏，请立即启动现场应急预案并拨打 119 / 120。</div>
        `,
        quick: ["化学品溅到眼睛怎么办？", "废液桶最多能装多少？", "实验室哪些行为被禁止？"]
      };
    }

    const item = best.item;
    const query = normalize(question);
    const isUrgent = URGENT_TERMS.some((term) => query.includes(normalize(term)));
    const related = ranked.slice(1, 4).filter((entry) => entry.score > 0).map((entry) => entry.item.title);
    const points = item.detail.slice(0, isUrgent ? 5 : 4).map((line) => `<li>${escapeHTML(line)}</li>`).join("");
    const urgentNote = isUrgent
      ? `<div class="answer-note">紧急提醒：先停止危险源、保护自身并呼救。火灾/爆炸拨打 119，人员重伤拨打 120；无法控制时立即撤离，不要冒险处置。</div>`
      : "";
    const conflictNote = item.id === "K017"
      ? `<div class="answer-note">口径提示：2026 专项指导为“不超过 75%”，分级分类办法概括为“不超过 2/3”。请执行当年专项通知及更严格标准。</div>`
      : "";

    return {
      html: `
        <div class="answer-title">${escapeHTML(item.title)}</div>
        <p class="answer-lead">${escapeHTML(item.summary)}</p>
        <ul class="answer-list">${points}</ul>
        <div class="answer-actions">${item.actions.map((action) => `<span class="answer-action">${escapeHTML(action)}</span>`).join("")}</div>
        <div class="answer-sources"><span>依据</span>${sourceTags(item.source)}</div>
        ${urgentNote}
        ${conflictNote}
      `,
      quick: related.length ? related : ["查看风险分级要求", "打开安全测评"]
    };
  }

  function submitQuestion(rawQuestion) {
    const question = String(rawQuestion || "").trim();
    if (!question || state.chatBusy) return;
    state.chatBusy = true;
    addChatMessage("user", escapeHTML(question));
    showTyping();
    const answer = buildAssistantAnswer(question);
    window.setTimeout(() => {
      $("#typingMessage")?.remove();
      addChatMessage("assistant", answer.html, answer.quick);
      state.chatBusy = false;
    }, 520);
  }

  function resetChat() {
    $("#chatMessages").innerHTML = "";
    state.chatBusy = false;
    renderWelcomeMessage();
    toast("对话已清空");
  }

  function getVoiceGaps() {
    try {
      return JSON.parse(localStorage.getItem("qust-voice-gaps") || "[]");
    } catch {
      return [];
    }
  }

  function saveVoiceGap(question) {
    const normalized = normalize(question);
    if (!normalized) return;
    const gaps = getVoiceGaps();
    if (gaps.some((item) => item.key === normalized)) return;
    gaps.unshift({
      key: normalized,
      question,
      time: new Date().toISOString()
    });
    localStorage.setItem("qust-voice-gaps", JSON.stringify(gaps.slice(0, 8)));
    renderGapList();
  }

  function officialSearchLinks(question) {
    const encoded = encodeURIComponent(question);
    return {
      qust: `https://www.bing.com/search?q=${encodeURIComponent(`site:qust.edu.cn ${question}`)}`,
      health: `https://www.bing.com/search?q=${encodeURIComponent(`site:nhc.gov.cn ${question}`)}`,
      cdc: `https://www.bing.com/search?q=${encodeURIComponent(`site:chinacdc.cn ${question}`)}`,
      pubchem: `https://pubchem.ncbi.nlm.nih.gov/#query=${encoded}`
    };
  }

  function renderGapList() {
    const gaps = getVoiceGaps();
    $("#gapCount").textContent = gaps.length;
    if (!gaps.length) {
      $("#gapList").innerHTML = '<div class="gap-empty">暂未发现资料缺口</div>';
      return;
    }
    $("#gapList").innerHTML = gaps.slice(0, 3).map((gap) => {
      const links = officialSearchLinks(gap.question);
      return `
        <div class="gap-entry">
          <p>${escapeHTML(gap.question)}</p>
          <a href="${links.qust}" target="_blank" rel="noopener">检索</a>
        </div>
      `;
    }).join("");
  }

  function renderVoiceSuggestions() {
    $("#voiceSuggestions").innerHTML = VOICE_SUGGESTIONS.map((question) => `
      <button class="voice-suggestion" type="button" data-voice-question="${escapeHTML(question)}">${escapeHTML(question)}</button>
    `).join("");
  }

  function classifyIntent(question) {
    const query = normalize(question);
    const ranked = INTENT_DEFINITIONS.map((definition) => {
      const signals = definition.keywords.filter((keyword) => query.includes(normalize(keyword)));
      const score = signals.reduce((total, signal) => total + 4 + Math.min(signal.length, 8), 0);
      return { definition, signals, score };
    }).sort((a, b) => b.score - a.score);

    const bestKnowledge = rankKnowledge(question)[0];
    const categoryIntent = {
      "急救处置": "emergency",
      "消防应急": "emergency",
      "危化品": "chemical",
      "危险废物": "waste",
      "准入考试": "access",
      "分级管理": "risk",
      "气体与设备": "equipment",
      "电气机电": "equipment",
      "生物安全": "bio",
      "日常规范": "daily"
    };
    let primary = ranked[0];
    if (primary.score === 0 && bestKnowledge?.item) {
      const fallbackId = categoryIntent[bestKnowledge.item.category];
      const fallback = INTENT_DEFINITIONS.find((item) => item.id === fallbackId);
      if (fallback) primary = { definition: fallback, signals: [], score: 1 };
    }
    const generalDefinition = {
      id: "general",
      label: "综合安全咨询",
      description: "暂未形成明确类别，将结合全部知识检索",
      keywords: [],
      color: "#1f6a5a"
    };
    if (!primary?.definition) {
      primary = {
        definition: generalDefinition,
        signals: [],
        score: 0
      };
    }

    const low = primary.score <= 1 && (bestKnowledge?.score || 0) < 18;
    if (low) {
      primary = { definition: generalDefinition, signals: [], score: 0 };
    }
    const hasEmergency = ranked.some((entry) => entry.definition.id === "emergency" && entry.score > 0)
      || URGENT_TERMS.some((term) => query.includes(normalize(term)));
    const confidence = primary.score === 0
      ? 28
      : Math.min(96, 48 + primary.score * 4 + Math.min(primary.signals.length, 4) * 3);
    const secondary = ranked.slice(1, 3).filter((item) => item.score > 0);
    return {
      ...primary,
      secondary,
      confidence,
      urgent: hasEmergency,
      low
    };
  }

  function updateIntentPanel(intent, question) {
    const color = intent.definition.color || "#1f6a5a";
    const confidence = $("#intentConfidence");
    confidence.textContent = `${intent.confidence}% · ${intent.confidence >= 75 ? "高置信" : intent.confidence >= 50 ? "中等" : "需补充"}`;
    confidence.className = `intent-confidence ${intent.confidence >= 75 ? "high" : intent.confidence < 50 ? "low" : ""}`;
    $("#intentResult").innerHTML = `
      <div class="intent-result-box" style="--intent-color:${color}">
        <div class="intent-primary">
          <span class="intent-primary-icon"><svg class="icon"><use href="#${intent.urgent ? "i-siren" : "i-target"}"></use></svg></span>
          <div>
            <b>${escapeHTML(intent.definition.label)}${intent.urgent ? " · 高优先级" : ""}</b>
            <span>${escapeHTML(intent.definition.description)}</span>
          </div>
        </div>
        <div class="intent-signals">
          ${(intent.signals.length ? intent.signals.slice(0, 5) : [intent.definition.label]).map((signal) => `<span class="intent-signal">${escapeHTML(signal)}</span>`).join("")}
        </div>
        ${intent.secondary.length ? `<div class="intent-secondary">同时关联：${intent.secondary.map((item) => escapeHTML(item.definition.label)).join("、")}</div>` : ""}
      </div>
    `;
    $("#voicePromptTitle").textContent = question;
  }

  function detectChemical(question) {
    const query = normalize(question);
    return Object.entries(CHEMICAL_ALIASES)
      .sort((a, b) => b[0].length - a[0].length)
      .find(([name]) => query.includes(normalize(name)))?.[1] || null;
  }

  function collectGhsInfo(section, output = {}) {
    if (!section) return output;
    for (const info of section.Information || []) {
      const name = info.Name || "";
      const text = info.Value?.StringWithMarkup?.map((item) => item.String).join(" ")
        || info.Value?.String
        || "";
      if (text && name === "Signal" && !output.signal) output.signal = String(text).trim();
      if (text && name === "GHS Hazard Statements" && !output.hazards) {
        const matches = String(text).match(/H\d{3}[^H]{0,180}/g) || [String(text)];
        output.hazards = [...new Set(matches.map((item) => item.trim()))].slice(0, 3);
      }
    }
    for (const child of section.Section || []) collectGhsInfo(child, output);
    return output;
  }

  async function fetchChemicalResearch(chemical) {
    const requestId = ++state.researchRequestId;
    $("#researchResult").innerHTML = `
      <div class="research-loading">
        <span class="typing"><i></i><i></i><i></i></span>
        正在查询 PubChem：${escapeHTML(chemical.zh)}
      </div>
    `;
    try {
      const propertyUrl = `https://pubchem.ncbi.nlm.nih.gov/rest/pug/compound/name/${encodeURIComponent(chemical.en)}/property/MolecularFormula,MolecularWeight,IUPACName/JSON`;
      const propertyResponse = await fetch(propertyUrl, { signal: AbortSignal.timeout(12000) });
      if (!propertyResponse.ok) throw new Error(`PubChem ${propertyResponse.status}`);
      const propertyData = await propertyResponse.json();
      const properties = propertyData.PropertyTable?.Properties?.[0];
      if (!properties || requestId !== state.researchRequestId) return;

      let ghs = {};
      try {
        const ghsUrl = `https://pubchem.ncbi.nlm.nih.gov/rest/pug_view/data/compound/${properties.CID}/JSON?heading=GHS+Classification`;
        const ghsResponse = await fetch(ghsUrl, { signal: AbortSignal.timeout(12000) });
        if (ghsResponse.ok) {
          const ghsData = await ghsResponse.json();
          ghs = collectGhsInfo(ghsData.Record?.Section?.[0]);
        }
      } catch {
        ghs = {};
      }
      if (requestId !== state.researchRequestId) return;

      $("#researchResult").innerHTML = `
        <div class="research-result-box">
          <div class="research-verified"><svg class="icon"><use href="#i-check"></use></svg>已联网核验 PubChem</div>
          <div class="research-property"><span>中文名</span><b>${escapeHTML(chemical.zh)}</b></div>
          <div class="research-property"><span>PubChem CID</span><b>${escapeHTML(properties.CID)}</b></div>
          <div class="research-property"><span>分子式</span><b>${escapeHTML(properties.MolecularFormula || "—")}</b></div>
          <div class="research-property"><span>分子量</span><b>${escapeHTML(properties.MolecularWeight || "—")}</b></div>
          ${ghs.signal ? `<div class="research-property"><span>GHS 信号词</span><b>${escapeHTML(ghs.signal)}</b></div>` : ""}
          ${ghs.hazards?.length ? `<div class="research-hazard"><b>危害提示：</b>${escapeHTML(ghs.hazards.join("；"))}</div>` : ""}
          <div class="research-hazard">联网数据用于识别和预习，实际实验必须核对厂家 SDS、浓度、现场条件与本实验室规程。</div>
          <a class="research-link" href="https://pubchem.ncbi.nlm.nih.gov/compound/${properties.CID}" target="_blank" rel="noopener">打开 PubChem 化合物页 <svg class="icon" style="width:12px;height:12px"><use href="#i-arrow"></use></svg></a>
        </div>
      `;
    } catch {
      if (requestId !== state.researchRequestId) return;
      $("#researchResult").innerHTML = `
        <div class="research-result-box">
          <div class="research-hazard">联网核验暂时失败。请优先查阅厂家 SDS，并使用下方 PubChem 检索入口。</div>
          <a class="research-link" href="https://pubchem.ncbi.nlm.nih.gov/#query=${encodeURIComponent(chemical.en)}" target="_blank" rel="noopener">前往 PubChem 检索 <svg class="icon" style="width:12px;height:12px"><use href="#i-arrow"></use></svg></a>
        </div>
      `;
    }
  }

  function renderGapResearch(question) {
    const links = officialSearchLinks(question);
    $("#researchResult").innerHTML = `
      <div class="research-result-box">
        <div class="research-hazard">未识别到可联网核验的化学品名称，或现有资料不足以覆盖该问题。已生成官方来源检索路径。</div>
        <a class="research-link" href="${links.qust}" target="_blank" rel="noopener">检索青科大官网</a><br>
        <a class="research-link" href="${links.health}" target="_blank" rel="noopener">检索国家卫健委</a><br>
        <a class="research-link" href="${links.cdc}" target="_blank" rel="noopener">检索中国疾控中心</a>
      </div>
    `;
  }

  function addVoiceMessage(role, html) {
    const row = document.createElement("div");
    row.className = `voice-message ${role}`;
    row.innerHTML = `
      <div class="voice-message-avatar"><svg class="icon"><use href="#${role === "user" ? "i-user" : "i-shield"}"></use></svg></div>
      <div class="voice-message-bubble">${html}</div>
    `;
    $("#voiceChatMessages").appendChild(row);
    $("#voiceChatMessages").scrollTop = $("#voiceChatMessages").scrollHeight;
    return row;
  }

  function showVoiceTyping() {
    const row = document.createElement("div");
    row.className = "voice-message";
    row.id = "voiceTypingMessage";
    row.innerHTML = `
      <div class="voice-message-avatar"><svg class="icon"><use href="#i-shield"></use></svg></div>
      <div class="voice-message-bubble"><span class="typing"><i></i><i></i><i></i></span></div>
    `;
    $("#voiceChatMessages").appendChild(row);
    $("#voiceChatMessages").scrollTop = $("#voiceChatMessages").scrollHeight;
  }

  function buildVoiceAnswer(question, intent) {
    const ranked = rankKnowledge(question);
    const best = ranked[0];
    if (intent.low || !best || best.score < 6) {
      saveVoiceGap(question);
      renderGapResearch(question);
      const speech = "现有资料不足以完整回答这个问题。我已记录知识缺口，并生成青科大、国家卫健委和中国疾控中心的检索路径。紧急情况请立即联系现场负责人并拨打 119 或 120。";
      state.lastVoiceAnswer = speech;
      return {
        html: `
          <span class="voice-intent-badge">${escapeHTML(intent.definition.label)} · 资料不足</span>
          <b>没有找到足够明确的依据</b>
          <p style="margin:7px 0">我已记录这个问题，并准备三类权威检索入口。请补充化学品名称、操作场景或实验室等级，我可以继续缩小范围。</p>
          <div class="answer-note">涉及正在发生的人身伤害、火灾、爆炸或无法控制的泄漏，请立即停止危险源、撤离并拨打 119 / 120。</div>
          <button class="voice-speak-btn" type="button" data-speak-last><svg class="icon"><use href="#i-volume"></use></svg>朗读结论</button>
        `,
        speech
      };
    }

    const item = best.item;
    const urgent = intent.urgent || URGENT_TERMS.some((term) => normalize(question).includes(normalize(term)));
    const points = item.detail.slice(0, urgent ? 5 : 4).map((line) => `<li>${escapeHTML(line)}</li>`).join("");
    const qusSources = item.source.filter((id) => id.startsWith("KB-"));
    const generalSources = item.source.filter((id) => id.startsWith("G"));
    const onlineSources = item.source.filter((id) => id.startsWith("S-"));
    const layers = `
      <div class="voice-evidence-stack">
        ${qusSources.length ? `<div class="evidence-layer"><b>校内制度依据：</b>${qusSources.map(escapeHTML).join("、")}</div>` : ""}
        ${generalSources.length ? `<div class="evidence-layer"><b>通用处置参考：</b>${generalSources.map(escapeHTML).join("、")}（非青科大制度）</div>` : ""}
        ${onlineSources.length ? `<div class="evidence-layer online"><b>权威/联网来源：</b>${onlineSources.map(escapeHTML).join("、")}</div>` : ""}
      </div>
    `;
    const conflict = item.id === "K017"
      ? `<div class="answer-note">容量口径提示：2026 专项指导为不超过 75%，分级办法概括为 2/3，实际执行以当年通知及更严格标准为准。</div>`
      : "";
    const urgentNote = urgent
      ? `<div class="answer-note">高优先级：先停止危险源、保护自身并呼救。火灾/爆炸拨打 119，人员重伤拨打 120；无法控制时立即撤离。</div>`
      : "";
    const speech = [
      item.summary,
      item.detail.slice(0, 2).join(" "),
      urgent ? "这是高优先级应急问题，请先停止危险源并拨打 119 或 120，不要只依赖语音回答。" : ""
    ].filter(Boolean).join(" ");
    state.lastVoiceAnswer = speech;
    return {
      html: `
        <span class="voice-intent-badge">${escapeHTML(intent.definition.label)} · ${intent.confidence}%</span>
        <b>${escapeHTML(item.title)}</b>
        <p style="margin:7px 0">${escapeHTML(item.summary)}</p>
        <ul class="answer-list">${points}</ul>
        <div class="answer-actions">${item.actions.map((action) => `<span class="answer-action">${escapeHTML(action)}</span>`).join("")}</div>
        ${layers}
        <div class="answer-sources"><span>来源标签</span>${sourceTags(item.source)}</div>
        ${urgentNote}
        ${conflict}
        <button class="voice-speak-btn" type="button" data-speak-last><svg class="icon"><use href="#i-volume"></use></svg>朗读结论</button>
      `,
      speech
    };
  }

  function speakText(text) {
    if (!state.speechEnabled || !("speechSynthesis" in window) || !text) return;
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = "zh-CN";
    utterance.rate = 0.94;
    utterance.pitch = 1;
    const voices = window.speechSynthesis.getVoices();
    const chineseVoice = voices.find((voice) => /zh-CN|Chinese|Xiaoxiao|Huihui|Yunxi/i.test(`${voice.lang} ${voice.name}`));
    if (chineseVoice) utterance.voice = chineseVoice;
    window.speechSynthesis.speak(utterance);
  }

  function stopSpeaking() {
    if ("speechSynthesis" in window) window.speechSynthesis.cancel();
  }

  function setVoiceListening(active, label = "") {
    state.listening = active;
    $(".voice-stage").classList.toggle("listening", active);
    $("#voiceStatusLabel").textContent = label || (active ? "正在聆听，请说普通话" : "点击麦克风开始");
    $("#voiceOrb").setAttribute("aria-label", active ? "停止语音识别" : "开始语音提问");
  }

  function setupSpeechRecognition() {
    const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!Recognition) {
      $("#voiceHeaderStatus").textContent = "当前浏览器不支持语音识别";
      $("#voiceLiveText").textContent = "请使用最新版 Chrome、Edge 或 Android Chrome；也可以直接输入文字提问。";
      return;
    }
    const recognition = new Recognition();
    recognition.lang = "zh-CN";
    recognition.interimResults = true;
    recognition.continuous = false;
    recognition.onstart = () => {
      setVoiceListening(true);
      $("#voiceHeaderStatus").textContent = "麦克风已开启";
      $("#voiceLiveText").textContent = "请说出问题，识别结束后会自动发送。";
    };
    recognition.onresult = (event) => {
      let interim = "";
      let finalText = "";
      for (let index = event.resultIndex; index < event.results.length; index += 1) {
        const transcript = event.results[index][0].transcript;
        if (event.results[index].isFinal) finalText += transcript;
        else interim += transcript;
      }
      $("#voiceLiveText").textContent = finalText || interim || "正在识别…";
      if (finalText.trim()) {
        $("#voiceInput").value = finalText.trim();
        submitVoiceQuestion(finalText.trim());
      }
    };
    recognition.onerror = (event) => {
      setVoiceListening(false);
      const messages = {
        "not-allowed": "麦克风权限被拒绝，请在浏览器设置中允许访问",
        "no-speech": "没有检测到语音，请重新点击麦克风",
        network: "语音识别网络不可用，请改用文字输入"
      };
      $("#voiceLiveText").textContent = messages[event.error] || `语音识别失败：${event.error}`;
      $("#voiceHeaderStatus").textContent = "语音识别未完成";
    };
    recognition.onend = () => {
      setVoiceListening(false);
      $("#voiceHeaderStatus").textContent = "语音模块就绪";
    };
    state.recognition = recognition;
    $("#voiceHeaderStatus").textContent = "语音模块就绪";
  }

  function toggleVoiceRecognition() {
    if (!state.recognition) {
      toast("当前浏览器不支持语音识别，请使用 Chrome 或 Edge");
      return;
    }
    if (state.listening) {
      state.recognition.stop();
      setVoiceListening(false);
      return;
    }
    stopSpeaking();
    try {
      state.recognition.start();
    } catch {
      toast("麦克风正在初始化，请稍后再试");
    }
  }

  async function submitVoiceQuestion(rawQuestion) {
    const question = String(rawQuestion || "").trim();
    if (!question || state.voiceBusy) return;
    state.voiceBusy = true;
    stopSpeaking();
    $("#voiceLiveText").textContent = question;
    addVoiceMessage("user", escapeHTML(question));
    showVoiceTyping();

    const intent = classifyIntent(question);
    state.lastIntent = intent;
    updateIntentPanel(intent, question);
    const chemical = detectChemical(question);
    if (chemical) {
      fetchChemicalResearch(chemical);
    } else if (intent.low) {
      renderGapResearch(question);
    } else {
      $("#researchResult").innerHTML = '<p class="research-empty">本次问题未识别到需联网核验的化学品名称，回答使用校内资料和通用处置方法。</p>';
    }

    const answer = buildVoiceAnswer(question, intent);
    window.setTimeout(() => {
      $("#voiceTypingMessage")?.remove();
      addVoiceMessage("assistant", answer.html);
      state.voiceBusy = false;
      speakText(answer.speech);
    }, 520);
  }

  function renderVoiceWelcome() {
    addVoiceMessage(
      "assistant",
      `
        <span class="voice-intent-badge">语音智能体已就绪</span>
        <b>直接说问题，我会自动识别意图</b>
        <p style="margin:7px 0">例如：“钠起火能用灭火器吗”“误服化学品可以催吐吗”“一级实验室要培训多少学时”。</p>
        <div class="answer-note">语音识别由浏览器提供；急救建议不替代现场负责人、SDS、医生和 119/120 指导。</div>
      `
    );
  }

  function shuffle(items) {
    const result = [...items];
    for (let index = result.length - 1; index > 0; index -= 1) {
      const randomIndex = Math.floor(Math.random() * (index + 1));
      [result[index], result[randomIndex]] = [result[randomIndex], result[index]];
    }
    return result;
  }

  function startQuiz() {
    state.quiz = {
      questions: shuffle(QUIZ).slice(0, 10),
      index: 0,
      score: 0,
      answered: false,
      mistakes: [],
      active: true
    };
    $("#quizIntro").style.display = "none";
    $("#quizResult").style.display = "none";
    $("#quizArea").style.display = "block";
    renderQuizQuestion();
  }

  function renderQuizQuestion() {
    const quiz = state.quiz;
    const current = quiz.questions[quiz.index];
    quiz.answered = false;
    $("#quizProgressText").textContent = `${quiz.index + 1} / ${quiz.questions.length}`;
    $("#quizProgressFill").style.width = `${((quiz.index + 1) / quiz.questions.length) * 100}%`;
    $("#questionNumber").textContent = `QUESTION ${String(quiz.index + 1).padStart(2, "0")}`;
    $("#questionTitle").textContent = current.q;
    $("#optionList").innerHTML = current.options.map((option, index) => `
      <button class="option-btn" type="button" data-option="${index}">
        <span class="option-letter">${String.fromCharCode(65 + index)}</span>
        <span>${escapeHTML(option)}</span>
      </button>
    `).join("");
    $("#quizFeedback").classList.remove("show");
    $("#feedbackTitle").textContent = "";
    $("#feedbackText").textContent = "";
    $("#nextQuestion").disabled = true;
    $("#nextQuestion").innerHTML = quiz.index === quiz.questions.length - 1
      ? '查看结果 <svg class="icon"><use href="#i-arrow"></use></svg>'
      : '下一题 <svg class="icon"><use href="#i-arrow"></use></svg>';
  }

  function answerQuiz(selectedIndex) {
    const quiz = state.quiz;
    if (!quiz.active || quiz.answered) return;
    const current = quiz.questions[quiz.index];
    const correct = selectedIndex === current.answer;
    quiz.answered = true;
    if (correct) {
      quiz.score += 10;
    } else {
      quiz.mistakes.push({
        question: current.q,
        correct: current.options[current.answer],
        explain: current.explain
      });
    }

    $$("#optionList .option-btn").forEach((button, index) => {
      button.disabled = true;
      if (index === current.answer) button.classList.add("correct");
      if (index === selectedIndex && !correct) button.classList.add("wrong");
    });

    $("#feedbackTitle").textContent = correct ? "回答正确" : `正确答案：${current.options[current.answer]}`;
    $("#feedbackText").textContent = current.explain;
    $("#quizFeedback").classList.add("show");
    $("#nextQuestion").disabled = false;
  }

  function nextQuizQuestion() {
    const quiz = state.quiz;
    if (!quiz.answered) return;
    if (quiz.index >= quiz.questions.length - 1) {
      finishQuiz();
      return;
    }
    quiz.index += 1;
    renderQuizQuestion();
  }

  function finishQuiz() {
    const quiz = state.quiz;
    quiz.active = false;
    $("#quizArea").style.display = "none";
    $("#quizResult").style.display = "block";
    $("#scoreRing").style.setProperty("--score", `${quiz.score}%`);
    $("#scoreNumber").textContent = quiz.score;

    let title = "测评完成";
    let text = "继续巩固薄弱知识点，正式准入考试仍以学校系统为准。";
    if (quiz.score === 100) {
      title = "安全意识满分";
      text = "全部答对。仍请结合实际危险源、SDS 和本实验室规程开展实验。";
    } else if (quiz.score >= 80) {
      title = "掌握良好";
      text = "基础掌握较好，建议复习错题涉及的制度与操作细节。";
    } else if (quiz.score >= 60) {
      title = "还需要巩固";
      text = "建议重点复习准入、危废、气瓶与应急处置，再测一次。";
    } else {
      title = "请重新学习后再实验";
      text = "当前对关键安全规则掌握不足，建议先浏览知识库并咨询实验室负责人。";
    }
    $("#quizResultTitle").textContent = title;
    $("#quizResultText").textContent = text;

    if (quiz.mistakes.length) {
      $("#reviewList").innerHTML = quiz.mistakes.map((item, index) => `
        <div class="review-item">
          <b>${index + 1}. ${escapeHTML(item.question)}</b>
          <span>正确答案：${escapeHTML(item.correct)}。${escapeHTML(item.explain)}</span>
        </div>
      `).join("");
    } else {
      $("#reviewList").innerHTML = `
        <div class="review-item">
          <b>本轮没有错题</b>
          <span>继续保持，并把知识用于真实实验前的风险评估。</span>
        </div>
      `;
    }
    updateBestScore(quiz.score);
  }

  function updateBestScore(score) {
    const previous = Number(localStorage.getItem("qust-lab-best-score") || 0);
    if (score > previous) {
      localStorage.setItem("qust-lab-best-score", String(score));
    }
    renderBestScore();
  }

  function renderBestScore() {
    const best = Number(localStorage.getItem("qust-lab-best-score") || 0);
    $("#bestScore").textContent = best ? `${best}` : "—";
    $("#bestScoreText").textContent = best ? "测评最高分 · 满分 100" : "完成一次测评后记录";
  }

  function openTopic(category) {
    state.category = category;
    state.search = "";
    $("#knowledgeSearch").value = "";
    renderKnowledge();
    showView("knowledge");
  }

  function bindEvents() {
    document.addEventListener("click", (event) => {
      const nav = event.target.closest("[data-view]");
      if (nav) {
        showView(nav.dataset.view);
        return;
      }

      const viewTarget = event.target.closest("[data-view-target]");
      if (viewTarget) {
        showView(viewTarget.dataset.viewTarget);
        return;
      }

      const knowledgeNode = event.target.closest("[data-knowledge-id]");
      if (knowledgeNode) {
        openKnowledge(knowledgeNode.dataset.knowledgeId);
        return;
      }

      const topic = event.target.closest("[data-topic]");
      if (topic) {
        openTopic(topic.dataset.topic);
        return;
      }

      const category = event.target.closest("[data-category]");
      if (category) {
        state.category = category.dataset.category;
        renderKnowledge();
        return;
      }

      const emergency = event.target.closest("[data-emergency]");
      if (emergency) {
        state.emergencyId = emergency.dataset.emergency;
        renderEmergencyCards();
        renderEmergencyDetail();
        return;
      }

      const source = event.target.closest("[data-source-id]");
      if (source) {
        openSource(source.dataset.sourceId);
        return;
      }

      const voiceQuestion = event.target.closest("[data-voice-question]");
      if (voiceQuestion) {
        showView("voice");
        submitVoiceQuestion(voiceQuestion.dataset.voiceQuestion);
        return;
      }

      if (event.target.closest("[data-speak-last]")) {
        speakText(state.lastVoiceAnswer);
        return;
      }

      const question = event.target.closest("[data-question]");
      if (question) {
        showView("assistant");
        submitQuestion(question.dataset.question);
        return;
      }

      if (event.target.closest("[data-close-sidebar]")) {
        document.body.classList.remove("sidebar-open");
      }
    });

    $("#menuToggle").addEventListener("click", () => document.body.classList.add("sidebar-open"));

    $("#heroAskForm").addEventListener("submit", (event) => {
      event.preventDefault();
      const value = $("#heroAskInput").value.trim();
      if (!value) return;
      showView("assistant");
      submitQuestion(value);
      $("#heroAskInput").value = "";
    });

    $("#chatForm").addEventListener("submit", (event) => {
      event.preventDefault();
      const input = $("#chatInput");
      const value = input.value.trim();
      if (!value) return;
      input.value = "";
      submitQuestion(value);
    });

    $("#chatInput").addEventListener("keydown", (event) => {
      if (event.key === "Enter" && !event.shiftKey) {
        event.preventDefault();
        $("#chatForm").requestSubmit();
      }
    });

    $("#clearChat").addEventListener("click", resetChat);
    $("#chatHelp").addEventListener("click", () => {
      toast("可询问制度、操作、风险分级和应急场景；回答会附资料来源");
    });

    $("#voiceOrb").addEventListener("click", toggleVoiceRecognition);
    $("#voiceForm").addEventListener("submit", (event) => {
      event.preventDefault();
      const input = $("#voiceInput");
      const value = input.value.trim();
      if (!value) return;
      input.value = "";
      submitVoiceQuestion(value);
    });
    $("#voiceInput").addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        $("#voiceForm").requestSubmit();
      }
    });
    $("#autoSpeakToggle").addEventListener("click", () => {
      state.speechEnabled = !state.speechEnabled;
      localStorage.setItem("qust-voice-output", state.speechEnabled ? "on" : "off");
      $("#autoSpeakToggle").classList.toggle("active", state.speechEnabled);
      $("#autoSpeakToggle span").textContent = `语音播报：${state.speechEnabled ? "开" : "关"}`;
      if (!state.speechEnabled) stopSpeaking();
      toast(state.speechEnabled ? "已开启语音播报" : "已关闭语音播报");
    });
    $("#stopSpeakBtn").addEventListener("click", () => {
      stopSpeaking();
      toast("已停止朗读");
    });
    $("#clearVoiceChat").addEventListener("click", () => {
      stopSpeaking();
      $("#voiceChatMessages").innerHTML = "";
      renderVoiceWelcome();
      toast("语音对话已清空");
    });
    $("#viewGapsBtn").addEventListener("click", () => {
      const gaps = getVoiceGaps();
      toast(gaps.length ? `已记录 ${gaps.length} 条知识缺口` : "暂未发现资料缺口");
    });

    $("#checklistItems").addEventListener("change", saveChecklist);

    $("#knowledgeSearch").addEventListener("input", (event) => {
      state.search = event.target.value.trim();
      renderKnowledge();
    });

    $("#labCategory").addEventListener("change", renderRisk);
    $("#levelSelector").addEventListener("click", (event) => {
      const option = event.target.closest("[data-level]");
      if (!option) return;
      state.riskLevel = option.dataset.level;
      $$(".level-option").forEach((node) => node.classList.toggle("active", node === option));
      renderRisk();
    });

    $("#startQuiz").addEventListener("click", startQuiz);
    $("#restartQuiz").addEventListener("click", startQuiz);
    $("#optionList").addEventListener("click", (event) => {
      const option = event.target.closest("[data-option]");
      if (!option) return;
      answerQuiz(Number(option.dataset.option));
    });
    $("#nextQuestion").addEventListener("click", nextQuizQuestion);

    $("#modalClose").addEventListener("click", closeModal);
    $("#knowledgeModal").addEventListener("click", (event) => {
      if (event.target === $("#knowledgeModal")) closeModal();
    });
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape") closeModal();
    });
  }

  function init() {
    renderDashboard();
    renderKnowledge();
    renderSources();
    renderRisk();
    renderEmergencyCards();
    renderEmergencyDetail();
    renderAssistantSuggestions();
    renderWelcomeMessage();
    renderVoiceSuggestions();
    renderGapList();
    renderVoiceWelcome();
    setupSpeechRecognition();
    $("#autoSpeakToggle").classList.toggle("active", state.speechEnabled);
    $("#autoSpeakToggle span").textContent = `语音播报：${state.speechEnabled ? "开" : "关"}`;
    renderBestScore();
    bindEvents();
  }

  init();
})();
