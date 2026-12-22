-- 理一理：只记每天一共回答了多少次（控制费用），不记是谁、问了什么
CREATE TABLE ask_stats (
  day TEXT PRIMARY KEY,
  n INTEGER NOT NULL DEFAULT 0
);
