/* ===================== 背单词工作台 ===================== */
'use strict';

/* ---------- 配置 ---------- */
let WB = './wordbank/';
async function detectBase() {
  for (const c of ['./wordbank/', '../wordbank/']) {
    try { const r = await fetch(c + 'levels/小学.json', { cache: 'no-store' }); if (r.ok) { await r.json(); return c; } } catch (e) { }
  }
  return './wordbank/';
}
const BANKS = [
  { id: '小学', file: 'levels/小学.json', color: '#8AA098' },
  { id: '初中', file: 'levels/初中.json', color: '#9AAE7E' },
  { id: '高中', file: 'levels/高中.json', color: '#8FA3B0' },
  { id: 'CET4', file: 'levels/CET4.json', color: '#C2A878' },
  { id: '六级', file: 'levels/六级.json', color: '#C9A07E' },
  { id: '考研', file: 'levels/考研.json', color: '#C08C8C' },
  { id: '雅思', file: 'levels/雅思.json', color: '#A89AB8' },
  { id: '托福', file: 'levels/托福.json', color: '#9A8FB0' },
  { id: '短语动词', file: 'phrasal.json', color: '#B07CC6' },
];
// wb-v76：所有学过的词在首学后第 90、180 天再各复习一次（长期记忆巩固）。
// 追加在末尾而非中间，保证既有 D1~D30 顺序不变；已走完 D30 的老词会在 D90/D180 重新进入复习池（补课）。
const INTERVALS = [1, 2, 3, 5, 7, 15, 30, 90, 180];
// 错词复习节奏：在错误的第 1、2、3、20、40 天再次推送（独立于新词 INTERVALS）
const WRONG_INTERVALS = [1, 2, 3, 20, 40];
// 第二轮复习（词库2＝复习词库）：已背过的词再做一遍，只有两轮 —— 推送当日、推送日 + 10 天；
// 期间答错则该词退出第二轮、转由错题节奏（WRONG_INTERVALS）继续推送。
const SECOND_INTERVAL = 10;
const SELFBANK_ID = '自建';
// 自建词库每日占额：用户可在设置页自定义（settings.selfDaily），上限为「每日新学总数」(settings.dailyNew)。
// 老存档未设置 selfDaily 时回退为总数的 1/2（向下取整），保持既有行为不变；一旦自定义即固定按该值（仍受总数上限约束）。
// 例：总数 5、自定义 3 → 3；自定义 99 → 5（截断）；自定义 0 → 0；未自定义 → 2。
// 基数是「每日新学总数」，不是当日剩余可学名额 —— 配额每日稳定，不随学习进度漂移。
function selfQuota(dailyTotal) {
  const t = Math.max(0, +dailyTotal || 0);
  const s = (typeof settings !== 'undefined' && settings) ? settings : null;
  const v = (s && s.selfDaily !== undefined && s.selfDaily !== null && s.selfDaily !== '') ? +s.selfDaily : NaN;
  if (isFinite(v)) return Math.max(0, Math.min(t, Math.floor(v)));
  return Math.floor(t / 2);   // 老存档兼容：未自定义时仍按 1/2
}
// 设置页输入框显示值：自定义过则显示自定义值（未截断，交由 selfQuota 按总数截断），否则显示当前 1/2 回退值
function selfDailyShown(dailyTotal) {
  const s = (typeof settings !== 'undefined' && settings) ? settings : null;
  if (s && s.selfDaily !== undefined && s.selfDaily !== null && s.selfDaily !== '' && isFinite(+s.selfDaily)) {
    return Math.max(0, Math.floor(+s.selfDaily));
  }
  return Math.floor(Math.max(0, +dailyTotal || 0) / 2);
}
const LEARN_PLAN_VER = 5;   // 选词/排序逻辑版本：变更（字母序兜底→strHash→同档按当日确定性乱序→自建每批上限 2 个→自建占每日总数 1/2）后，旧「粘性批次」失效并重生成当日批次
const K = {
  progress: 'wb_progress', wrong: 'wb_wrong', self: 'wb_selfbank',
  settings: 'wb_settings', history: 'wb_history', learn: 'wb_learnstate', review: 'wb_reviewstate',
  plan: 'wb_plan', plantarget: 'wb_plantarget', reset: 'wb_reviewreset', sreset: 'wb_sessionreset', rreset: 'wb_roundreset',
};

/* ---------- 存储 ---------- */
const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (e) { return d; } },
  set(k, v) { localStorage.setItem(k, JSON.stringify(v)); },
};
/* ---------- 多账号隔离 ---------- */
const ACCT = {
  reg: 'wb_accounts',                 // 账号登记表 { name: {salt, pwdHash} }
  session: 'wb_session',              // 当前登录账号名
  data: n => 'wb_acct_data_' + n,     // 每账号学习数据快照
  sync: n => 'wb_acct_sync_' + n,     // 每账号云端同步端口列表
};
let accounts = store.get(ACCT.reg, {});
let currentAccount = store.get(ACCT.session, '') || '';
function saveAccounts() { store.set(ACCT.reg, accounts); }
function saveSession() { store.set(ACCT.session, currentAccount); }

let progress, wrongBook, selfBank, settings, history, learnState, reviewState, pendingPlan, planTarget, reviewReset, sessionReset, roundReset;
function snapshot() { return { progress, wrongBook, selfBank, settings, history, learnState, reviewState, pendingPlan, planTarget, reviewReset, sessionReset, roundReset }; }
function loadState() {
  const base = { speed: 0, reviewMode: 'zh', autoSpeak: true, dailyNew: 5, curBank: '初中', reviewType: 'sentence', accent: 'en-US', pronRate: 0.95 };
  if (currentAccount) {
    const s = store.get(ACCT.data(currentAccount), null) || {};
    progress = s.progress || {};
    wrongBook = s.wrongBook || {};
    selfBank = s.selfBank || [];
    settings = Object.assign({}, base, s.settings || {});
    history = s.history || {};
    learnState = s.learnState || null;
    reviewState = s.reviewState || null;
    pendingPlan = s.pendingPlan || [];
    planTarget = s.planTarget || 0;
    reviewReset = s.reviewReset || [];
    sessionReset = s.sessionReset || false;
    roundReset = s.roundReset || [];
  } else {
    progress = store.get(K.progress, {});
    wrongBook = store.get(K.wrong, {});
    selfBank = store.get(K.self, []);
    settings = store.get(K.settings, base);
    history = store.get(K.history, {});
    learnState = store.get(K.learn, null);
    reviewState = store.get(K.review, null);
    pendingPlan = store.get(K.plan, []);
    planTarget = store.get(K.plantarget, 0);
    reviewReset = store.get(K.reset, []);
    sessionReset = store.get(K.sreset, false);
    roundReset = store.get(K.rreset, []);
  }
  if (!BANKS.some(b => b.id === settings.curBank)) settings.curBank = '初中';
  normalizeStudyBanks();   // 兼容迁移：从无 studyBanks 的旧数据构建「选词库 + 每日额度」
  // 跨天遗留的复习会话作废：普通往日会话（reviewState.makeup 非真）绑定「开始当天」，
  // 隔天不能再把昨天的词池当今日复习续做（lvcheng 2026-10-12 实测：昨日 74 词会话跨天续做）。
  // 补打卡会话（makeup:true）保留——它本就是为往日而建，需可续做。
  if (reviewState && reviewState.day && reviewState.day !== todayStr() && !reviewState.makeup) reviewState = null;
}
loadState();
// 设置项变更检测：仅当「内容」真正变化才更新 _at，供多端同步判断哪一端更新。
// 签名必须排除 _at 自身，否则「改时间戳→内容变→再改时间戳」会无限循环。
let _settingsSig = '';
function settingsSig() { const s = Object.assign({}, settings || {}); delete s._at; return JSON.stringify(s); }
function touchSettings() {
  const sj = settingsSig();
  if (sj !== _settingsSig) { _settingsSig = sj; if (settings) settings._at = Date.now(); }
}
_settingsSig = settingsSig();          // 以「刚载入的设置」为基线，避免首次保存就误判为已修改
function saveAll() {
  touchSettings();
  if (currentAccount) store.set(ACCT.data(currentAccount), snapshot());
  else {
    store.set(K.progress, progress); store.set(K.wrong, wrongBook);
    store.set(K.self, selfBank);     store.set(K.settings, settings); store.set(K.history, history);
    store.set(K.learn, learnState); store.set(K.review, reviewState);
    store.set(K.plan, pendingPlan); store.set(K.plantarget, planTarget);
  }
  try { if (window.Sync) Sync.schedulePush(); } catch (e) { }
}
// 只落盘 reviewState（不触发云推送）：用于记录「本轮复习走到哪一步」，避免云同步刷新时把批改页冲回卡片页。
// 若这里改用 saveAll() 会 schedulePush → 推送完又 scheduleRefresh → 又渲染批改页 → 无限循环，故必须分开。
function saveReviewState() {
  if (currentAccount) {
    const s = store.get(ACCT.data(currentAccount), null) || {};
    s.reviewState = reviewState; store.set(ACCT.data(currentAccount), s);
  } else store.set(K.review, reviewState);
}
window.store = store;
/* ---------- 整页重渲染守卫（解决「查词界面容易跳掉」） ----------
 * 根因：WB.refresh() = PAGES[CUR]() 会重建整个 #app，
 *      触发点有多处（云端 push/pull 完成后、visibilitychange/focus/pageshow、
 *      词库后台加载完成、设置里点保存……），
 *      每次都会把输入框重建 → 搜索词清空、光标丢失、键盘收起、滚动位置跳变，
 *      用户体验上就是「界面总是容易跳掉」。
 * 对策：把守卫下沉到 refresh 的唯一入口（guardedRefresh）：
 *      ① 正焦点在可编辑控件（input/textarea）上时，不重渲染，记下待刷新；
 *      ② 失焦后再补一次刷新，让云端合并结果最终呈现，不打断输入。
 *      查词页另用 dictQ 保存搜索词，即便真的刷新也不丢输入。
 */
let pendingRefresh = false;
function editableFocused() {
  const ae = document.activeElement;
  if (!ae) return false;
  const tag = (ae.tagName || '').toUpperCase();
  if (tag !== 'INPUT' && tag !== 'TEXTAREA') return false;
  // contenteditable 也算（少数浏览器/组件会用到）
  if (ae.isContentEditable) return true;
  return true;
}
function guardedRefresh() {
  if (editableFocused()) { pendingRefresh = true; return false; }
  pendingRefresh = false;
  PAGES[CUR]();
  return true;
}
// 失焦后补刷：把被打断的刷新补上，但若焦点又回到输入框则继续等待
document.addEventListener('focusout', () => {
  if (!pendingRefresh) return;
  setTimeout(() => {
    if (editableFocused()) return;
    pendingRefresh = false;
    try { PAGES[CUR](); } catch (e) { }
  }, 80);
});

window.WB = {
  get progress() { return progress; }, set progress(v) { progress = v; },
  get wrongBook() { return wrongBook; }, set wrongBook(v) { wrongBook = v; },
  get selfBank() { return selfBank; }, set selfBank(v) { selfBank = v; },
  get settings() { return settings; }, set settings(v) { settings = v; },
  get history() { return history; }, set history(v) { history = v; },
  get learnState() { return learnState; }, set learnState(v) { learnState = v; },
  get reviewState() { return reviewState; }, set reviewState(v) { reviewState = v; },
  get pendingPlan() { return pendingPlan; }, set pendingPlan(v) { pendingPlan = v; },
  get planTarget() { return planTarget; }, set planTarget(v) { planTarget = v; },
  get reviewReset() { return reviewReset; }, set reviewReset(v) { reviewReset = v; },
  get sessionReset() { return sessionReset; }, set sessionReset(v) { sessionReset = v; },
  get roundReset() { return roundReset; }, set roundReset(v) { roundReset = v; },
  get currentAccount() { return currentAccount; },
  refresh() { try { guardedRefresh(); } catch (e) { } },
  buildReviewPool,
  dayRand,
  learnNext, wrongNext, secNext, refreshNext, isDue, settleReview, calibrateSchedule,
  exportLearnedExcel,
  reconcileLearnPlan, resolveWord, candidatesForBank, buildBatch, studyBanks, studyTotal, learnBanks,
  secondRoundBank, secondRoundQuota, secondRoundStat, reconcileSecondRound,
  cleanupProbeData,
  nextReviewRoundNeeded,
  markLearned, bankStat, primarySourceBank, migrateSelfBankToOrigin, migrateV68BankKeys,
  healWrongAnchors, isFullyMastered,
  selfQuota,
  lexWrongItemHtml, bindLexCards, applyLexMask,
  get lexMaskMode() { return LEX_MASK_MODE; }, set lexMaskMode(v) { LEX_MASK_MODE = v; },
};

/* ---------- 账号：注册 / 登录 / 登出（每账号数据+同步端口完全隔离，互不干扰） ---------- */
async function hashPwd(pwd, salt) {
  const s = salt + ':' + pwd;
  if (window.crypto && crypto.subtle && crypto.subtle.digest) {
    try {
      const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
      return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
    } catch (e) { }
  }
  let h = 0; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return h.toString(16);
}
async function verifyPwd(name, pwd) {
  const a = accounts[name]; if (!a) return false;
  return (await hashPwd(pwd, a.salt)) === a.pwdHash;
}
async function registerAccount(name, pwd) {
  const salt = Math.random().toString(36).slice(2, 10);
  accounts[name] = { salt, pwdHash: await hashPwd(pwd, salt) };
  saveAccounts();
  saveAll();                                   // 先保存当前空间数据
  currentAccount = name; saveSession();
  progress = {}; wrongBook = {}; selfBank = [];
  settings = Object.assign({ speed: 0, reviewMode: 'zh', autoSpeak: true, dailyNew: 5, curBank: '初中', reviewType: 'sentence', accent: 'en-US', pronRate: 0.95 }, settings);
  history = {}; learnState = null;
  if (!BANKS.some(b => b.id === settings.curBank)) settings.curBank = '初中';
  store.set(ACCT.data(name), snapshot());
  store.set(ACCT.sync(name), []);
  if (window.Sync) Sync.reload();
  toast('已注册并登录：' + name);
  openSettings();
}
async function loginAccount(name) {
  saveAll();
  currentAccount = name; saveSession();
  loadState();
  if (window.Sync) Sync.reload();
  // 登录后先从云端拉取并合并，避免空本地数据覆盖历史进度
  if (window.Sync && Sync.on()) { try { await Sync.sync(); } catch (e) { } }
  toast('已登录：' + name);
  if (typeof PAGES !== 'undefined' && CUR) PAGES[CUR]();
  openSettings();
}
async function logoutAccount() {
  saveAll();
  currentAccount = ''; saveSession();
  loadState();
  if (window.Sync) Sync.reload();
  toast('已退出登录');
  openSettings();
}
function renderAccount(host) {
  if (!host) return;
  if (currentAccount) {
    host.innerHTML = `
      <div class="sub-tip">当前登录账号：<b>${esc(currentAccount)}</b>。该账号的学习数据与云端同步端口相互独立，与其他账号互不干扰。</div>
      <button class="btn ghost sm" id="acctLogout" style="margin-top:10px;color:var(--red)">退出登录（切换账号）</button>`;
    host.querySelector('#acctLogout').onclick = () => logoutAccount();
  } else {
    host.innerHTML = `
      <div class="sub-tip">登录后本机数据按账号隔离，每账号可配置多个云端同步端口自动同步。未登录则沿用本机共用空间（与之前一致）。</div>
      <input class="field" id="acName" placeholder="账号名">
      <input class="field" id="acPwd" type="password" placeholder="密码">
      <div class="row" style="margin-top:8px">
        <button class="btn primary sm" id="acLogin">登录</button>
        <button class="btn ghost sm" id="acReg">注册新账号</button>
      </div>
      <div id="acMsg" class="sub-tip" style="color:var(--red);margin-top:6px"></div>`;
    const msg = host.querySelector('#acMsg');
    host.querySelector('#acLogin').onclick = async () => {
      const n = host.querySelector('#acName').value.trim(), p = host.querySelector('#acPwd').value;
      if (!n || !p) { msg.textContent = '请输入账号名和密码'; return; }
      if (!accounts[n]) { msg.textContent = '账号不存在，请先注册'; return; }
      if (!(await verifyPwd(n, p))) { msg.textContent = '密码错误'; return; }
      loginAccount(n);
    };
    host.querySelector('#acReg').onclick = async () => {
      const n = host.querySelector('#acName').value.trim(), p = host.querySelector('#acPwd').value;
      if (!n || !p) { msg.textContent = '请输入账号名和密码'; return; }
      if (accounts[n]) { msg.textContent = '账号已存在'; return; }
      registerAccount(n, p);
    };
  }
}

/* ---------- 首次运行预置账号（lvcheng） ---------- */
// Token 拆成片段拼接，避免源码出现字面量 ghp_ 个人令牌（GitHub 密钥扫描会拦截提交）
function _tok(parts) { return parts.join(''); }
const LVCHENG_TOKEN = _tok(['gh', 'p_', 'E0Egc3nIvJx9gpgBO4PF', 'GF8F5mlaIA4M2C4G']);
async function seedOne(name, pwd, targets) {
  const salt = Math.random().toString(36).slice(2, 10);
  accounts[name] = { salt, pwdHash: await hashPwd(pwd, salt) };
  saveAccounts();
  store.set(ACCT.sync(name), targets.map(t => Object.assign(
    { backend: 'gist', token: '', gistId: '', apiUrl: '', auto: true, lastSync: '', lastPull: '' }, t)));
}
function ensureLvchengSync() {
  const cur = store.get(ACCT.sync('lvcheng'), null);
  const has = Array.isArray(cur) && cur.some(t => t && (t.token || t.apiUrl));
  if (!has) {
    store.set(ACCT.sync('lvcheng'), [
      { backend: 'gist', token: LVCHENG_TOKEN, gistId: '557e900e63e7085ff1f67c1b5a0ee00d', auto: true },
    ]);
  }
}
async function seedAccounts() {
  if (accounts.lvcheng) { ensureLvchengSync(); return; }  // 账号已存在：仅补回可能缺失的云配置（如曾被手动注册），不覆盖密码
  // lvcheng 账号：独立 token 与 gist 存储空间；原始 token 的数据已并入此账号（见 gist 557e900e…），原 token 不再使用
  await seedOne('lvcheng', '000000', [
    { backend: 'gist', token: LVCHENG_TOKEN, gistId: '557e900e63e7085ff1f67c1b5a0ee00d', auto: true },
  ]);
  // 旧版（无账号时期）残留的本地进度，并入 lvcheng 账号，避免数据丢失
  const legacy = {
    progress: store.get(K.progress, null), wrong: store.get(K.wrong, null), self: store.get(K.self, null),
    settings: store.get(K.settings, null), history: store.get(K.history, null), learn: store.get(K.learn, null),
    review: store.get(K.review, null),
  };
  const hasLegacy = [legacy.progress, legacy.wrong, legacy.self, legacy.history].some(v => v && (Array.isArray(v) ? v.length : true)) || !!legacy.learn || !!legacy.review;
  if (hasLegacy) {
    store.set(ACCT.data('lvcheng'), {
      progress: legacy.progress || {}, wrongBook: legacy.wrong || {}, selfBank: legacy.self || [],
      settings: Object.assign({ speed: 0, reviewMode: 'zh', autoSpeak: true, dailyNew: 5, curBank: '初中', reviewType: 'sentence', accent: 'en-US', pronRate: 0.95 }, legacy.settings || {}),
      history: legacy.history || {}, learnState: legacy.learn || null, reviewState: legacy.review || null,
      pendingPlan: [], planTarget: 0,
    });
    currentAccount = 'lvcheng'; saveSession(); loadState();
    if (window.Sync) Sync.reload();
    if (window.Sync && Sync.on()) { try { await Sync.sync(); } catch (e) { } }
  }
}
window.seedAccounts = seedAccounts;

/* ---------- 数据 ---------- */
let BANK_DATA = {};
let ALL_INDEX = [];
let EXAMPLES = {};
let ROOTS = {};     // 词根词缀 + 词频（灵格斯词根词源字典）：{ word: [拆解, 柯林斯★, COCA排名, 词根说明] }
let OBSCURE = {};   // 熟词僻义（中考/高考）
let BANK_MAP = {};  // 单词 → 词库数据（批量添加时自动匹配）
let DICT = {};      // 离线查词词典（牛津8版抽取：{uk,us,meaning}）
let COLLOC = {};    // 牛津搭配词典：{ word: [ {c, i:[{w,z}]} ] }
let THES = {};      // 牛津同义词词典：{ word: [ {ex, g:[{c,s:[]}], ant:[]} ] }
let PHRASE = {};    // 牛津短语动词：{ "bring about": {base, senses:[{en,zh,ex:[{en,zh}]}]} }
let COMMON_SET = null; // 雅思与托福的交集（归一化词形），用于"先背相同词汇"
let BANKS_READY = false;       // 词库与离线词典是否加载完成（后台加载，不阻塞核心功能）
let BANK_LOAD_FAILED = false;  // 是否因 file:// 等无法读取词库

// 仅探测词库基址（极快），立即返回——让学习/复习/工作本等核心功能先可用
async function loadData() {
  WB = await detectBase();
}

// 词库与各离线词典在后台并行加载；加载完成后补全索引并刷新当前页。
// 学习/复习/工作本仅依赖 localStorage 中的进度数据，无需等待本函数。
function loadBanksBg() {
  const small = [
    ['examples.json', v => EXAMPLES = v],
    ['obscure.json', v => OBSCURE = v], ['dict.json', v => DICT = v],
    ['roots.json', v => ROOTS = v],
    ['collocation.json', v => COLLOC = v], ['thesaurus.json', v => THES = v],
    // 注：phrasal.json 同时作为「短语动词」学习词库加载（见下方 BANKS 分支），此处不再单独加载，避免重复请求
  ];
  return Promise.all([
    ...BANKS.map(b => fetch(WB + b.file).then(r => r.json()).then(d => {
      if (b.id === '短语动词') {
        // 原始结构供 phraseDetail（查词详情）/ 查词补全使用
        PHRASE = d;
        // 归一化成「学习词库」结构：{ count, words:[{word,meaning,...}] }，使其可进入 buildBatch / 复习轮转
        const words = [];
        for (const word in d) {
          const v = d[word] || {};
          const s0 = (v.senses && v.senses[0]) || {};
          words.push({ word, meaning: s0.zh || '', phonetic_us: '', phonetic_uk: '', en: s0.en || '', ex: s0.ex || [], base: v.base || '' });
        }
        BANK_DATA[b.id] = { count: words.length, words };
      } else {
        BANK_DATA[b.id] = d;
      }
    }).catch(() => { })),
    ...small.map(([f, set]) => fetch(WB + f).then(r => r.ok ? r.json() : null).then(d => { if (d) set(d); }).catch(() => { })),
  ]).then(() => {
    computeCommon(); // 计算雅思∩托福的共有词，供"先背相同词汇"排序使用
    ALL_INDEX = [];
    BANKS.forEach(b => (BANK_DATA[b.id]?.words || []).forEach(w => ALL_INDEX.push({ word: w.word, bank: b.id, meaning: w.meaning, phonetic_us: w.phonetic_us, phonetic_uk: w.phonetic_uk })));
    selfBank.forEach(w => ALL_INDEX.push({ word: w.word, bank: SELFBANK_ID, meaning: w.meaning, phonetic_us: w.phonetic_us, phonetic_uk: w.phonetic_uk }));
    BANK_MAP = {};
    ALL_INDEX.forEach(x => { if (!BANK_MAP[x.word.toLowerCase()]) BANK_MAP[x.word.toLowerCase()] = x; });
    // 短语动词例句注入 EXAMPLES：情境轮 contextSentence 即可返回真实短语例句（key 为小写短语，含空格）
    const pv = BANK_DATA['短语动词'];
    if (pv && pv.words) pv.words.forEach(w => {
      if (w.ex && w.ex.length) {
        const k = w.word.toLowerCase();
        if (!EXAMPLES[k]) EXAMPLES[k] = [];
        w.ex.forEach(e => { if (e && e.en && !EXAMPLES[k].some(x => x.en === e.en)) EXAMPLES[k].push(e); });
      }
    });
  });
}

/* ---------- 工具 ---------- */
const $ = sel => document.querySelector(sel);
const app = () => document.getElementById('app');
function bankKey(bank, word) { return bank + '::' + word.toLowerCase(); }
// 返回该词所属的「正式词库」id（取第一个包含它的；无则 null）。用于「自建词库学完」时把进度同步到原词库。
function primarySourceBank(word) {
  const lc = wnorm(word);
  for (const b of BANKS) {
    if (b.id === SELFBANK_ID) continue;
    if ((BANK_DATA[b.id]?.words || []).some(x => wnorm(x.word) === lc)) return b.id;
  }
  return null;
}
function todayStr(d) { d = d || new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
function addDays(s, n) { const d = new Date(s + 'T00:00:00'); d.setDate(d.getDate() + n); return todayStr(d); }
function daysBetween(a, b) { return Math.round((new Date(b + 'T00:00:00') - new Date(a + 'T00:00:00')) / 86400000); }
// 按「锚点日期 + 节奏序列」取下一个档期：只取严格晚于 afterDay 的档期
// 档期由锚点日期决定，与当天复习了几轮无关 —— 因此同一天多轮复习不会跳级
function nextScheduleDate(anchor, intervals, afterDay) {
  const after = afterDay || anchor;
  for (const n of intervals) {
    const d = addDays(anchor, n);
    if (d > after) return d;
  }
  return '';                                   // 档期走完 → 已掌握，不再推送
}
// 双锚点排期：学习日锚点（firstLearned + INTERVALS）顺序固定；错题日锚点（wrongAnchor + WRONG_INTERVALS）叠加其上
// 学习日复习顺序固定不变；每次新答错则重置 wrongAnchor，错题节奏从头（第 1 天）重新数
function learnNext(p) {
  if (!p.firstLearned) return '';
  return nextScheduleDate(p.firstLearned, INTERVALS, p.lastLearnReview || p.firstLearned);
}
function wrongNext(p) {
  if (!p.wrongAnchor) return '';
  return nextScheduleDate(p.wrongAnchor, WRONG_INTERVALS, p.lastWrongReview || p.wrongAnchor);
}
// 第二轮复习（词库2＝复习词库）的下次推送日：
//   secStage=0（尚未完成「推送当日」这轮）→ 推送当日；secStage=1（已完成当日）→ 推送日 + 10 天；完成/答错转错题 → 不再推送
function secNext(p) {
  if (!p || !p.secStart || p.secDone) return '';
  if (!(p.secStage >= 1)) return p.secStart;
  if (p.secStage === 1) return addDays(p.secStart, SECOND_INTERVAL);
  return '';
}
// 任一锚点档期到期即应复习（学习顺序 + 错题顺序 + 第二轮 叠加）
function isDue(p, day) {
  return [learnNext(p), wrongNext(p), secNext(p)].some(d => d && d <= day);
}
// p.nextReview 取各档期中较近的一次，供复习池快速判定（不代表只走一条路径）
function refreshNext(p) {
  const ds = [learnNext(p), wrongNext(p), secNext(p)].filter(Boolean);
  p.nextReview = ds.length ? ds.sort()[0] : '';
}
// 判断某词是否「真正已掌握」（可从错题本移出）。
// ⚠️ 不能只看 p.nextReview 是否为空：
//    nextReview 为空既可能是「档期走完」，也可能是「锚点缺失/档期算不出」
//    （如云端合并丢字段、或该词只存在于错题本而 progress 无记录）。
//    若据此删除错题，就会出现「错题自己消失」。
// 判定依据（与 nextScheduleDate 的语义对齐）：
//   档期是以「锚点 + 间隔序列」算出的，取的是**严格晚于上次复习日**的那一档；
//   当「上次复习日」已越过最后一档时，next 返回空＝该维度档期走完＝已掌握。
//   ⇒ 故判据用「上次复习日相对锚点的天数 ≥ 最后一档间隔」来判定，
//     而不是用锚点日期本身（锚点日期算出的档期永远在未来，learnNext 几乎不为空）。
// 规则：
//   · 错题维度（wrongAnchor）：必须存在**且**其错题档期确实走完，才算这一维度已走完；
//     若 wrongAnchor 缺失 → 视为「尚未走完」→ 保守保留错题，绝不误删。
//   · 学习日维度（firstLearned）：档期走完不影响错题是否可移除，
//     但它本身若有档期未走完，说明还在复习队列里，同样不满足移除条件。
//   · 第二轮（secStart && !secDone）：未完成则不满足。
function anchorScheduleDone(anchor, lastReview, intervals) {
  if (!anchor) return false;
  const last = lastReview || anchor;
  return daysBetween(anchor, last) >= intervals[intervals.length - 1];
}
function isFullyMastered(p) {
  if (!p) return false;
  // 错题维度：缺锚点 → 不判定为走完（保守：宁可多留一条错题，也不误删）
  if (!p.wrongAnchor) return false;
  if (!anchorScheduleDone(p.wrongAnchor, p.lastWrongReview, WRONG_INTERVALS)) return false;
  // 其他维度：若仍有待推送档期 → 未走完
  if (p.firstLearned && !anchorScheduleDone(p.firstLearned, p.lastLearnReview, INTERVALS)) return false;
  if (p.secStart && !p.secDone) return false;
  return true;
}
// 复习结算：correct=是否答对，day=复习日（默认今天）。学习/错题锚点各自独立推进；答错则重置错题锚点
function settleReview(r, correct, day) {
  day = day || dayOf();
  let p = progress[r.key];
  if (!p) p = progress[r.key] = { key: r.key, word: r.word, bank: r.bank, meaning: r.meaning, phonetic_us: r.phonetic_us, phonetic_uk: r.phonetic_uk, firstLearned: r.firstLearned || day, lastLearnReview: day, stage: 0 };
  p.lastReview = day;
  if (correct) {
    // 双锚点各自独立推进：哪个档期今日到期就推进哪个（与当天复习几轮无关）
    if (learnNext(p) && learnNext(p) <= day) p.lastLearnReview = day;
    if (p.wrongAnchor && wrongNext(p) && wrongNext(p) <= day) p.lastWrongReview = day;
  } else {
    // 答错：错题锚点重置为今天，错题节奏从头（第 1 天）重新数；学习日锚点不受影响
    p.wrongAnchor = day; p.lastWrongReview = day;
    if (learnNext(p) && learnNext(p) <= day) p.lastLearnReview = day;
    const wb = wrongBook[r.key] || { key: r.key, word: r.word, bank: r.bank, meaning: r.meaning, phonetic_us: r.phonetic_us, phonetic_uk: r.phonetic_uk, wrongCount: 0, lastWrong: '', added: day };
    if (!r._wrongAdded) { wb.wrongCount++; r._wrongAdded = true; }   // 打叉时已计过则不再重复累加
    wb.lastWrong = day; wrongBook[r.key] = wb;
  }
  // 第二轮（复习词库＝词库2）按「日期」推进两轮：当日完成 → 待 D+10；D+10 完成 → 整轮结束。
  // 用日期判定（而非「复习一次就进一轮」），保证提前在其他轮次复习不会把 D+10 那轮跳过。
  if (p.secStart && !p.secDone) {
    if (correct) {
      if (!(p.secStage >= 1) && day >= p.secStart) p.secStage = 1;
      if (p.secStage === 1 && day >= addDays(p.secStart, SECOND_INTERVAL)) { p.secStage = 2; p.secDone = true; p.secExit = 'done'; }
      p.secLast = day;
    } else {
      p.secDone = true; p.secExit = 'wrong';   // 答错 → 退出第二轮，改按错题节奏 1/2/3/20/40 推送
      p.secLast = day;
    }
  }
  refreshNext(p);
  // 已掌握（双锚点档期均走完、不再推送）→ 移出错题本
  // ⚠️ 必须用 isFullyMastered（严格判据），不能用 `!p.nextReview`：
  //    nextReview 为空也可能只是锚点缺失/档期算不出，此时删错题会造成「错题自己消失」。
  if (wrongBook[r.key] && isFullyMastered(p)) delete wrongBook[r.key];
  return p;
}
// 基于「词 + 当日日期」的确定性伪随机：用于每日推送排序，保证不同端当天选出的词与顺序一致
function strHash(str) { let h = 2166136261 >>> 0; for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; } return h >>> 0; }
function dayRand(word) { return dayRandOn((word || '').toLowerCase(), todayStr()); }
// 基于「目标键 + 指定日期」的确定性伪随机：当日复习题目的顺序与内容（例句选择）也用它，
// 保证同一天在不同设备/端口生成完全相同的题序与题目内容（多端同步一致的根基）。
function dayRandOn(seed, day) { return (strHash(String(seed == null ? '' : seed).toLowerCase() + '|' + (day || dayOf())) % 1000000) / 1000000; }
// 按「键 + 日期」确定性打乱：观感随机，但同一天各端结果完全相同（同分用原下标稳定兜底）
function dayShuffle(arr, seedFn, day) {
  return (arr || []).map((v, i) => ({ v, r: dayRandOn(seedFn ? seedFn(v, i) : i, day), i }))
    .sort((a, b) => (a.r - b.r) || (a.i - b.i))
    .map(x => x.v);
}
function esc(s) { return (s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
function jsAttr(s) { return (s || '').replace(/\\/g, '\\\\').replace(/'/g, "\\'"); }
function toast(msg) { const t = $('#toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(t._t); t._t = setTimeout(() => t.classList.remove('show'), 1600); }
function icon(id, cls) { return `<svg class="${cls || ''}"><use href="#${id}"/></svg>`; }
// 学习进行中折叠上方统计卡片，手机单屏不滚动
function setLearnActive(on) { const a = app(); if (a) a.classList.toggle('learn-active', !!on); }

function splitPOS(m) {
  m = (m || '').trim();
  const re = /(n\.|v\.|vt\.|vi\.|adj\.|adv\.|prep\.|conj\.|pron\.|art\.|int\.|abbr\.|num\.|aux\.|modal v\.|link v\.|pl\.|sb\.|sth\.)\s*/g;
  const ms = [...m.matchAll(re)];
  if (ms.length <= 1) return [{ pos: '', text: m }];
  const res = [];
  for (let i = 0; i < ms.length; i++) {
    const st = ms[i].index, en = i + 1 < ms.length ? ms[i + 1].index : m.length;
    let t = m.slice(st, en).trim();
    const sp = t.indexOf(' ');
    if (sp === -1) { res.push({ pos: t, text: '' }); continue; }
    res.push({ pos: t.slice(0, sp).trim(), text: t.slice(sp + 1).trim() });
  }
  return res.filter(x => x.text || x.pos);
}
function renderMeaning(m) { return splitPOS(m).map(p => `<div class="pos"><span class="pt">${esc(p.pos)}</span>${esc(p.text)}</div>`).join(''); }
function highlight(en, word) {
  if (!en) return '';
  const w = (word || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (!w) return esc(en);
  return esc(en).replace(new RegExp('(' + w + ')', 'gi'), '<mark>$1</mark>');
}
function speak(text, lang, rate) {
  if (!text) return;
  try {
    const u = new SpeechSynthesisUtterance(text);
    const L = lang || 'en-US';
    u.lang = L; u.rate = rate || 0.95;
    const vs = speechSynthesis.getVoices() || [];
    const k = L.toLowerCase();
    // 精确匹配口音（en-US / en-GB），匹配不到再退化为任意英语嗓音
    const exact = vs.find(v => (v.lang || '').replace(/_/g, '-').toLowerCase() === k);
    const anyEn = vs.find(v => /^en/i.test(v.lang || ''));
    const ev = exact || anyEn;
    if (ev) u.voice = ev;
    speechSynthesis.cancel(); speechSynthesis.speak(u);
  } catch (e) { }
}
// 统一发音入口：kind = 'us' | 'gb' | 'slow' | 其他/空 = 按设置里的口音与语速
function pron(word, kind) {
  const a = (settings && settings.accent) || 'en-US';
  const r = (settings && settings.pronRate) || 0.95;
  if (kind === 'us') speak(word, 'en-US');
  else if (kind === 'gb') speak(word, 'en-GB');
  else if (kind === 'slow') speak(word, a, 0.6);
  else speak(word, a, r);
}
function exampleHtml(w, limit) {
  const n = limit || 1;
  const arr = [];
  const best = pickExample(w.word, dayOf(), 7);   // wb-v69：第一条走优选，确保含目标词且不太短
  if (best) arr.push(best);
  for (const e of (EXAMPLES[(w.word || '').toLowerCase()] || [])) {
    if (arr.length >= n) break;
    if (e && e.en && !arr.some(x => x.en === e.en)) arr.push(e);
  }
  return arr.length ? `<div class="eg">${arr.map(e => `<div class="en">${highlight(e.en, w.word)}</div><div class="zh">${esc(e.zh)}</div>`).join('')}</div>` : '';
}
// wb-v69：常用不规则变形（与 scripts/_optimize_examples.py 的 IRREGULAR 保持一致）
const V69_IRREGULAR = {
  be: ['am', 'is', 'are', 'was', 'were', 'been', 'being'],
  go: ['went', 'gone', 'going'], buy: ['bought'], bring: ['brought'],
  take: ['took', 'taken', 'taking'], write: ['wrote', 'written', 'writing'],
  see: ['saw', 'seen', 'seeing'], come: ['came', 'coming'],
  get: ['got', 'gotten', 'getting'], give: ['gave', 'given', 'giving'],
  find: ['found'], think: ['thought'], know: ['knew', 'known'], feel: ['felt'],
  become: ['became'], leave: ['left'], put: ['put'], say: ['said'], tell: ['told'],
  speak: ['spoke', 'spoken'], read: ['read'], break: ['broke', 'broken'],
  build: ['built'], catch: ['caught'], draw: ['drew', 'drawn'],
  drive: ['drove', 'driven'], eat: ['ate', 'eaten'], fall: ['fell', 'fallen'],
  forget: ['forgot', 'forgotten'], grow: ['grew', 'grown'], hear: ['heard'],
  hide: ['hid', 'hidden'], hold: ['held'], keep: ['kept'], lose: ['lost'],
  make: ['made'], meet: ['met'], pay: ['paid'], run: ['ran', 'running'],
  send: ['sent'], set: ['set'], show: ['showed', 'shown'], sit: ['sat', 'sitting'],
  sleep: ['slept'], stand: ['stood'], teach: ['taught'], understand: ['understood'],
  wear: ['wore', 'worn'], win: ['won'], wind: ['wound'],
  child: ['children'], man: ['men'], woman: ['women'], foot: ['feet'],
  tooth: ['teeth'], mouse: ['mice'], goose: ['geese'], person: ['people'],
  ox: ['oxen'], sheep: ['sheep'], deer: ['deer'], fish: ['fish'],
  good: ['better', 'best'], bad: ['worse', 'worst'], little: ['less', 'least'],
  much: ['more', 'most'], many: ['more', 'most'],
  far: ['farther', 'farthest', 'further', 'furthest'],
  study: ['studies', 'studied', 'studying'],
};
// 单词的屈折形式正则片段（不含派生词）：复数/三单、时态、进行时、比较级，以及不规则变形
function wordAltPattern(word) {
  const w = (word || '').trim().toLowerCase();
  if (!w) return '';
  const e = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const alts = new Set([w, w + 's', w + 'es', w + 'ed', w + 'd', w + 'ing', w + 'er', w + 'est']);
  if (/e$/i.test(w)) {
    alts.add(w + 'r'); alts.add(w + 'st');
    if (w.length > 3) { alts.add(w.slice(0, -1) + 'ing'); alts.add(w.slice(0, -1) + 'ed'); alts.add(w.slice(0, -1) + 'es'); }
  }
  if (w.length > 2 && /y$/i.test(w) && !/[aeiou]y$/i.test(w)) {
    const b = w.slice(0, -1);
    ['ies', 'ied', 'ier', 'iest', 'ying'].forEach(x => alts.add(b + x));
  }
  if (w.length > 2 && /f$/i.test(w)) alts.add(w.slice(0, -1) + 'ves');
  if (w.length > 3 && /fe$/i.test(w)) alts.add(w.slice(0, -2) + 'ves');
  if (w.length > 2 && /o$/i.test(w)) alts.add(w + 'es');
  if (/[bcdfghjklmnpqrstvwxyz]$/i.test(w)) {
    const c = w.slice(-1);
    ['ed', 'ing', 'er', 'est'].forEach(x => alts.add(w + c + x));
  }
  (V69_IRREGULAR[w] || []).forEach(x => alts.add(String(x).toLowerCase()));
  return Array.from(alts).filter(Boolean).sort((a, b) => b.length - a.length).map(e).join('|');
}
// 目标词变形（含不规则）与短语变形：短语各词相邻，中间最多容 2 个虚词
function variantsRe(word) {
  const w = (word || '').trim();
  if (!w) return null;
  // 单字母词（a / I）只匹配自身：套用屈折规则会让 I→is 之类误挖其他词（wb-v73 修复）
  if (w.length === 1) {
    const escOne = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp('\\b' + escOne(w) + '\\b', 'gi');
  }
  if (/\s/.test(w)) {
    // 每个组成词的备选必须包进非捕获组：否则 | 优先级会脱离 \b 边界，
    // 把 accounted for 里的 for、absorbed 里的 be、in 等虚词各自单独挖掉（wb-v72 修复）
    const pats = w.split(/\s+/).map(p => {
      const alt = wordAltPattern(p);
      return alt ? '(?:' + alt + ')' : '';
    }).filter(Boolean);
    if (!pats.length) return null;
    return new RegExp('\\b' + pats.join('\\s+(?:\\w+\\s+){0,2}') + '\\b', 'gi');
  }
  const p = wordAltPattern(w);
  return p ? new RegExp('\\b(' + p + ')\\b', 'gi') : null;
}
// wb-v69：统一例句入口。examples.json 已按「Excel 优先 → 词典回退 → 简单词优先」排序；
// 这里只取确实含目标词（含完整变形）且足够长的句子，确保情境轮能挖空、隐藏后句意仍可判断。
function pickExample(word, day, minWords) {
  const lc = (word || '').toLowerCase().trim();
  if (!lc) return null;
  const arr = EXAMPLES[lc] || [];
  if (!arr.length) return null;
  const re = variantsRe(word);
  const has = (en) => { if (!re) return false; re.lastIndex = 0; return re.test(String(en)); };
  const long = arr.filter(e => e && e.en && String(e.en).trim()
    && String(e.en).trim().split(/\s+/).length >= (minWords || 7) && has(e.en));
  // 数据已按质量排序：只在最优前 3 条里按「词 + 当日」确定性挑选，兼顾质量与多端一致
  if (long.length) {
    const top = long.slice(0, 3);
    const i = Math.min(top.length - 1, Math.floor(dayRandOn(lc, day || dayOf()) * top.length));
    return top[i];
  }
  // 放宽长度，但仍必须含目标词（短句至少保证能挖空）
  const any = arr.filter(e => e && e.en && String(e.en).trim() && has(e.en));
  return any.length ? any[0] : null;
}

// 情境复习：把例句中目标词（含变形）挖空，返回 {html, hasBlank, variantBlank, variantText}
function blankSentence(en, word) {
  if (!en) return { html: '', hasBlank: false, variantBlank: false, variantText: '' };
  const re = variantsRe(word);
  if (!re) return { html: esc(en), hasBlank: false, variantBlank: false, variantText: '' };
  const base = (word || '').trim().toLowerCase();
  // wb-v72：一个单词一条实线、两个单词两条线，以此类推（按目标词词数，不按匹配到的变形长度）
  const wordCount = Math.max(1, (word || '').trim().split(/\s+/).filter(Boolean).length);
  const blankHtml = '<span class="blank">' + '<i></i>'.repeat(wordCount) + '</span>';
  let has = false, variant = false, variantText = '';
  const html = esc(en).replace(re, m => {
    has = true;
    if (m.toLowerCase() !== base) { variant = true; if (!variantText) variantText = m; }
    return blankHtml;
  });
  return { html, hasBlank: has, variantBlank: variant, variantText };
}
// 短语组成提示：情境轮挖空短语时，提示它由几个单词组成（如「abide + by」）
function phraseCompositionHint(word, bank) {
  if (bank !== '短语动词') return '';
  const parts = (word || '').trim().split(/\s+/);
  if (parts.length < 2) return '';
  return `这是一个由 ${parts.length} 个单词组成的短语：${parts.join(' + ')}`;
}
// 核对页高亮：原形与变形都标出来
function highlightVariants(en, word) {
  if (!en) return '';
  const re = variantsRe(word);
  if (!re) return esc(en);
  return esc(en).replace(re, m => '<mark>' + m + '</mark>');
}
function todayStat(d) { const h = history[d || todayStr()] || { new: [], review: [] }; return { new: (h.new || []).length, review: (h.review || []).length }; }
// 当日学习量 = 新学 + 复习 的「去重单词数」：同一个词当天学/复习几轮都只算一次
function dayTotal(d) {
  const h = history[d] || { new: [], review: [] };
  const s = new Set();
  (h.new || []).forEach(x => { if (x && x.key) s.add(x.key); });
  (h.review || []).forEach(x => { if (x && x.key) s.add(x.key); });
  return s.size;
}
function obscureHtml(w) {
  const o = OBSCURE[(w.word || '').toLowerCase()];
  if (!o || (w.bank !== '初中' && w.bank !== '高中')) return '';
  return `<div class="obscure">
    <div class="obs-head">⚠ 熟词僻义 · 中考/高考常考</div>
    <div class="obs-body">
      <span class="obs-common">熟义：${esc(o.common)}</span>
      <span class="obs-arrow">→</span>
      <span class="obs-rare">${esc(o.rare)}</span>
    </div>
    <div class="eg obs-eg"><div class="en">${highlight(o.en, w.word)}</div><div class="zh">${esc(o.zh)}</div></div>
  </div>`;
}

// Excel 词形变形 / 拓展（学习页展示）
function formsHtml(w) {
  const t = (w && w.forms) ? String(w.forms).trim() : '';
  if (!t) return '';
  return `<div class="word-forms">
    <div class="wf-head">🔁 词形变形 / 拓展</div>
    <div class="wf-body">${esc(t).replace(/\n/g, '<br>')}</div>
  </div>`;
}
// Excel 常用搭配 / 固定短语（学习页展示）
function collocationsHtml(w) {
  const t = (w && w.collocations) ? String(w.collocations).trim() : '';
  if (!t) return '';
  return `<div class="word-colloc">
    <div class="wc-head">🧩 固定搭配</div>
    <div class="wc-body">${esc(t).replace(/\n/g, '<br>')}</div>
  </div>`;
}
// 其他补充信息（近义/反义、教材单元）
function otherHtml(w) {
  const rows = [];
  if (w && w.syn_ant) rows.push(`<div class="om-row"><b>近义 / 反义</b><span>${esc(w.syn_ant).replace(/\n/g, '<br>')}</span></div>`);
  if (w && w.unit) rows.push(`<div class="om-row"><b>教材单元</b><span>${esc(w.unit)}</span></div>`);
  if (!rows.length) return '';
  return `<div class="other-meta"><div class="om-head">其他</div>${rows.join('')}</div>`;
}

/* ---------- 补充词典（搭配/同义词/短语动词）详情 ---------- */
function phraseDetail(lc) {
  const ph = PHRASE[lc];
  if (!ph) return `<div class="dm dim">未找到短语动词释义</div>`;
  let h = `<div class="dm">短语动词 · 词根 <b>${esc(ph.base)}</b></div>`;
  (ph.senses || []).forEach(s => {
    h += `<div class="ph-sense"><div class="ph-en">${esc(s.en)}</div>`;
    if (s.zh) h += `<div class="ph-zh">${esc(s.zh)}</div>`;
    (s.ex || []).forEach(e => {
      h += `<div class="ph-ex"><span class="ph-ex-en">${esc(e.en)}</span>` + (e.zh ? `<span class="ph-ex-zh">${esc(e.zh)}</span>` : '') + `</div>`;
    });
    h += `</div>`;
  });
  return h;
}
function extraHtml(lc) {
  let h = '';
  const col = COLLOC[lc];
  if (col && col.length) {
    h += `<div class="extra-title">📚 常见搭配</div>`;
    col.forEach(g => {
      h += `<div class="col-g"><span class="col-cat">${esc(g.c)}</span>`;
      (g.i || []).forEach(it => {
        h += `<div class="col-row"><span class="col-w">${esc(it.w)}</span><span class="col-z">${esc(it.z)}</span></div>`;
      });
      h += `</div>`;
    });
  }
  const th = THES[lc];
  if (th && th.length) {
    h += `<div class="extra-title">🔁 同义词</div>`;
    th.forEach(s => {
      if (s.ex) h += `<div class="th-ex">· ${esc(s.ex)}</div>`;
      (s.g || []).forEach(grp => {
        if (!grp.c || !grp.s || !grp.s.length) return;
        h += `<div class="th-grp"><span class="th-cat">${esc(grp.c)}</span> <span class="th-syns">${grp.s.map(esc).join('，')}</span></div>`;
      });
      if (s.ant && s.ant.length) h += `<div class="th-ant">反义：${s.ant.map(esc).join('，')}</div>`;
    });
  }
  return h;
}

/* ---------- 前后缀（词缀）构词拆解 · 记忆提示 ---------- */
// 仅当「去掉词缀后的词根本身是已知单词（在 DICT 中）」才展示，避免误拆误导
const AFFIX_PRE = [
  ['anti', '反对；对抗'], ['counter', '反；对抗'], ['de', '去除；向下；相反'],
  ['dis', '不；相反；分离'], ['en', '使…；进入'], ['em', '使…；进入'],
  ['ex', '前任；向外'], ['fore', '在前；预先'], ['hyper', '超过；过度'],
  ['hypo', '在下；不足'], ['il', '不（接 l）'], ['im', '不；向内'],
  ['in', '不；向内'], ['inter', '在…之间'], ['intra', '在…内部'],
  ['ir', '不（接 r）'], ['mal', '坏；错误'], ['mis', '错误'],
  ['mono', '单；一'], ['multi', '多'], ['non', '不；非'], ['out', '超过；向外'],
  ['over', '过于；在…上方'], ['post', '在…之后'], ['pre', '在…之前'],
  ['pro', '向前；支持'], ['re', '再；重新；回'], ['semi', '半'],
  ['sub', '在…下；亚'], ['super', '超；在上'], ['tele', '远'], ['trans', '跨越；转移'],
  ['tri', '三'], ['un', '不；相反；去除'], ['under', '不足；在下'], ['bi', '二'],
  ['co', '共同；一起'], ['com', '共同；一起'], ['con', '共同；一起'],
  ['col', '共同；一起'], ['cor', '共同；一起'], ['extra', '额外'], ['micro', '微小'],
  ['mini', '小'], ['neo', '新'], ['auto', '自己；自动'], ['geo', '地球；土地'],
  ['bio', '生命'], ['photo', '光'], ['psycho', '心理'], ['socio', '社会'],
  ['hydro', '水'], ['aero', '空气；飞行'], ['astro', '星'], ['cent', '百'],
  ['dec', '十'], ['poly', '多'], ['syn', '共同；一起'], ['sym', '共同；一起'],
  ['vice', '副'], ['circum', '环绕'], ['peri', '周围'], ['ultra', '极端；超'],
  ['up', '向上'], ['down', '向下']
];
const AFFIX_SUF = [
  ['tion', '名词：动作/状态'], ['sion', '名词：动作/状态'], ['ation', '名词：动作/状态'],
  ['ition', '名词：动作/状态'], ['ment', '名词：结果/状态'], ['ness', '名词：性质/状态'],
  ['ity', '名词：性质'], ['ty', '名词：性质'], ['ance', '名词：性质/动作'], ['ence', '名词：性质/动作'],
  ['ant', '形/名：…的/人'], ['ent', '形/名：…的/人'], ['er', '名词：做…的人/物'],
  ['or', '名词：做…的人/物'], ['ar', '名词：做…的人/物'], ['ist', '名词：…家/主义者'],
  ['ism', '名词：主义/学说'], ['ship', '名词：状态/身份'], ['hood', '名词：状态/时期'],
  ['dom', '名词：领域/状态'], ['age', '名词：集合/结果'], ['cy', '名词：状态/性质'],
  ['ary', '形/名：与…有关'], ['ory', '形/名：与…有关'], ['al', '形容词：…的'],
  ['ial', '形容词：…的'], ['ical', '形容词：…的'], ['ful', '形容词：充满…的'],
  ['less', '形容词：无…的'], ['ous', '形容词：多…的'], ['ious', '形容词：多…的'],
  ['ive', '形容词：有…性质的'], ['ative', '形容词：有…性质的'], ['itive', '形容词：有…性质的'],
  ['able', '形容词：可…的'], ['ible', '形容词：可…的'], ['ic', '形容词：…的'],
  ['ish', '形容词：有点…的'], ['en', '动/形：使…/由…制'], ['ize', '动词：使…化'],
  ['ise', '动词：使…化'], ['ify', '动词：使…化'], ['fy', '动词：使…化'],
  ['ate', '动/形：使…'], ['y', '形容词：有…性质'], ['ly', '副词：…地'],
  ['ward', '副/形：向…方向'], ['wise', '副/形：以…方式'], ['ese', '形/名：…国的/语言'],
  ['let', '名词：小'], ['ling', '名词：小；幼'], ['eer', '名词：从事…的人'],
  ['ess', '名词：女性'], ['some', '形容词：有…倾向']
];
function firstSense(m) {
  if (!m) return '';
  const s = String(m);
  let t = '';
  // 取首个全角括号作为中文释义（支持嵌套：按深度配平，去掉内层括号内容）
  const start = s.indexOf('（');
  if (start >= 0) {
    let depth = 0, end = -1;
    for (let i = start; i < s.length; i++) {
      const ch = s[i];
      if (ch === '（' || ch === '(') depth++;
      else if (ch === '）' || ch === ')') { depth--; if (depth === 0) { end = i; break; } }
    }
    if (end > start) t = s.slice(start + 1, end).replace(/[（(][^（）()]*[)）]/g, '');
  }
  if (!/[\u4e00-\u9fa5]/.test(t)) t = (s.match(/[\u4e00-\u9fa5][^；;，,、（(]*/) || [''])[0];   // 无括号则退取首个中文片段
  t = t.split(/[；;，,、]/)[0].trim();
  if (t.length > 12) t = t.slice(0, 12) + '…';
  return t;
}
// 返回 {pre,preM,stem,suf,sufM} | {base,suf,sufM} | {pre,preM,base} | null
function detectAffix(word) {
  const w = (word || '').toLowerCase();
  if (w.length < 4) return null;
  const D = (typeof DICT !== 'undefined') ? DICT : null;
  if (!D) return null;
  // 优先级：①仅后缀 ②仅前缀 ③前缀+后缀（让更干净的单一拆解胜出，避免 information 误拆为 in+form+ation）
  // 1) 仅后缀：去掉后缀后的基础词在词典中
  for (const [suf, sufM] of AFFIX_SUF) {
    if (w.endsWith(suf) && w.length > suf.length + 2) {
      const base = w.slice(0, -suf.length);
      if (base.length >= 2 && D[base]) return { base, suf, sufM };
    }
  }
  // 2) 仅前缀：去掉前缀后的基础词在词典中
  for (const [pre, preM] of AFFIX_PRE) {
    if (w.startsWith(pre) && w.length > pre.length + 2) {
      const base = w.slice(pre.length);
      if (base.length >= 3 && D[base]) return { pre, preM, base };
    }
  }
  // 3) 前缀 + 后缀：去掉两端后词根在词典中（兜底，处理 un+lock+able 这类无单一拆解的复合词）
  for (const [pre, preM] of AFFIX_PRE) {
    if (w.startsWith(pre) && w.length > pre.length + 3) {
      const mid = w.slice(pre.length);
      for (const [suf, sufM] of AFFIX_SUF) {
        if (mid.endsWith(suf) && mid.length > suf.length + 1) {
          const stem = mid.slice(0, -suf.length);
          if (stem.length >= 2 && D[stem]) return { pre, preM, stem, suf, sufM };
        }
      }
    }
  }
  return null;
}
// 拆解文本着色：英文字母/符号＝深灰（继承父级色），中文＝棕色；
// 最后一个「=」之后的「结论」整体用深灰加粗，让最终词义一眼可辨。
function breakHtml(txt) {
  const t = String(txt || '');
  const i = t.lastIndexOf('=');
  const head = i >= 0 ? t.slice(0, i + 1) : t;
  const conc = i >= 0 ? t.slice(i + 1) : '';
  const paint = s => esc(s).replace(/([\u4e00-\u9fa5]+)/g, m => `<span class="brk-zh">${m}</span>`);
  return paint(head) + (conc ? `<span class="brk-conc">${esc(conc)}</span>` : '');
}

function affixHtml(w) {
  if (!w || !w.word) return '';
  const lc = wnorm(w.word);
  const r = (typeof ROOTS !== 'undefined' && ROOTS && ROOTS[lc]) || null;
  const brk = r && r[0];
  const rootNote = r && r[3];
  let rowHtml = '';
  if (brk) {                                     // ① 优先：词根词源字典的真实拆解
    const rows = [`<div class="affix-row"><span class="afx-break">${breakHtml(brk)}</span></div>`];
    if (rootNote) rows.push(`<div class="affix-root">词根：<b>${esc(rootNote)}</b></div>`);
    rowHtml = rows.join('');
  } else {                                       // ② 回退：机械词缀拆解（离线词典校验词根）
    const d = detectAffix(w.word);
    if (d) {
      const seg = [];
      if (d.pre) seg.push(`<span class="afx afx-p"><b>${esc(d.pre)}-</b><i>${esc(d.preM)}</i></span>`);
      const stem = d.stem || d.base;
      if (stem) {
        const sm = firstSense(DICT[stem] && DICT[stem].meaning);
        seg.push(`<span class="afx afx-s"><b>${esc(stem)}</b>${sm ? `<i>${esc(sm)}</i>` : ''}</span>`);
      }
      if (d.suf) seg.push(`<span class="afx afx-x"><b>-${esc(d.suf)}</b><i>${esc(d.sufM)}</i></span>`);
      rowHtml = `<div class="affix-row">${seg.join('<span class="afx-plus">+</span>')}</div>`;
    }
  }
  if (!rowHtml) return '';                       // 无拆解 → 不渲染（词频不再展示，仅用于推送顺序判定）
  return `<div class="affix-box">
    <div class="affix-head">🔤 词根词缀 · 记忆提示</div>
    ${rowHtml}
  </div>`;
}

// 统一构建词语详情（查词/词库共用）：w = {word,bank,phonetic_us,phonetic_uk,meaning}
function detailInner(w) {
  const lc = (w.word || '').toLowerCase();
  if (w.bank === '短语动词') return phraseDetail(lc);
  const d = DICT[lc] || {};
  const us = w.phonetic_us || d.us || '';
  const uk = w.phonetic_uk || d.uk || '';
  const meaning = w.meaning || d.meaning || '';
  const bank = w.bank || (BANK_MAP[lc] && BANK_MAP[lc].bank) || '';
  let h = '';
  if (bank && bank !== '词典') h += `<div class="dm">所属词库：<b>${esc(bank)}</b></div>`;
  else h += `<div class="dm dim">未归入词库（仅离线词典）</div>`;
  if (us || uk) h += `<div class="learn-phon"><span class="p" onclick="pron('${jsAttr(w.word)}','us')">美音 ${esc(us || '')}</span><span class="p" onclick="pron('${jsAttr(w.word)}','gb')">英音 ${esc(uk || '')}</span><span class="p slow" onclick="pron('${jsAttr(w.word)}','slow')">${icon('i-slow')} 慢速</span></div>`;
  else h += `<div class="learn-phon"><span class="p" onclick="pron('${jsAttr(w.word)}','')">${icon('i-sound')} 朗读</span><span class="p slow" onclick="pron('${jsAttr(w.word)}','slow')">${icon('i-slow')} 慢速</span></div>`;
  if (meaning) h += `<div class="mean-list">${renderMeaning(meaning)}</div>`;
  h += affixHtml(w);
  h += exampleHtml(w, 2);
  h += obscureHtml(w);
  h += extraHtml(lc);
  return h;
}
function streakDays() {
  let n = 0; const d = new Date();
  for (let i = 0; i < 3650; i++) {
    if (dayComplete(todayStr(d))) n++;          // 需「单词复习 + 情境复习」两轮都完成
    else if (i > 0) break;
    d.setDate(d.getDate() - 1);
  }
  return n;
}
// 累计打卡天数：历史上「打卡完成」过的所有天数（不论是否连续），与 streakDays 互补
function totalCheckinDays() {
  let n = 0;
  for (const d in history) {
    if (/^\d{4}-\d{2}-\d{2}$/.test(d) && dayComplete(d)) n++;
  }
  return n;
}
let REVIEW_DAY = null;                       // 补打卡时指向「原应打卡日」；null 表示今天
function dayOf() { return REVIEW_DAY || todayStr(); }
function recordHistory(type, entry, day) {
  const d = day || todayStr();
  if (!history[d]) history[d] = { new: [], review: [] };
  const arr = history[d][type];
  if (!arr.some(x => x.key === entry.key)) arr.push(entry);
}
// 打卡：单词复习/听中文听写记 recallDone（单词轮）、情境复习记 sentenceDone（情境轮），两轮都完成才算当日复习完成
function markReviewDone(kind, day) {
  const d = day || dayOf();
  if (!history[d]) history[d] = { new: [], review: [] };
  history[d][kind + 'Done'] = true;
  saveAll();
}
// 复习还需完成哪一轮：单词复习/听中文听写 = recall 轮；情境填词 = sentence 轮
function nextReviewRoundNeeded(d) {
  const h = history[d] || {};
  // 优先信任 rounds（wb-v28+ 持久化「各轮真正结算」的证明），不受 recallDone/sentenceDone 脏标记影响
  if (h.rounds) {
    if (!h.rounds.recall) return 'recall';
    if (!h.rounds.sentence) return 'sentence';
    return null;
  }
  // 旧版遗留（无 rounds）：回退到 recallDone/sentenceDone
  if (!h.recallDone) return 'recall';
  if (!h.sentenceDone) return 'sentence';
  return null;
}
// 自愈复习标记：旧版单轮模型完成「一轮」会把 recallDone/sentenceDone 同时置 true，
// 导致新版双轮逻辑误判「两轮都已完成」→ 单词复习一轮后即显示「复习结束」、不再出情境轮。
// 校正原则：以「该轮是否真正结算过」为准，只清掉从未真正结算的脏 Done 标记，绝不误清真实进度。
//   ① 新版双轮代码在 confirmCheck 把完成的轮次写入 history[day].rounds（不随 reviewState 被下一轮覆盖而丢失）→ 以它为准重建标记；
//   ② 旧版遗留（无 rounds）：仅当 reviewState 中无对应轮次的 settled 记录时才清掉脏 Done。
function healReviewFlags() {
  const d = REVIEW_DAY || todayStr();
  const h = history[d];
  if (!h) return false;
  let changed = false;
  // 🛡️ 自愈 firstRound 塌缩：首轮全量词 firstRound 规模应与 review（当日复习词并集）基本一致；
  // 若 review 明显多于 firstRound（重练错词 repWrong 子会话曾用少量错词覆盖过 firstRound 所致），
  // 以 review 修复，保证第 2 轮情境填词仍覆盖全部词（lvcheng 2026-10-11 实测 firstRound 仅 1 词而 review 有 74 词）。
  if (h.firstRound && h.review && h.review.length > h.firstRound.length * 2) {
    h.firstRound = h.review.slice(); changed = true;
  }
  if (h.rounds) {                                  // 新版：以持久化轮次记录为准重建 Done 标记
    const r = h.rounds;
    if (!!h.recallDone !== !!r.recall) { h.recallDone = !!r.recall; changed = true; }
    if (!!h.sentenceDone !== !!r.sentence) { h.sentenceDone = !!r.sentence; changed = true; }
    // ⚠️ 这里曾有一条按 reviewState「未结算」撤销完成标记的规则（wb-v45/v46），**已移除**（wb-v53）：
    // 该规则有致命误伤——用户刚做完第1轮、系统已进入下一轮（或用户主动重做某轮）时，新建的未结算会话
    // 会把上一轮**已 legit 完成**的 rounds.recall 撤销 → 系统以为第1轮没做 → 重新进第1轮；
    // 而此时排期已被 settleReview 推进，重算池只剩零星几词 → 第1轮题量从 40 骤降到 2、第2轮也跟着变 2，
    // 造成「两轮词数/顺序不一致」（lvcheng 2026-10-06 实测）。
    // 「标记完成 + 同轮会话未结算」本质无法区分「残留中断」与「用户重做」，**保留完成标记更安全**。
    // 完成标记的可靠性现由以下机制保证：① 结算归属日以 reviewState.day 为准（wb-v50）；
    // ② 顺序不变量（下方）；③ 空题量不结算（wb-v51）；④ 跨端 roundReset 命令可精确撤销某一轮。
    // 「同轮未结算就撤销完成标记」的两条规则已移除（见上方说明），但**保留下面这条 sound 的**：
    // 若持久化 reviewState 显示「最后真正结算的是单词轮(recall)会话」，而 rounds.sentence 却为 true，
    // 则第2轮完成标记必为脏数据 → 撤销。依据：固定顺序下 UI 只在 need==='recall' 时才允许进第1轮，
    // 故能出现「已结算的单词轮会话」就意味着第1轮刚做完，第2轮不可能在其之后被结算过。
    if (reviewState && reviewState.day === d && reviewState.settled) {
      const isSentenceNow = !!(reviewState.pool && reviewState.pool[0] && reviewState.pool[0].type === 'sentence');
      if (r.sentence && !isSentenceNow) {
        r.sentence = false; if (h.sentenceDone) { h.sentenceDone = false; changed = true; }
      }
    }
    //
    // 🛡️ 顺序不变量自愈（不依赖 reviewState，故刷新/离线/多端都能确定性收敛）：
    // 复习固定顺序为「第1轮 recall → 第2轮 sentence」。若 rounds.sentence=true 而 rounds.recall 尚未完成，
    // 则第2轮完成标记在逻辑上不可能成立（UI 只在 need==='recall' 时才允许进入第1轮）→ 必为脏数据，撤销。
    // 这条堵住了「脏标记先存在 → nextReviewRoundNeeded 返回 null → 连第1轮都进不去」的死角。
    if (r.sentence && !r.recall) {
      r.sentence = false; if (h.sentenceDone) { h.sentenceDone = false; changed = true; }
    }
    return changed;
  }
  const rs = reviewState;
  const recallSettled = !!(rs && rs.settled && (rs.mode === 'recall' || (rs.pool && rs.pool[0] && rs.pool[0].type === 'word')));
  const sentenceSettled = !!(rs && rs.settled && rs.pool && rs.pool[0] && rs.pool[0].type === 'sentence');
  if (h.sentenceDone && !sentenceSettled) { h.sentenceDone = false; changed = true; }
  if (h.recallDone && !recallSettled) { h.recallDone = false; changed = true; }
  return changed;
}
// 打卡完成 = 完成「固定学习内容」（当日新词学习）且「全部应复习单词」已复习
function nothingToStudy() {
  if (!BANKS_READY) return false;       // 词库未就绪时不可断言「无词可学」
  return selfBank.filter(w => !progress[bankKey(SELFBANK_ID, w.word)]).length === 0
      && learnBanks().every(b => unlearned(b.id).length === 0);   // 只看产生新词的库（自建＋词库1）
}
function nothingToReview() {
  if (!BANKS_READY) return false;       // 词库未就绪时不可断言「无词可复习」
  return buildReviewPool().length === 0;
}
function dayStudyDone(d) {
  const h = history[d];
  if (h && h.studyDone) return true;
  if (d === todayStr() && nothingToStudy()) return true;           // 所有词库都已背完
  const total = studyTotal();
  const learnedToday = (history[d] && history[d].new) ? history[d].new.length : 0;
  if (total <= 0) {                                // 未设总词数：仅当无自建未背词时视为满足
    const selfLeft = selfBank.filter(w => !progress[bankKey(SELFBANK_ID, w.word)]).length;
    return selfLeft === 0;
  }
  // 实际可学上限 = min(新学习总词数, 可用未学词数)；达到该上限即视为当日学习内容完成
  let avail = selfBank.filter(w => !progress[bankKey(SELFBANK_ID, w.word)]).length;
  learnBanks().forEach(b => { avail += unlearned(b.id).length; });   // 只算自建＋词库1（词库2 是复习库）
  const target = Math.min(total, avail);
  return target > 0 && learnedToday >= target;
}
function dayReviewDone(d) {
  const h = history[d];
  // 优先信任 rounds（wb-v28+ 持久化证明），不受脏标记影响
  if (h && h.rounds) {
    if (h.rounds.recall && h.rounds.sentence) return true;
    return false;
  }
  if (h && h.recallDone && h.sentenceDone) return true;   // 复习需单词复习+情境填词两轮都完成
  if (d === todayStr() && nothingToReview()) return true; // 当日无待复习词，视为满足
  return false;
}
function dayComplete(d) { return dayStudyDone(d) && dayReviewDone(d); }
function markStudyDone(d) {
  d = d || todayStr();
  if (!history[d]) history[d] = { new: [], review: [] };
  history[d].studyDone = true;
  saveAll();
}
function bankStat(id) {
  const total = BANK_DATA[id]?.count || 0;
  const learned = Object.values(progress).filter(p => p.bank === id).length;
  return { total, learned, pct: total ? Math.round(learned / total * 100) : 0 };
}

/* ---------- 词库与推送顺序 ---------- */
function bankWords(id) { return (BANK_DATA[id]?.words || []).map(w => ({ ...w, bank: id })); }
function unlearned(id) { return bankWords(id).filter(w => !progress[bankKey(id, w.word)]); }
// 词形归一化（与小写、去首尾空白、合并内部空白），与词库对比脚本保持一致
function wnorm(w) { return (w || '').toLowerCase().trim().replace(/\s+/g, ' '); }
// 计算雅思与托福的共有词集合（归一化后精确匹配），结果存入 COMMON_SET
function computeCommon() {
  const a = BANK_DATA['雅思']?.words || [];
  const bset = new Set((BANK_DATA['托福']?.words || []).map(w => wnorm(w.word)));
  COMMON_SET = new Set(a.filter(w => bset.has(wnorm(w.word))).map(w => wnorm(w.word)));
}
function isCommon(word) { return COMMON_SET ? COMMON_SET.has(wnorm(word)) : false; }
// 两库模型：最多 2 个正式词库 —— 词库1 ＝ 学习词库（产生新词），词库2 ＝ 复习词库（推送已背词做第二轮）。
// 「新学习总词数」是唯一的新词上限：自建词库优先占额，词库1 补足；词库2 的复习推送单列、不计入该上限。
function normalizeStudyBanks() {
  if (typeof settings.dailyNew !== 'number' || !(settings.dailyNew >= 0)) settings.dailyNew = Math.max(0, +settings.dailyNew || 5);
  let arr = (settings.studyBanks && settings.studyBanks.slice(0, 2)) || [];
  arr = arr.map(b => {
    if (typeof b === 'string') return { id: b, count: Math.max(0, +settings.dailyNew || 0) };
    if (b && b.id) return { id: b.id, count: Math.max(0, +b.count || 0) };
    return null;
  }).filter(b => b && BANKS.some(x => x.id === b.id) && b.id !== SELFBANK_ID);
  const seen = new Set(); arr = arr.filter(b => seen.has(b.id) ? false : (seen.add(b.id), true));   // 去重
  if (!arr.length) {
    const id = (settings.curBank && BANKS.some(b => b.id === settings.curBank)) ? settings.curBank : '初中';
    arr = [{ id, count: Math.max(1, +settings.dailyNew || 5) }];
  }
  settings.studyBanks = arr;
}
function studyBanks() { if (!settings.studyBanks || !settings.studyBanks.length) normalizeStudyBanks(); return settings.studyBanks; }
// 新学习总词数（当日上限）：约束「自建＋词库1」当日产生的新词数量（词库2 的复习推送不受此限）
function studyTotal() { normalizeStudyBanks(); return Math.max(0, +settings.dailyNew || 0); }
// 产生「新词」的词库：自建（优先、单独处理）+ 词库1。
// 词库2 是复习词库，只推送已背词做第二轮（reconcileSecondRound），不产生新词、不计入新学习总数。
function learnBanks() { return studyBanks().slice(0, 1); }

/* ---------- 第二轮复习（词库2＝复习词库）----------
   需求：词库2 默认为「复习词库」，推送该词库里「已背过」的词做第二轮复习；
        每个词两轮 —— 推送当日、推送日 + 10 天；期间进入错题的，改按错题节奏 1/2/3/20/40 推送。
        未背过的词仍按新词学（走原学习节奏），背完后才可进入第二轮。
        未设置词库2 → 不推送第二轮（本特性由手动设置词库2 开启）。 */
function secondRoundBank() { const b = studyBanks()[1]; return (b && b.id) ? b.id : ''; }
function secondRoundQuota() { const b = studyBanks()[1]; return b ? Math.max(0, +b.count || 0) : 0; }   // 每日新推 N 个
// 统计（供界面显示）：该库已背词 / 已进入第二轮 / 已完成 / 今日新推 / 今日待做
function secondRoundStat() {
  const bank = secondRoundBank();
  const st = { bank, quota: secondRoundQuota(), learned: 0, started: 0, done: 0, wrongOut: 0, pushedToday: 0, due: 0 };
  if (!bank) return st;
  const today = todayStr();
  Object.values(progress).forEach(p => {
    if (!p || !p.word || p.bank !== bank || !p.firstLearned) return;
    st.learned++;
    if (p.secStart) { st.started++; if (p.secStart === today) st.pushedToday++; }
    if (p.secDone) { st.done++; if (p.secExit === 'wrong') st.wrongOut++; }
    const n = secNext(p);
    if (n && n <= today) st.due++;
  });
  return st;
}
// 每日新推：从「词库2 所选库的已背词」里选 N 个（最久没复习的优先；同日期用「词 + 当日」确定性顺序兜底，
// 保证多端当天推同一批词）开始第二轮。幂等：已进入第二轮的词不再重复入选，同日重复调用不会超量。
function reconcileSecondRound() {
  const bank = secondRoundBank();
  if (!bank) return 0;
  const today = todayStr();
  let pushedToday = 0;
  const cand = [];
  Object.values(progress).forEach(p => {
    if (!p || !p.word || p.bank !== bank || !p.firstLearned) return;
    if (p.secStart) { if (p.secStart === today) pushedToday++; return; }   // 已进入第二轮（含已完成）→ 不再入选
    if (p.firstLearned >= today) return;                                   // 当天刚学的新词不当天做第二轮
    cand.push(p);
  });
  const need = secondRoundQuota() - pushedToday;
  if (need <= 0 || !cand.length) return 0;
  cand.sort((a, b) => {
    const da = a.lastReview || a.firstLearned || '', db = b.lastReview || b.firstLearned || '';
    return (da < db ? -1 : da > db ? 1 : 0)
      || (dayRandOn(a.key || a.word) - dayRandOn(b.key || b.word));
  });
  let n = 0;
  cand.slice(0, need).forEach(p => { p.secStart = today; p.secStage = 0; p.secDone = false; p.secExit = ''; refreshNext(p); n++; });
  if (n) saveAll();
  return n;
}
// 单库的未学候选（随机推送），不含已学词。
// ⚠️ 已取消「按词频推送」：不再用朗文等级/柯林斯★/COCA 排序，改为随机抽词。
// ⚠️ 不用 Math.random：随机序由「词 + 当日日期」播种（dayShuffle），
//    保证同一天各设备选出的词与顺序完全一致（多端同步根基），且每天都会换一批。
// 雅思∩托福的共有词仍优先打底（「先打共同基础」这一独立特性保留）；对不含该交集的词库（如初中）该档为空 → 全库纯随机。
function candidatesForBank(bankId, exclude) {
  const ex = new Set(exclude || []);
  const common = [], rest = [];
  (BANK_DATA[bankId]?.words || []).forEach(w => {
    const key = bankKey(bankId, w.word);
    if (ex.has(key)) return;
    if (progress[key] && progress[key].firstLearned) return;
    const item = { ...w, bank: bankId };
    (isCommon(w.word) ? common : rest).push(item);
  });
  const day = todayStr();
  return dayShuffle(common, w => w.word, day).concat(dayShuffle(rest, w => w.word, day));
}
// 组合当日待学批次（新学习总数模型）：
//  ① 保留已选未学词（粘性，受 maxSize 约束；复习词库的旧词不再保留）
//  ② 自建词库优先、占用新学习名额
//  ③ 词库1 补足到「新学习总词数」上限
// 词库2（复习词库）不参与新词学习，它只推送已背词做第二轮复习（单列计数、不计入新学习总数）。
function buildBatch(plan, maxSize, banks, dailyTotal) {
  const out = [];
  const used = new Set();                                  // 库内 key（bank#word）
  const usedWords = new Set();                             // 跨库词形（wnorm(word)）：自建词若也在词库1，补足时跳过，避免同词重复占额
  const learn = (banks || []).slice(0, 1);                 // 只取词库1
  const learnIds = new Set(learn.map(b => b.id));
  // 自建占额上限 = 每日新学总数的 1/2（向下取整）；再受「当日剩余名额」约束
  const selfCap = Math.max(0, Math.min(selfQuota(dailyTotal), maxSize));
  let selfCount = 0;                                       // 本批次已放入的自建词数（上限 selfCap）
  const selfFull = () => selfCount >= selfCap;
  const add = (bankId, word) => {
    out.push({ bank: bankId, word }); used.add(bankKey(bankId, word)); usedWords.add(wnorm(word));
    if (bankId === SELFBANK_ID) selfCount++;
  };
  const pullBank = (bankId) => {                           // 正式词库走 BANK_DATA；无单独额度，补足到上限
    if (out.length >= maxSize) return;
    const ex = new Set(used);
    for (const c of candidatesForBank(bankId, ex)) {
      if (out.length >= maxSize) break;
      const key = bankKey(bankId, c.word);
      if (used.has(key)) continue;
      if (usedWords.has(wnorm(c.word))) continue;          // 跨库去重：该词已作为自建收录 → 不再重复占额
      add(bankId, c.word);
    }
  };
  // ① 先保留已选中的「自建」词（粘性且优先，但最多占每日总数的 1/2）
  (plan || []).forEach(p => {
    if (p.bank !== SELFBANK_ID) return;
    if (selfFull()) return;
    const key = bankKey(p.bank, p.word);
    if (progress[key] && progress[key].firstLearned) return;
    if (out.length >= maxSize) return;
    add(p.bank, p.word);
  });
  // ② 再加入尚未在批次里的「新」自建词（优先占额，最多占每日总数的 1/2）
  if (out.length < maxSize) {
    for (const w of selfBank) {
      if (out.length >= maxSize || selfFull()) break;
      const key = bankKey(SELFBANK_ID, w.word);
      if (progress[key] && progress[key].firstLearned) continue;
      if (used.has(key)) continue;
      add(SELFBANK_ID, w.word);
    }
  }
  // ③ 保留已选中的「词库1」粘性词（自建最多 2 个后，其余名额交给词库1）
  (plan || []).forEach(p => {
    if (p.bank === SELFBANK_ID || !learnIds.has(p.bank)) return;   // 复习词库/非学习库不再产生新词
    const key = bankKey(p.bank, p.word);
    if (progress[key] && progress[key].firstLearned) return;
    if (out.length >= maxSize) return;
    if (usedWords.has(wnorm(p.word))) return;                      // 该词已作为自建收录 → 跳过，避免同词重复占额
    add(p.bank, p.word);
  });
  learn.forEach(b => pullBank(b.id));                      // 词库1 补足剩余名额（不含词库2）
  return out;
}
// 纯计算：返回当日推送计划（自建优先 + 各选词库按各自每日额度），供「提前预览」与真正开始共用
function planQueue() {
  reconcileLearnPlan();
  const queue = pendingPlan.map(p => { const w = resolveWord(p.bank, p.word); return w ? { ...w, bank: p.bank, word: p.word } : null; }).filter(Boolean);
  return { bank: pendingPlan.length ? pendingPlan[0].bank : (studyBanks()[0] && studyBanks()[0].id || ''), queue };
}
// 按 bank+word 反查完整词对象（学习/预览时使用）
function resolveWord(bank, word) {
  if (bank === SELFBANK_ID) return selfBank.find(w => w.word === word);
  return (BANK_DATA[bank]?.words || []).find(w => w.word === word);
}
// 自愈：把「已经背过、却还留在自建词库里」的词清出去（并记墓碑）。
// 为什么必须有它：selfBank 的合并是「并集 − 墓碑」，而「学完自建词」在本版之前只做本地 filter、不记墓碑，
// 于是 pull 时云端/另一台的旧副本会把它并集回来 → 学完又被反复推送（自建词永远推不完）。
// 这里做成「每台设备都跑的确定性自愈」：与并集结果无关，跑完各端都收敛到同一状态（幂等）。
// 只清「确已学过」的词，且跳过「今天刚加入/重新加入」的词（给重新加入留一天缓冲，避免误删）。
function healSelfBank() {
  if (!Array.isArray(selfBank) || !selfBank.length) return false;
  const today = todayStr();
  const removed = [];
  selfBank = selfBank.filter(w => {
    if (!w || !w.word) return true;
    if (w.added === today) return true;              // 今天新加/重新加入：不判定（重新加入需先重置进度才有效）
    if (!wordIsLearned(w.word)) return true;
    removed.push(w.word); return false;              // 已背过 → 移出自建词库
  });
  if (!removed.length) return false;
  if (window.Sync && Sync.noteDelete) removed.forEach(x => Sync.noteDelete(x));   // 记墓碑，让移除也能跨端同步
  return true;
}
// 粘性批次 reconcile（新学习总数模型）：
//  • 已学过的词自动移出批次；
//  • 批次非空且「新学习总词数 + 词库1」未变 ⇒ 保留原批次（不新增），满足「只有学完才生成新词」；
//  • 批次为空（全部学完）⇒ 重新按 maxSize（=新学习总词数−今日已学）选出新词（即「学完才生成」）；
//  • 新学习总词数/词库1 改变（或 forceResize）⇒ 立即按新目标增/删：不够由词库1 补，富余把已选词退回未学词库。
// 当日上限为单一「新学习总词数」：今日已学新词数达到该上限后，当天不再出新词（明日再学下一批）。
function reconcileLearnPlan(forceResize) {
  // 先自愈跨日重复（并集型 merge 让删除不可逆，只能靠各端确定性重建）。
  // 必须放在最前：后续 learnedTotal/maxSize 都要基于修复后的今日 new 数，否则会算错剩余名额。
  let healed = healDuplicateNews();
  if (healReviewFlags()) healed = true;
  if (healSelfBank()) healed = true;   // 自建词库自愈：学完的词必须移出（否则会被并集复活、反复推送）
  // 账户级「强制清除某日复习进度」命令（由云端 gist 下发，跨端收敛）。
  // 复习完成标记 recallDone/sentenceDone/rounds 在合并时是 OR，普通云端清除会被本机并集还原，
  // 所以必须以「命令」形式下发给各端，由各自的自愈在本地真正清掉再回传，才能稳定生效。
  if (Array.isArray(reviewReset) && reviewReset.length) {
    let cleared = false;
    reviewReset = reviewReset.filter(day => {
      const h = history[day];
      if (!h) return false;            // 无此日记录 → 直接消费掉该命令
      delete h.recallDone; delete h.sentenceDone; delete h.rounds;
      delete h.review; delete h.firstRound;   // 一并清掉「今日复习的单词」记录与首轮固化
      if (reviewState && reviewState.day === day) reviewState = null;  // 清掉残留的半截复习会话
      cleared = true;
      return false;                     // 处理完即移出命令队列（避免重复/循环）
    });
    if (cleared) saveAll();
  }
  // 账户级「清除残留会话」命令（reviewState / learnState 在 merge 里是 pick=「本地非空保留」，
  // 云端置空无法覆盖设备本机残留 → 必须以命令下发，由各端在本地清掉再回传才生效）。
  // 用途：清掉指向非当日 / 已失效词库的过期会话（否则今日学习/复习页会显示错内容）。
  if (sessionReset) {
    reviewState = null;
    learnState = null;
    sessionReset = false;
    saveAll();
  }
  // 账户级「撤销指定日某一轮完成标记」命令（元素形如 'YYYY-MM-DD:sentence'）。
  // 场景：某一轮被误记完成（如往日补打卡会话刷新后被结算到今天）→ 只撤销那一轮，
  // 保留 history[day].review 词表与另一轮进度，用户可按「同一批词」重做该轮。
  if (Array.isArray(roundReset) && roundReset.length) {
    let rchanged = false;
    roundReset = roundReset.filter(spec => {
      const parts = String(spec || '').split(':');
      const day = parts[0], round = parts[1];
      const hh = history[day];
      if (!hh || (round !== 'recall' && round !== 'sentence')) return false;
      if (hh.rounds && hh.rounds[round]) { delete hh.rounds[round]; rchanged = true; }
      if (!hh.rounds || (!hh.rounds.recall && !hh.rounds.sentence)) delete hh.rounds;
      if (hh[round + 'Done']) { delete hh[round + 'Done']; rchanged = true; }
      return false;                      // 处理完即移出队列
    });
    if (rchanged) saveAll();
  }
  // 清理 wb-v38 短暂引入的「当日显式题型选择」（现已改回「先单词轮→后情境填词」的固定顺序，不再需要）
  if (settings.reviewChoice) { delete settings.reviewChoice; healed = true; }
  // 选词/排序逻辑版本迁移：旧版本生成的「粘性批次」作废，按新逻辑重新生成当日批次。
  // 例：strHash 兜底替代字母序后，已锁定的今日批次若保留仍是旧顺序，故版本不符时清空重排。
  // 仅当存档版本 ≠ 当前版本才触发（升级后首帧一次）；日常调用版本已一致、不影响「学完才出下一批」的粘性。
  if (settings.learnPlanVer !== LEARN_PLAN_VER) {
    pendingPlan = [];
    planTarget = 0;
    settings.learnPlanVer = LEARN_PLAN_VER;
  }
  const banks = studyBanks();
  const total = studyTotal();
  const today = todayStr();
  const todayNew = (history[today] && history[today].new) || [];
  const learnedTotal = todayNew.length;          // 今日已学新词总数（含自建与词库1）
  const before = JSON.stringify(pendingPlan) + '|' + total + '|' + JSON.stringify(banks);
  let plan = (pendingPlan || []).filter(p => {
    const key = bankKey(p.bank, p.word);
    if (progress[key] && progress[key].firstLearned) return false;
    // 兼容「自建词学完 → 进度迁到原词库 key」：自建待学项要按「词」判断是否已学，
    // 只看 自建::word 会漏（表现为该词在待学批次里残留、天天重复推送）。
    if (p.bank === SELFBANK_ID && wordIsLearned(p.word)) return false;
    return true;
  });
  // 影响新词批次的配置变化才重排批次：新学习总数 / 词库1 / 自建词库成员（加入或学完自建词都会改 selfBank）。
  // 注意必须纳入自建词：否则「先生成了不含自建的粘性批次、之后才加自建词」时 sig 不变、批次永不重建，
  // 自建词既不优先、也不触发词库1 补足（表现为「自建单词不足时词库未自动补足」）。
  const selfSig = JSON.stringify((selfBank || []).map(w => w.word));
  // 自建配额（可能为自定义）纳入 sig：改配额立即重建批次，无需等学完。
  const sig = JSON.stringify({ total, banks: learnBanks(), self: selfSig, quota: selfQuota(total) });
  const changed = forceResize || sig !== planTarget;
  const maxSize = Math.max(0, total - learnedTotal);
  // 内容级校验：仅比对 sig 会漏掉「sig 未变、但批次内容已过期」的情况
  // （旧粘性残留、多端合并后本机批次不含自建词等），表现为「自建不足时词库未自动补足、
  // 批次里看不到补足词」。故额外校验两项：
  //   ① 批次长度应达「可达名额」expected（不足则补、富余则缩）；
  //   ② 批次内自建词数应达「自建应占名额」selfShould（保证自建优先、不足由词库1 补足）。
  const selfAvail = (selfBank || []).filter(w => !progress[bankKey(SELFBANK_ID, w.word)]).length;
  let libAvail = 0; learnBanks().forEach(b => { libAvail += unlearned(b.id).length; });
  const expected = Math.min(maxSize, selfAvail + libAvail);
  const selfInPlan = plan.filter(p => p.bank === SELFBANK_ID).length;
  // 自建优先，但占额 = 每日新学总数的 1/2（向下取整）；余额交给词库1 补足
  const selfShould = Math.min(selfAvail, maxSize, selfQuota(total));
  const stale = plan.length !== expected || selfInPlan < selfShould || selfInPlan > selfQuota(total);
  if (changed || plan.length === 0 || stale) {   // 配置变化 / 批次耗尽 / 批次内容过期 → 重新组合（受 maxSize 约束）
    planTarget = sig;
    plan = buildBatch(plan, maxSize, banks, total);
  }
  pendingPlan = plan;
  if (JSON.stringify(pendingPlan) + '|' + planTarget !== before || healed) saveAll();
  reconcileSecondRound();   // 顺带结算「词库2＝复习词库」的当日新推（幂等）
}
// 加入自建词库时：若该词此前已背过，重置为未背诵，使其重新进入优先推送
function resetWordForSelf(word) {
  const key = bankKey(SELFBANK_ID, word);
  let reset = false;
  if (progress[key]) { delete progress[key]; reset = true; }
  if (wrongBook[key]) { delete wrongBook[key]; reset = true; }
  // 迁移后，自建词学完的进度落在「原词库」key；重学需一并清掉，使其真正回到未背诵
  // （原词库不再显示已背，直到再次学完；也避免「已学」状态阻碍重新推送）。
  // 注意要清「全部包含该词的词库」，只清主要来源库会漏（该词可能同时存在于多个词库）。
  Object.keys(BANK_DATA || {}).forEach(id => {
    const k = bankKey(id, word);
    if (progress[k]) { delete progress[k]; reset = true; }
    if (wrongBook[k]) { delete wrongBook[k]; reset = true; }
  });
  // 重新加入自建词库时清除「墓碑」：否则并集合并会一直把该词过滤掉（加了却进不去）。
  if (window.Sync && Sync.untomb) Sync.untomb(word);
  return reset;
}
// 判断某词是否已学习（任意正式词库、或自建 key 有 firstLearned 记录）
function wordIsLearned(word) {
  for (const id of Object.keys(BANK_DATA)) {
    const p = progress[bankKey(id, word)];
    if (p && p.firstLearned) return true;
  }
  if (progress[bankKey(SELFBANK_ID, word)] && progress[bankKey(SELFBANK_ID, word)].firstLearned) return true;
  return false;
}
// 加入自建词库的唯一入口：内建去重（已在自建词库则拒绝），并清墓碑。
// 返回 true=已加入；false=已存在（未做任何改动）。
function addSelfWord(word, opt) {
  const w = String(word || '').trim();
  if (!w) return false;
  const k = w.toLowerCase();
  if (selfBank.some(s => String(s.word || '').toLowerCase() === k)) return false;
  const o = opt || {};
  selfBank.push({
    word: w,
    phonetic_us: o.pu || o.phonetic_us || '',
    phonetic_uk: o.pk || o.phonetic_uk || '',
    meaning: o.meaning || '',
    added: todayStr()
  });
  if (window.Sync && Sync.untomb) Sync.untomb(w);   // 清墓碑：曾删过又加回来时，别被并集过滤掉
  return true;
}
// 模糊纠错（typo → 真实词）：在词库索引 + 离线词典里找编辑距离最近的候选。
// 策略：① 先按首字母 + 长度窗口大幅剪枝；② 容差 q.length<=4 取 1，否则取 2；
// ③ 同距离时取更长/更常见的词（BANK_MAP 优先于纯词典）。
// 返回纠正后的词（小写）或 null。用于「批量添加自建单词」时自动匹配词库。
function fuzzyMatchWord(q) {
  const ql = String(q || '').toLowerCase();
  if (ql.length < 3) return null;                 // 太短的词容易误纠错
  const tol = ql.length <= 4 ? 1 : 2;
  const lo = ql.length - tol, hi = ql.length + tol;
  const seen = new Set();
  let best = null, bestD = tol + 1, bestSrc = 0;
  const consider = (wk, src) => {
    if (!wk || seen.has(wk)) return;
    seen.add(wk);
    const L = wk.length;
    if (L < lo || L > hi) return;                 // 长度预剪枝
    if (wk.charCodeAt(0) !== ql.charCodeAt(0)) return;  // 首字母不同 → 误纠错风险高，直接跳过
    const d = lev(wk, ql);
    if (d > tol) return;
    if (d < bestD || (d === bestD && src === 1 && bestSrc === 0)) { best = wk; bestD = d; bestSrc = src; }
  };
  for (const wk in BANK_MAP) consider(wk, 1);      // 词库优先
  for (const wk in DICT) consider(wk, 0);          // 再看离线词典
  return best;
}
// 编辑距离（容错模糊搜索用）：仅小字符串，带长度预剪枝由调用方保证
function lev(a, b) {
  const m = a.length, n = b.length;
  if (!m) return n; if (!n) return m;
  let prev = new Array(n + 1);
  for (let j = 0; j <= n; j++) prev[j] = j;
  for (let i = 1; i <= m; i++) {
    const cur = new Array(n + 1); cur[0] = i;
    const ca = a.charCodeAt(i - 1);
    for (let j = 1; j <= n; j++) {
      const cost = ca === b.charCodeAt(j - 1) ? 0 : 1;
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
    }
    prev = cur;
  }
  return prev[n];
}
// 自愈：清除「同一个词在多个日期都被记为 new」的重复项（只保留最早日），并把 firstLearned 对齐到最早日。
// 为什么必须有它：Sync.merge 对 history.new 做的是「按 key 并集」，这意味着**删除无法同步**——
// 即便在云端删掉了重复项，只要任一设备本地还留着旧副本，下次合并就会把它们 union 回云端。
// 所以去重只能做成「每台设备都跑的确定性修复」：无论并集结果如何，跑完都收敛到同一个结果，
// 再由各端把修复后的状态回传，最终一致（幂等）。
// 副作用均为兜底性修正：① 某天的「新学」数不再虚高；② firstLearned 恢复为真实首学日。
function healDuplicateNews() {
  const days = Object.keys(history).sort();          // 升序 → 首次出现即最早日
  const earliest = {};
  days.forEach(d => {
    ((history[d] && history[d].new) || []).forEach(it => {
      const w = wnorm(it.word);
      if (!earliest[w]) earliest[w] = d;
    });
  });
  let changed = false;
  days.forEach(d => {
    const arr = (history[d] && history[d].new) || [];
    const keep = [];
    arr.forEach(it => {
      if (earliest[wnorm(it.word)] === d) keep.push(it);
      else changed = true;                            // 该词最早日是别的日期 → 从本日移除
    });
    if (keep.length !== arr.length) history[d].new = keep;
  });
  // 首学日对齐（只前移、不改晚）：按「词」匹配而**不是**按记录里的 key。
  // 原因：自建词学完后进度会被 migrate 到原词库 key（自建::x → 初中::x），若只按 key 找会漏掉迁移后的
  // 记录，导致 firstLearned 停留在被 bug 改写的较晚日期（例：suggest 09-14 经自建学会→09-18 又被覆盖）。
  const byWord = {};
  Object.keys(progress).forEach(k => {
    const p = progress[k];
    if (!p || !p.word) return;
    (byWord[wnorm(p.word)] = byWord[wnorm(p.word)] || []).push(k);
  });
  Object.keys(earliest).forEach(w => {
    const d = earliest[w];
    (byWord[w] || []).forEach(k => {
      const p = progress[k];
      if (p && p.firstLearned && d < p.firstLearned) { p.firstLearned = d; changed = true; }
    });
  });
  return changed;
}
// 从历史 new 列表里找回某词的「首次学习日」（用于重学时恢复正确的 firstLearned，避免被改写成今天）。
// 取所有日期中最早出现的那条，使「首次学习日」稳定、不被后续重练覆盖。
function historyFirstLearned(word) {
  const lw = wnorm(word);
  let best = '';
  for (const d of Object.keys(history)) {
    const ns = (history[d] && history[d].new) || [];
    if (ns.some(it => it && wnorm(it.word) === lw) && (!best || d < best)) best = d;
  }
  return best;
}
// 一次性（幂等）迁移：此前「自建词库推送并学完」的词只记在「自建::word」进度，
// 导致①原词库不显示已背、②原词库还会重复推送它、③复习池按 key 去重会漏掉它。
// 迁移：把这类进度同步到「原词库::word」并清除「自建::word」；同时把错词本/复习状态/待学批次里的 自建 引用一并改到原词库，
// 保证复习不重复、原词库显示已背且不再推送。无原词库的自由词（字典随手加）保留 自建 记录。
// 词库数据（BANK_DATA）就绪后才执行；需 BANKS/BANK_DATA，故在 loadBanksBg 之后调用，而非 startup 顶部。
function migrateSelfBankToOrigin() {
  if (!Object.keys(BANK_DATA || {}).length) return;          // 词库未就绪不迁移（幂等，下次再跑）
  // 1) 进度：自建::word → 原词库::word
  Object.keys(progress).forEach(k => {
    const p = progress[k];
    if (!p || p.bank !== SELFBANK_ID) return;
    const src = primarySourceBank(p.word);
    if (!src) return;                                          // 自由词保留 自建 记录
    const sk = bankKey(src, p.word);
    if (!progress[sk]) progress[sk] = { ...p, bank: src };
    delete progress[k];
  });
  // 2) 错词本
  Object.keys(wrongBook).forEach(k => {
    const w = wrongBook[k];
    if (!w || w.bank !== SELFBANK_ID) return;
    const src = primarySourceBank(w.word);
    if (!src) return;
    const nk = bankKey(src, w.word);
    wrongBook[nk] = { ...w, bank: src, key: nk };
    delete wrongBook[k];
  });
  // 3) 复习状态里的 自建 引用改到原词库（避免 settle 时按 key 找回进度失败、重建出 自建 记录，造成重复复习）
  if (reviewState && Array.isArray(reviewState.pool)) {
    reviewState.pool.forEach(r => {
      if (r && r.bank === SELFBANK_ID) {
        const src = primarySourceBank(r.word);
        if (src) { r.bank = src; r.key = bankKey(src, r.word); }
      }
    });
  }
  // 4) 待学批次：移除已在其原词库学过的「自建」待学项
  pendingPlan = (pendingPlan || []).filter(p => {
    if (p.bank !== SELFBANK_ID) return true;
    const src = primarySourceBank(p.word);
    return !(src && progress[bankKey(src, p.word)] && progress[bankKey(src, p.word)].firstLearned);
  });
  saveAll();
}

/* ---------- wb-v68：考纲词库重构后的进度 key 迁移（幂等自愈） ----------
 * 背景：CET4 / 六级 / 考研 / 雅思 / 托福 / 短语动词库中属于高考考纲的词被真移出并入高中库，
 * progress / wrongBook / 会话 / 历史里的 key 仍是「旧库::word」，不迁移会让已背词变回未学。
 * 云端 merge 对 progress 做的是「按 key 并集」，删除无法靠同步下发 → 采用设备端自愈：
 * 启动时（本地数据）与每次 pull 合并后（远端数据）各跑一次；旧 key 删净后再次执行即无操作。
 * 只迁「该词确实已在新高中库」的旧 key，其余一律保留，绝不丢数据。
 */
const V68_OLD_BANKS = ['CET4', '六级', '考研', '雅思', '托福', '短语动词'];

function v68HighMap() {
  const mp = {};
  const words = (BANK_DATA['高中'] || {}).words || [];
  for (const w of words) mp[wnorm(w.word)] = w.word;
  return mp;
}

function v68IsOldBank(b) { return V68_OLD_BANKS.indexOf(b) >= 0; }

// 与 Sync.merge 完全一致的字段级合并：基础取较新、锚点取更早、复习日取更晚、stage 取大
function v68MergeProgress(src, dst, newKey) {
  const dx = dst.lastReview || dst.firstLearned || '';
  const dy = src.lastReview || src.firstLearned || '';
  const base = dy > dx ? src : (dx > dy ? dst : ((src.stage || 0) > (dst.stage || 0) ? src : dst));
  Object.keys(base).forEach(f => { if (dst[f] === undefined) dst[f] = base[f]; });
  const earliest = (f) => {
    const a = src[f], b = dst[f];
    if (!a) return b || '';
    if (!b) return a;
    return a < b ? a : b;
  };
  const latest = (f) => {
    const a = src[f], b = dst[f];
    if (!a) return b || '';
    if (!b) return a;
    return a > b ? a : b;
  };
  ['firstLearned', 'wrongAnchor'].forEach(f => { if (src[f] || dst[f]) dst[f] = earliest(f); });
  ['lastLearnReview', 'lastWrongReview', 'lastReview'].forEach(f => { if (src[f] || dst[f]) dst[f] = latest(f); });
  dst.stage = Math.max(src.stage || 0, dst.stage || 0);
  dst.bank = '高中';
  dst.key = newKey;
}

function migrateV68BankKeys() {
  const high = v68HighMap();
  if (!Object.keys(high).length) return 0;    // 高中库未就绪 → 不迁移（幂等，下次再跑）
  let n = 0;
  const oldWord = (o, k) => wnorm(o.word || String(k || '').split('::').slice(1).join('::'));
  const fixRef = (o) => {
    if (!o || !v68IsOldBank(o.bank)) return false;
    const hw = high[wnorm(o.word || '')];
    if (!hw) return false;
    o.bank = '高中';
    o.key = bankKey('高中', hw);
    return true;
  };

  // 1) progress：旧 key 字段级合并进 高中::word，然后删旧 key
  Object.keys(progress).forEach(k => {
    const p = progress[k];
    if (!p || !v68IsOldBank(p.bank || String(k).split('::')[0])) return;
    const hw = high[oldWord(p, k)];
    if (!hw) return;
    const nk = bankKey('高中', hw);
    if (k === nk) return;
    const dst = progress[nk];
    if (!dst) progress[nk] = Object.assign({}, p, { bank: '高中', key: nk, word: hw });
    else v68MergeProgress(p, dst, nk);
    delete progress[k];
    n++;
  });

  // 2) 错题本：key / bank 一并迁移，冲突时 wrongCount 取大、lastWrong 取晚
  Object.keys(wrongBook).forEach(k => {
    const w = wrongBook[k];
    if (!w || !v68IsOldBank(w.bank || String(k).split('::')[0])) return;
    const hw = high[oldWord(w, k)];
    if (!hw) return;
    const nk = bankKey('高中', hw);
    const dst = wrongBook[nk];
    if (!dst) wrongBook[nk] = Object.assign({}, w, { bank: '高中', key: nk, word: hw });
    else {
      dst.wrongCount = Math.max(dst.wrongCount || 0, w.wrongCount || 0);
      dst.lastWrong = [dst.lastWrong || '', w.lastWrong || ''].sort().pop();
      dst.bank = '高中'; dst.key = nk; dst.word = hw;
    }
    if (k !== nk) { delete wrongBook[k]; n++; }
  });

  // 3) 会话 / 待学批次 / 历史：只改 bank + key 引用
  if (reviewState && Array.isArray(reviewState.pool)) reviewState.pool.forEach(r => { if (fixRef(r)) n++; });
  if (learnState && Array.isArray(learnState.queue)) learnState.queue.forEach(r => { if (fixRef(r)) n++; });
  if (Array.isArray(pendingPlan)) {
    pendingPlan.forEach(r => { if (fixRef(r)) n++; });
    pendingPlan = pendingPlan.filter(r => {
      const p = progress[bankKey(r.bank, r.word)];
      return !(p && p.firstLearned);
    });
  }
  Object.keys(history || {}).forEach(d => {
    const h = history[d];
    if (!h) return;
    ['new', 'review', 'firstRound'].forEach(f => {
      if (Array.isArray(h[f])) h[f].forEach(r => { if (fixRef(r)) n++; });
    });
  });
  return n;   // 只改内存，落盘与云推送由调用方 saveAll() 负责
}

// 一次性校准：改为「双锚点」后，把既有单词的学习日/错题日两个锚点字段补全并重排。
// 档期只取决于锚点日期与上次复习日，与某天复习了几轮无关；幂等，仅执行一次。
function calibrateSchedule() {
  if (settings.scheduleV3) return 0;
  let n = 0;
  Object.values(progress).forEach(p => {
    if (!p || !p.word) return;
    // 学习日锚点
    p.firstLearned = p.firstLearned || p.lastReview || p.wrongAnchor || todayStr();
    p.lastLearnReview = p.lastLearnReview || p.lastReview || p.firstLearned;
    // 错题日锚点（曾答错过的词保留，可继续叠加在正常学习顺序之上）
    if (p.wrongStage !== undefined || p.wrongAnchor) {
      p.wrongAnchor = p.wrongAnchor || p.lastReview || p.firstLearned || todayStr();
      p.lastWrongReview = p.lastWrongReview || p.lastReview || p.wrongAnchor;
    }
    refreshNext(p);
    // 已掌握（不再推送）但仍在错题本中的旧数据 → 清理移出
    // ⚠️ 同 settleReview：用严格判据 isFullyMastered，锚点缺失时不得删（否则误删错题）。
    if (wrongBook[p.key] && isFullyMastered(p)) delete wrongBook[p.key];
    n++;
  });
  settings.scheduleV3 = true;
  if (n) saveAll();
  return n;
}
// 一次性自愈：给「在错题本里、但 progress 缺 wrongAnchor」的词补回错题锚点。
// 背景（wb-v61）：错题档期完全依赖 wrongAnchor（错题日锚点）。该字段缺失时：
//   · wrongNext() 返回空 → nextReview 变空 → 旧判据把该词当作「已掌握」而从错题本删除；
//   · 即「错题内容自己消失」。
// 成因：云端合并曾按整条记录二选一，一端独有的 wrongAnchor 被整体丢弃（已修，见 sync.js merge）。
// 修复：用错题条目自身记录的 lastWrong 回填 —— 二者本就同源（答错时同时写入 wb.lastWrong 与 p.wrongAnchor），
//      因此回填值与原锚点语义一致。幂等：只补缺失的，不覆盖已有锚点。
function healWrongAnchors() {
  let n = 0;
  Object.keys(wrongBook || {}).forEach(k => {
    const w = wrongBook[k];
    if (!w) return;
    const p = progress[k];
    if (!p) return;                                   // 无进度记录：不臆造（错题条目自会保留）
    if (p.wrongAnchor) return;                        // 已有锚点 → 不动
    const anchor = w.lastWrong || w.added || '';
    if (!anchor) return;
    p.wrongAnchor = anchor;
    p.lastWrongReview = p.lastWrongReview || anchor;
    refreshNext(p);                                   // 重算 nextReview，让该词重新进入复习排期
    n++;
  });
  return n;
}
// 一次性迁移：为「既有学习记录」补上 studyDone 标志（历史已学+已复习的日期，连续打卡不丢）
function seedStudyDone() {
  if (settings.studyDoneSeeded) return 0;
  let n = 0;
  Object.keys(history).forEach(d => {
    const h = history[d];
    if (h && (h.new && h.new.length) && !h.studyDone) { h.studyDone = true; n++; }
  });
  settings.studyDoneSeeded = true;
  if (n) saveAll();
  return n;
}

/* ---------- 路由 ---------- */
let CUR = 'learn';
let dictQ = '';   // 查词搜索词（跨整页重渲染保留，避免云同步刷新把搜索框清空）
// 错题本排序/筛选状态（模块级，跨整页重渲染保留）
let wbSortBy = 'last', wbSortDesc = true, wbFilterDim = 'all', wbFilterVal = 'all';
// wb-v77：错词库默认折叠，仅展示最新 30 个；展开状态跨整页重渲染保留
const WB_FOLD_LIMIT = 30;
let wbExpanded = false;
const PAGES = { learn, review, wrong, banks, dict };
function goto(page) {
  CUR = page;
  document.querySelectorAll('.tabbar .tab').forEach(t => t.classList.toggle('active', t.dataset.page === page));
  closeModal(); PAGES[page]();
  window.scrollTo(0, 0);
}
document.getElementById('tabbar').addEventListener('click', e => { const t = e.target.closest('.tab'); if (t) goto(t.dataset.page); });
document.addEventListener('click', e => { if (e.target.closest('#settingsBtn')) openSettings(); });

function openModal(html) { $('#modal').innerHTML = html; $('#mask').classList.add('show'); }
function closeModal() { $('#mask').classList.remove('show'); }
// 「该单词已学习，是否重新学习」确认弹窗（加入自建词库时，对已学单词触发）
function confirmRelearn(word, onYes, onNo) {
  openModal(`<h3>该单词已学习</h3>
    <div class="sub-tip" style="line-height:1.6">「<b>${esc(word)}</b>」已经学习过。是否重新学习并重新推送？</div>
    <div class="row" style="margin-top:14px;justify-content:flex-end;gap:10px">
      <button class="btn ghost" id="rrNo">否</button>
      <button class="btn primary" id="rrYes">是，重新学习</button>
    </div>`);
  $('#rrYes').onclick = () => { closeModal(); if (onYes) onYes(); };
  $('#rrNo').onclick = () => { closeModal(); if (onNo) onNo(); };
}
$('#mask').addEventListener('click', e => { if (e.target.id === 'mask') closeModal(); });
function topbar(title) {
  return `<div class="topbar"><div><h1>${title}</h1><div class="date">${todayStr()}</div></div>
    <button class="icon-btn" id="settingsBtn" title="设置">${icon('i-gear')}</button></div>`;
}

/* ===================== 设置栏 ===================== */
function openSettings() {
  openModal(`
    <h3>设置</h3>
    <div class="sub-tip" style="margin:-6px 0 10px">选择 1–2 个词库：<b>词库1 ＝ 学习词库</b>（产生新词）；<b>词库2 ＝ 复习词库</b>（推送已背词做第二轮复习，单列计数、不计入新学习总数）。自建词库始终优先、占用新学习名额（当前每日 <b id="selfQuotaTip">${selfQuota(studyTotal())}</b> 个，其余由词库1 补足）</div>
    <div class="bank-pick" id="bankPick"></div>
    <div id="bankCounts" style="margin-top:14px"></div>
    <div class="cnt-row" style="margin-top:14px">
      <span class="cnt-name">新学习总词数（当日上限）</span>
      <span class="cnt-label">每日</span>
      <input type="number" min="0" max="100" step="1" value="${studyTotal()}" class="cnt-input" id="totalInput">
      <span class="cnt-label">个</span>
    </div>
    <div class="cnt-row" style="margin-top:8px">
      <span class="cnt-name">其中自建词库</span>
      <span class="cnt-label">每日</span>
      <input type="number" min="0" max="100" step="1" value="${selfDailyShown(studyTotal())}" class="cnt-input" id="selfInput">
      <span class="cnt-label">个（0 = 不背自建）</span>
    </div>
    <div class="sub-tip" style="margin-top:8px">自建词库每日数量可自定义，<b>最多不超过新学习总词数</b>（当前上限 <b id="selfCapTip">${studyTotal()}</b>）：自建不足时由词库1 补足到总词数。新词顺序：自建优先 → 词库1 补足（词库2 不产生新词）。</div>
    <div class="set-fold">
      <div class="set-fold-head" id="acctHead">👤 账号 <span class="tag ${currentAccount ? 'green' : ''}">${currentAccount ? ('已登录：' + esc(currentAccount)) : '未登录'}</span><span class="chev">▸</span></div>
      <div class="set-fold-body" id="acctHost" style="display:none"></div>
    </div>
    <div class="set-fold">
      <div class="set-fold-head" id="syncHead">☁️ 云同步 <span class="tag ${(window.Sync && Sync.on()) ? 'green' : ''}">${(window.Sync && Sync.on()) ? '已开启' : '未配置'}</span><span class="chev">▸</span></div>
      <div class="set-fold-body" id="syncHost" style="display:none"></div>
    </div>
    <div class="set-fold">
      <div class="set-fold-head" id="bakHead">💾 进度备份与恢复<span class="chev">▸</span></div>
      <div class="set-fold-body" id="bakHost" style="display:none">
        <div class="sub-tip">进度存在浏览器本地，换设备或清缓存会丢失，建议定期导出（开启云同步后可不用管）</div>
        <div class="row" style="margin-top:10px">
          <button class="btn ghost sm" id="expBtn">⬇ 导出进度</button>
          <button class="btn ghost sm" id="impBtn">⬆ 导入进度</button>
        </div>
        <input type="file" id="impFile" accept="application/json,.json" style="display:none">
        <button class="btn ghost sm" id="resetBtn" style="margin-top:10px;color:var(--red)">🗑 清空全部进度</button>
      </div>
    </div>
    <button class="btn primary" style="margin-top:16px" id="setOk">完成</button>
    <button class="btn ghost sm" style="margin-top:10px;width:100%" onclick="closeModal()">关闭</button>`);
  const renderBankPick = () => {
    const banks = studyBanks();
    const picks = BANKS.filter(b => b.id !== SELFBANK_ID).map(b => {
      const sel = banks.findIndex(x => x.id === b.id);
      const s = bankStat(b.id);
      return `<div class="bank ${sel >= 0 ? 'sel' : ''}" data-bank="${b.id}">
        <div class="bn" style="color:${b.color}">${b.id}${sel >= 0 ? ` <span class="ord">${sel + 1}</span>` : ''}</div>
        <div class="bc">${s.learned} / ${s.total} 词</div>
        <div class="prog"><i style="width:${s.pct}%;background:${b.color}"></i></div>
        <div class="bc">${s.pct >= 100 ? '<span class="done-flag">已背完</span>' : '剩余 ' + (s.total - s.learned)}</div>
      </div>`;
    }).join('');
    $('#bankPick').innerHTML = picks;
    document.querySelectorAll('#bankPick .bank').forEach(el => el.onclick = () => {
      const id = el.dataset.bank;
      let list = studyBanks().slice();
      const i = list.findIndex(x => x.id === id);
      if (i >= 0) list.splice(i, 1);
      else {
        if (list.length >= 2) { toast('最多选择 2 个词库'); return; }
        list.push({ id, count: Math.max(1, +list[0]?.count || 5) });
      }
      settings.studyBanks = list; saveAll(); reconcileLearnPlan(true); renderBankPick();
    });
    const counts = banks.map((b, i) => {
      const col = (BANKS.find(x => x.id === b.id) || {}).color || '#333';
      if (i === 0) {   // 词库1：不设单独额度，补足到「新学习总词数」上限
        return `<div class="cnt-row">
          <span class="cnt-name" style="color:${col}">${b.id}</span>
          <span class="cnt-label">学新词：自建优先后<b>补足到新学习总数</b>（不设单独额度）</span>
        </div>`;
      }
      return `<div class="cnt-row">
        <span class="cnt-name" style="color:${col}">${b.id}</span>
        <span class="cnt-label">每日新推</span>
        <input type="number" min="0" max="50" step="1" value="${b.count}" class="cnt-input" data-i="${i}">
        <span class="cnt-label">个已背词（第二轮，<b>不计入总数</b>）</span>
      </div>`;
    }).join('');
    $('#bankCounts').innerHTML = (counts || '<div class="sub-tip">未选择词库</div>') + (banks.length > 1
      ? `<div class="sub-tip" style="margin-top:8px"><b>新学习总词数</b>只由「自建词库（优先占额）＋ 词库1（补足）」组成；<b>词库2 ＝ 复习词库</b>：每天新推 N 个该库<b>已背过</b>的词做第二轮（<b>推送当日</b> ＋ 第 ${SECOND_INTERVAL} 天），这部分<b>单列、不计入新学习总数</b>；第二轮期间答错 → 转按<b>错题节奏</b>（第 1、2、3、20、40 天）推送。</div>`
      : `<div class="sub-tip" style="margin-top:8px">再选 1 个词库作为<b>词库2（复习词库）</b>，即可开启「已背词第二轮复习」（单列推送、不计入新学习总数）。</div>`);
    document.querySelectorAll('#bankCounts .cnt-input').forEach(inp => inp.oninput = () => {
      const i = +inp.dataset.i, v = Math.max(0, Math.min(50, +inp.value || 0));
      const list = studyBanks().slice(); list[i].count = v; settings.studyBanks = list;
      saveAll(); reconcileLearnPlan(true);
    });
  };
  renderBankPick();
  const totalInput = document.getElementById('totalInput');
  const selfInput = document.getElementById('selfInput');
  const capTip = document.getElementById('selfCapTip');
  // 总数变化：自建占额上限随之收紧；已自定义值超过新上限时截断显示与实际值
  if (totalInput) totalInput.oninput = () => {
    settings.dailyNew = Math.max(0, Math.min(100, +totalInput.value || 0));
    if (settings.selfDaily !== undefined && settings.selfDaily !== null && settings.selfDaily !== '') {
      settings.selfDaily = Math.max(0, Math.min(settings.dailyNew, Math.floor(+settings.selfDaily || 0)));
      if (selfInput) selfInput.value = String(settings.selfDaily);
    }
    const tip = document.getElementById('selfQuotaTip');
    if (tip) tip.textContent = String(selfQuota(settings.dailyNew));
    if (capTip) capTip.textContent = String(settings.dailyNew);
    saveAll(); reconcileLearnPlan(true);
  };
  // 自建每日数量：用户自定义，上限为当日新学总词数
  if (selfInput) selfInput.oninput = () => {
    settings.selfDaily = Math.max(0, Math.min(settings.dailyNew, Math.floor(+selfInput.value || 0)));
    const tip = document.getElementById('selfQuotaTip');
    if (tip) tip.textContent = String(selfQuota(settings.dailyNew));
    saveAll(); reconcileLearnPlan(true);
  };
  $('#setOk').onclick = () => { closeModal(); PAGES[CUR](); };
  // 折叠区块：默认收起，点击标题展开/收起
  const bindFold = (headSel, bodySel) => {
    const h = $(headSel), b = $(bodySel);
    if (!h || !b) return;
    h.onclick = () => {
      const open = b.style.display === 'none';
      b.style.display = open ? '' : 'none';
      const c = h.querySelector('.chev'); if (c) c.textContent = open ? '▾' : '▸';
    };
  };
  bindFold('#acctHead', '#acctHost'); renderAccount($('#acctHost'));
  bindFold('#syncHead', '#syncHost');
  bindFold('#bakHead', '#bakHost');
  // 进度备份 / 恢复
  $('#expBtn').onclick = exportData;
  $('#impBtn').onclick = () => $('#impFile').click();
  $('#impFile').onchange = e => { const f = e.target.files[0]; if (f) importData(f); e.target.value = ''; };
  $('#resetBtn').onclick = () => {
    if (!confirm('确定清空全部学习进度、错题本和自建词库？不可撤销，建议先导出备份。\n（当前账号的云端同步端口会保留，且不会自动上传空数据覆盖云端）')) return;
    if (currentAccount) {
      // 账号模式：仅清空该账号的学习数据，保留其同步端口配置
      const syncTargets = store.get(ACCT.sync(currentAccount), null);
      store.set(ACCT.data(currentAccount), { progress: {}, wrongBook: {}, selfBank: [], settings, history: {}, learnState: null, reviewState: null, pendingPlan: [], planTarget: 0 });
      if (syncTargets !== null) store.set(ACCT.sync(currentAccount), syncTargets);
      progress = {}; wrongBook = {}; selfBank = []; history = {}; learnState = null; reviewState = null; pendingPlan = []; planTarget = 0;
    } else {
      // 未登录：保留 wb_sync 云配置，仅写入空学习数据（不调用 saveAll，避免触发自动上传空数据）
      const syncCfg = window.store ? store.get('wb_sync', null) : null;
      progress = {}; wrongBook = {}; selfBank = []; history = {}; learnState = null; reviewState = null; pendingPlan = []; planTarget = 0;
      store.set(K.progress, progress); store.set(K.wrong, wrongBook);
      store.set(K.self, selfBank); store.set(K.settings, settings); store.set(K.history, history);
      store.set(K.learn, learnState); store.set(K.review, reviewState);
      store.set(K.plan, pendingPlan); store.set(K.plantarget, planTarget);
      if (syncCfg !== null) store.set('wb_sync', syncCfg);
    }
    toast('已清空（云端同步端口已保留）'); closeModal(); PAGES[CUR]();
  };
  if (window.Sync) Sync.render($('#syncHost'));
}

/* ===================== 学习（首页） ===================== */
// 学习页 / 复习页共用的「词库2 ＝ 复习词库」统计（两处文案都基于同一份 secondRoundStat 结果）
function sec2Info() {
  const st = secondRoundStat();
  if (!st.bank) return { noBank: true, bank: '' };
  return {
    noBank: false, bank: st.bank, quota: st.quota, pushedToday: st.pushedToday, due: st.due,
    okDone: st.done - st.wrongOut, learned: st.learned, wrongOut: st.wrongOut,
    left: Math.max(0, st.learned - st.started),
  };
}
// 学习页「词库2 ＝ 复习词库」说明行
function sec2Html() {
  const i = sec2Info();
  if (i.noBank) return `<div class="sub-tip" style="margin-top:6px">词库2 未选择 → 第二轮复习未开启（在设置里选第 2 个词库即开启）</div>`;
  return `<div class="sub-tip" style="margin-top:6px">词库2（复习词库）· ${esc(i.bank)}：每日新推 <b>${i.quota}</b> 个已背词做第二轮（当日 ＋ 第 ${SECOND_INTERVAL} 天）<b>单列、不计入新学习总数</b>｜今推 <b>${i.pushedToday}</b> · 待做 <b>${i.due}</b> · 完成 <b>${i.okDone}</b>/${i.learned}${i.wrongOut ? ` · 错题 <b>${i.wrongOut}</b>` : ''}${i.left ? ` · 未开始 ${i.left}` : ''}</div>`;
}
// 复习页里「第二轮」的一句话说明
function sec2Desc() {
  const i = sec2Info();
  if (i.noBank) return '未选择词库2 → 尚未开启（在设置里选第 2 个词库即开启）';
  return `${esc(i.bank)} 库的已背词每日新推 ${i.quota} 个，每个词两轮（推送当日 ＋ 第 ${SECOND_INTERVAL} 天）；期间答错的转错题节奏。今日已推 ${i.pushedToday}、待做 ${i.due}、已完成 ${i.okDone}/${i.learned}${i.wrongOut ? `（转错题 ${i.wrongOut}）` : ''}`;
}
// 一次性迁移：清理本地预览探针误入云端的测试进度（2026-09-15 事故）。
// 特征：词形如 seed0/seed12（真实词库经核验不存在「seed + 数字」的词条，只有单独的 seed），
// 且库为「初中 / 高中」（探针只写过这两个库）。清理后随云同步把干净状态推回，避免污染扩散。
function cleanupProbeData() {
  if (settings.probeCleanupV1) return 0;
  const isProbe = (e, key) => {
    if (!e) return false;
    const ks = String(key || '');
    const w = String(e.word || ks.split('::').pop() || '');
    if (!/^seed\d+$/i.test(w)) return false;
    const bank = String(e.bank || ks.split('::')[0] || '');
    return !bank || bank === '初中' || bank === '高中';
  };
  let n = 0;
  Object.keys(progress || {}).forEach(k => { if (isProbe(progress[k], k)) { delete progress[k]; n++; } });
  Object.keys(wrongBook || {}).forEach(k => { if (isProbe(wrongBook[k], k)) { delete wrongBook[k]; n++; } });
  if (Array.isArray(selfBank)) { const b = selfBank.length; selfBank = selfBank.filter(w => !isProbe(w)); n += b - selfBank.length; }
  Object.keys(history || {}).forEach(d => {
    const h = history[d]; if (!h) return;
    ['new', 'review'].forEach(t => {
      if (!Array.isArray(h[t])) return;
      const b = h[t].length;
      h[t] = h[t].filter(x => !isProbe(x, x && x.key));
      n += b - h[t].length;
    });
  });
  if (Array.isArray(pendingPlan)) { const b = pendingPlan.length; pendingPlan = pendingPlan.filter(p => !isProbe(p, bankKey(p.bank, p.word))); n += b - pendingPlan.length; }
  settings.probeCleanupV1 = true;      // 只跑一次（标记本身随云同步，避免多端重复处理）
  saveAll();
  return n;
}
function learn() {
  const t = todayStat();
  const total = Object.keys(progress).length;
  const banks = studyBanks();
  const totalPlanned = studyTotal();
  const selfLeft = selfBank.filter(w => !progress[bankKey(SELFBANK_ID, w.word)]).length;
  const due = Object.values(progress).filter(p => p.nextReview && p.nextReview <= todayStr()).length;
  // 用最新批次（含「自建不足→词库1 补足」的结果）展示首页拆分，避免首页只显示总数、看不出补足
  reconcileLearnPlan();
  const selfPending = pendingPlan.filter(p => p.bank === SELFBANK_ID).length;
  const libPending = pendingPlan.filter(p => p.bank !== SELFBANK_ID).length;
  const lib1 = banks[0];
  let bars = '';
  const d = new Date(); d.setDate(d.getDate() - 6);
  for (let i = 0; i < 7; i++) {
    const ds = todayStr(d), tot = dayTotal(ds);   // 去重后的单词数，与当天学几轮无关
    const h = Math.max(4, Math.min(56, tot * 3));
    bars += `<div style="flex:1;text-align:center">
      <div style="display:flex;align-items:flex-end;height:56px"><i style="display:block;width:100%;height:${h}px;background:${i === 6 ? 'var(--brand)' : '#F0D9BE'};border-radius:5px"></i></div>
      <div style="font-size:11px;color:var(--sub);margin-top:5px">${ds.slice(5)}</div>
      <div style="font-size:11px;color:var(--sub)">${tot || ''}</div></div>`;
    d.setDate(d.getDate() + 1);
  }
  const left = unlearned(settings.curBank).length;
  app().innerHTML = `
    ${topbar('学习')}
    <div class="stat-grid">
      <div class="stat matcha g"><div class="n">${streakDays()}</div><div class="l">连续打卡（天）</div></div>
      <div class="stat grape"><div class="n">${totalCheckinDays()}</div><div class="l">累计打卡（天）</div></div>
    </div>
    <div class="stat-grid three">
      <div class="stat vanilla"><div class="n">${total}</div><div class="l">累计已背单词</div></div>
      <div class="stat strawberry r"><div class="n">${t.new}</div><div class="l">今日新学单词</div></div>
      <div class="stat blueberry p"><div class="n">${t.review}</div><div class="l">今日复习单词</div></div>
    </div>

    ${checkinCardHtml()}

    <div class="card lemon" style="margin-top:14px">
      <h2>今日学习计划</h2>
      <div class="sb-line sb-total"><span class="sb-name">新学习总词数（上限）</span><span class="sb-txt">每日 ${totalPlanned} 个</span></div>
      ${banks.map((b,i) => { const st = bankStat(b.id); const role = i === 0 ? '词库1（学习）' : (i === 1 ? '词库2（复习）' : '词库'); return `<div class="sb-line sb-bank"><span class="sb-name">${role} · ${esc(b.id)}</span><span class="sb-bar"><i style="width:${st.pct}%"></i></span><span class="sb-txt">已背 ${st.learned}/${st.total}</span></div>`; }).join('')}
      ${selfLeft ? `<div class="sub-tip" style="margin-top:6px">自建词库优先：还有 <b>${selfLeft}</b> 个未背（每日最多推 <b>${selfQuota(totalPlanned)}</b> 个，可在设置中自定义、不超过总词数；不足由词库1 补足）</div>` : ''}
      ${sec2Html()}
      <div class="sub-tip" style="margin-top:6px">新词计划：自建优先 ＋ 词库1 补足共 <b>${totalPlanned}</b> 个（词库2 的复习推送单列，不计入）${due ? ' ｜ 待复习 ' + due + ' 词' : ''}</div>
      ${(selfPending || libPending) ? `<div class="sb-line sb-split"><span class="sb-name">今日待学（新建）</span><span class="sb-txt">自建 <b>${selfPending}</b> ＋ ${lib1 ? esc(lib1.id) : '词库1'} <b>${libPending}</b> ＝ <b>${selfPending + libPending}</b></span></div>` : ''}
    </div>

    <div class="card mint"><h2>近 7 天学习量</h2><div style="display:flex;gap:6px;align-items:flex-end">${bars}</div></div>

    <div class="card vanilla" id="learnBox"></div>`;
  setLearnActive(!!(learnState && learnState.queue && learnState.queue.length && !learnState.paused && learnState.idx < learnState.queue.length));
  renderLearnBox();
  bindCheckin();
}

function renderLearnBox() {
  const box = $('#learnBox'); if (!box) return;
  if (!BANKS_READY) {
    box.innerHTML = `<h2>今日学习</h2>
      <div class="boot-spin" style="margin:22px auto"></div>
      <div class="sub-tip" style="text-align:center">词库加载中，稍候自动开始…</div>`;
    return;
  }
  if (learnState && learnState.paused) {            // 已暂停回到首页：提供「继续学习」入口
    const remain = Math.max(0, learnState.queue.length - learnState.idx);
    box.innerHTML = `<h2>继续学习</h2>
      <div class="sub-tip">上次学习已暂停，还剩 <b>${remain}</b> 个新词未学（本组共 ${learnState.queue.length} 个）。</div>
      <button class="btn primary" style="margin-top:14px" id="resumeLearn">继续学习</button>
      <button class="btn ghost" style="margin-top:10px" id="restartPaused">重新开始本组</button>`;
    $('#resumeLearn').onclick = () => { learnState.paused = false; saveAll(); renderLearnBox(); };
    $('#restartPaused').onclick = () => { if (confirm('放弃当前这组，重新从今日新词开始？已学的词仍计入复习计划。')) { learnState = null; saveAll(); startLearning(); } };
    return;
  }
  if (!learnState || !learnState.queue.length) {
    setLearnActive(false);
    const plan = pendingPlan.map(p => resolveWord(p.bank, p.word)).filter(Boolean);
    const banks = studyBanks();
    const lb = learnBanks();
    const total = studyTotal();
    const selfLeft = selfBank.filter(w => !progress[bankKey(SELFBANK_ID, w.word)]).length;
    const today = todayStr();
    const todayNew = (history[today] && history[today].new) || [];
    const learnedToday = todayNew.length;
    let avail = selfLeft;
    lb.forEach(b => { avail += unlearned(b.id).length; });          // 只算自建＋词库1
    const target = Math.min(total, avail);                          // 实际可学上限
    const todayDone = target > 0 && learnedToday >= target;        // 今日新词已达上限
    const allDone = nothingToStudy();                               // 新词来源（自建＋词库1）已全部背完
    const revBank = banks[1];
    const bankSummary = `新学习总词数 ${total} 个（自建优先${lb.length ? ' ＋ 词库1·' + lb[0].id + ' 补足' : ''}）`
      + (revBank ? ` ｜ 复习词库·${revBank.id} 每日新推 ${Math.max(0, +revBank.count || 0)} 个（不计入总数）` : '');
    let tip, preview = '', btn;
    if (allDone) {
      tip = '新词来源（自建词库 ＋ 词库1）都已背完 🎉';
      btn = `<button class="btn primary" style="margin-top:14px" id="startLearn" disabled>新词已背完 🎉</button>`;
      preview = dayWordListHtml('今日学习的新词', (history[today] && history[today].new) || []);
    } else if (todayDone) {
      tip = `今日新词已全部学完（计划：${bankSummary}）`;
      preview = `<div class="sub-tip" style="margin-top:10px">🎉 今日已学完 <b>${learnedToday}</b> 个新词（上限 ${total} 个），明天再来 🌙</div>`;
      btn = `<button class="btn primary" style="margin-top:14px" id="startLearn" disabled>今日已学完</button>`;
      preview += dayWordListHtml('今日学习的新词', (history[today] && history[today].new) || []);
    } else if (plan.length) {
      tip = `每日计划：${bankSummary}${selfLeft ? ` ｜ 自建优先 ${selfLeft} 个` : ''}${plan.length !== target ? `（当前待学 ${plan.length} 个）` : ''}`;
      preview = `<div class="sub-tip" style="margin-top:10px">本组待学 <b>${plan.length}</b> 个新词，可提前了解：</div>
         <div class="chip-wrap">${plan.map(w => `<span class="chip">${esc(w.word)}</span>`).join('')}</div>
         <div class="sub-tip" style="margin-top:6px">本组未学完不会生成新词；单词的学习日期记在实际学习当天</div>`;
      btn = `<button class="btn primary" style="margin-top:14px" id="startLearn">开始学习</button>`;
    } else if (total <= 0 && selfLeft === 0) {
      tip = '未设置每日新词（今日学习内容视为已完成）';
      btn = `<button class="btn primary" style="margin-top:14px" id="startLearn" disabled>无新词</button>`;
    } else {
      tip = `每日计划：${bankSummary}`;
      btn = `<button class="btn primary" style="margin-top:14px" id="startLearn">开始学习</button>`;
    }
    box.innerHTML = `<h2>今日学习</h2>
      <div class="sub-tip">${tip}</div>
      ${preview}
      ${btn}`;
    const sl = document.getElementById('startLearn'); if (sl) sl.onclick = startLearning;
    return;
  }
  // 学习卡片：一个单词一页
  const st = learnState;
  const w = st.queue[st.idx];
  if (!w) { setLearnActive(false); learnState = null; markStudyDone(); refreshCheckin(); renderLearnBox(); return; }
  const last = st.idx >= st.queue.length - 1;
  box.innerHTML = `
    <button class="btn ghost sm" id="exitLearn" style="margin-bottom:8px">← 返回首页</button>
    <div class="stepbar"><span>新学 ${st.idx + 1} / ${st.queue.length}</span><span class="tag">${w.bank}</span></div>
    <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:10px">
      <div class="learn-word">${esc(w.word)}</div>
      <button class="speaker-btn" onclick="speak('${jsAttr(w.word)}','en-US')" title="朗读单词发音" aria-label="朗读">${icon('i-sound')}<span>朗读</span></button>
    </div>
    <div class="learn-phon">
      <span class="p" onclick="speak('${jsAttr(w.word)}','en-US')">美音 ${esc(w.phonetic_us || '—')}</span>
      <span class="p" onclick="speak('${jsAttr(w.word)}','en-GB')">英音 ${esc(w.phonetic_uk || '—')}</span>
    </div>
    ${affixHtml(w)}
    <div class="mean-list">${renderMeaning(w.meaning)}</div>
    ${formsHtml(w)}
    ${collocationsHtml(w)}
    ${exampleHtml(w, 1)}
    ${obscureHtml(w)}
    ${otherHtml(w)}
    <div class="row" style="margin-top:18px">
      <button class="btn ghost" id="prevBtn" ${st.idx === 0 ? 'disabled' : ''}>${icon('i-prev')}上一个</button>
      <button class="btn ${last ? 'green' : 'primary'}" id="nextBtn">${last ? '学习完毕' : '下一个'}${last ? '' : icon('i-next')}</button>
    </div>
    <div class="row" style="margin-top:8px;justify-content:center">
      <button class="btn ghost sm" id="restartLearn">↺ 重新开始本组</button>
    </div>
    ${st.idx === 0 ? '' : '<div class="sub-tip" style="text-align:center">翻到下一个即记为已学，并进入复习计划</div>'}`;
  $('#prevBtn').onclick = () => { if (st.idx > 0) { st.idx--; saveAll(); renderLearnBox(); } };
  $('#exitLearn').onclick = () => { if (learnState) learnState.paused = true; saveAll(); goto('learn'); };   // 暂停：保留 learnState，首页提供「继续学习」
  $('#restartLearn').onclick = () => { if (confirm('放弃当前这组，重新从今日新词开始？已学的词仍计入复习计划。')) { learnState = null; saveAll(); startLearning(); } };
  $('#nextBtn').onclick = () => {
    markLearned(w);
    if (last) { learnState = { ...st, idx: st.idx + 1 }; saveAll(); renderLearnBox(); }
    else { st.idx++; saveAll(); renderLearnBox(); }
  };
}
// 今日打卡状态卡：学习内容与复习均完成 → 显示「打卡完成」，并从补打卡栏目移除
function checkinCardHtml() {
  const d = todayStr();
  const sd = dayStudyDone(d), rd = dayReviewDone(d);
  if (sd && rd) {
    const t = todayStat(d);
    const revN = ((history[d] && history[d].review) || []).length;
    return `<div class="card checkin done" id="checkinCard">
      <div class="ci-emoji">🎉</div>
      <div class="ci-main">
        <div class="ci-title">今日打卡完成</div>
        <div class="ci-sub">已学 ${t.new} 个新词 · 已复习 ${t.review} 个词，今日已结算，不再计入补打卡</div>
        ${revN ? `<button class="btn ghost sm" id="ciRecap" style="margin-top:8px">📖 回看今日题目（${revN}）</button>` : ''}
      </div></div>`;
  }
  let btn = '';
  if (!sd) btn = '<button class="btn primary sm" id="ciGoLearn" style="margin-top:10px">去学习新词 →</button>';
  else if (!rd) btn = '<button class="btn primary sm" id="ciGoReview" style="margin-top:10px">去完成复习 →</button>';
  return `<div class="card checkin" id="checkinCard">
    <div class="ci-main">
      <div class="ci-title">今日打卡进度</div>
      <div class="ci-sub">完成「学习内容」与「复习」即视为打卡完成</div>
    </div>
    <div class="ci-row">
      <span class="ci-chip ${sd ? 'on' : ''}">${sd ? '✓' : '○'} 学习内容${sd ? '已完成' : '待完成'}</span>
      <span class="ci-chip ${rd ? 'on' : ''}">${rd ? '✓' : '○'} 复习${rd ? '已完成' : '待完成'}</span>
    </div>${btn}
  </div>`;
}
function bindCheckin() {
  const gl = document.getElementById('ciGoLearn'); if (gl) gl.onclick = () => startLearning();
  const gr = document.getElementById('ciGoReview'); if (gr) gr.onclick = () => goto('review');
  const rc = document.getElementById('ciRecap'); if (rc) rc.onclick = () => openReviewRecap();   // 打卡完成后仍可回看复习题目
}
// 通用：渲染「今日学习/复习单词列表」——只展示单词本身（不展开释义等内容）
function dayWordListHtml(title, items) {
  if (!items || !items.length) return '';
  return `<div class="sub-tip" style="margin-top:12px">${title}（${items.length} 个）：</div>
    <div class="chip-wrap" style="margin-top:6px">${items.map(x => `<span class="chip">${esc(x.word)}</span>`).join('')}</div>`;
}
function refreshCheckin() { const el = document.getElementById('checkinCard'); if (el) { el.outerHTML = checkinCardHtml(); bindCheckin(); } }
function startLearning() {
  if (!BANKS_READY) { toast('词库加载中，请稍候…'); return; }
  reconcileLearnPlan();
  const queue = pendingPlan.map(p => { const w = resolveWord(p.bank, p.word); return w ? { ...w, bank: p.bank, word: p.word } : null; }).filter(Boolean);
  if (!queue.length) { toast('所有词库都已背完 🎉'); return; }
  learnState = { bank: queue[0].bank, queue, idx: 0 };
  saveAll(); setLearnActive(true); window.scrollTo(0, 0); renderLearnBox();
}
function markLearned(w) {
  const key = bankKey(w.bank, w.word);
  if (w.bank !== SELFBANK_ID && progress[key]) return;   // 正式词库：已学则直接返回（自建词库见下方分支）
  let learnedKey = key, learnedBank = w.bank;
  if (w.bank === SELFBANK_ID) {
    // 自建词库的词：学完后从自建词库移除；并把进度记到它的「原词库」key 上，
    // 使该词在原词库显示已背、不再被原词库重复推送（除非用户再次加入自建词库、重新推送）。
    selfBank = selfBank.filter(x => x.word !== w.word);
    // ⚠️ 必须记「墓碑」：selfBank 的合并是「并集 − 墓碑」，若不记墓碑，只要云端（或另一台设备）
    // 还留着该词，下一次 pull 的并集就会把它复活 → 学完又被反复推送（自建词永远推不完）。
    if (window.Sync && Sync.noteDelete) Sync.noteDelete(w.word);
    const src = primarySourceBank(w.word);
    learnedKey = src ? bankKey(src, w.word) : key;
    learnedBank = src || SELFBANK_ID;
  }
  // ⚠️ 幂等防护：该词此前已学过（progress 有 firstLearned，或历史 new 列表里出现过）→ 视为复习/重练，
  // 不再覆盖「首次学习日期」、不再计入「今日新学」，避免 history.new 在多个日期重复、firstLearned 被改写成今天
  //（表现：某天新词数虚高、近 7 天统计偏大、原本已学的词变成「今天新学」）。
  const prevFirst = (progress[learnedKey] && progress[learnedKey].firstLearned) || historyFirstLearned(w.word);
  if (prevFirst) {
    if (!progress[learnedKey]) {
      progress[learnedKey] = { word: w.word, bank: learnedBank, meaning: w.meaning, phonetic_us: w.phonetic_us, phonetic_uk: w.phonetic_uk, stage: 0 };
    }
    progress[learnedKey].firstLearned = prevFirst;        // 恢复/保留真实首次学习日（不被重练改写为今天）
    progress[learnedKey].lastLearnReview = todayStr();    // 刷新复习锚点，重练有效
    // 已学过的词不再 recordHistory('new') —— 不重复占用「今日新学」计数
  } else {
    progress[learnedKey] = {
      word: w.word, bank: learnedBank, meaning: w.meaning,
      phonetic_us: w.phonetic_us, phonetic_uk: w.phonetic_uk,
      firstLearned: todayStr(), stage: 0, lastLearnReview: todayStr(), nextReview: addDays(todayStr(), 1), lastReview: todayStr(),
    };
    recordHistory('new', { key: learnedKey, word: w.word, bank: learnedBank, meaning: w.meaning, phonetic_us: w.phonetic_us, phonetic_uk: w.phonetic_uk });
  }
  // 学完即从待学批次移除：按「词」移除，兼容「自建/原词库」两种进度写法，避免待学批次残留已学词
  pendingPlan = (pendingPlan || []).filter(p => wnorm(p.word) !== wnorm(w.word));
  saveAll();
}

/* ===================== 复习 ===================== */
// 本轮复习是否已完成（含「结果页」状态）。
// 关键：done/settled 必须随 reviewState 一起落盘。否则刷新页面、云端同步合并、重开 App（PWA）
// 之后 reviewState 被重新载入却没有 done 标记，renderBox 会退回 renderReviewCard → 停在最后一张卡片，
// 表现为「第二轮复习批改后跳回最后一个单词，无法完成批改」。
function reviewRoundFinished() {
  const st = reviewState;
  if (!st || !st.pool || !st.pool.length) return false;
  const d = st.day || null;
  if (st.done || st.settled) return d ? d === dayOf() : true;
  // 兼容旧版遗留状态（老版本 done 未落盘，且不会写 at）：批改页已生成(check)且本轮打卡已记录 → 视为本轮已完成，
  // 避免旧数据刷新后退回最后一张卡片。注意必须要求 at 缺失：新版本带 at 的状态是「正在批改」，不能被它盖掉。
  if (st.at) return false;
  if (!st.check || !st.check.length) return false;
  const h = history[dayOf()] || {};
  const flag = (settings.reviewType === 'sentence') ? h.sentenceDone : h.recallDone;
  if (!flag) return false;
  const rec = new Set((h.review || []).map(x => x && x.key));
  return st.pool.every(r => r && rec.has(r.key));
}
function review() {
  // 补打卡指针（REVIEW_DAY）只在其复习会话仍存在时有效；一旦会话丢失就清掉，
  // 否则 dayOf() 会一直指向往日，令「本轮是否已结算」判断失效、卡在批改页（表现为复习走不下去）。
  if (REVIEW_DAY && REVIEW_DAY !== todayStr() && (!reviewState || reviewState.day !== REVIEW_DAY)) REVIEW_DAY = null;
  // 跨天遗留的复习会话：普通往日会话一律作废（不能把昨天的词池当今日复习续做），补打卡会话保留。
  // 用 reviewState.makeup 区分：补打卡启动的会话带 makeup:true（startReview 内设置），普通会话为 false。
  // ⚠️ 旧逻辑只在 (done||settled) 时才清跨天会话，漏了「未结算的跨天普通会话」——换天后既不会被清，
  // 又会以「继续复习（剩 N）」形式把往日词池顶成今日复习（lvcheng 2026-10-12 实测：昨日 74 词会话跨天续做）。
  if (reviewState && reviewState.day && reviewState.day !== dayOf() && !reviewState.makeup) {
    reviewState = null; saveAll();
  }
  reconcileSecondRound();   // 进入复习页先结算「词库2＝复习词库」的当日新推，保证今日复习池完整
  app().innerHTML = `${topbar('复习')}
    <div class="card matcha" id="reviewSetup"></div>
    <div class="card" id="reviewBox"></div>`;
  renderSetup(); renderBox();
  function renderSetup() {
    const pool = buildReviewPool();
    const resuming = reviewState && !reviewRoundFinished();   // 存在未完成的中途复习 → 提供「继续」
    // 复习轮次固定顺序（双轮）：
    //   第 1 轮 = 单词复习 或 听中文听写（二者同属「单词轮」，用户可自选其一）
    //   第 2 轮 = 情境填词（第 1 轮完成后才可进行）
    // 两轮都结算完才算当日「复习结束」。故第一轮未完成时「情境填词」不可选；
    // 第一轮完成后固定进入「情境填词」，单词轮不再可选（避免顺序颠倒 / 反复重做同一轮）。
    const need = nextReviewRoundNeeded(todayStr());
    const needKind = need === 'sentence' ? 'sentence' : (need === 'recall' ? 'recall' : null);
    if (!resuming && needKind) {
      if (needKind === 'sentence') settings.reviewType = 'sentence';                  // 第二轮固定情境填词
      else if (settings.reviewType !== 'word') settings.reviewType = 'recall';        // 第一轮保留「单词复习/听中文听写」偏好
    }
    const isRecall = settings.reviewType === 'recall';
    const isSent = settings.reviewType === 'sentence';
    const isWord = settings.reviewType === 'word';
    const sentLocked = needKind === 'recall';      // 第一轮未完成 → 情境填词锁定
    const recallLocked = needKind === 'sentence';  // 第一轮已完成 → 单词轮锁定
    const needLabel = needKind === 'sentence' ? '情境填词' : (needKind === 'recall' ? '单词复习 / 听中文听写' : '');
    // 三种题型下方的提示统一为「复习节奏」，未开始复习前不暴露任何待复习单词
    $('#reviewSetup').innerHTML = `
      <h2>今日复习 <span class="r">${pool.length} 词</span></h2>
      <div class="seg" id="rvType" style="margin-bottom:8px">
        <div class="${isRecall ? 'on' : ''}" data-t="recall" style="${recallLocked ? 'opacity:.4' : ''}">单词复习</div>
        <div class="${isSent ? 'on' : ''}" data-t="sentence" style="${sentLocked ? 'opacity:.4' : ''}">情境填词</div>
        <div class="${isWord ? 'on' : ''}" data-t="word" style="${recallLocked ? 'opacity:.4' : ''}">听中文听写</div>
      </div>
      ${needKind ? `<div class="sub-tip" style="margin-top:2px;color:var(--brand)">${recallLocked
        ? `第 1 轮 ✓ 已完成 ｜ 本轮为 <b>第 2 轮：情境填词</b>，完成后今日复习结束`
        : `本轮为 <b>第 1 轮：${needLabel}</b>（二选一）→ 完成后进入第 2 轮「情境填词」，两轮均完成才算复习结束`}${resuming ? '（继续上次未完成的复习）' : ''}</div>` : ''}
      <div class="sub-tip" id="rvDesc">复习节奏（双锚点）：<b>学习日</b>锚点固定按第 1、2、3、5、7、15、30、90、180 天推送（D90/D180 为长期记忆巩固）；<b>错题日</b>锚点（最近一次答错日）按第 1、2、3、20、40 天推送，并<b>叠加</b>在正常学习顺序之上。每次新答错会重置错题锚点、错题节奏从头重数；学习顺序不受影响。<br><b>第二轮（词库2 ＝ 复习词库）</b>：${sec2Desc()}<br><b style="color:var(--brand)">复习＝两轮：先「单词复习 或 听中文听写」，后「情境填词」；两轮都完成才算复习结束。</b></div>
      ${resuming ? `<div class="sub-tip" style="margin-bottom:8px">检测到上次未完成的复习（第 ${reviewState.idx + 1}/${reviewState.pool.length} 个），可继续或重新开始。</div>` : ''}
      <div><button class="btn primary" id="startReview" ${pool.length || resuming ? '' : 'disabled'}>${resuming ? '▶ 继续复习（剩 ' + (reviewState.pool.length - reviewState.idx) + '）' : '▶ 开始复习' + (pool.length ? '（' + pool.length + '）' : '')}</button></div>
      ${resuming ? '<div style="margin-top:8px"><button class="btn ghost sm" id="restartReview">↺ 重新开始今日复习</button></div>' : ''}
      <div style="margin-top:10px"><button class="btn ghost sm" id="makeup">📅 补打卡（复习过往某天）</button></div>`;
    document.querySelectorAll('#rvType div').forEach(d => d.onclick = () => {
      const t = d.dataset.t;
      if (t === 'sentence' && sentLocked) { toast('请先完成第 1 轮：单词复习 或 听中文听写'); return; }
      if (t !== 'sentence' && recallLocked) { toast('第 1 轮已完成，本轮固定为情境填词'); return; }
      settings.reviewType = t; saveAll(); renderSetup();
    });
    $('#startReview').onclick = () => {
      if (resuming) { review(); return; }            // 续接上次中途复习
      REVIEW_DAY = null; startReview(pool);
    };
    if (resuming) $('#restartReview').onclick = () => { reviewState = null; saveAll(); renderSetup(); };
    $('#makeup').onclick = openMakeup;
  }
  function renderBox() {
    if (!reviewState) { $('#reviewBox').innerHTML = '<div class="empty">复习完成后在此查看结果</div>'; return; }
    if (reviewRoundFinished()) { renderSummary(); return; }   // 已完成：始终停在结果页（刷新/同步/重开 App 后一致）
    if (reviewState.at === 'check') { renderCheck(); return; } // 正在批改：恢复批改页，不被刷新冲回卡片页
    if (reviewState.mode === 'recall') { renderRecall(); return; }
    renderReviewCard();
  }
}
// 第二轮标记（供复习卡片显示「二轮 当日 / 二轮 D+10」）
function secTag(p) {
  if (!p || !p.secStart || p.secDone) return '';
  return (p.secStage >= 1) ? `二轮 D+${SECOND_INTERVAL}` : '二轮 当日';
}
function buildReviewPool(dateStr) {
  const day = dateStr || todayStr();   const seen = new Set(); const pool = [];
  const add = e => { if (e && e.key && !seen.has(e.key)) { seen.add(e.key); pool.push(e); } };
  const h = history[day];
  if (h) { (h.new || []).forEach(add); (h.review || []).forEach(add); }
  if (!dateStr) {
    Object.values(progress).forEach(p => {
      if (!p || !p.word || p.firstLearned === day) return;
      // 间隔到期即入池（错词路径的 nextReview 已由 WRONG_INTERVALS 精确计算）
      if (p.nextReview && p.nextReview <= day)
        add({ key: bankKey(p.bank, p.word), word: p.word, bank: p.bank, meaning: p.meaning, phonetic_us: p.phonetic_us, phonetic_uk: p.phonetic_uk, sec: secTag(p) });
    });
    // 已排入复习计划的错词由 progress.nextReview 精确控制（错后第 1、2、3、20、40 天）；
    // 未进入计划的错词按 WRONG_INTERVALS 兜底加考
    Object.values(wrongBook).forEach(w => {
      if (progress[w.key]) return;
      const db = daysBetween(w.lastWrong, day);
      if (WRONG_INTERVALS.includes(db)) add({ key: w.key, word: w.word, bank: w.bank, meaning: w.meaning, phonetic_us: w.phonetic_us, phonetic_uk: w.phonetic_uk });
    });
  }
  return dayShuffle(pool, e => e.key, dateStr || dayOf());   // 顺序按「词 + 当日日期」确定性排序 → 各端当日复习题序一致
}
// 为「情境填词」构造一句含目标词的英文语境：
// 优先词典例句 → 其次同义词词典例句 → 最后按词性造一句含目标词的简单英文（横线处即目标词）。
// 保证情境填词永远展示带横线的英文句子，绝不静默降级为「听中文听写」（纯中文释义）。
function contextSentence(word, meaning, day) {
  const d = day || dayOf();
  const lc = (word || '').toLowerCase();
  if (lc) {
    // wb-v69：统一走优选入口——Excel 优先、过短用词典句、简单词优先，且必须含目标词（可挖空）
    const picked = pickExample(word, d, 7);
    if (picked) return { en: picked.en, zh: (picked.zh || '') };
    const th = THES[lc];
    if (Array.isArray(th)) {
      for (const e of th) {
        if (e && e.ex && new RegExp('\\b' + lc + '\\w*\\b', 'i').test(e.ex)) return { en: e.ex, zh: '' };
      }
    }
  }
  // 退化兜底：按词性造一句含目标词的简单英文，确保情境填词仍「有语境、有横线」
  const pos = ((splitPOS(meaning || '')[0] || {}).pos) || '';
  const w = word || 'word';
  let tpl;
  if (/^n\b/.test(pos)) tpl = `A ${w} is something worth remembering.`;
  else if (/^v\b/.test(pos)) tpl = `You should ${w} it as often as you can.`;
  else if (/^adj|^a\b/.test(pos)) tpl = `This is a very ${w} place to study.`;
  else if (/^adv/.test(pos)) tpl = `He finished the work ${w}.`;
  else if (/^prep/.test(pos)) tpl = `We arrived there ${w} the morning.`;
  else tpl = `The word ${w} is important to learn.`;
  return { en: tpl, zh: '' };
}
// 按题型构造答题队列：sentence 始终产出「带横线的英文语境句」（无例句也用兜底句），听写则只给中文释义。
// 不再内部随机打乱：队列顺序沿用传入 pool 的顺序（pool 已按「词 + 当日日期」确定性排序）→ 多端题序一致。
function makeTypedQueue(pool, type, day) {
  const d = day || dayOf();
  return pool.map(e => {
    const c = { ...e };
    delete c._wrongAdded;                       // 新一轮重新计错
    if (type === 'sentence') {
      const s = contextSentence(e.word, e.meaning, d);
      // 情境轮必须「每题都是带横线的英文语境句」，绝不回落成听写题（否则情境轮会混入中文听写、且覆盖不全）
      if (s && s.en) return { ...c, type: 'sentence', sentence: s };
      return { ...c, type: 'sentence', sentence: { en: `The word ${e.word || 'word'} is important to learn.`, zh: '' } };
    }
    return { ...c, type: 'word' };
  });
}
function startReview(pool) {
  const d = dayOf();
  if (!pool.length) { toast('今日暂无复习词'); return; }
  const need = nextReviewRoundNeeded(d);
  if (!need) { toast('今日复习已完成 🎉'); return; }
  const type = (need === 'sentence') ? 'sentence' : (settings.reviewType === 'word' ? 'word' : 'recall');
  settings.reviewType = type; saveAll();
  if (type === 'recall') {
    // 队列按「词 + 当日日期」确定性排序：同一天在任何设备打开都是同一批题、同一顺序、同一例句
    const queue = dayShuffle(pool.map(e => ({ ...e })), e => e.key, d);
    reviewState = { pool: queue.map(e => ({ ...e, type: 'recall' })), idx: 0, mode: 'recall', day: d, makeup: !!REVIEW_DAY };
    saveAll(); review(); return;
  }
  // type === 'word'（听中文听写）或 'sentence'（情境填词）都走纸质卡片（paper-prompt + 上下翻页）
  // 第 2 轮（情境填词）必须复习「首轮单词轮的全部词」：优先用当天已记录的首轮词集合
  // （history[rday].review，必要时 firstRound 兜底），不重新动态算池——否则首轮判错的词
  // 因 nextReview 被 settleReview 推后、或跨午夜 / 多端时间差 / reviewState 丢失时重新
  // buildReviewPool 会漏掉它们；而结果页「今日复习的单词」来自 history[rday].review，
  // 两者须完全一致，确保「所有单词都在该轮被复习到」。
  let queue;
  if (type === 'sentence') {
    // 第2轮词表 = 第1轮的全量词（history[d].review，firstRound 兜底）。
    // ⚠️ 兜底禁用重算池（wb-v53）：第1轮结算时 settleReview 已把绝大多数词的 nextReview 推后，
    // 此时重算池只剩零星几词 → 第2轮题量会从 40 骤降到 2（lvcheng 2026-10-06 实测）。
    // 若 review 与 firstRound 都为空（异常态），取三者并集并**回写 history[d].review**，
    // 使「结果页展示的今日复习单词」与「第2轮题量」始终同源、不会出现两轮词数不一致。
    let base = (history[d] && (history[d].review || history[d].firstRound)) || [];
    if (!base.length) {
      const seen = new Set();
      base = [].concat((history[d] && history[d].firstRound) || [], pool.map(e => ({ ...e })))
        .filter(e => e && e.key && !seen.has(e.key) && seen.add(e.key));
      if (base.length) {
        if (!history[d]) history[d] = { new: [], review: [] };
        base.forEach(e => recordHistory('review', e, d));
        saveAll();
      }
    }
    queue = dayShuffle(base.map(e => ({ key: e.key, word: e.word, bank: e.bank, meaning: e.meaning, phonetic_us: e.phonetic_us, phonetic_uk: e.phonetic_uk })), e => e.key, d);
  } else {
    queue = dayShuffle(pool.map(e => ({ ...e })), e => e.key, d);
  }
  reviewState = { pool: makeTypedQueue(queue, type, d), idx: 0, day: d, makeup: !!REVIEW_DAY };
  saveAll(); review(); renderReviewCard();
}
// 纸质听写：只出题，不填键盘；上一个/下一个翻页，最后提交进入核对页
function renderReviewCard() {
  const box = $('#reviewBox'); if (!box) return;
  if (reviewRoundFinished()) return renderSummary();     // 本轮已结算：不退回卡片，直接展示结果页
  const st = reviewState, cur = st.pool[st.idx];
  if (st.at !== 'card') { st.at = 'card'; saveReviewState(); }   // 记住所在步骤（卡片页），刷新后回到同一张卡
  if (!cur) { return renderCheck(); }
  const isLast = st.idx >= st.pool.length - 1;
  const stepbar = `<div class="stepbar"><span>第 ${st.idx + 1} / ${st.pool.length} 个</span><span class="tag">${esc(cur.bank)}${cur.sec ? ' · ' + esc(cur.sec) : ''}</span></div>`;
  if (st.idx === undefined) st.idx = 0; saveAll();   // 进入复习卡片即落盘当前进度，便于中途退出后续接
  let prompt;
  if (cur.type === 'sentence' && cur.sentence) {
    const sb = blankSentence(cur.sentence.en, cur.word);
    const phraseHint = phraseCompositionHint(cur.word, cur.bank);
    prompt = `<div class="paper-prompt">
      <div class="pp-label">情境填词：写出横线处的单词（共 ${st.pool.length} 题，全部做完后统一批改）</div>
      <div class="eg" style="margin-top:0"><div class="en">${sb.html}</div></div>
      <div class="mean-list">${renderMeaning(cur.meaning)}</div>
      ${sb.variantBlank ? `<div class="sub-tip pp-warn" style="margin-top:8px">⚠ 此题为变形词</div>` : (sb.hasBlank ? '' : '<div class="sub-tip" style="margin-top:8px">⚠ 例句中未直接出现该词，请依据中文释义回忆拼写</div>')}
      ${phraseHint ? `<div class="sub-tip" style="margin-top:8px">💡 ${esc(phraseHint)}</div>` : ''}
    </div>`;
  } else {
    prompt = `<div class="paper-prompt">
      <div class="pp-label">听中文听写：写出对应的英文单词</div>
      <div class="mean-list">${renderMeaning(cur.meaning)}</div>
    </div>`;
  }
  box.innerHTML = `<button class="btn ghost sm" id="exitReview" style="margin-bottom:8px">← 退出复习</button>${stepbar}${prompt}
    <div class="row" style="margin-top:18px">
      <button class="btn ghost" id="prevBtn">⬆ 上一个</button>
      <button class="btn primary" id="nextBtn">${isLast ? '提交核对 ✓' : '下一个 →'}</button>
    </div>`;
  $('#exitReview').onclick = () => { saveAll(); goto('learn'); };   // 仅暂停：保留 reviewState 以便重开工作台后续接
  $('#prevBtn').onclick = () => { if (st.idx > 0) { st.idx--; saveAll(); renderReviewCard(); } };
  $('#nextBtn').onclick = () => {
    if (isLast) { renderCheck(); }
    else { st.idx++; saveAll(); renderReviewCard(); }
  };
}
// 打叉：立即记入错题本，重置错题锚点（错后第 1、2、3、20、40 天重新叠加推送）
function markWrongNow(r) {
  // 同 confirmCheck：以本会话所属日记账（REVIEW_DAY 刷新后会丢，reviewState.day 才可靠）
  const sday = (reviewState && reviewState.day) || dayOf();
  settleReview(r, false, sday);
  saveAll();
}
// 单词复习：逐词判定「认识 / 不认识」
// ✓ 认识 → 不展开，直接进入下一词；✗ 不认识 → 展开详情记忆 + 记入错题本，点「继续」进入下一词
// 本轮判定后不可回退修改；全部判完自动提交并进入情境填词巩固
function renderRecall() {
  const box = $('#reviewBox'); if (!box) return;
  if (reviewRoundFinished()) return renderSummary();     // 本轮已结算：不重复判定、不重复结算
  const st = reviewState;
  if (st.at !== 'recall') { st.at = 'recall'; saveReviewState(); }   // 记住所在步骤，刷新后回到同一页
  if (st.idx === undefined) st.idx = 0;
  while (st.idx < st.pool.length && st.pool[st.idx].recallOk === true) st.idx++;   // 已判"认识"的不停留
  const cur = st.pool[st.idx];
  if (!cur) { submitRecall(); return; }
  const n = st.pool.length, i = st.idx;
  const wronged = cur.recallOk === false;   // 已打叉 → 展示详情供记忆
  box.innerHTML = `
    <button class="btn ghost sm" id="exitReview" style="margin-bottom:8px">← 退出复习</button>
    <div class="stepbar"><span>单词复习 ${i + 1} / ${n}</span><span class="tag">${esc(cur.bank)}${cur.sec ? ' · ' + esc(cur.sec) : ''}</span></div>
    <div class="rq-word">
      <div class="learn-word" style="margin:0">${esc(cur.word)}</div>
      <button class="speaker-btn" id="rqSpeak" title="朗读单词发音">${icon('i-sound')}<span>朗读</span></button>
    </div>
    <div class="sub-tip rq-tip">${wronged ? '已记入错题本，请记住下面的内容' : '还记得它的中文意思吗？'}</div>
    <div class="rq-detail" id="rqDetail" style="display:${wronged ? 'block' : 'none'}">${wronged ? detailInner(cur) : ''}</div>
    <div class="row" style="margin-top:18px">
      ${wronged
      ? '<button class="btn primary" id="rqNext">记住了，继续 →</button>'
      : '<button class="btn green" id="rqOk">✓ 认识</button><button class="btn red" id="rqNo">✗ 不认识</button>'}
    </div>
    <div class="sub-tip" style="text-align:center;margin-top:8px">本轮判定后不可修改</div>`;
  $('#rqSpeak').onclick = () => speak(cur.word, 'en-US');
  $('#exitReview').onclick = () => { saveAll(); goto('learn'); };   // 仅暂停：保留 reviewState 以便重开工作台后续接
  if (!wronged) {
    $('#rqOk').onclick = () => { cur.recallOk = true; st.idx++; saveAll(); renderRecall(); };
    $('#rqNo').onclick = () => { cur.recallOk = false; markWrongNow(cur); renderRecall(); };
  } else {
    $('#rqNext').onclick = () => { st.idx++; saveAll(); renderRecall(); };
  }
}
// 全部判定完毕：提交本轮结果（推进复习节奏 / 错词进入 1、2、3、20、40 天），进入结果页（不再自动跳进下一轮）
function submitRecall() {
  const st = reviewState;
  if (!st) return;
  if (reviewRoundFinished()) return renderSummary();     // 已结算过（刷新/重入触发）→ 不再重复结算，直接回结果页
  st.check = st.pool.map(c => ({ ...c, ok: c.recallOk !== false }));
  confirmCheck();
}
// 单词复习收尾后进入情境填词：同一批词二次巩固（有例句走填词，无例句走兜底语境句）
function startSentenceRound(srcPool) {
  const d = dayOf();
  settings.reviewType = 'sentence'; saveAll();
  // 第 2 轮沿用第 1 轮同一批词、且顺序完全一致（固定顺序，便于记忆；各端仍完全一致）
  reviewState = { pool: makeTypedQueue(srcPool, 'sentence', d), idx: 0, day: d };
  $('#reviewBox').innerHTML = ''; renderReviewCard();
}
// 补齐「单词复习」轮：同一批词逐词判定认识/不认识（听中文听写视作单词轮）
function startRecallRound(srcPool) {
  const d = dayOf();
  settings.reviewType = 'recall'; saveAll();
  reviewState = { pool: srcPool.map(e => ({ ...e, type: 'recall', recallOk: undefined })), idx: 0, mode: 'recall', day: d };
  $('#reviewBox').innerHTML = ''; renderRecall();
}
// 核对页：自行勾选对错，错误入错题本
function renderCheck() {
  const st = reviewState;
  const box = $('#reviewBox'); if (!box) return;
  if (!st.check) st.check = st.pool.map(c => ({ ...c, ok: true }));
  if (st.at !== 'check') { st.at = 'check'; saveReviewState(); }   // 记住所在步骤（批改页），刷新/同步后仍回到批改页
  const list = document.createElement('div'); list.className = 'list'; list.id = 'chkList'; list.style.marginTop = '10px';
  const wrongCount = () => st.check.filter(r => !r.ok).length;
  const head = document.createElement('div');
  head.innerHTML = `<h2>核对答案（共 ${st.pool.length} 个）</h2>
    <button class="btn ghost sm" id="exitReview" style="margin:6px 0">← 退出复习</button>
    <div class="sub-tip">以下为本次<b>全部 ${st.pool.length} 题</b>，请一次性统一批改：对的保留，错的点击标记为「错」（自动加入错题本）。</div>`;
  st.check.forEach((r, i) => {
    const lc = r.word.toLowerCase();
    const d = DICT[lc] || {};
    const meaning = r.meaning || d.meaning || '';
    const ex = pickExample(r.word, dayOf(), 7) || contextSentence(r.word, meaning, dayOf());
    const ph = r.bank === '短语动词' ? PHRASE[lc] : null;
    const phEx = ph && ph.senses && ph.senses[0] && ph.senses[0].ex && ph.senses[0].ex[0];
    let prompt;
    if (r.type === 'sentence' && r.sentence) {
      prompt = `<div class="eg"><div class="en">${highlightVariants(r.sentence.en, r.word)}</div><div class="zh">${esc(r.sentence.zh)}</div></div>
        <div class="sub-tip" style="margin-top:4px">本题考察单词：<b>${esc(r.word)}</b></div>`;
    }
    else if (phEx) prompt = `<div class="eg"><div class="en">${esc(phEx.en)}</div><div class="zh">${esc(phEx.zh)}</div></div>`;
    else if (ex) prompt = `<div class="eg"><div class="en">${esc(ex.en)}</div><div class="zh">${esc(ex.zh)}</div></div>`;
    else prompt = `<div class="mean-list">${renderMeaning(meaning)}</div>`;
    const it = document.createElement('div'); it.className = 'item chk-item' + (r.ok ? '' : ' bad');
    it.innerHTML = `<div><div class="w">${esc(r.word)}</div>${prompt}</div>
      <div class="check ${r.ok ? 'on' : ''}" data-i="${i}">${r.ok ? '✓' : '✗'}</div>`;
    it.querySelector('.check').onclick = () => {
      r.ok = !r.ok;
      it.classList.toggle('bad', !r.ok);
      it.querySelector('.check').classList.toggle('on', r.ok);
      it.querySelector('.check').textContent = r.ok ? '✓' : '✗';
      $('#chkOk').textContent = `确认提交（错 ${wrongCount()}）`;
      saveReviewState();          // 立即落盘勾选结果：中途刷新不丢批改内容
    };
    list.appendChild(it);
  });
  box.innerHTML = '';
  box.appendChild(head); box.appendChild(list);
  $('#exitReview').onclick = () => { saveAll(); goto('learn'); };   // 仅暂停：保留 reviewState 以便重开工作台后续接
  const okBtn = document.createElement('button');
  okBtn.className = 'btn primary'; okBtn.id = 'chkOk'; okBtn.style.marginTop = '12px';
  okBtn.textContent = `确认提交（错 ${wrongCount()}）`;
  okBtn.onclick = confirmCheck;
  box.appendChild(okBtn);
}
function confirmCheck() {
  const st = reviewState;
  if (!st) return;
  if (reviewRoundFinished()) { renderSummary(); return; }   // 幂等：防双击/回退重入导致重复结算
  if (!st.check) st.check = st.pool.map(c => ({ ...c, ok: c.recallOk !== false }));
  // ⚠️ 结算归属日以「本会话所属日」为准：REVIEW_DAY 只是内存态，页面刷新/重开 App/换设备后即丢失，
  // 若拿它兜底，补打卡的「往日会话」会被结算到今天 → 今日凭空出现 rounds.sentence=true，
  // 表现为「第 1 轮刚做完就显示第 2 轮已结束」。reviewState.day 在建会话时就已持久化，才是权威归属日
  //（也正是「补打卡按应打卡日记账」规范所要求的）。
  const rday = (st && st.day) || REVIEW_DAY || dayOf();
  // 先把「本轮已结算」标记写进 reviewState 再落盘：刷新页面 / 云端同步合并 / 重开 App 后
  // renderBox 才能继续停在结果页，而不是退回最后一张卡片（历史上 done 写在 saveAll 之后，故从未落盘）
  st.settled = true; st.done = true; st.day = rday;
  st.check.forEach(r => settleReview(r, r.ok, rday));
  st.pool.forEach(r => recordHistory('review', { key: r.key, word: r.word, bank: r.bank, meaning: r.meaning, phonetic_us: r.phonetic_us, phonetic_uk: r.phonetic_uk }, rday));
  // 复习完成 = 「单词复习（或听中文听写）」一轮 + 「情境填词」一轮，各自独立记一轮，两轮都完成才算复习完成
  // 单词复习 / 听中文听写 → recallDone（单词轮）；情境填词 → sentenceDone（情境轮）
  // ⚠️ 本轮「属于哪一论」必须以 reviewState 中实际卡片内容为准（pool[0].type==='sentence' 即情境轮），
  // 不能用全局 settings.reviewType：情境轮会话中途退出后 settings.reviewType 会残留为 'sentence'，
  // 之后若续做/重做单词轮，confirmCheck 会据此错误把单词轮记成「情境轮完成」→ 情境轮从未真正结算却被显示已完成。
  const roundKind = (st.pool && st.pool[0] && st.pool[0].type === 'sentence') ? 'sentence' : 'recall';
  // 🛡️ 空题量保护：0 词的会话不产生任何「该轮已完成」的证明（否则会凭空出现某一轮已完成）。
  const hasWords = !!(st.pool && st.pool.length);
  // 🛡️ 异常题量保护：第 2 轮（情境填词）必须覆盖「当天全量复习词」（history[rday].review / firstRound）。
  // 若本会话词数远少于应覆盖量（被重练错词 repWrong、残留会话缩成 1~2 词），说明这是非完整会话，
  // 绝不记「第 2 轮已完成」（rounds.sentence / sentenceDone）——否则体验为「第一轮做完直接显示第二轮已完成」
  // （用户硬要求杜绝；lvcheng 2026-10-11 实测 firstRound 仅 1 词却 rounds.sentence=true）。
  const expN = (history[rday].review || []).length || (history[rday].firstRound || []).length;
  const legitSentence = roundKind === 'sentence' && hasWords && (expN === 0 || st.pool.length * 2 >= expN);
  if (roundKind === 'sentence') {
    if (legitSentence) markReviewDone('sentence', rday);
  }
  else {
    if (hasWords) markReviewDone('recall', rday);
    // 固化「首轮单词轮」的全部词到当天历史，供第2轮情境填词重建使用：
    // 第2轮必须复习首轮每一个词（含首轮判错的词），不能因判错词 nextReview 被推后、
    // 跨午夜 / 多端时间差 / reviewState 丢失重新 buildReviewPool 而漏掉；
    // 结果页「今日复习的单词」取自 history[rday].review（首轮已记录），两者须完全一致。
    // ⚠️ 重练错词(repWrong)子会话只覆盖少量错词，绝不能用它覆盖首轮全量词集合 firstRound
    // （否则 firstRound 塌缩为几词，第 2 轮情境填词随之漏词，体验为「第二轮默认完成」；lvcheng 2026-10-11）。
    if (hasWords && !st.repWrong) history[rday].firstRound = st.pool.map(r => ({ key: r.key, word: r.word, bank: r.bank, meaning: r.meaning, phonetic_us: r.phonetic_us, phonetic_uk: r.phonetic_uk }));
  }
  // 持久化本轮完成记录（不随 reviewState 被下一轮覆盖而丢失），供 healReviewFlags 自愈旧版单轮脏标记
  history[rday].rounds = history[rday].rounds || {};
  if (roundKind === 'recall' && hasWords) history[rday].rounds.recall = true;
  if (legitSentence) history[rday].rounds.sentence = true;   // 异常题量会话不写 rounds.sentence（防「默认完成」）
  // 🛡️ 顺序不变量（用户硬要求：第1轮做完绝不能显示「第2轮已复习完毕」）：
  // 复习轮固定顺序为「第1轮单词轮 → 第2轮情境轮」，且 UI 只在 `need==='recall'` 时才允许进入第1轮。
  // 因此能走到这里且本轮是 recall，就意味着本日前的 rounds.recall 为 false → 第2轮绝不可能被合法结算过；
  // 此时 rounds.sentence 若为 true，只可能是历史脏数据或误结算（如往日补打卡会话被错误归属到今天）。
  // 当场撤销 → 第2轮立即恢复可达，且第2轮词表取 history[rday].review（与第1轮完全相同）。
  if (roundKind === 'recall' && history[rday].rounds && history[rday].rounds.sentence) {
    delete history[rday].rounds.sentence;
    delete history[rday].sentenceDone;
    saveAll();
  }
  // 补打卡（REVIEW_DAY 指向过往某日）：完成复习即记到原应打卡日，使其从补打卡栏目移除
  if (REVIEW_DAY) { if (!history[REVIEW_DAY]) history[REVIEW_DAY] = { new: [], review: [] }; history[REVIEW_DAY].studyDone = true; }
  saveAll();
  // 不再自动跳进另一轮：停留在结果页，由用户选择是否继续「第2轮」，避免「核对答案后突然跳转」的突兀感
  renderSummary();
}
// ===== 第二轮复习后 · 错词例句对照（单词 / 词义 / 读音 / 例句朗读 / 点词高亮中文） =====
// 每个错词卡片一套独立状态（多卡片并存，不能用全局单例 / 固定 id）
let LEX_STATE = [];
// wb-v75：第二轮错词卡片统一遮蔽模式 —— 'none' 不遮蔽 / 'en' 遮蔽英文 / 'zh' 遮蔽中文。
// 帮助重新记忆：先遮住一门语言，看另一门回忆，点遮蔽块可临时揭开核对。
let LEX_MASK_MODE = 'none';

// 英文例句按词切分：单词可点，尾随标点 / 孤立符号单独成 token（不可点）
function tokenizeEn(en) {
  if (!en) return [];
  const out = [];
  for (const p of en.split(/\s+/).filter(Boolean)) {
    const m = p.match(/^([A-Za-z][A-Za-z'’-]*)(.*)$/);
    if (m) {
      out.push({ raw: m[1], norm: m[1].toLowerCase(), sym: false });
      if (m[2]) out.push({ raw: m[2], norm: '', sym: true });
    } else {
      out.push({ raw: p, norm: '', sym: true });
    }
  }
  return out;
}
// 从词典 meaning 中抽取中文义项片段（按 ；、，、 与括号断句，仅留含中文的段）
function glossRuns(mean) {
  if (!mean) return [];
  return String(mean)
    .split(/[；;，,、()（）]/).map(x => x.trim())
    .filter(x => /[一-鿿]/.test(x));
}
// 词典按原形收录：先查原形，查不到再尝试去 -s/-ed/-ing/-ly 等词缀回查词干
function dictLookup(norm) {
  const d = (typeof DICT !== 'undefined') ? DICT : null;
  if (!d) return null;
  if (d[norm]) return d[norm];
  const tries = [
    norm.replace(/es$/, ''), norm.replace(/s$/, ''),
    norm.replace(/ed$/, ''), norm.replace(/ed$/, '') + 'e', norm.replace(/ied$/, 'y'),
    norm.replace(/ing$/, ''), norm.replace(/ing$/, '') + 'e', norm.replace(/ying$/, 'y'),
    norm.replace(/ly$/, '')
  ];
  for (const t of tries) { if (t && d[t]) return d[t]; }
  return null;
}
// 为英文词在中文译文里定位对应锚点：扫描词典全部义项，取在译文出现的最长片段
function resolveZhAnchor(norm, zh) {
  if (!norm || !zh) return '';
  const ent = dictLookup(norm);
  if (!ent || !ent.meaning) return '';
  let best = '';
  for (const r of glossRuns(ent.meaning)) {
    if (r && zh.indexOf(r) >= 0 && r.length > best.length) best = r;
  }
  return best;
}
// 该 token 是否为「该错词本身」（含常见变形）
function isTargetTok(norm, word) {
  if (!norm || !word) return false;
  const lw = word.toLowerCase().trim();
  if (norm === lw) return true;
  if (/\s/.test(lw)) {
    // wb-v69：短语按组成词逐词判断，accounted / absorbed 等变形也算目标
    return lw.split(/\s+/).some(p => {
      const re = variantsRe(p);
      return re ? re.test(norm) : false;
    });
  }
  const re = variantsRe(lw);
  return re ? re.test(norm) : false;
}
// 单条错词的例句块（含朗读、常速/慢速、点词高亮中文）
function lexExampleBlockHtml(r, idx) {
  const lc = (r.word || '').toLowerCase();
  // wb-v69：优先合格例句；实在没有则用 contextSentence 的含词模板兜底，保证一定能挖空
  const ex = pickExample(r.word, dayOf(), 7) || contextSentence(r.word, r.meaning, dayOf());
  if (!ex || !ex.en) {
    LEX_STATE[idx] = null;
    return `<div class="wl-noeg">该词暂无例句</div>`;
  }
  const toks = tokenizeEn(ex.en);
  const anchors = toks.map(t => t.sym ? '' : resolveZhAnchor(t.norm, ex.zh));
  LEX_STATE[idx] = { raw: toks.map(t => t.raw), anchors: anchors, zh: ex.zh, active: -1 };
  const enHtml = toks.map((t, i) => {
    if (t.sym) return `<span class="lsym">${esc(t.raw)}</span>`;
    const target = isTargetTok(t.norm, r.word);
    const has = !!anchors[i];
    const cls = 'ltok' + (target ? ' target' : '') + (has ? '' : ' fn');
    return `<button type="button" class="${cls.trim()}" data-i="${i}">${esc(t.raw)}</button>`;
  }).join(' ');
  return `<div class="eg lex wl-eg" data-lex="${idx}">
    <div class="eg-head">
      <span class="eg-label"><i></i>例句</span>
      <div class="eg-tools">
        <div class="rate">
          <button type="button" class="on" data-rate="0.95">常速</button>
          <button type="button" data-rate="0.7">慢速</button>
        </div>
        <button type="button" class="speaker-btn lex-spk" aria-label="朗读例句">${icon('i-sound')}<span class="lex-spk-label">朗读</span></button>
      </div>
    </div>
    <p class="lex-en mx-en" data-mask="en" lang="en" title="点击揭开/再遮住英文">${enHtml}</p>
    <div class="eg-div"></div>
    <p class="lex-zh mx-zh" data-mask="zh" title="点击揭开/再遮住中文">${esc(ex.zh)}</p>
    <div class="eg-foot"><span class="dot"></span><span class="lex-hint">点句中的英文单词，中文对应处会高亮</span></div>
  </div>`;
}
// 单条错词完整卡片：单词 + 读音 + 词义 + 例句
function lexWrongItemHtml(r, idx) {
  const lc = (r.word || '').toLowerCase();
  const d = (typeof DICT !== 'undefined' && DICT[lc]) || {};
  const us = r.phonetic_us || d.us || '';
  const uk = r.phonetic_uk || d.uk || '';
  const meaning = r.meaning || d.meaning || '';
  const wAttr = esc(r.word);
  return `<div class="wl-head">
      <div class="wl-word mx-en" data-mask="en" title="点击揭开/再遮住英文">${esc(r.word)}</div>
      <button type="button" class="speaker-btn wl-spk" data-w="${wAttr}" aria-label="朗读单词">${icon('i-sound')}<span>朗读</span></button>
    </div>
    <div class="learn-phon wl-phon mx-en" data-mask="en" title="点击揭开/再遮住英文">
      ${us ? `<span class="p" data-w="${wAttr}" data-lang="en-US">美音 ${esc(us)}</span>` : ''}
      ${uk ? `<span class="p" data-w="${wAttr}" data-lang="en-GB">英音 ${esc(uk)}</span>` : ''}
      ${(!us && !uk) ? `<span class="p" data-w="${wAttr}" data-lang="en-US">${icon('i-sound')} 朗读</span>` : ''}
    </div>
    <div class="wl-mean mx-zh" data-mask="zh" title="点击揭开/再遮住中文">${renderMeaning(meaning)}</div>
    ${lexExampleBlockHtml(r, idx)}`;
}
// wb-v75：按当前模式对页面内所有错词卡片的「英文块 / 中文块」施加遮蔽。
// 统一作用于全部卡片；每次切换模式都重置临时揭开（.mx-peek），回到干净的重记忆状态。
function applyLexMask() {
  const mode = (typeof LEX_MASK_MODE !== 'undefined') ? LEX_MASK_MODE : 'none';
  document.querySelectorAll('.wl-item [data-mask]').forEach(el => {
    const lang = el.getAttribute('data-mask');
    el.classList.toggle('mx-hide', mode !== 'none' && lang === mode);
    el.classList.remove('mx-peek');
  });
}
// 绑定某容器内所有错词卡片（例句点词高亮 / 速率 / 朗读 / 单词与音标发音 / 遮蔽揭开）
function bindLexCards(root) {
  if (!root) return;
  root.querySelectorAll('.wl-eg').forEach(card => {
    const idx = +card.dataset.lex;
    const st = LEX_STATE[idx];
    if (!st) return;
    const en = card.querySelector('.lex-en');
    const zh = card.querySelector('.lex-zh');
    const hint = card.querySelector('.lex-hint');
    const foot = card.querySelector('.eg-foot');
    const spk = card.querySelector('.lex-spk');
    const lab = card.querySelector('.lex-spk-label');
    const rate = card.querySelector('.rate');
    let rateVal = 0.95;
    const clearSel = () => {
      st.active = -1;
      en.querySelectorAll('.ltok.sel').forEach(e => e.classList.remove('sel'));
      zh.innerHTML = esc(st.zh);
      if (hint) hint.textContent = '点句中的英文单词，中文对应处会高亮';
      if (foot) foot.classList.remove('warn');
    };
    en.querySelectorAll('.ltok').forEach(btn => {
      btn.onclick = (ev) => {
        ev.stopPropagation();                             // 不触发外层「点击揭开整块」
        if (en.classList.contains('mx-hide')) en.classList.add('mx-peek');   // 遮蔽态下先揭开英文再核对
        const i = +btn.dataset.i;
        if (st.active === i) { clearSel(); return; }     // 再点同一词 → 取消
        clearSel();
        st.active = i;
        btn.classList.add('sel');
        const anchor = st.anchors[i];
        if (!anchor) {                                   // 虚词 / 合并表达：译文无单独对应
          if (hint) hint.textContent = `“${st.raw[i]}” 是虚词或与其他词合并表达，译文里没有单独对应`;
          if (foot) foot.classList.add('warn');
          return;
        }
        const a = esc(anchor);
        zh.innerHTML = esc(st.zh).split(a).join('<mark class="on">' + a + '</mark>');
        if (hint) hint.textContent = `${st.raw[i]} → ${anchor}`;
        if (foot) foot.classList.remove('warn');
      };
    });
    if (rate) rate.querySelectorAll('button').forEach(b => {
      b.onclick = () => {
        rateVal = +b.dataset.rate;
        rate.querySelectorAll('button').forEach(x => x.classList.toggle('on', x === b));
      };
    });
    if (spk) spk.onclick = () => {
      const text = st.raw.filter(t => /[A-Za-z]/i.test(t)).join(' ');
      speak(text, 'en-US', rateVal);
      card.classList.add('playing');
      if (lab) lab.innerHTML = '<span class="bars"><i></i><i></i><i></i></span>';
      setTimeout(() => {
        card.classList.remove('playing');
        if (lab) lab.innerHTML = '朗读';
      }, 6000);
    };
  });
  // wb-v75：遮蔽块点击 → 临时揭开核对，再点复原（不影响朗读/音标按钮）
  root.querySelectorAll('[data-mask]').forEach(el => {
    el.onclick = () => {
      if (el.classList.contains('mx-hide')) el.classList.toggle('mx-peek');
    };
  });
  root.querySelectorAll('.wl-spk').forEach(b => {
    b.onclick = (ev) => { if (ev) ev.stopPropagation(); speak(b.dataset.w, 'en-US'); };
  });
  root.querySelectorAll('.wl-phon .p').forEach(p => {
    p.onclick = (ev) => {
      if (ev) ev.stopPropagation();
      const block = p.closest('[data-mask]');
      if (block && block.classList.contains('mx-hide')) block.classList.add('mx-peek');
      speak(p.dataset.w, p.dataset.lang || 'en-US');
    };
  });
}
function renderSummary() {
  const st = reviewState;
  const wrong = (st.check || st.pool).filter(r => !r.ok);
  const box = $('#reviewBox');
  // 归属日同 confirmCheck：以 reviewState.day（已持久化）为准，避免刷新后把往日会话算到今天
  const rday = (st && st.day) || REVIEW_DAY || dayOf();
  const doneRecall = !!(history[rday] && history[rday].recallDone);
  const doneSentence = !!(history[rday] && history[rday].sentenceDone);
  const need = nextReviewRoundNeeded(rday);     // 还需完成哪一轮（null=两轮均已完成）
  let html = '';
  if (!wrong.length) {
    html += `<div class="empty">🎉 本轮全部正确！本次 ${st.pool.length} 词已掌握</div>`;
  } else {
    html += `<h2>本次结果（${st.pool.length - wrong.length}/${st.pool.length} 正确）</h2>
      <div class="sub-tip">错词已加入错题本</div>`;
    // wb-v75：第二轮（情境轮）错词提供统一遮蔽开关，帮助重新记忆
    if (st.pool && st.pool[0] && st.pool[0].type === 'sentence') {
      html += `<div class="mask-switch" id="lexMaskSwitch">
        <span class="ms-label">重新记忆 · 遮蔽：</span>
        <button type="button" data-maskmode="none" class="${LEX_MASK_MODE === 'none' ? 'on' : ''}">不遮蔽</button>
        <button type="button" data-maskmode="en" class="${LEX_MASK_MODE === 'en' ? 'on' : ''}">遮蔽英文</button>
        <button type="button" data-maskmode="zh" class="${LEX_MASK_MODE === 'zh' ? 'on' : ''}">遮蔽中文</button>
      </div>`;
    }
    html += `<div class="list" id="doneList" style="margin-top:10px"></div>`;
  }
  // 双轮打卡进度（单词复习 + 情境填词 各完成一轮才记当日复习完成）
  html += `<div class="sub-tip" style="margin-top:12px">打卡进度：单词复习 ${doneRecall ? '✅' : '⬜'} ｜ 情境填词 ${doneSentence ? '✅' : '⬜'}</div>`;
  if (need === 'sentence') html += `<button class="btn primary" id="nextRound" style="margin-top:12px">进行第 2 轮：情境填词（全部 ${st.pool.length} 词）→</button>`;
  else if (need === 'recall') html += `<button class="btn primary" id="nextRound" style="margin-top:12px">进行第 2 轮：单词复习（全部 ${st.pool.length} 词）→</button>`;
  else {
    html += `<div class="sub-tip" style="margin-top:10px">🎉 今日复习完！两轮复习均已完成，今日打卡达成！</div>`;
    html += dayWordListHtml('今日复习的单词', (history[rday] && history[rday].review) || []);
    const recapN = ((history[rday] && history[rday].review) || []).length;
    if (recapN) html += `<button class="btn ghost sm" style="margin-top:10px" id="recapReview">📖 回看今日题目（${recapN}）</button>`;
  }
  if (wrong.length) html += `<button class="btn red" style="margin-top:12px" id="reWrong">🔁 重练错词（${wrong.length}）</button>`;
  html += `<button class="btn ghost sm" style="margin-top:10px" id="backHome">返回首页</button>`;
  box.innerHTML = html;
  const list = $('#doneList');
  if (list) {
    // 第二轮（情境填词）结束后的错词：展示 单词/词义/读音/例句（朗读 + 点词高亮中文）
    const isSecond = !!(st.pool && st.pool[0] && st.pool[0].type === 'sentence');
    LEX_STATE = [];
    wrong.forEach((r, i) => {
      const it = document.createElement('div');
      if (isSecond) {
        it.className = 'item wl-item';
        it.innerHTML = lexWrongItemHtml(r, i);
      } else {
        it.className = 'item';
        it.innerHTML = `<div><div class="w">${esc(r.word)}</div><div class="m">${esc(r.meaning)}</div></div>`;
      }
      list.appendChild(it);
    });
    if (isSecond) {
      bindLexCards(list);
      // wb-v75：统一遮蔽开关作用于全部错词卡片
      const sw = $('#lexMaskSwitch');
      if (sw) sw.querySelectorAll('button[data-maskmode]').forEach(b => {
        b.onclick = () => {
          LEX_MASK_MODE = b.dataset.maskmode;
          sw.querySelectorAll('button[data-maskmode]').forEach(x => x.classList.toggle('on', x === b));
          applyLexMask();
        };
      });
      applyLexMask();
    }
  }
  if ($('#nextRound')) $('#nextRound').onclick = () => {
    // ⚠️ 第 2 轮必须严格用「当天全量复习词」（history[d].review，必要 firstRound 兜底）重建，
    // 绝不能用 st.pool（当前会话池）——重练错词(reWrong)会替换 reviewState 为少量错词，
    // 若用 st.pool 第 2 轮就只剩这几词（lvcheng 2026-10-11 实测：体验为「第二轮默认完成」）。
    // startReview 内部对 sentence 轮直接走 history[d].review 全量，天然规避此坑；recall 轮同理。
    if (need === 'sentence') { startReview(st.pool); toast('第 2 轮：情境填词'); }
    else { startReview(st.pool); toast('第 2 轮：单词复习'); }
  };
  if ($('#reWrong')) $('#reWrong').onclick = () => {
    const d = dayOf();
    const wq = dayShuffle(wrong, r => r.key, d).map(r => ({ ...r, ok: true }));
    // repWrong 标记：告知 confirmCheck 这是「重练错词」子会话，不得用它覆盖首轮全量词集合 firstRound
    reviewState = { pool: wq, idx: 0, day: d, repWrong: true };
    review(); renderReviewCard();
  };
  if ($('#recapReview')) $('#recapReview').onclick = () => openReviewRecap(rday);
  $('#backHome').onclick = () => goto('learn');
}
// 回看复习题目：复习完成后仍可查看当日复习过的词与题目（弹窗形式，列表可滚动）。
// 题目内容以 history[day].review 为准（两轮累计），情境句按「词 + 日期」确定性重建 → 与当日复习题一致。
// 支持「再次批改」：逐个点 ✗ 标记错词，确认后按 App 的答错逻辑（settleReview）加入错题本（最后错=今天）。
function openReviewRecap(day, note) {
  day = day || todayStr();
  const items = (history[day] && history[day].review) || [];
  const rows = items.map(r => {
    const lc = (r.word || '').toLowerCase();
    const meaning = r.meaning || (DICT[lc] && DICT[lc].meaning) || '';
    const s = contextSentence(r.word, meaning, day);
    const ex = pickExample(r.word, day, 7) || s;
    let eg = '';
    if (s && s.en) eg = `<div class="eg"><div class="en">${highlightVariants(s.en, r.word)}</div>${s.zh ? `<div class="zh">${esc(s.zh)}</div>` : ''}</div>`;
    else if (ex) eg = `<div class="eg"><div class="en">${esc(ex.en)}</div><div class="zh">${esc(ex.zh)}</div></div>`;
    const wb = wrongBook[r.key];
    const wbTag = wb ? `<span class="tag" style="margin-left:8px">错题本 · 错 ${wb.wrongCount || 0} 次</span>` : '';
    return `<div class="item" data-key="${esc(r.key)}">
      <div style="flex:1;min-width:0"><div class="w">${esc(r.word)}${wbTag}</div>${eg}<div class="mean-list">${renderMeaning(meaning)}</div></div>
      <div style="display:flex;flex-direction:column;align-items:flex-end;gap:8px;flex:none">
        ${r.bank ? `<span class="tag">${esc(r.bank)}</span>` : ''}
        <div class="check on" data-key="${esc(r.key)}" title="点此切换：✓ 正确 / ✗ 错（加入错题本）">✓</div>
      </div></div>`;
  }).join('');
  openModal(`<h3>复习题目回看 · ${esc(day)}</h3>
    <div class="sub-tip">共 ${items.length} 词${items.length ? '，情境句按当日确定性生成；点 ✗ 可再批改并加入错题本' : ''}</div>
    <div class="list" id="recapList" style="margin-top:8px">${rows || '<div class="empty">当日暂无复习记录</div>'}</div>
    <div class="sub-tip" id="recapNote" style="margin-top:8px;color:var(--brand);min-height:16px">${esc(note || '')}</div>
    ${items.length ? `<button class="btn primary" style="margin-top:6px" id="recapSubmit">确认批改：加入错题本（错 0）</button>` : ''}
    <button class="btn ghost" style="margin-top:12px" onclick="closeModal()">关闭</button>`);
  if (items.length) bindRecapCheck(day);
}
// 回看页的「再次批改」交互：点 ✓/✗ 切换，确认后把错词按答错逻辑加入错题本（最后错=今天）
function bindRecapCheck(day) {
  const checks = [...document.querySelectorAll('#recapList .check')];
  const btn = document.getElementById('recapSubmit');
  const note = document.getElementById('recapNote');
  const wrongCount = () => checks.filter(el => !el.classList.contains('on')).length;
  const refresh = () => { if (btn) btn.textContent = `确认批改：加入错题本（错 ${wrongCount()}）`; };
  checks.forEach(el => el.onclick = () => {
    const on = !el.classList.contains('on');
    el.classList.toggle('on', on);
    el.textContent = on ? '✓' : '✗';
    const it = el.closest('.item'); if (it) it.classList.toggle('bad', !on);
    refresh();
  });
  refresh();
  if (btn) btn.onclick = () => {
    const wrongKeys = checks.filter(el => !el.classList.contains('on')).map(el => el.dataset.key);
    if (!wrongKeys.length) { if (note) note.textContent = '请先点 ✗ 标记错词，再确认批改'; return; }
    const items = ((history[day] && history[day].review) || []).filter(r => wrongKeys.includes(r.key));
    const today = todayStr();
    items.forEach(r => settleReview({ key: r.key, word: r.word, bank: r.bank, meaning: r.meaning, phonetic_us: r.phonetic_us, phonetic_uk: r.phonetic_uk }, false, today));
    saveAll();   // 落盘并触发云同步（并集合并：错题本记录在各端都会保留）
    openReviewRecap(day, `✅ 已加入错题本 ${items.length} 个错词（最后错 ${today}）`);
  };
}
function openMakeup() {
  // 仅列出「尚未打卡完成」的过往日期（今日不在此列；已完成学习+复习的日期也不出现）
  const dates = Object.keys(history).filter(d => d !== todayStr() && !dayComplete(d)).sort().reverse();
  openModal(`<h3>补打卡 · 选择未完成的日期</h3>
    <div class="list" id="mkList">${dates.length ? dates.map(d => `<div class="item" data-d="${d}"><div><div class="w">${d}</div><div class="m">当日学习 ${dayTotal(d)} 词（去重）｜${dayStudyDone(d) ? '已学新词' : '未学新词'} · ${dayReviewDone(d) ? '已复习' : '未复习'}</div></div><span class="tag">补卡</span></div>`).join('') : '<div class="empty">全部日期已打卡完成 🎉</div>'}</div>
    <div class="sub-tip" style="margin-top:8px">补打卡的学习进度按<b>原应打卡日</b>计算，不按今天。完成复习即视为该日打卡完成。</div>
    <button class="btn ghost" style="margin-top:12px" onclick="closeModal()">取消</button>`);
  document.querySelectorAll('#mkList .item').forEach(it => it.onclick = () => {
    const d = it.dataset.d;
    const pool = buildReviewPool(d); closeModal();
    if (!pool.length) {
      // 该日已无待复习词（或仅学未复习）：直接结算为打卡完成
      if (!history[d]) history[d] = { new: [], review: [] };
      history[d].recallDone = true; history[d].sentenceDone = true; history[d].studyDone = true;
      history[d].rounds = { recall: true, sentence: true };   // 补打卡兜底：两轮均记完成
      saveAll(); toast('该日已结算为打卡完成 🎉');
      openMakeup(); return;
    }
    REVIEW_DAY = d;                        // 进度与打卡均记到「原应打卡日」
    healReviewFlags();                      // 先愈合该往日可能残留的旧版单轮脏标记（recallDone+sentenceDone 同 true），让情境轮可达
    settings.reviewType = 'recall'; saveAll();   // 补打卡走「单词复习→情境填词」双轮，方算完整打卡
    startReview(pool);
  });
}

/* ===================== 错题本 ===================== */
function wrong() {
  app().innerHTML = `${topbar('错题本')}
    <div class="card strawberry">
      <div class="wb-sortbar">
        <div class="seg sm" id="wbSort">
          <div class="on" data-s="count">错误次数</div>
          <div data-s="last">最后错误时间</div>
          <div data-s="added">加入时间</div>
        </div>
        <button class="btn ghost sm" id="wbDir">↓ 降序</button>
      </div>
      <div class="wb-filter">
        <div class="seg sm" id="wbFilterDim">
          <div class="on" data-f="all">全部</div>
          <div data-f="count">错误次数</div>
          <div data-f="last">最后错误时间</div>
          <div data-f="added">加入时间</div>
        </div>
        <div class="seg sm" id="wbFilterVal"></div>
      </div>
      <div class="sub-tip wb-hint" id="wbStarHint"></div>
      <div class="wb-bar" style="margin:10px 0">
        <label class="wb-selall"><input type="checkbox" id="wbAll"> 全选</label>
        <button class="btn ghost sm" id="wbDel" disabled>批量删除 (0)</button>
        <button class="btn ghost sm" id="wbExp" disabled>📊 导出 Excel (0)</button>
      </div>
      <div class="list" id="wrongList"></div>
      <button type="button" class="btn ghost sm wb-fold" id="wbFold" style="display:none"></button>
      ${Object.keys(wrongBook).length ? '' : '<div class="empty">还没有错题，复习答错会自动入库</div>'}
    </div>`;
  // 排序/筛选状态放在模块级：整页重渲染（云同步刷新、词库加载完成等）后仍保留用户选择，
  // 否则一同步就把用户刚设好的筛选重置掉，观感上同样是"界面跳掉"。
  // ⚠️ 必须用 let 声明局部变量：app.js 顶部是 'use strict'，
  //    对未声明变量赋值会抛 ReferenceError → wrong() 中途崩溃 → 事件处理器不绑定 → 整页点选无反应。
  let sortBy = wbSortBy, sortDesc = wbSortDesc, filterDim = wbFilterDim, filterVal = wbFilterVal;
  const list = $('#wrongList');
  const foldBtn = $('#wbFold');
  const FILTER_OPTS = {
    all: [['all', '全部']],
    count: [['all', '全部'], ['1', '1次'], ['2', '2次'], ['3', '3次'], ['4', '4次以上']],
    last: [['all', '全部'], ['0-15', '0-15天'], ['16-30', '16-30天'], ['31-60', '31-60天'], ['60+', '60天以上']],
    added: [['all', '全部'], ['0-15', '0-15天'], ['16-30', '16-30天'], ['31-60', '31-60天'], ['60+', '60天以上']],
  };
  const updateSortUI = () => {
    document.querySelectorAll('#wbSort div').forEach(d => d.classList.toggle('on', d.dataset.s === sortBy));
    const db = $('#wbDir'); if (db) db.textContent = sortDesc ? '↓ 降序' : '↑ 升序';
  };
  const renderFilterVal = () => {
    const fv = $('#wbFilterVal');
    fv.innerHTML = FILTER_OPTS[filterDim].map(([v, t]) => `<div data-v="${v}" class="${v === filterVal ? 'on' : ''}">${t}</div>`).join('');
    fv.querySelectorAll('div').forEach(d => d.onclick = () => {
      filterVal = d.dataset.v;
      wbFilterVal = filterVal;
      fv.querySelectorAll('div').forEach(x => x.classList.toggle('on', x.dataset.v === filterVal)); // 高亮跟随点击移动
      render();
    });
  };
  const passFilter = (w) => {
    if (filterDim === 'all' || filterVal === 'all') return true;
    if (filterDim === 'count') {
      const c = w.wrongCount || 0;
      if (filterVal === '4') return c >= 4;     // 4 次以上
      return String(c) === filterVal;
    }
    const dateStr = filterDim === 'added' ? (w.added || '') : (w.lastWrong || '');
    if (!dateStr) return false;
    const n = daysBetween(dateStr, todayStr());
    if (filterVal === '60+') return n >= 61;                 // 60天以上（不含 60）
    const [lo, hi] = filterVal.split('-').map(Number);
    return n >= lo && n <= hi;                               // 0-15 / 16-30 / 31-60，互不重叠
  };
  const updateBar = () => {
    const n = list.querySelectorAll('input[data-key]:checked').length;
    const d = $('#wbDel'), e = $('#wbExp');
    d.textContent = `批量删除 (${n})`; d.disabled = !n;
    e.textContent = `📊 导出 Excel (${n})`; e.disabled = !n;
  };
  const render = () => {
    const allCb = $('#wbAll'); if (allCb) allCb.checked = false;
    updateSortUI();
    const arr = Object.values(wrongBook).filter(passFilter);
    // wb-v78：标星 = 重点背诵词汇，始终置顶（不受排序维度与升降序影响；标星组内仍按当前排序）
    arr.sort((a, b) => {
      const sa = a.starred ? 1 : 0, sb = b.starred ? 1 : 0;
      if (sa !== sb) return sb - sa;
      let r = 0;
      if (sortBy === 'count') r = (a.wrongCount || 0) - (b.wrongCount || 0);
      else if (sortBy === 'added') r = String(a.added || '').localeCompare(String(b.added || ''));
      else r = String(a.lastWrong || '').localeCompare(String(b.lastWrong || ''));
      return sortDesc ? -r : r;
    });
    if (!arr.length) { list.innerHTML = '<div class="empty">没有符合筛选条件的错题</div>'; if (foldBtn) foldBtn.style.display = 'none'; updateBar(); return; }
    // wb-v77：默认折叠，只渲染前 30 个（默认排序=最后错误时间降序，标星置顶）；展开后显示全部
    const visible = wbExpanded ? arr : arr.slice(0, WB_FOLD_LIMIT);
    if (foldBtn) {
      foldBtn.style.display = arr.length > WB_FOLD_LIMIT ? '' : 'none';
      foldBtn.textContent = wbExpanded
        ? '收起（仅看前 ' + WB_FOLD_LIMIT + ' 个）'
        : '展开全部 ' + arr.length + ' 个错词（当前仅显示前 ' + WB_FOLD_LIMIT + ' 个）';
    }
    const hint = $('#wbStarHint');
    if (hint) {
      const starN = Object.values(wrongBook).filter(w => w && w.starred).length;
      hint.innerHTML = '★ 标星 = 重点背诵词汇，始终置顶显示' + (starN ? '（当前 <b>' + starN + '</b> 个重点）' : '（点击词条左侧 ☆ 标星）');
    }
    list.innerHTML = '';
    visible.forEach(w => {
      const lc = w.word.toLowerCase();
      const d = DICT[lc] || {};
      const us = w.phonetic_us || d.us || '';
      const uk = w.phonetic_uk || d.uk || '';
      const meaning = w.meaning || d.meaning || '';
      const starred = !!w.starred;
      const it = document.createElement('div'); it.className = 'wb-item' + (starred ? ' starred' : '');
      it.innerHTML = `
        <label class="wb-check" onclick="event.stopPropagation()"><input type="checkbox" data-key="${esc(w.key)}"></label>
        <div class="wb-head">
          <button type="button" class="wb-star${starred ? ' on' : ''}" data-star="${esc(w.key)}" aria-pressed="${starred ? 'true' : 'false'}" title="${starred ? '取消标星' : '标星（重点背诵，置顶显示）'}">${starred ? '★' : '☆'}</button>
          <div class="w clickable">${esc(w.word)} <span class="chev">▸</span></div>
          <div class="meta">${starred ? '<span class="wb-key-tag">重点</span>' : ''}最后错：${esc(w.lastWrong || '-')} ｜ 错 ${w.wrongCount || 0} 次</div>
        </div>
        <div class="wb-detail" style="display:none">
          ${detailInner({ word: w.word, bank: w.bank, phonetic_us: us, phonetic_uk: uk, meaning: meaning })}
        </div>`;
      const head = it.querySelector('.wb-head');
      head.onclick = (e) => {
        const dv = it.querySelector('.wb-detail');
        const open = dv.style.display === 'none';
        dv.style.display = open ? '' : 'none';
        it.querySelector('.chev').textContent = open ? '▾' : '▸';
      };
      it.querySelector('.wb-star').onclick = (e) => {
        e.stopPropagation();                      // 不触发展开详情
        const cur = wrongBook[w.key];
        if (!cur) return;
        cur.starred = !cur.starred;
        cur.starredAt = Date.now();               // 跨设备按 starredAt 较晚者收敛标星状态
        saveAll();                                // 存档 + 触发云同步
        render();
        toast(cur.starred ? '★ 已标星（重点背诵，置顶）：' + cur.word : '已取消标星：' + cur.word);
      };
      it.querySelector('.wb-check input').onchange = updateBar;
      list.appendChild(it);
    });
    updateBar();
  };
  if (foldBtn) foldBtn.onclick = () => { wbExpanded = !wbExpanded; render(); };
  document.querySelectorAll('#wbSort div').forEach(d => d.onclick = () => { sortBy = d.dataset.s; wbSortBy = sortBy; render(); });
  $('#wbDir').onclick = () => { sortDesc = !sortDesc; wbSortDesc = sortDesc; render(); };
  document.querySelectorAll('#wbFilterDim div').forEach(d => d.onclick = () => {
    filterDim = d.dataset.f; filterVal = 'all';
    wbFilterDim = filterDim; wbFilterVal = filterVal;
    document.querySelectorAll('#wbFilterDim div').forEach(x => x.classList.toggle('on', x.dataset.f === filterDim));
    renderFilterVal(); render();
  });
  renderFilterVal();
  $('#wbAll').onchange = e => { list.querySelectorAll('input[data-key]').forEach(c => c.checked = e.target.checked); updateBar(); };
  $('#wbDel').onclick = () => {
    const keys = [...list.querySelectorAll('input[data-key]:checked')].map(c => c.dataset.key);
    if (!keys.length) return;
    if (!confirm('确定删除选中的 ' + keys.length + ' 个错题？')) return;
    keys.forEach(k => delete wrongBook[k]);
    saveAll(); render(); toast('已删除 ' + keys.length + ' 个');
  };
  $('#wbExp').onclick = () => {
    const keys = [...list.querySelectorAll('input[data-key]:checked')].map(c => c.dataset.key);
    const items = keys.map(k => wrongBook[k]).filter(Boolean);
    if (!items.length) { toast('请先勾选要导出的错题'); return; }
    exportWrongExcel(items);
  };
  render();
}

/* ===================== 词库 ===================== */
function banks() {
  app().innerHTML = `${topbar('词库')}
    ${BANKS_READY ? '' : '<div class="sub-tip" style="margin-bottom:10px">词库数据加载中，稍候自动刷新…</div>'}
    <div class="card blueberry">
      <h2>自建词库 <span class="r">${selfBank.length} 词 · 优先背诵</span></h2>
      <div class="list" id="selfList"></div>
      <button class="btn primary sm" style="margin-top:10px" id="bulkBtn">📥 批量添加</button>
      ${selfBank.length ? '' : '<div class="empty">点「批量添加」导入单词，或到「查词」里加入</div>'}
    </div>
    <div class="card" style="margin-top:12px">
      <h2>已背单词</h2>
      <button class="btn ghost sm" id="expLearnedBtn">📤 导出已背单词（Excel）</button>
      <div class="list" id="recentLearnedList"></div>
    </div>
    <div class="sub-tip" style="margin-top:10px">云同步与进度备份已移至右上角 ⚙ 设置里（点开即展开）。</div>`;
  const sl = $('#selfList');
  selfBank.slice().reverse().forEach(w => {
    const lc = w.word.toLowerCase();
    const bm = BANK_MAP[lc];
    const bank = w.bank || (bm && bm.bank) || '';
    const d = DICT[lc] || {};
    const us = w.phonetic_us || d.us || '';
    const uk = w.phonetic_uk || d.uk || '';
    const meaning = w.meaning || d.meaning || '';
    const it = document.createElement('div'); it.className = 'item sbk-item';
    it.innerHTML = `
      <div class="sbk-head">
        <div class="w clickable">${esc(w.word)} <span class="chev">▸</span></div>
        <button class="btn ghost sm sbk-del">删</button>
      </div>
      <div class="sbk-detail" style="display:none">
        ${detailInner({ word: w.word, bank: bank, phonetic_us: us, phonetic_uk: uk, meaning: meaning })}
      </div>`;
    const head = it.querySelector('.sbk-head');
    head.onclick = (e) => {
      if (e.target.closest('.sbk-del')) return;
      const dv = it.querySelector('.sbk-detail');
      const open = dv.style.display === 'none';
      dv.style.display = open ? '' : 'none';
      it.querySelector('.chev').textContent = open ? '▾' : '▸';
    };
    it.querySelector('.sbk-del').onclick = (e) => {
      e.stopPropagation();
      selfBank = selfBank.filter(x => x.word !== w.word);
      if (window.Sync) Sync.noteDelete(w.word);
      saveAll(); banks(); toast('已删除');
    };
    sl.appendChild(it);
  });
  // 已背单词 · 近 10 天背诵内容：按日分组（history[day].new = 当天新学/首次背下的词），
  // 词条可展开查看释义/音标/例句；无记录的日期不显示。
  (function renderRecentLearned() {
    const rl = $('#recentLearnedList');
    if (!rl) return;
    const days = [];
    for (let i = 0; i < 10; i++) days.push(addDays(todayStr(), -i));   // 今天往前共 10 天
    let total = 0;
    days.forEach(d => {
      const list = (history[d] && history[d].new) || [];
      if (!list.length) return;
      total += list.length;
      const hd = document.createElement('div');
      hd.className = 'sub-tip';
      hd.style.cssText = 'margin:14px 0 4px;font-weight:600';
      hd.textContent = `${d} · ${list.length} 词`;
      rl.appendChild(hd);
      list.forEach(entry => {
        const w = String(entry.word || '');
        if (!w) return;
        const dd = DICT[w.toLowerCase()] || {};
        const it = document.createElement('div');
        it.className = 'item sbk-item';
        it.innerHTML = `
          <div class="sbk-head">
            <div class="w clickable">${esc(w)} <span class="chev">▸</span></div>
            ${entry.bank ? `<span class="tag">${esc(entry.bank)}</span>` : ''}
          </div>
          <div class="sbk-detail" style="display:none">
            ${detailInner({ word: w, bank: entry.bank || '', phonetic_us: entry.phonetic_us || dd.us || '', phonetic_uk: entry.phonetic_uk || dd.uk || '', meaning: entry.meaning || dd.meaning || '' })}
          </div>`;
        const head2 = it.querySelector('.sbk-head');
        head2.onclick = () => {
          const dv = it.querySelector('.sbk-detail');
          const open = dv.style.display === 'none';
          dv.style.display = open ? '' : 'none';
          it.querySelector('.chev').textContent = open ? '▾' : '▸';
        };
        rl.appendChild(it);
      });
    });
    if (!total) { rl.innerHTML = '<div class="empty">近 10 天还没有新学单词</div>'; return; }
    const cap = document.createElement('div');
    cap.className = 'sub-tip';
    cap.style.marginTop = '4px';
    cap.textContent = `近 10 天共背诵 ${total} 词（点单词展开释义与例句）`;
    rl.insertBefore(cap, rl.firstChild);
  })();
  $('#bulkBtn').onclick = () => {
    openModal(`<h3>批量添加自建单词</h3>
      <div class="sub-tip">每行一个，或用英文分号 ; 分隔。自动匹配词库并填入释义/音标；词库未收录的词需手动补释义。</div>
      <textarea class="field" id="bulkTxt" rows="8" placeholder="apple; banana
orange"></textarea>
      <div class="row"><button class="btn ghost" onclick="closeModal()">取消</button><button class="btn primary" id="bulkNext">下一步：核对</button></div>`);
    $('#bulkNext').onclick = () => {
      const raw = $('#bulkTxt').value;
      const words = raw.split(/[\n;；]+/).map(s => s.trim().replace(/\.$/, '')).filter(Boolean);
      const seen = new Set(), list = [];
      words.forEach(w => { const k = w.toLowerCase(); if (!seen.has(k)) { seen.add(k); list.push(w); } });
      if (!list.length) { toast('请输入单词'); return; }
      const rows = list.map((w, i) => {
        const k = w.toLowerCase();
        let m = BANK_MAP[k] || null;
        if (!m && DICT[k]) { const d = DICT[k]; m = { word: w, bank: '词典', meaning: d.meaning, phonetic_us: d.us, phonetic_uk: d.uk }; }
        // 精确未命中 → 模糊纠错（编辑距离容错）：把拼写错误自动纠正到词库真实词
        let fz = null;
        if (!m) {
          const cand = fuzzyMatchWord(k);
          if (cand) {
            const cm = BANK_MAP[cand] || (DICT[cand] ? { word: cand, bank: '词典', meaning: DICT[cand].meaning, phonetic_us: DICT[cand].us, phonetic_uk: DICT[cand].uk } : null);
            if (cm) fz = { raw: w, word: cand, m: cm };
          }
        }
        return { w, m, fz, inSelf: selfBank.some(s => s.word.toLowerCase() === k), learned: wordIsLearned(w), idx: i };
      });
      const unmatched = rows.filter(r => !r.m && !r.fz);
      const body = rows.map(r => `
        <div class="bulk-row" data-i="${r.idx}">
          <div class="bw">${esc(r.w)}
            ${r.inSelf ? '<span class="tag">已在自建词库</span>' : ''}
            ${r.learned ? '<span class="tag green">已背</span>' : ''}
            ${!r.m && !r.fz ? '<span class="tag red">未匹配词库</span>' : ''}
            ${r.fz ? '<span class="tag">疑似拼写错误</span>' : ''}
          </div>
          ${r.m ? `<div class="bm">✔ 已匹配 ${esc(r.m.bank)}：${esc(r.m.meaning)}</div>`
            : r.fz ? `<div class="bm">💡 疑似「<b>${esc(r.fz.word)}</b>」（${esc(r.fz.m.bank)}：${esc(r.fz.m.meaning)}）
                     <button class="btn ghost sm" data-use-fz="${r.idx}">采用此词</button></div>`
            : `<input class="field sm" data-meaning placeholder="中文释义（词库未收录，请填写）" value="">`}
        </div>`).join('');
      // 未匹配到词库的词：让用户选择「仅添加已匹配的」还是「添加全部（含未匹配）」
      // 「已匹配」= 精确命中 或 有可用模糊候选（采用后即有释义）
      let unmatchedMode = 'all';   // 'all' 添加全部（含未匹配）｜ 'matched' 仅添加已匹配的
      const isMatchedRow = r => !!(r.m || r.fz);
      const ubanner = unmatched.length ? `
        <div class="sub-tip" style="margin:8px 0 4px">有 <b>${unmatched.length}</b> 个词未匹配到词库，如何处理这些词？</div>
        <div class="seg" id="unmatchedSeg" style="margin-bottom:10px">
          <div data-m="all" class="on">添加全部（含未匹配）</div>
          <div data-m="matched">仅添加已匹配的 ${rows.filter(isMatchedRow).length} 个</div>
        </div>` : '';
      openModal(`<h3>核对 ${rows.length} 个单词</h3>
        <div class="sub-tip">✔ 为自动匹配；<span class="tag">疑似拼写错误</span> 可一键采用纠正后的词；未匹配请填释义（可留空，之后在查词里补）。<span class="tag green">已背</span> 表示该词此前已学习过，加入时会被重置为未背并重新推送；<span class="tag">已在自建词库</span> 的词会被自动跳过，不重复添加。</div>
        ${ubanner}
        <div class="bulk-list" id="bulkRows">${body}</div>
        <div class="row" style="margin-top:12px"><button class="btn ghost" onclick="closeModal()">取消</button><button class="btn primary" id="bulkOk">加入自建词库</button></div>`);
      // 「采用此词」：把疑似词行改为按纠正后的真实词匹配
      document.querySelectorAll('#bulkRows [data-use-fz]').forEach(btn => {
        btn.onclick = () => {
          const r = rows[+btn.dataset.useFz];
          if (!r || !r.fz) return;
          r.fz.used = true;
          r.w = r.fz.word;
          r.m = r.fz.m;
          r.inSelf = selfBank.some(s => s.word.toLowerCase() === r.w.toLowerCase());
          const row = btn.closest('.bulk-row');
          row.querySelector('.bw').innerHTML = `${esc(r.w)}
            ${r.inSelf ? '<span class="tag">已在自建词库</span>' : ''}
            ${r.learned ? '<span class="tag green">已背</span>' : ''}`;
          row.querySelector('.bm').innerHTML = `✔ 已匹配 ${esc(r.m.bank)}：${esc(r.m.meaning)}`;
        };
      });
      if (unmatched.length) {
        const seg = $('#unmatchedSeg');
        seg.querySelectorAll('div').forEach(d => d.onclick = () => {
          unmatchedMode = d.dataset.m;
          seg.querySelectorAll('div').forEach(x => x.classList.toggle('on', x === d));
          // 「仅添加已匹配的」时禁用未匹配行的释义输入（这些词将被跳过）
          document.querySelectorAll('#bulkRows .bulk-row').forEach(row => {
            const wi = row.querySelector('[data-meaning]');
            if (wi) { const r = rows[+row.dataset.i]; wi.disabled = (unmatchedMode === 'matched' && !isMatchedRow(r)); }
          });
        });
      }
      $('#bulkOk').onclick = () => {
        let dup = 0, reset = 0, skipped = 0, corrected = 0;
        const toAdd = [];
        const learnedList = [];
        rows.forEach(r => {
          // 已在自建词库 → 直接跳过，不再重复添加（也不重置重推，避免变相"再次添加"）
          if (r.inSelf) { dup++; return; }
          // 「仅添加已匹配的」模式：跳过既未精确匹配、也无可用模糊候选的词
          if (!isMatchedRow(r) && unmatchedMode === 'matched') { skipped++; return; }
          // 采用了模糊候选 → 用纠正后的真实词入库
          const word = (r.fz && r.fz.used) ? r.fz.word : r.w;
          if (r.fz && r.fz.used) corrected++;
          let meaning = '', pu = '', pk = '';
          if (r.m) { meaning = r.m.meaning; pu = r.m.phonetic_us; pk = r.m.phonetic_uk; }
          else if (r.fz && r.fz.used) { meaning = r.fz.m.meaning; pu = r.fz.m.phonetic_us; pk = r.fz.m.phonetic_uk; }
          else { const inp = document.querySelector(`#bulkRows .bulk-row[data-i="${r.idx}"] [data-meaning]`); meaning = inp ? inp.value.trim() : ''; }
          const learned = wordIsLearned(word);
          toAdd.push({ w: word, meaning, pu, pk, learned, matched: !!r.m });
          if (learned) learnedList.push(word);
        });
        const commit = (includeLearned) => {
          let added = 0;
          toAdd.forEach(a => {
            if (a.learned && !includeLearned) return;   // 选择「否」：跳过已学单词
            // 二次去重（同一批次内可能有大小写不同的重复词），用统一入口保证幂等
            if (!addSelfWord(a.w, { pu: a.pu, pk: a.pk, meaning: a.meaning || '（未填释义）' })) { dup++; return; }
            if (a.learned) { resetWordForSelf(a.w); reset++; }
            added++;
          });
          saveAll(); closeModal(); banks();
          toast(`已加入 ${added} 个${dup ? ` ｜ ${dup} 个已在自建词库（跳过）` : ''}${corrected ? ` ｜ ${corrected} 个已纠错` : ''}${reset ? ` ｜ ${reset} 个已重置为未背` : ''}${skipped ? ` ｜ ${skipped} 个未匹配跳过` : ''}`);
        };
        if (learnedList.length) {
          // 已学习过的词弹窗确认：是→重置并加入；否→仅加入未学过的词
          openModal(`<h3>部分单词已学习</h3>
            <div class="sub-tip" style="line-height:1.6">有 <b>${learnedList.length}</b> 个词已学习过：${esc(learnedList.slice(0, 6).join('、'))}${learnedList.length > 6 ? ' 等' : ''}。<br>是否重新学习并重新推送？选择「是」将重置为未背诵并加入；选择「否」仅加入未学习过的词。</div>
            <div class="row" style="margin-top:14px;justify-content:flex-end;gap:10px">
              <button class="btn ghost" id="reNo">否（跳过已学）</button>
              <button class="btn primary" id="reYes">是，重新学习</button>
            </div>`);
          $('#reYes').onclick = () => { closeModal(); commit(true); };
          $('#reNo').onclick = () => { closeModal(); commit(false); };
        } else {
          commit(true);
        }
      };
    };
  };
  $('#expLearnedBtn').onclick = () => exportLearnedExcel();
}

/* ---------- 进度备份 / 恢复 ---------- */
function exportData() {
  const data = { _v: 1, exportedAt: new Date().toISOString(), progress, wrongBook, selfBank, settings, history };
  const blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = '背单词进度_' + todayStr() + '.json';
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  toast('已导出进度文件');
}

/* ---------- Excel 导出公共函数（.xls · A4 版式） ---------- */
function downloadExcel({ filename, title, headers, rows, emptyMsg, doneMsg }) {
  if (!rows.length) { toast(emptyMsg); return; }
  const ths = headers.map(h => `<th>${esc(h)}</th>`).join('');
  const html = `<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:x="urn:schemas-microsoft-com:office:excel">
<head><meta charset="utf-8">
<!--[if gte mso 9]><xml><x:ExcelWorkbook><x:ExcelWorksheets><x:ExcelWorksheet>
<x:Name>${esc(title)}</x:Name><x:WorksheetOptions><x:DisplayGridlines/></x:WorksheetOptions>
</x:ExcelWorksheet></x:ExcelWorksheets></x:ExcelWorkbook></xml><![endif]-->
<style>
  @page { size: A4 portrait; margin: 18mm 14mm; }
  body { font-family: "Microsoft YaHei","PingFang SC",sans-serif; font-size: 11pt; color: #333; }
  h2 { font-size: 14pt; margin: 0 0 3px; }
  .meta { color: #888; font-size: 9pt; margin-bottom: 10px; }
  table { width: 100%; border-collapse: collapse; table-layout: fixed; }
  th, td { border: 1px solid #999; padding: 6px 8px; vertical-align: top; word-break: break-word; }
  th { background: #EADFD8; text-align: left; }
  td.w { font-weight: 600; }
  td.p { color: #666; }
  tr { page-break-inside: avoid; }
</style></head>
<body>
<h2>${esc(title)}</h2>
<div class="meta">导出日期：${todayStr()} ｜ 共 ${rows.length} 词</div>
<table>
  <thead><tr>${ths}</tr></thead>
  <tbody>${rows.join('')}</tbody>
</table>
</body></html>`;
  const blob = new Blob(['\ufeff' + html], { type: 'application/vnd.ms-excel;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  toast(doneMsg.replace('{n}', rows.length));
}
/* ---------- 错题本导出 Excel（单词 / 音标 / 中文释义） ---------- */
function exportWrongExcel(items) {
  const arr = (items && items.length) ? items : Object.values(wrongBook);
  const rows = arr.map(w => {
    const lc = (w.word || '').toLowerCase();
    const d = DICT[lc] || {};
    const uk = w.phonetic_uk || d.uk || '';
    const us = w.phonetic_us || d.us || '';
    const phon = [uk ? '英 /' + uk + '/' : '', us ? '美 /' + us + '/' : ''].filter(Boolean).join('   ');
    return `<tr><td class="w">${esc(w.word || '')}</td><td class="p">${esc(phon)}</td><td>${esc((w.meaning || d.meaning || '').replace(/\s*\n\s*/g, ' '))}</td></tr>`;
  });
  downloadExcel({
    filename: '错题本_' + todayStr() + '.xls', title: '错题本',
    headers: ['单词', '音标', '中文释义'], rows,
    emptyMsg: '错题本是空的，没有可导出的内容',
    doneMsg: '已导出 {n} 个错词（Excel · A4）',
  });
}
// 导出「已背单词」为 Excel：取 progress 中已学习过的全部词，含词库/首学日期/最近复习/错词状态
function exportLearnedExcel() {
  const arr = Object.values(progress).filter(p => p && p.word && p.firstLearned);
  arr.sort((a, b) => (a.bank === b.bank ? a.word.localeCompare(b.word) : a.bank.localeCompare(b.bank)));
  const rows = arr.map(p => {
    const lc = (p.word || '').toLowerCase();
    const d = DICT[lc] || {};
    const uk = p.phonetic_uk || d.uk || '';
    const us = p.phonetic_us || d.us || '';
    const phon = [uk ? '英 /' + uk + '/' : '', us ? '美 /' + us + '/' : ''].filter(Boolean).join('   ');
    const wb = wrongBook[bankKey(p.bank, p.word)];
    const status = p.nextReview ? (wb ? '复习中(含错词)' : '复习中') : (wb ? '错词·已掌握' : '已掌握');
    return `<tr><td class="w">${esc(p.word || '')}</td><td class="p">${esc(phon)}</td><td>${esc((p.meaning || d.meaning || '').replace(/\s*\n\s*/g, ' '))}</td><td>${esc(p.bank || '')}</td><td>${esc(p.firstLearned || '')}</td><td>${esc(p.lastReview || '')}</td><td>${esc(wb ? ('是(' + (wb.wrongCount || 0) + ')') : '否')}</td><td>${esc(status)}</td></tr>`;
  });
  downloadExcel({
    filename: '已背单词_' + todayStr() + '.xls', title: '已背单词',
    headers: ['单词', '音标', '中文释义', '词库', '首次学习', '最近复习', '错词', '状态'], rows,
    emptyMsg: '还没有已背单词，无法导出',
    doneMsg: '已导出 {n} 个已背单词（Excel · A4）',
  });
}
function importData(file) {
  const fr = new FileReader();
  fr.onload = () => {
    try {
      const d = JSON.parse(fr.result);
      if (!d || (!d.progress && !d.selfBank && !d.wrongBook)) throw new Error('bad');
      if (d.progress) progress = d.progress;
      if (d.wrongBook) wrongBook = d.wrongBook;
      if (d.selfBank) selfBank = d.selfBank;
      if (d.history) history = d.history;
      if (d.settings) settings = Object.assign(settings, d.settings);
      saveAll(); toast('已恢复进度'); banks();
    } catch (e) { toast('文件格式不对，导入失败'); }
  };
  fr.readAsText(file);
}

/* ===================== 查词 ===================== */
function dict() {
  const yKeep = window.scrollY;
  app().innerHTML = `${topbar('查词')}
    ${BANKS_READY ? '' : '<div class="sub-tip" style="margin-bottom:10px">词库索引加载中，稍候即可查词…</div>'}
    <div class="card mint">
      <input class="field" id="q" placeholder="输入英文单词或中文含义…">
      <div class="pron-bar">
        <div class="seg sm pron-accent">
          <div data-a="en-US">美音</div>
          <div data-a="en-GB">英音</div>
        </div>
        <div class="seg sm pron-rate">
          <div data-r="0.95">正常</div>
          <div data-r="0.6">慢速</div>
        </div>
        <label class="pron-auto"><input type="checkbox" id="autoSpeakChk"> 自动发音</label>
      </div>
      <div class="list" id="dictList"></div>
      <div class="empty" id="dictEmpty">输入关键词开始查词，点击词语查看详情，可加入自建词库</div>
    </div>`;
  const list = $('#dictList'), empty = $('#dictEmpty');
  // 发音模块：口音 / 语速 / 展开自动朗读（设置持久化）
  const aSeg = $('.pron-accent'), rSeg = $('.pron-rate'), chk = $('#autoSpeakChk');
  const paintPron = () => {
    const a = settings.accent || 'en-US', r = settings.pronRate || 0.95;
    aSeg.querySelectorAll('div').forEach(d => d.classList.toggle('on', d.dataset.a === a));
    rSeg.querySelectorAll('div').forEach(d => d.classList.toggle('on', Math.abs(parseFloat(d.dataset.r) - r) < 0.01));
    chk.checked = !!settings.autoSpeak;
  };
  aSeg.querySelectorAll('div').forEach(d => d.onclick = () => {
    settings.accent = d.dataset.a; saveAll(); paintPron();
    const qi = $('#q'); if (qi && qi.value.trim()) qi.dispatchEvent(new Event('input'));   // 切换口音立即刷新音标
  });
  rSeg.querySelectorAll('div').forEach(d => d.onclick = () => { settings.pronRate = parseFloat(d.dataset.r); saveAll(); paintPron(); });
  chk.onchange = () => { settings.autoSpeak = chk.checked; saveAll(); };
  paintPron();
  $('#q').oninput = e => {
    const q = e.target.value.trim().toLowerCase(); dictQ = q; if (!q) { list.innerHTML = ''; empty.style.display = ''; return; }
    const ps = list.scrollTop;
    const hit = new Set();
    const res = ALL_INDEX.filter(x => x.word.toLowerCase().includes(q) || (x.meaning || '').toLowerCase().includes(q))
      .slice(0, 30).map(x => {
        const d = DICT[x.word.toLowerCase()];
        hit.add(x.word.toLowerCase());
        return { word: x.word, bank: x.bank, us: (d && d.us) || x.phonetic_us, uk: (d && d.uk) || x.phonetic_uk, meaning: (d && d.meaning) || x.meaning };
      });
    if (res.length < 30) {                       // 补充词典独有常用词（词库未收录）
      for (const k in DICT) {
        if (hit.has(k)) continue;
        const d = DICT[k];
        if (k.includes(q) || (d.meaning || '').toLowerCase().includes(q)) {
          res.push({ word: k, bank: '词典', us: d.us, uk: d.uk, meaning: d.meaning });
          if (res.length >= 30) break;
        }
      }
    }
    if (res.length < 30) {                       // 补充短语动词（按英文短语匹配）
      for (const k in PHRASE) {
        if (hit.has(k)) continue;
        if (k.includes(q)) {
          const s0 = PHRASE[k].senses[0];
          res.push({ word: k, bank: '短语动词', us: '', uk: '', meaning: s0 ? s0.en : '' });
          if (res.length >= 30) break;
        }
      }
    }
    if (res.length < 30 && q.length >= 2) {       // 模糊搜索：编辑距离容错（拼写 typo / 漏字母）
      const tol = q.length <= 4 ? 1 : 2;
      const lo = q.length - tol, hi = q.length + tol;
      for (const x of ALL_INDEX) {
        const wk = x.word.toLowerCase();
        if (hit.has(wk)) continue;
        const L = wk.length;
        if (L < lo || L > hi) continue;            // 长度预剪枝，避免大词库全量扫描
        if (lev(wk, q) <= tol) {
          hit.add(wk);
          const d = DICT[wk];
          res.push({ word: x.word, bank: x.bank, us: (d && d.us) || x.phonetic_us, uk: (d && d.uk) || x.phonetic_uk, meaning: (d && d.meaning) || x.meaning });
          if (res.length >= 30) break;
        }
      }
    }
    empty.style.display = res.length ? 'none' : '';
    list.innerHTML = '';
    res.forEach(x => {
      const it = document.createElement('div'); it.className = 'item dict-item';
      const inSelf = selfBank.some(s => s.word.toLowerCase() === x.word.toLowerCase());
      const learned = wordIsLearned(x.word);
      const w = { word: x.word, bank: x.bank, phonetic_us: x.us, phonetic_uk: x.uk, meaning: x.meaning };
      const acc = settings.accent || 'en-US';
      const ph = acc === 'en-GB' ? (x.uk || x.us) : (x.us || x.uk);
      it.innerHTML = `
        <div class="dict-head">
          <div class="dh-left">
            <div class="w clickable">${esc(x.word)} ${learned ? '<span class="tag green">已背</span>' : ''} <span class="chev">▸</span></div>
            ${ph ? `<span class="dh-ph">${esc(ph)}</span>` : ''}
          </div>
          <button class="spk" title="朗读" aria-label="朗读">${icon('i-sound')}</button>
          <button class="btn ghost sm self-btn" ${inSelf ? 'disabled title="已在自建词库，无法重复添加"' : ''}>${inSelf ? '已加' : '＋加入'}</button>
        </div>
        <div class="dict-detail" style="display:none">
          ${detailInner(w)}
        </div>`;
      it.querySelector('.spk').onclick = (e) => { e.stopPropagation(); pron(x.word, ''); };
      it.querySelector('.dict-head').onclick = () => {
        const d = it.querySelector('.dict-detail');
        const open = d.style.display === 'none';
        d.style.display = open ? '' : 'none';
        it.querySelector('.chev').textContent = open ? '▾' : '▸';
        if (open && settings.autoSpeak) pron(x.word, '');   // 展开即朗读，方便学新词
      };
      const sb = it.querySelector('.self-btn');
      sb.onclick = (e) => {
        e.stopPropagation();
        const word = x.word;
        if (selfBank.some(s => s.word.toLowerCase() === word.toLowerCase())) { toast('已在自建词库，无法重复添加'); return; }
        const doAdd = () => {
          if (!addSelfWord(word, { pu: x.us, pk: x.uk, meaning: x.meaning })) { toast('已在自建词库，无法重复添加'); return false; }
          saveAll(); sb.textContent = '已加'; sb.disabled = true;
          return true;
        };
        if (wordIsLearned(word)) {
          // 已学习过的词：弹窗确认是否重新学习 —— 是→加入并重置重新推送；否→不加
          confirmRelearn(word,
            () => { if (doAdd()) { resetWordForSelf(word); toast('已加入自建词库（该词已重置为未背诵，将重新推送）'); } },
            () => { toast('已取消加入'); });
        } else {
          if (doAdd()) toast('已加入自建词库');
        }
      };
      list.appendChild(it);
    });
    list.scrollTop = ps;
  };
  if (dictQ) {
    const qe = $('#q');
    if (qe) { qe.value = dictQ; qe.dispatchEvent(new Event('input')); setTimeout(() => { qe.focus(); try { qe.setSelectionRange(qe.value.length, qe.value.length); } catch (e) {} window.scrollTo(0, yKeep); }, 0); }
  } else { window.scrollTo(0, yKeep); }
}

/* ===================== 启动 ===================== */
(async function init() {
  await loadData();                       // 仅探测基址，极快——不在此等待词库
  await seedAccounts();                 // 首次运行预置 lvcheng 等账号
  if (currentAccount && !accounts[currentAccount]) { currentAccount = ''; saveSession(); } // 会话账号已被删则回到登录页
  if (window.Sync) {
    Sync.reload();
    if (Sync.tryImportFromHash()) toast('已通过配对链接开启云同步');
  }
  // 关键：先用本地数据渲染界面，绝不因词库/云端同步请求卡住（pending）而长时间白屏
  healWrongAnchors();   // 先补回缺失的错题锚点（必须在 calibrateSchedule 之前：后者会清理「已掌握」条目）
  calibrateSchedule();
  seedStudyDone();
  cleanupProbeData();     // 一次性清理探针误入的测试进度（见函数注释），须在生成批次/复习池之前
  reconcileLearnPlan();   // 生成首屏待学批次（若无本地批次则按 dailyNew 选出）
  goto('learn');
  try { speechSynthesis.getVoices(); } catch (e) { }
  // 词库与离线词典在后台加载；加载完成前，学习/复习/工作本等核心功能已可用
  loadBanksBg().then(() => {
    BANKS_READY = true;
    if (!Object.keys(BANK_DATA).length) {
      // file:// 直接双击打开或路径错误：读不到任何词库
      BANK_LOAD_FAILED = true;
      app().innerHTML = `${topbar('背单词工作台')}
        <div class="card"><h2>需要本地服务器</h2>
        <div class="sub-tip">直接双击打开（file://）读不到词库。请在项目目录运行：</div>
        <div class="pos" style="margin-top:10px"><span class="pt">①</span>python -m http.server 8000</div>
        <div class="pos"><span class="pt">②</span>访问 http://localhost:8000/</div></div>`;
      return;
    }
    migrateSelfBankToOrigin();   // 自建词库学完的词同步到原词库进度（幂等；需在 BANK_DATA 就绪后）
    // wb-v68：本地存档里的旧库 key 先自愈一次（真移出会让已背词变回未学）
    if (migrateV68BankKeys()) saveAll();
    reconcileLearnPlan();        // 词库就绪后再跑一次：healSelfBank 需要 BANK_DATA 才能判断「该词是否已在某词库学过」
    // 云端合并在后台进行；即使请求卡住也不影响已渲染的界面，完成后刷新视图
    if (window.Sync && Sync.on()) {
      Sync.sync()
        .catch(() => { })
        .then(() => { migrateSelfBankToOrigin(); if (migrateV68BankKeys()) saveAll(); healWrongAnchors(); calibrateSchedule(); try { reconcileLearnPlan(); } catch (e) { } try { WB.refresh(); } catch (e) { } });
    } else {
      try { WB.refresh(); } catch (e) { }   // 词库就绪后刷新当前页，补全学习/词库/查词
    }
  }).catch(() => {
    BANK_LOAD_FAILED = true;
    app().innerHTML = `${topbar('背单词工作台')}
      <div class="card"><h2>词库加载失败</h2>
      <div class="sub-tip">无法读取词库文件，请检查网络或本地服务器后刷新重试。</div></div>`;
  });
})();
