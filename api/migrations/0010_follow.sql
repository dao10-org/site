-- 关注与加入、道场公告、通知（站内通知 / 浏览器推送 / 订阅源）
--
-- 一个人只有一个平台账号，人人平等。账号和道场、道星之间可以有“关系”，可以同时有多个：
--   关注：自己点一下，随时取消。只有本人看得到；道场只看到人数。
--   成员：自己申请，道场（或道星的登记人）同意；随时可以退出。道场成员沿用 dojo_admins 表的 role = 'member'。
--   管理员：道场任命（dojo_admins.role = 'admin'，已有）。
-- 谁关注了、谁加入了，都不公开。

CREATE TABLE follows (
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  dojo_slug  TEXT NOT NULL,
  created_at INTEGER NOT NULL,              -- 毫秒
  PRIMARY KEY (user_id, dojo_slug)
);
CREATE INDEX follows_dojo ON follows(dojo_slug);

-- 加入申请：道场（kind = dojo，target = 道场代号）或道星（kind = star，target = 道星编号的数字）
CREATE TABLE join_requests (
  kind       TEXT NOT NULL,                 -- dojo | star
  target     TEXT NOT NULL,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  note       TEXT,                          -- 申请时的一句话（可选）
  created_at TEXT NOT NULL,                 -- 只记日期
  PRIMARY KEY (kind, target, user_id)
);
CREATE INDEX join_requests_user ON join_requests(user_id);

-- 道星成员（登记人本人不在这张表里，默认就是成员）
CREATE TABLE star_members (
  seq        INTEGER NOT NULL,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  PRIMARY KEY (seq, user_id)
);
CREATE INDEX star_members_user ON star_members(user_id);

-- 动态：道场名下的新文章（定时任务从网站的 /zh/updates.json 发现）和道场公告
CREATE TABLE feed (
  id         TEXT PRIMARY KEY,              -- 文章：'p:' + 网址；公告：随机
  dojo_slug  TEXT NOT NULL,
  kind       TEXT NOT NULL,                 -- post | notice
  title      TEXT NOT NULL,
  body       TEXT,                          -- 公告正文
  url        TEXT,                          -- 文章网址
  audience   TEXT NOT NULL DEFAULT 'all',   -- all（关注者和成员，也出现在公开页面和订阅源）| members（只给成员）
  created_at INTEGER NOT NULL               -- 毫秒
);
CREATE INDEX feed_dojo ON feed(dojo_slug, created_at);

-- 成为道场成员的时间（毫秒）。通知只列出关注或加入前一周以来的动态；以前就是成员的记为 0
ALTER TABLE dojo_admins ADD COLUMN joined_at INTEGER NOT NULL DEFAULT 0;

-- 通知看到哪里了（毫秒）；0 = 还没有关注或加入过任何道场
ALTER TABLE users ADD COLUMN notices_seen INTEGER NOT NULL DEFAULT 0;

-- 浏览器推送：浏览器给的推送地址和公钥（不是个人信息，但能用来给这个浏览器发通知，取消订阅或注销即删除）
CREATE TABLE push_subs (
  endpoint_hash TEXT PRIMARY KEY,           -- SHA-256(endpoint)
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  endpoint   TEXT NOT NULL,
  p256dh     TEXT NOT NULL,
  auth       TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX push_subs_user ON push_subs(user_id);

-- 待发送的推送（每次最多发一批，余下的下次定时任务再发）
CREATE TABLE push_queue (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  payload    TEXT NOT NULL,                 -- JSON：{t 标题, b 正文, u 网址}
  created_at INTEGER NOT NULL
);

-- 杂项设置：道场名称表、推送用的 VAPID 密钥（后台自己生成）等
CREATE TABLE site_meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- 给个人的提醒：有人申请加入（给管理员 / 道星登记人）、申请通过或没有通过（给申请人）。保留 90 天
CREATE TABLE user_notes (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title      TEXT NOT NULL,
  url        TEXT,
  created_at INTEGER NOT NULL               -- 毫秒
);
CREATE INDEX user_notes_user ON user_notes(user_id, created_at);
