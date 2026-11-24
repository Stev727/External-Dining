const crypto = require('crypto');
const { pool, getConfig, getPlaces } = require('../db');
const { sendDingtalkMarkdown, guardMobiles } = require('./dingtalk');

const MEAL_NAME = { breakfast: '早餐', lunch: '午餐', dinner: '晚餐' };

// 统一北京时间（'sv-SE' 格式输出 YYYY-MM-DD HH:MM:SS）
function nowBJ() {
  return new Date().toLocaleString('sv-SE', { timeZone: 'Asia/Shanghai' });
}
function fmtD(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}
// 被访人确认 token（免登，同高管确认页机制）
function visitToken(id, d) {
  return crypto.createHash('sha256').update(`${process.env.JWT_SECRET || 'meal-exec-secret'}|visit|${id}|${d}`).digest('hex').slice(0, 24);
}
function verifyVisitToken(id, d, t) {
  return String(t || '') === visitToken(id, d);
}

// 外部就餐取消截止：ext_cancel_deadline JSON 按餐别，默认 早08:30/午11:30/晚18:30
async function getExtCancelDeadlines() {
  const v = await getConfig('ext_cancel_deadline');
  let obj = {};
  try { obj = JSON.parse(v || '{}'); } catch (e) { /* ignore */ }
  return { breakfast: obj.breakfast || '08:30', lunch: obj.lunch || '11:30', dinner: obj.dinner || '18:30' };
}
// 订单是否可取消：未来用餐日期随时可取消；当天按餐别截止（多餐别取最早=最严）；已过日期不可取消
function orderCanCancel(deadlines, mealType, bj, d) {
  const today = bj.slice(0, 10);
  if (d > today) return { ok: true, deadline: null };
  if (d < today) return { ok: false, deadline: null };
  const hm = bj.slice(11, 16);
  const meals = (mealType || 'lunch').split(',');
  const dls = meals.map(m => deadlines[m] || '11:30').sort();
  return { ok: hm < dls[0], deadline: dls[0] };
}
// 来访取消截止：visit_cancel_time（默认当天 08:00 前可取消）
async function getVisitCancelTime() {
  const v = await getConfig('visit_cancel_time');
  return /^\d{2}:\d{2}$/.test(v || '') ? v : '08:00';
}
async function visitCanCancel(visitDate, bj) {
  const t = await getVisitCancelTime();
  const today = bj.slice(0, 10);
  if (visitDate > today) return true;   // 未来来访日期，随时可取消
  if (visitDate < today) return false;  // 已过来访日期
  return bj.slice(11, 16) < t;          // 当天按截止时间
}

// 门卫每日汇总：今日来访登记 + 今日就餐访客合并名单，guard_push_time（默认 07:30）触发
async function guardPushTick() {
  const v = await getConfig('guard_push_time');
  const pushTime = /^\d{2}:\d{2}$/.test(v || '') ? v : '07:30';
  const bj = nowBJ();
  const hm = bj.slice(11, 16);
  if (hm !== pushTime) return null;
  const today = bj.slice(0, 10);
  const [p] = await pool.query(`SELECT 1 FROM meal_exec_push WHERE d=? AND push_time=? AND target_meal='guard'`, [today, hm]);
  if (p.length) return null; // 今日已推过
  const r = await pushGuardDaily(today, pushTime);
  return r;
}

async function pushGuardDaily(today, pushTime) {
  const guards = await guardMobiles();
  const mark = async stats => {
    await pool.query(
      `INSERT INTO meal_exec_push (d, push_time, target_meal, target_date, pushed_at, stats) VALUES (?,?,?,?,NOW(),?)
       ON DUPLICATE KEY UPDATE pushed_at=NOW(), stats=VALUES(stats)`,
      [bjToday(), pushTime, 'guard', today, stats]
    );
  };
  if (!guards.length) { await mark('门卫名单为空，未推送'); return { ok: true, skipped: 'no_guard' }; }

  const [visits] = await pool.query(
    `SELECT * FROM meal_visit WHERE visit_date=? AND status != 'cancelled' ORDER BY arrive_time`, [today]);
  const [orders] = await pool.query(
    `SELECT * FROM meal_order WHERE meal_date=? AND status IN ('pending','assigned') ORDER BY id`, [today]);
  const places = await getPlaces();

  let n = 0;
  const lines = [];
  if (visits.length) {
    lines.push(`#### 一、来访登记（${visits.length} 人）`);
    for (const v of visits) {
      n++;
      const st = v.status === 'confirmed' ? '✅被访人已确认' : v.status === 'declined' ? '❌被访人无法接待' : '⏳待被访人确认';
      lines.push(`- **${v.arrive_time}** ${v.name}（${v.company}，${v.phone}）→ ${v.host_dept}/${v.host_person} ｜ 事由：${v.reason || '-'} ｜ ${st} ｜ 凭证码 ${v.code}`);
    }
  }
  if (orders.length) {
    lines.push(`#### 二、就餐访客`);
    const byDept = {};
    for (const o of orders) {
      n++;
      const key = o.host_dept;
      (byDept[key] = byDept[key] || []).push(o);
    }
    for (const [dept, list] of Object.entries(byDept)) {
      for (const o of list) {
        const place = o.assigned_place ? (places[o.assigned_place] || o.assigned_place) : '待分配';
        lines.push(`- ${MEAL_NAME[o.meal_type.split(',')[0]] || o.meal_type} ${o.name}（${o.company}，${o.phone}）→ ${dept} ｜ ${o.headcount} 人 ｜ 地点：${place} ｜ 凭证码 ${o.query_code}`);
      }
    }
  }
  if (!n) {
    await mark('今日无来访/就餐访客');
    return { ok: true, skipped: 'no_visitor' };
  }
  const text = [`### 【今日来访名单 · 门卫放行参考】${fmtD2(today)}`, `共 ${n} 位访客`, ...lines,
    '\n访客到场请核对姓名/凭证码后放行；名单如有变动会实时推送更新。'].join('\n');
  const r = await sendDingtalkMarkdown(`今日来访名单 ${today}`, text, guards);
  await mark(`来访${visits.length}+就餐${orders.length}人：成功推送`);
  return { ok: true, visits: visits.length, orders: orders.length };
}
function bjToday() { return nowBJ().slice(0, 10); }
function fmtD2(d) {
  const [y, m, dd] = d.split('-').map(Number);
  const week = ['日', '一', '二', '三', '四', '五', '六'][new Date(y, m - 1, dd).getDay()];
  return `${d}（周${week}）`;
}

module.exports = { nowBJ, fmtD, visitToken, verifyVisitToken, getExtCancelDeadlines, orderCanCancel, getVisitCancelTime, visitCanCancel, guardPushTick, pushGuardDaily };
