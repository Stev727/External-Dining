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

// 门卫确认放行结果页（手机端简洁样式）
function guardPage(title, body, ok) {
  const color = ok ? '#1aad19' : '#e6a23c';
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>
<style>body{font-family:-apple-system,sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;background:#f5f6f8}
.c{background:#fff;border-radius:16px;padding:40px 32px;max-width:340px;text-align:center;box-shadow:0 4px 20px rgba(0,0,0,.06)}
.i{font-size:52px}.t{font-size:20px;font-weight:600;color:${color};margin:14px 0 8px}.b{font-size:15px;color:#666;line-height:1.7}</style></head>
<body><div class="c"><div class="i">${ok ? '✅' : '⚠️'}</div><div class="t">${title}</div><div class="b">${body}</div></div></body></html>`;
}

// 门卫确认放行（钉钉放行预告内 token 免登链接，点击即回写；幂等）
router.get('/guard-confirm', async (req, res) => {
  try {
    const { v, d, t } = req.query;
    const id = parseInt(v);
    if (!id || !d || !verifyVisitToken(id, d, t)) return res.send(guardPage('链接无效', '确认链接无效或已过期，请联系管理员重新推送。', false));
    const [rows] = await pool.query('SELECT * FROM meal_visit WHERE id=?', [id]);
    if (!rows.length) return res.send(guardPage('记录不存在', '未找到该来访登记记录。', false));
    const visit = rows[0];
    if (visit.status === 'cancelled') return res.send(guardPage('访客已取消', '该访客已取消来访，无需确认放行。', false));
    if (visit.guard_confirmed) {
      const t0 = visit.guard_confirm_time ? String(visit.guard_confirm_time).slice(0, 16).replace('T', ' ') : '';
      return res.send(guardPage('此前已确认', `${visit.name}（凭证码 ${visit.code}）已于 ${t0} 确认放行，无需重复操作。`, true));
    }
    await pool.query('UPDATE meal_visit SET guard_confirmed=1, guard_confirm_time=NOW() WHERE id=?', [id]);
    res.send(guardPage('已确认放行', `访客：<b>${visit.name}</b>（凭证码 <b>${visit.code}</b>）<br>到场后请核对凭证码与登记信息。`, true));
  } catch (err) {
    console.error('[guard-confirm] 异常:', err.message);
    res.send(guardPage('操作失败', '系统异常，请稍后重试或联系管理员。', false));
  }
});

module.exports = router;
