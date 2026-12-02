#!/bin/bash
# 访客管理系统部署 v3（CentOS7 + Node16 + MySQL5.7 兼容）- 192.168.200.14
# 用法: bash deploy3.sh '<MySQL root 密码>'
set -e
RPW="$1"
DBU="meal"
DPW=$(openssl rand -hex 16)
N16=/opt/node-v16.20.2-linux-x64

echo "=== 1. Node16 环境（glibc 2.17 兼容） ==="
mkdir -p /opt
[ -d "$N16" ] || tar xJf /tmp/node16.tar.xz -C /opt/
ln -sf $N16/bin/node /usr/local/bin/node
ln -sf $N16/bin/npm  /usr/local/bin/npm
echo "node: $(node -v)"

echo "=== 2. 代码 ==="
[ -d /opt/meal-order/backend ] || tar xzf /tmp/meal-deploy.tar.gz -C /opt/
ls -d /opt/meal-order/backend

echo "=== 3. 重建库 + 专用用户（仅授权 meal_order） ==="
mysql -uroot -p"$RPW" 2>/dev/null <<SQL
DROP DATABASE IF EXISTS meal_order;
CREATE DATABASE meal_order DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_general_ci;
DROP USER IF EXISTS '${DBU}'@'localhost';
CREATE USER '${DBU}'@'localhost' IDENTIFIED BY '${DPW}';
GRANT ALL PRIVILEGES ON meal_order.* TO '${DBU}'@'localhost';
FLUSH PRIVILEGES;
SQL

echo "=== 4. 导入数据 + 清测试业务数据 ==="
mysql -uroot -p"$RPW" meal_order < /tmp/meal_dump57.sql 2>/dev/null
mysql -uroot -p"$RPW" meal_order 2>/dev/null <<SQL
TRUNCATE meal_order;
TRUNCATE meal_visit;
TRUNCATE meal_exec_confirm;
TRUNCATE meal_exec_push;
SQL
echo "DB_OK: $(mysql -u"$DBU" -p"$DPW" meal_order -N -e 'SELECT COUNT(*) FROM meal_area' 2>/dev/null) areas / $(mysql -u"$DBU" -p"$DPW" meal_order -N -e 'SELECT COUNT(*) FROM meal_area_member' 2>/dev/null) members / order表=$(mysql -u"$DBU" -p"$DPW" meal_order -N -e 'SELECT COUNT(*) FROM meal_order' 2>/dev/null) 条"

echo "=== 5. .env（专用用户 meal 连接） ==="
JWT=$(openssl rand -hex 24)
cat > /opt/meal-order/backend/.env <<ENV
PORT=8080
DB_HOST=127.0.0.1
DB_PORT=3306
DB_USER=$DBU
DB_PASSWORD=$DPW
DB_NAME=meal_order
WX_APPID=wx5ef7045b02e21f4c
WX_SUB_TEMPLATE_ID=
JWT_SECRET=$JWT
ADMIN_PASSWORD=meal@2026
DINGTALK_AGENT_ID=5127555524
ENV
echo "ENV_OK"

echo "=== 6. systemd 服务 ==="
cat > /etc/systemd/system/meal-visitor.service <<UNIT
[Unit]
Description=Meal Visitor System (zhongjian)
After=network.target mysqld.service mariadb.service

[Service]
WorkingDirectory=/opt/meal-order/backend
ExecStart=$N16/bin/node src/server.js
Restart=always
RestartSec=3
Environment=NODE_ENV=production

[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload
systemctl enable --now meal-visitor

echo "=== 7. 启动验证 ==="
sleep 5
systemctl is-active meal-visitor
curl -s --max-time 5 http://127.0.0.1:8080/api/config | head -c 120
echo
echo "=== DEPLOY_DONE ==="
