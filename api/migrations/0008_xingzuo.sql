-- 星座：几个道星连成的网络，编号 C-0001 起。
-- 星座由一个道星发起；其他道星申请加入（任何一个成员道星同意即可）或被邀请加入（本人同意）。
-- 星座内部是“连线”，不是上下级：两颗道星之间的线要双方确认，任何一方都可以随时断开。
-- 没有连线的道星也可以留在星座里；一个道星可以属于几个星座。
-- 这里是结构的“底账”；公开的内容由它生成，写到仓库 src/_xingzuo/C-0001.json。
CREATE TABLE xingzuo (
  seq        INTEGER PRIMARY KEY AUTOINCREMENT, -- 编号 C-0001 的数字部分，不重复使用
  name       TEXT NOT NULL,
  intro      TEXT NOT NULL,
  founder    INTEGER NOT NULL,           -- 发起的道星（daoxing.seq）
  status     TEXT NOT NULL DEFAULT 'listed', -- listed | dissolved（成员全部离开）| removed（平台移除）
  created_at TEXT NOT NULL,
  edit_day   TEXT,
  edit_count INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE xingzuo_members (
  cz        INTEGER NOT NULL,            -- xingzuo.seq
  star      INTEGER NOT NULL,            -- daoxing.seq
  joined_at TEXT NOT NULL,
  PRIMARY KEY (cz, star)
);
CREATE INDEX xingzuo_members_star ON xingzuo_members(star);

-- 连线：a < b，无方向
CREATE TABLE xingzuo_links (
  cz INTEGER NOT NULL,
  a  INTEGER NOT NULL,
  b  INTEGER NOT NULL,
  PRIMARY KEY (cz, a, b)
);

-- 待确认的请求（不公开）：join 申请加入 | invite 邀请加入 | link 连线
CREATE TABLE xingzuo_requests (
  id         TEXT PRIMARY KEY,
  cz         INTEGER NOT NULL,
  kind       TEXT NOT NULL,
  from_star  INTEGER NOT NULL,
  to_star    INTEGER,                    -- join 时为空：任何一个成员道星都可以同意
  created_at TEXT NOT NULL
);
CREATE INDEX xingzuo_requests_cz ON xingzuo_requests(cz);
