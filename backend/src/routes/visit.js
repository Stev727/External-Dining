const express = require('express');
const { pool } = require('../db');
const { verifyVisitToken, nowBJ } = require('../services/visit-push');
const { notifyVisitConfirmed, createVisitCalendarEvent } = require('../services/dingtalk');

const router = express.Router();

// 被访人确认页数据（token 免登）
router.get('/page-data', async (req, res) => {
  try {
    const { v, d, t } = req.query;
    const id = parseInt(v);
    if (!id || !d || !verifyVisitToken(id, d, t)) return res.json({ code: 403, msg: '链接无效或已过期' });
    const [rows] = await pool.query('SELECT * FROM meal_visit WHERE id=?', [id]);
    if (!rows.length) return res.json({ code: 404, msg: '登记记录不存在' });
    const v0 = rows[0];
    res.json({
      code: 0,
      data: {
        name: v0.name,
        phone: v0.phone,
        company: v0.company,
        visit_date: v0.visit_date,
        arrive_time: v0.arrive_time,
        host_dept: v0.host_dept,
        host_person: v0.host_person,
        reason: v0.reason || '',
        code: v0.code,
        status: v0.status
      }
    });
  } catch (err) {
    console.error('[visit-page] 异常:', err.message);
    res.json({ code: 500, msg: '加载失败：' + err.message });
  }
});

// 被访人确认：status confirmed(接待) | declined(无法接待)
router.post('/confirm', async (req, res) => {
  try {
    const { v, d, t, status } = req.body;
    const id = parseInt(v);
    if (!id || !d || !verifyVisitToken(id, d, t)) return res.json({ code: 403, msg: '链接无效或已过期' });
    if (!['confirmed', 'declined'].includes(status)) return res.json({ code: 400, msg: '参数错误' });
    const [rows] = await pool.query('SELECT * FROM meal_visit WHERE id=?', [id]);
    if (!rows.length) return res.json({ code: 404, msg: '登记记录不存在' });
    const visit = rows[0];
    if (visit.status === 'cancelled') return res.json({ code: 409, msg: '该访客已取消来访，无需确认' });

    await pool.query('UPDATE meal_visit SET status=?, confirm_at=NOW() WHERE id=?', [status, id]);
    const [updated] = await pool.query('SELECT * FROM meal_visit WHERE id=?', [id]);
    notifyVisitConfirmed(updated[0]).catch(e => console.error('[visit-confirm] 门卫通知失败:', e.message)); // 异步，不阻塞
    // 钉钉日程暂不启用（用户 2026-11-28 决定先不加日程）：createVisitCalendarEvent 保留，需要时恢复下行
    // if (status === 'confirmed') createVisitCalendarEvent(updated[0]).catch(e => console.error('[visit-confirm] 日程创建失败:', e.message));

    res.json({ code: 0, msg: status === 'confirmed' ? '已确认接待' : '已登记为无法接待' });
  } catch (err) {
    console.error('[visit-confirm] 异常:', err.message);
    res.json({ code: 500, msg: '确认失败：' + err.message });
  }
});

module.exports = router;
