// 一次性迁移：host_depts 字符串数组 → [{name, area_id}]，合并 meal_area_dept 旧映射
// 执行：node migrate-deptarea.js（在 backend 目录下，依赖 .env）
require('dotenv').config();
const mysql = require('mysql2/promise');

(async () => {
  const conn = await mysql.createConnection({
    host: process.env.DB_HOST || '127.0.0.1',
    port: process.env.DB_PORT || 3306,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME
  });
  const [[row]] = await conn.query("SELECT cfg_value FROM meal_config WHERE cfg_key='host_depts'");
  let list = [];
  try { list = JSON.parse(row?.cfg_value || '[]'); } catch (e) { /* ignore */ }
  const [maps] = await conn.query('SELECT host_dept, area_id FROM meal_area_dept').catch(() => [[]]);
  const map = Object.fromEntries(maps.map(m => [m.host_dept, m.area_id]));
  const newList = list.map(d => {
    if (typeof d === 'string') return { name: d, area_id: map[d] || null };
    return { name: d.name, area_id: d.area_id || map[d.name] || null };
  });
  await conn.query("UPDATE meal_config SET cfg_value=? WHERE cfg_key='host_depts'", [JSON.stringify(newList)]);
  console.log('迁移完成:', JSON.stringify(newList, null, 0));
  await conn.end();
})().catch(e => { console.error('迁移失败:', e.message); process.exit(1); });
