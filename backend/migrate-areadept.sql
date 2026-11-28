-- 区域化门卫改造迁移（MySQL 8：逐条执行，重复列报 1060 可忽略）
ALTER TABLE meal_guard ADD COLUMN area_id BIGINT DEFAULT NULL COMMENT '所属区域(按区域接收通知)';
ALTER TABLE meal_visit ADD COLUMN area_id BIGINT DEFAULT NULL COMMENT '所属区域(按被访部门映射)';
CREATE TABLE IF NOT EXISTS meal_area_dept (
  id BIGINT PRIMARY KEY AUTO_INCREMENT,
  area_id BIGINT NOT NULL,
  host_dept VARCHAR(50) NOT NULL,
  UNIQUE KEY uk_dept (host_dept)
) COMMENT '区域与被访部门对应关系';
