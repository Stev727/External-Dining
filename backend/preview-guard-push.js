// 一次性：把指定来访记录按「门卫放行预告」格式推送到指定钉钉手机号（预览用，不惊动真门卫）
// 用法: node preview-guard-push.js <凭证码> <手机号>
require('dotenv').config();
const { pool } = require('./src/db');
const { sendDingtalkMarkdown } = require('./src/services/dingtalk');

function fmtDate(d) {
  if (!d) return '-';
  const dt = new Date(d);
  if (isNaN(dt)) return String(d);
  const week = ['日', '一', '二', '三', '四', '五', '六'][dt.getDay()];
  return `${dt.getMonth() + 1}月${dt.getDate()}日 周${week}`;
}

(async () => {
  const code = process.argv[2];
  const mobile = process.argv[3];
  if (!code || !mobile) { console.log('USAGE: node preview-guard-push.js <code> <mobile>'); process.exit(1); }
  const [rows] = await pool.query('SELECT * FROM meal_visit WHERE code=?', [code]);
  const v = rows[0];
  if (!v) { console.log('VISIT_NOT_FOUND:' + code); process.exit(1); }
  const text = [
    `### 【来访登记 · 放行预告】`,
    `- 来访日期：**${fmtDate(v.visit_date)}**`,
    `- 预计到达：**${v.arrive_time}**`,
    `- 访客：**${v.name}**（${v.phone}）`,
    `- 单位：${v.company || '-'}`,
    `- 被访部门：${v.host_dept} / 被访人：${v.host_person}`,
    `- 人数：**${v.headcount || 1}**`,
    `- 凭证码：${v.code}`,
    '\n访客到场出示凭证码核对后放行；被访人确认后会有后续通知。'
  ].join('\n');
  const r = await sendDingtalkMarkdown('来访登记 · 放行预告（预览）', text, [mobile]);
  console.log('PUSH_RESULT:' + JSON.stringify(r));
  process.exit(0);
})().catch(e => { console.error('ERR:' + e.message); process.exit(1); });
