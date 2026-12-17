// 一次性迁移：meal_area 增加区域地点字段（location_name/latitude/longitude）
// 执行：node migrate-area-location.js（在 backend 目录下，依赖 .env）
// 幂等：字段已存在则跳过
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
    "SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=? AND TABLE_NAME='meal_area'",
    [process.env.DB_NAME]
  );
  const have = new Set(cols.map(c => c.COLUMN_NAME));
  const stmts = [
    ["location_name", "ALTER TABLE meal_area ADD COLUMN location_name VARCHAR(100) DEFAULT NULL COMMENT '详细地点（小程序点击打开地图导航）'"],
    ["latitude", "ALTER TABLE meal_area ADD COLUMN latitude DECIMAL(10,6) DEFAULT NULL COMMENT '纬度'"],
    ["longitude", "ALTER TABLE meal_area ADD COLUMN longitude DECIMAL(10,6) DEFAULT NULL COMMENT '经度'"]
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
