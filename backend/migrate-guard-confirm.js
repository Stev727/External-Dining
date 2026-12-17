// 一次性迁移：meal_visit 增加门卫确认字段（guard_confirmed/guard_confirm_time）
// 执行：node migrate-guard-confirm.js（在 backend 目录下，依赖 .env）；幂等，字段已存在则跳过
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
  const [cols] = await conn.query(
    "SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=? AND TABLE_NAME='meal_visit'",
    [process.env.DB_NAME]
  );
  const have = new Set(cols.map(c => c.COLUMN_NAME));
  const stmts = [
    ["guard_confirmed", "ALTER TABLE meal_visit ADD COLUMN guard_confirmed TINYINT NOT NULL DEFAULT 0 COMMENT '门卫确认放行 0/1'"],
    ["guard_confirm_time", "ALTER TABLE meal_visit ADD COLUMN guard_confirm_time DATETIME DEFAULT NULL COMMENT '门卫点击确认的时间'"]
  ];
  let done = 0;
  for (const [col, sql] of stmts) {
    if (have.has(col)) { console.log(`跳过（已存在）: ${col}`); continue; }
    await conn.query(sql);
    console.log(`已添加: ${col}`);
    done++;
  }
  console.log(`迁移完成，新增字段 ${done} 个`);
  await conn.end();
})().catch(e => { console.error('迁移失败:', e.message); process.exit(1); });
