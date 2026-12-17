const express = require('express');
const { pool, getConfig, getPlaces } = require('../db');
const { code2Session, getPhoneNumber } = require('../services/wechat');
const { notifyNewOrder } = require('../services/dingtalk');
const jwt = require('jsonwebtoken');

const router = express.Router();
const JWT_SECRET = process.env.JWT_SECRET || 'meal-order-jwt-secret-change-me';

// 频控（内存版：同 key 滑动窗口）
const hits = new Map();
function rateLimit(key, windowMs, max) {
  const now = Date.now();
  const arr = (hits.get(key) || []).filter(t => now - t < windowMs);
  arr.push(now);
  hits.set(key, arr);
  return arr.length > max;
}

function genQueryCode() {
  const chars = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  let s = '';
  for (let i = 0; i < 6; i++) s += chars[Math.floor(Math.random() * chars.length)];
  return s;
}

function auth(req, res, next) {
  const token = (req.headers.authorization || '').replace('Bearer ', '');
  try {
    req.user = jwt.verify(token, JWT_SECRET);
    next();
  } catch (e) {
    res.status(401).json({ code: 401, msg: '登录失效' });
  }
}

// 小程序登录：code 换 openid
router.post('/wx/login', async (req, res) => {
  try {
    const { code } = req.body;
    if (!code) return res.json({ code: 400, msg: '缺少 code' });
    const session = await code2Session(code);
    await pool.query(
      'INSERT INTO wx_user (openid, unionid) VALUES (?, ?) ON DUPLICATE KEY UPDATE unionid=VALUES(unionid)',
      [session.openid, session.unionid || null]
    );
    // 回填历史姓名/手机号，前端自动带出
    const [users] = await pool.query('SELECT name, phone FROM wx_user WHERE openid=?', [session.openid]);
    const token = jwt.sign({ openid: session.openid }, JWT_SECRET, { expiresIn: '30d' });
    res.json({ code: 0, data: { token, openid: session.openid, name: users[0]?.name || '', phone: users[0]?.phone || '' } });
  } catch (e) {
    res.json({ code: 500, msg: e.message });
  }
});

// 绑定手机号（一键授权）
router.post('/wx/phone', auth, async (req, res) => {
  try {
    const { code, name } = req.body;
    const phone = await getPhoneNumber(code);
    await pool.query('UPDATE wx_user SET phone=?, name=COALESCE(NULLIF(?,\'\'), name) WHERE openid=?', [phone, name || '', req.user.openid]);
    res.json({ code: 0, data: { phone } });
  } catch (e) {
    res.json({ code: 500, msg: e.message });
  }
});

// 提交订餐
router.post('/order', auth, async (req, res) => {
  try {
    const openid = req.user.openid;
    const ip = req.headers['x-real-ip'] || req.socket.remoteAddress || '';
    if (rateLimit('ip:' + ip, 60000, 5)) return res.json({ code: 429, msg: '操作过于频繁，请稍后再试' });

    const { meal_date, meal_type, name, phone, company, host_dept, headcount, remark, area_id, visit_to, place } = req.body;
    if (!meal_date || !meal_type || !name || !phone || !company || !host_dept) {
      return res.json({ code: 400, msg: '请填写完整必填项' });
    }
    if (!area_id) return res.json({ code: 400, msg: '请选择到访区域' });
    if (!visit_to || !visit_to.trim()) return res.json({ code: 400, msg: '请填写被访问人' });
    const [areaChk] = await pool.query('SELECT id FROM meal_area WHERE id=? AND enabled=1', [area_id]);
    if (!areaChk.length) return res.json({ code: 400, msg: '所选区域不存在' });
    if (!/^1[3-9]\d{9}$/.test(phone)) return res.json({ code: 400, msg: '手机号格式不正确' });
    if (rateLimit('ph:' + phone, 86400000, 10)) return res.json({ code: 429, msg: '该手机号今日提交次数已达上限' });

    const types = meal_type.split(',');
    for (const mt of types) {
      const [dup] = await pool.query(
        `SELECT id, query_code FROM meal_order WHERE phone=? AND meal_date=? AND FIND_IN_SET(?, meal_type) AND status != 'rejected' LIMIT 1`,
        [phone, meal_date, mt]
      );
      if (dup.length) {
        return res.json({ code: 409, msg: `该手机号 ${meal_date} 的「${mt === 'breakfast' ? '早餐' : mt === 'lunch' ? '午餐' : '晚餐'}」已提交过（凭证码 ${dup[0].query_code}）。同日不同餐别可继续提交，如需修改已提交餐别请联系接待人`, data: { duplicate: true } });
      }
    }

    // 自选就餐地点：选了具体地点则直接进入已分配状态；未选/unknown 交管理端分配
    let selfPlace = null;
    if (place && place !== 'unknown') {
      const [pr] = await pool.query('SELECT * FROM meal_place WHERE code=? AND enabled=1', [place]);
      if (!pr.length) return res.json({ code: 400, msg: '所选就餐地点不存在或已停用' });
      selfPlace = pr[0];
    }

    const [r] = await pool.query(
      `INSERT INTO meal_order (query_code, openid, meal_date, meal_type, name, phone, company, host_dept, headcount, remark, area_id, visit_to, client_ip)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [genQueryCode(), openid, meal_date, meal_type, name, phone, company, host_dept, headcount || 1, remark || '', area_id, visit_to.trim(), ip]
    );
    if (selfPlace) {
      await pool.query(
        `UPDATE meal_order SET status='assigned', assigned_place=?, assigned_at=NOW(), assigned_by='user', est_amount=? WHERE id=?`,
        [selfPlace.code, (headcount || 1) * (+selfPlace.price || 0), r.insertId]
      );
    }
    await pool.query('UPDATE wx_user SET name=?, phone=? WHERE openid=?', [name, phone, openid]);

    const [rows] = await pool.query('SELECT * FROM meal_order WHERE id=?', [r.insertId]);
    notifyNewOrder(rows[0]); // 异步，不阻塞响应（区域成员分配通知）
    const { notifyOrderNewToGuard } = require('../services/dingtalk');
    notifyOrderNewToGuard(rows[0]).catch(e => console.error('[order-guard] 通知异常:', e.message)); // 异步：门卫放行预告
    if (selfPlace && openid) {
      // 自选地点即视为分配完成，当场推送订阅消息（异步）
      const { sendSubscribeMessage, buildAssignMsg } = require('../services/wechat');
      sendSubscribeMessage(openid, buildAssignMsg(rows[0]))
        .then(rr => pool.query('UPDATE meal_order SET push_status=? WHERE id=?', [rr.status, r.insertId]))
        .catch(() => {});
    }
    res.json({
      code: 0,
      data: {
        query_code: rows[0].query_code,
        self_assigned: !!selfPlace,
        place_name: selfPlace ? selfPlace.name : ''
      }
    });
  } catch (e) {
    res.json({ code: 500, msg: e.message });
  }
});

// 我的订单（小程序 openid 带出）
router.get('/order/my', auth, async (req, res) => {
  const [rows] = await pool.query('SELECT * FROM meal_order WHERE openid=? ORDER BY id DESC LIMIT 50', [req.user.openid]);
  const placeNames = await getPlaces();
  const places = [...new Set(rows.filter(r => r.assigned_place).map(r => r.assigned_place))];
  let routeMaps = {};
  if (places.length) {
    const [maps] = await pool.query('SELECT * FROM meal_route_map WHERE place IN (?) AND enabled=1 ORDER BY sort', [places]);
    for (const p of places) routeMaps[p] = maps.filter(m => m.place === p);
  }
  res.json({ code: 0, data: { orders: attachCancelInfo(rows), routeMaps, placeNames } });
});

// 附加取消资格：can_cancel / cancel_deadline（前端显示取消按钮依据）
async function attachCancelInfo(rows) {
  const { getExtCancelDeadlines, orderCanCancel } = require('../services/visit-push');
  const deadlines = await getExtCancelDeadlines();
  const bj = new Date().toLocaleString('sv-SE', { timeZone: 'Asia/Shanghai' });
  return rows.map(o => {
    if (!['pending', 'assigned'].includes(o.status)) return { ...o, can_cancel: false, cancel_deadline: null };
    const chk = orderCanCancel(deadlines, o.meal_type, bj, String(o.meal_date));
    return { ...o, can_cancel: chk.ok, cancel_deadline: chk.deadline };
  });
}

// 凭证码/手机号查询（含路线图与进入说明；手机号可单独查全部记录，限流防枚举）
router.post('/order/query', async (req, res) => {
  try {
    const { query_code, phone, meal_date } = req.body;
    let rows;
    if (query_code) {
      [rows] = await pool.query('SELECT * FROM meal_order WHERE query_code=?', [query_code.trim().toUpperCase()]);
    } else if (phone && meal_date) {
      [rows] = await pool.query('SELECT * FROM meal_order WHERE phone=? AND meal_date=? ORDER BY id DESC', [phone, meal_date]);
    } else if (phone) {
      if (rateLimit('qph:' + phone, 60000, 3)) return res.json({ code: 429, msg: '查询过于频繁，请稍后再试' });
      [rows] = await pool.query('SELECT * FROM meal_order WHERE phone=? ORDER BY id DESC LIMIT 50', [phone]);
    } else {
      return res.json({ code: 400, msg: '请输入凭证码，或手机号' });
    }
    if (!rows.length) return res.json({ code: 404, msg: '未找到订餐记录' });

    const places = [...new Set(rows.filter(r => r.assigned_place).map(r => r.assigned_place))];
    const placeNames = await getPlaces();
    let routeMaps = {};
    if (places.length) {
      const [maps] = await pool.query('SELECT * FROM meal_route_map WHERE place IN (?) AND enabled=1 ORDER BY sort', [places]);
      for (const p of places) routeMaps[p] = maps.filter(m => m.place === p);
    }
    res.json({ code: 0, data: { orders: attachCancelInfo(rows), routeMaps, placeNames } });
  } catch (e) {
    res.json({ code: 500, msg: e.message });
  }
});

// 我的来访登记（openid 带出，附加取消资格；join 区域带出地点便于地图导航）
router.get('/visit/my', auth, async (req, res) => {
  const [rows] = await pool.query(
    'SELECT v.*, a.name AS area_name, a.location_name, a.latitude, a.longitude FROM meal_visit v LEFT JOIN meal_area a ON v.area_id=a.id WHERE v.openid=? ORDER BY v.id DESC LIMIT 50',
    [req.user.openid]
  );
  const { visitCanCancel } = require('../services/visit-push');
  const bj = new Date().toLocaleString('sv-SE', { timeZone: 'Asia/Shanghai' });
  const out = [];
  for (const v of rows) {
    out.push({
      ...v,
      can_cancel: !['cancelled'].includes(v.status) ? await visitCanCancel(String(v.visit_date), bj) : false
    });
  }
  res.json({ code: 0, data: out });
});

// 手机号查询来访记录（小程序一键授权手机号后直接查询，限流防枚举）
router.post('/visit/byphone', async (req, res) => {
  try {
    const { phone } = req.body;
    if (!/^1[3-9]\d{9}$/.test(phone || '')) return res.json({ code: 400, msg: '手机号格式不正确' });
    if (rateLimit('vph:' + phone, 60000, 3)) return res.json({ code: 429, msg: '查询过于频繁，请稍后再试' });
    const [rows] = await pool.query(
      'SELECT v.*, a.name AS area_name, a.location_name, a.latitude, a.longitude FROM meal_visit v LEFT JOIN meal_area a ON v.area_id=a.id WHERE v.phone=? ORDER BY v.id DESC LIMIT 50',
      [phone]
    );
    const { visitCanCancel } = require('../services/visit-push');
    const bj = new Date().toLocaleString('sv-SE', { timeZone: 'Asia/Shanghai' });
    const out = [];
    for (const v of rows) {
      out.push({
        ...v,
        can_cancel: !['cancelled'].includes(v.status) ? await visitCanCancel(String(v.visit_date), bj) : false
      });
    }
    res.json({ code: 0, data: out });
  } catch (e) {
    res.json({ code: 500, msg: e.message });
  }
});

// 公开配置（接待部门/区域选项等）
router.get('/config', async (req, res) => {
  const raw = await getConfig('host_depts');
  let list = [];
  try { list = JSON.parse(raw || '[]'); } catch (e) { /* ignore */ }
  // 部门自带区域属性 [{name, area_id}]；补区域名便于小程序只读展示
  const [areas] = await pool.query('SELECT id, name FROM meal_area WHERE enabled=1');
  const areaName = Object.fromEntries(areas.map(a => [a.id, a.name]));
  const depts = list.map(d => typeof d === 'string' ? { name: d, area_id: null, area_name: '' } : { name: d.name, area_id: d.area_id, area_name: areaName[d.area_id] || '' });
  const [ar] = await pool.query('SELECT id, name, location_name, latitude, longitude FROM meal_area WHERE enabled=1 ORDER BY sort, id');
  const [places] = await pool.query('SELECT code, name FROM meal_place WHERE enabled=1 ORDER BY sort, id');
  res.json({ code: 0, data: { host_depts: depts, areas: ar, places } });
});

// ========== 来访登记（含纯来访，不就餐） ==========
router.post('/visit', auth, async (req, res) => {
  try {
    const openid = req.user.openid;
    const ip = req.headers['x-real-ip'] || req.socket.remoteAddress || '';
    if (rateLimit('ip:' + ip, 60000, 5)) return res.json({ code: 429, msg: '操作过于频繁，请稍后再试' });

    const { visit_date, arrive_time, name, phone, company, host_dept, host_person, host_phone, reason } = req.body;
    if (!visit_date || !arrive_time || !name || !phone || !company || !host_dept || !host_person || !host_phone) {
      return res.json({ code: 400, msg: '请填写完整必填项（含预计到达时间）' });
    }
    if (!/^1[3-9]\d{9}$/.test(phone)) return res.json({ code: 400, msg: '访客手机号格式不正确' });
    if (!/^1[3-9]\d{9}$/.test(host_phone)) return res.json({ code: 400, msg: '被访人手机号格式不正确（用于钉钉确认）' });
    if (!/^\d{2}:\d{2}$/.test(arrive_time)) return res.json({ code: 400, msg: '预计到达时间格式不正确' });
    if (rateLimit('ph:' + phone, 86400000, 10)) return res.json({ code: 429, msg: '该手机号今日提交次数已达上限' });

    // 同手机号同一天同被访部门防重（未取消的）
    const [dup] = await pool.query(
      `SELECT id, code FROM meal_visit WHERE phone=? AND visit_date=? AND host_dept=? AND status != 'cancelled' LIMIT 1`,
      [phone, visit_date, host_dept]
    );
    if (dup.length) {
      return res.json({ code: 409, msg: `该手机号 ${visit_date} 已登记来访（登记码 ${dup[0].code}），如需修改请先取消原登记`, data: { duplicate: true } });
    }

    // 按被访部门从配置取所属区域（部门自带区域属性，单一数据源）
    const raw = await getConfig('host_depts');
    let deptCfg = [];
    try { deptCfg = JSON.parse(raw || '[]'); } catch (e) { /* ignore */ }
    const hit = deptCfg.find(d => (typeof d === 'string' ? d : d.name) === host_dept);
    const areaId = hit && typeof hit === 'object' ? hit.area_id : null;
    if (!areaId) {
      return res.json({ code: 400, msg: `部门「${host_dept}」未设置所属区域，请联系管理员在后台「被访部门」中为该部门选择区域` });
    }

    const [r] = await pool.query(
      `INSERT INTO meal_visit (code, openid, visit_date, arrive_time, name, phone, company, host_dept, host_person, host_phone, reason, area_id)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      [genQueryCode(), openid, visit_date, arrive_time, name, phone, company, host_dept, host_person.trim(), host_phone, reason || '', areaId]
    );
    await pool.query('UPDATE wx_user SET name=?, phone=? WHERE openid=?', [name, phone, openid]);

    const [rows] = await pool.query('SELECT * FROM meal_visit WHERE id=?', [r.insertId]);
    const visit = rows[0];
    // 异步通知：门卫放行预告 + 被访人钉钉确认（token 免登链接）
    const { visitToken } = require('../services/visit-push');
    const adminBase = (await getConfig('admin_base_url')) || 'http://10.1.4.23:48081/';
    const origin = adminBase.replace(/admin\/?$/, '');
    const confirmLink = `${origin}visit.html?v=${visit.id}&d=${visit.visit_date}&t=${visitToken(visit.id, visit.visit_date)}`;
    const guardConfirmLink = `${origin}api/visit/guard-confirm?v=${visit.id}&d=${visit.visit_date}&t=${visitToken(visit.id, visit.visit_date)}`;
    const { notifyVisitNew } = require('../services/dingtalk');
    notifyVisitNew(visit, confirmLink, guardConfirmLink).catch(e => console.error('[visit] 通知异常:', e.message));

    res.json({ code: 0, data: { code: visit.code } });
  } catch (e) {
    res.json({ code: 500, msg: e.message });
  }
});

// 取消来访登记（截止前）：推门卫撤放行 + 通知被访人
router.post('/visit/cancel', auth, async (req, res) => {
  try {
    const { id } = req.body;
    const [rows] = await pool.query('SELECT * FROM meal_visit WHERE id=? AND openid=?', [id, req.user.openid]);
    if (!rows.length) return res.json({ code: 404, msg: '登记记录不存在' });
    const visit = rows[0];
    if (['cancelled'].includes(visit.status)) return res.json({ code: 409, msg: '该登记已取消' });

    const { visitCanCancel } = require('../services/visit-push');
    const bj = new Date().toLocaleString('sv-SE', { timeZone: 'Asia/Shanghai' });
    const ok = await visitCanCancel(String(visit.visit_date), bj);
    if (!ok) {
      const t = await require('../services/visit-push').getVisitCancelTime();
      return res.json({ code: 403, msg: `已超过取消截止时间（${t}），如需变更请联系被访人或门卫` });
    }
    await pool.query(`UPDATE meal_visit SET status='cancelled', cancelled_at=NOW() WHERE id=?`, [id]);
    const { notifyVisitCancel } = require('../services/dingtalk');
    notifyVisitCancel(visit).catch(e => console.error('[visit-cancel] 通知异常:', e.message));
    res.json({ code: 0, msg: '已取消来访登记' });
  } catch (e) {
    res.json({ code: 500, msg: e.message });
  }
});

// ========== 外部人员取消就餐 ==========
router.post('/order/cancel', auth, async (req, res) => {
  try {
    const { id } = req.body;
    const [rows] = await pool.query('SELECT * FROM meal_order WHERE id=? AND openid=?', [id, req.user.openid]);
    if (!rows.length) return res.json({ code: 404, msg: '订餐记录不存在' });
    const order = rows[0];
    if (order.status === 'cancelled') return res.json({ code: 409, msg: '该订单已取消' });
    if (order.status === 'rejected') return res.json({ code: 409, msg: '该订单已被拒绝，无需取消' });

    const { getExtCancelDeadlines, orderCanCancel } = require('../services/visit-push');
    const deadlines = await getExtCancelDeadlines();
    const bj = new Date().toLocaleString('sv-SE', { timeZone: 'Asia/Shanghai' });
    const chk = orderCanCancel(deadlines, order.meal_type, bj, String(order.meal_date));
    if (!chk.ok) {
      return res.json({ code: 403, msg: `已超过取消截止时间（${chk.deadline}），如需变更请联系接待人` });
    }
    await pool.query(`UPDATE meal_order SET status='cancelled', cancelled_at=NOW() WHERE id=?`, [id]);

    const [areas] = await pool.query('SELECT name FROM meal_area WHERE id=?', [order.area_id]);
    const { notifyOrderCancel } = require('../services/dingtalk');
    notifyOrderCancel(order, areas[0]?.name || '').catch(e => console.error('[order-cancel] 通知异常:', e.message));
    res.json({ code: 0, msg: '已取消就餐，接待人员会收到通知' });
  } catch (e) {
    res.json({ code: 500, msg: e.message });
  }
});

module.exports = router;
