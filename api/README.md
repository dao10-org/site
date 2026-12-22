# 账号后台（dao10-api）

Cloudflare Worker + D1 数据库，只处理 `dao10.org/api/*`。主站和所有道场二级网站在同一个域名下，登录一次全站通用。

- 不收集邮箱、手机号、IP；密码、登录令牌、恢复码只存哈希
- 可选谷歌/微软登录，只拿匿名编号（见下）
- 和 AU139 完全分开：独立的数据库，部署在 gongdaowenming 的 Cloudflare 账号

## 谷歌 / 微软登录（`src/oauth.js`）

- 标准 OpenID Connect 授权码流程 + PKCE，只申请 `openid`：不拿邮箱、姓名；对方给的编号只存 SHA-256 哈希（表 `oauth_links`）
- 用第三方账号注册的用户没有密码，可在账号页设置备用密码（同时得到恢复码）；注销时输入用户名确认
- 机密没设置时，账号页自动不显示对应按钮，所以可以先部署代码、再开通

### 开通谷歌登录

1. 打开 https://console.cloud.google.com/ ，新建项目（如 `dao10`）
2. “Google Auth Platform” → 品牌（Branding）：应用名称“共道文明”，首页 `https://dao10.org/`，隐私政策 `https://dao10.org/zh/guide/`（“隐私”一节），已授权网域 `dao10.org`
3. 受众（Audience）：用户类型选“外部（External）”，然后点“发布应用（Publish app）”。只用 openid 权限，不需要谷歌审核
4. 数据访问（Data Access）：不要添加任何范围（openid 默认就有）
5. 客户端（Clients）→ 创建客户端 → 类型“Web 应用”
   - 已获授权的重定向 URI：`https://dao10.org/api/auth/google/callback`
6. 把得到的“客户端 ID”和“客户端密钥”设为机密：
   ```
   env -u CLOUDFLARE_API_TOKEN npx wrangler secret put GOOGLE_CLIENT_ID
   env -u CLOUDFLARE_API_TOKEN npx wrangler secret put GOOGLE_CLIENT_SECRET
   ```

### 开通微软登录

1. 打开 https://entra.microsoft.com/ → 应用注册 → 新注册
   - 名称“共道文明”；受支持的账户类型选“任何组织目录中的账户和个人 Microsoft 帐户”
   - 重定向 URI：平台选“Web”，`https://dao10.org/api/auth/microsoft/callback`
2. 证书和密码 → 新客户端密码（最长 24 个月，**到期前要换**，否则微软登录会失效）
3. 设为机密：`MICROSOFT_CLIENT_ID`（“应用程序(客户端) ID”）和 `MICROSOFT_CLIENT_SECRET`（密码的“值”）

## 关注、加入、公告、通知（`src/community.js`、`src/push.js`，迁移 0010）

- 一个账号，人人平等；和道场、道星的关系：关注（自己点，只有本人看得到，道场只看到人数）、成员（申请 + 同意，随时退出）、管理员（已有）
- 道场成员沿用 `dojo_admins.role = 'member'`；道星成员在 `star_members`，由道星登记人同意
- 通知内容：道场名下的新文章（定时任务读网站的 `/zh/updates.json` 发现，第一次只记录不通知）和道场公告（AI 审核，可只给成员）
- 三种收法：站内通知（页头“通知”）、浏览器推送（Web Push，VAPID 密钥由后台自动生成存在 `site_meta`，不需要设置机密）、订阅源 `/api/feed/<道场代号>.xml`
- 网站根目录的 `/sw.js` 只处理推送和点击通知，不缓存网页

## 理一理（`src/ask.js`，迁移 0011）

- 不登录也能用；对话不入库、不写日志，数据库只记每天的回答次数。每天上限默认 50 次，用变量 `ASK_DAILY_CAP` 调整
- 默认用 Cloudflare 自带模型。设了机密 `GEMINI_API_KEY` 后，大陆、香港、澳门以外的读者改用 Gemini，失败时自动退回
- Gemini 要用付费项目：免费档的内容会被谷歌用来改进产品，条款也要求面向欧洲用户时用付费档，并且不能用于未成年人可能使用的网站
- 上线时：先执行数据库迁移，再部署后台，最后发布网页；道场留言要在“管理本道场”里勾选开启

## 测试（不需要 Cloudflare）

```
cd api
node --test test/auth.test.mjs
```

## 部署（必须用共道的 Cloudflare 账号）

本机的环境变量 CLOUDFLARE_API_TOKEN 指向 AU139 账号，所以所有命令前面都要加 `env -u CLOUDFLARE_API_TOKEN`：

```
env -u CLOUDFLARE_API_TOKEN npx wrangler whoami                       # 确认是共道的账号
env -u CLOUDFLARE_API_TOKEN npx wrangler d1 migrations apply dao10-db --remote
env -u CLOUDFLARE_API_TOKEN npx wrangler deploy
```

## 设道场管理员

```
env -u CLOUDFLARE_API_TOKEN npx wrangler d1 execute dao10-db --remote --command \
  "INSERT INTO dojo_admins SELECT 'gongdao-team', id FROM users WHERE username = '用户名'"
```
