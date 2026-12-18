// 一次性迁移：门卫推送双通道（方案C）
// meal_area 加门卫群机器人 webhook/secret；meal_area_member 加钉钉 userid
// 执行：node migrate-guard-channel.js（backend 目录，依赖 .env）；幂等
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
  const stmts = [
    ['meal_area', 'guard_webhook', "ALTER TABLE meal_area ADD COLUMN guard_webhook VARCHAR(255) DEFAULT NULL COMMENT '门卫群机器人Webhook（无手机号门卫走群推送）'"],
    ['meal_area', 'guard_webhook_secret', "ALTER TABLE meal_area ADD COLUMN guard_webhook_secret VARCHAR(120) DEFAULT NULL COMMENT '门卫群机器人加签密钥'"],
    ['meal_area_member', 'dingtalk_userid', "ALTER TABLE meal_area_member ADD COLUMN dingtalk_userid VARCHAR(64) DEFAULT NULL COMMENT '钉钉UserID（无手机号的企业钉钉账号走 userid 单聊）'"]
  ];
  let done = 0;
  for (const [table, col, sql] of stmts) {
    const [cols] = await conn.query(
      'SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=? AND TABLE_NAME=? AND COLUMN_NAME=?',
      [process.env.DB_NAME, table, col]
    );
    if (cols.length) { console.log(`跳过（已存在）: ${table}.${col}`); continue; }
    await conn.query(sql);
    console.log(`已添加: ${table}.${col}`);
    done++;
  }
  console.log(`迁移完成，新增字段 ${done} 个`);
  await conn.end();
})().catch(e => { console.error('迁移失败:', e.message); process.exit(1); });
