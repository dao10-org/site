-- 道星：三到七人的自治小团体，自愿在平台上登记。
-- 道星和道场之间没有隶属；道星之间也没有上下级（几个道星可以自称同一个“星座”，只是一个标签）。
-- 登记内容本身在 GitHub 仓库 src/_daoxing/S-0001.json；这里只记编号、谁可以修改和撤回、每日次数。
-- 编号 = seq，按登记顺序递增，撤回后不再重复使用。
CREATE TABLE daoxing (
  seq        INTEGER PRIMARY KEY AUTOINCREMENT, -- 编号 S-0001 的数字部分
  user_id    TEXT,                      -- 登记人（可以修改、撤回）；注销账号后为 NULL
  name       TEXT NOT NULL,
  status     TEXT NOT NULL DEFAULT 'listed', -- listed 已登记 | withdrawn 已撤回 | removed 平台移除 | failed 保存失败
  created_at TEXT NOT NULL,             -- 只记日期
  edit_day   TEXT,
  edit_count INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX daoxing_user ON daoxing(user_id, created_at);
