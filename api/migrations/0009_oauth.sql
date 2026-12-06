-- 第三方账号登录（谷歌、微软）
-- 只申请 openid 权限：对方只给一个"此人在本站的固定编号"(sub)，不给邮箱、姓名、头像。
-- 这个编号我们也只存哈希：SHA-256("provider:sub")。
-- 用第三方账号注册的用户没有密码：users.pw_hash 和 recovery_hash 存空字符串，密码登录和恢复码都不可用，
-- 直到用户在账号页自己设置密码。
CREATE TABLE oauth_links (
  provider     TEXT NOT NULL,              -- google | microsoft
  subject_hash TEXT NOT NULL,              -- SHA-256("provider:sub")
  user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at   TEXT NOT NULL,              -- 只记到日期
  PRIMARY KEY (provider, subject_hash)
);
CREATE INDEX oauth_links_user ON oauth_links(user_id);

-- 第一次用第三方账号登录、还没选用户名的临时记录（15 分钟有效）
CREATE TABLE oauth_pending (
  token_hash   TEXT PRIMARY KEY,
  provider     TEXT NOT NULL,
  subject_hash TEXT NOT NULL,
  expires_at   INTEGER NOT NULL            -- Unix 秒
);
