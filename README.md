# 凯润智造 ERP · 100% 免费开源制造一体化平台 (无阉割版)

> 💡 **真正 100% 免费开源 · 全功能零阉割 · 生产级落地**  
> 拒绝市面上“伪开源社区版阉割核心功能、强制高价购买商业版”的套路！凯润智造面向广大离散与流程制造企业，**全量开放**销售、采购、多级 BOM 递归展开、APS 生产排程、工位扫码报工、批次追溯、智能仓储与**业财一体借贷平衡凭证**等全套源码，无任何商业保留，支持企业私有化免费商用！

> 🌐 **官方网站**：[https://kairum.xyz](https://kairum.xyz)  
> 🚀 **在线演示**：[https://erp.kairum.xyz](https://erp.kairum.xyz)  
> 💡 **演示凭证**：超级管理员 `admin` / 密码 `123456`（涵盖全业务模块与全权限）  
> 💡 **备用体验**：体验账号 `demo` / 密码 `123456`  
> 📦 **开源仓库**：[Enterprise-ERP-System](https://github.com/MarlynnLeo/Enterprise-ERP-System)  
> 💬 **技术交流与商务咨询**：QQ `510076394` ｜ 邮箱 `510076394@qq.com`  
> 🛡️ **开源承诺**：100% 免费开源 · 零功能阉割 · 零软件许可费 · 不限账号数 · 不限并发 · 永久免费商用

---

## 🌟 开源承诺：拒绝假开源，100% 零阉割交付

制造业软件的数字化转型痛点在于高昂的试错成本与技术壁垒。很多号称“开源”的系统实际只是引流工具，关键功能全部阉割。**凯润智造郑重承诺：**

| 对比维度 | 市面常见“伪开源”社区版 | 凯润智造 ERP 100% 免费开源 |
| --- | --- | --- |
| **源码开放度** | 仅开放基础表单，核心业务逻辑闭源或混淆 | **100% 完整开放前后端全量源码**，无暗桩无后门 |
| **业财一体化** | ❌ 核心总账、应收应付凭证被阉割，强制买商业版 | ✅ **全量开放** 采购、销售、出入库事务与总账凭证自动平衡 |
| **生产排程与报工** | ❌ 阉割多级 BOM 展开、工位扫码与 APS 调度 | ✅ **全量开放** 多级 BOM 递归、工序工单与现场移动端扫码 |
| **账号与并发限制** | ❌ 限制 3~5 个客户端，增加点位按人头收取数千元 | ✅ **彻底解除限制**，不限用户数、不限并发终端、不限账套 |
| **部署与数据主权** | ❌ 强制依赖公有云 SaaS，按年续费捆绑 | ✅ **支持纯内网物理隔离部署**，Docker 一键拉起，数据 100% 归属企业 |
| **商业使用权限** | ❌ 商业使用受限或随时更改开源协议 | ✅ **开放免费商用**，支持企业自主二次开发与定制扩展 |

---

## 项目简介

凯润智造 ERP 以工厂真实业务流程为主线，把订单、物料、生产、质检、出入库、应收应付与总账凭证串联成闭环，减少多系统切换和手工对账。

系统采用前后端分离架构：

| 端 | 技术栈 | 说明 |
| --- | --- | --- |
| 后端 API | Node.js 22 · Express 4 · Knex 3 · Socket.IO 4.8 · MySQL 8 · Redis 7 | 50 个业务路由族、27 岗位权限基线、工作流、原生 AI 多轮工具编排、财务与实时库存事务（100% 开放） |
| PC 前端 | Vue 3.5 · Vite 8 · Element Plus 2.14 · Pinia 3 · ECharts 6 | 双栏工作区导航、纯净黑白双色高对比主题、表格智能排序、全屏 AI 智能助手与报表中心（100% 开放） |
| 移动端 | Vue 3.5 · Vite 8 · Vant 4.8 · html5-qrcode | 车间扫码收发/报工/质检、移动审批、即时通讯与跨端 AI 对话（100% 开放） |
| 部署与分流 | Docker Compose · Nginx · 1Panel · Device Gateway | `kacon-erp` 统一容器编排 + `18083` PC/手机同域名分流网关，开箱即用 |

```mermaid
flowchart LR
  U["PC / 手机 / PDA"] --> P["1Panel OpenResty (80/443)"]
  P -->|"桌面 erp 入口"| FE["frontend Nginx (:18081)"]
  P -->|"同域名分流 e 入口"| GW["device-gateway (:18083)"]
  GW -->|"Desktop UA"| FE
  GW -->|"Mobile UA"| MB["mobile Nginx (:18082)"]
  FE -->|"同源 /api · /socket.io"| BE["backend Node 22 (:18080)"]
  MB -->|"同源 /api · /socket.io"| BE
  BE --> DB[("MySQL 8 (356 迁移)")]
  BE --> RD[("Redis 7")]
  BE --> AI["MES 全域 Kopilot (AI / OCR)"]
```

---

## 核心业务模块（全功能零阉割）

- **MES 全域 Kopilot（原生 AI 智能助手）**：全屏对话工作台（支持多会话记录管理、SSE 流式输出、滚动式单行工具轨迹折叠），内置 8 类原生数据库与受控业务工具、RBAC 字段脱敏、管理员写操作二次确认【全开放】
- **基础数据中心**：物料主数据、多级 BOM（含位置号与对比）、产品工艺路线与标准工时导入、ECN 变更、供应商/客户（含金属区间报价）、仓库库位、自动编码规则【全开放】
- **销售全链路**：报价转订单、合同管理、销售订单（缺料到货自动释放）、销售出库（禁止负库存、未财审入库成本自动继承）、装箱交付、退换货与客户多币种往来【全开放】
- **采购与供应链**：采购请购、采购订单（金属区间价与在途采购量实时汇总）、**订单到货下推检验**、采购收货、委外加工与**委外到货送检**、采购退货与历史分析【全开放】
- **生产制造 (MES/APS)**：多计划物料需求与缺料/在途采购汇总 (MRP)、生产计划、车间部门隔离任务（先发料齐套后排程闭环）、工序开工、现场扫码报工、排程甘特图、装配看板与生产大屏【全开放】
- **智能库存 (WMS)**：实时业务库存（正式台账 + 待财务过账净变动统一口径）、采购/生产入出库（BOM 成品出库关联展示）、**单据内单行紧凑财审栏与成本核对弹窗（四方分离冲销）**、调拨盘点、免记批次号全链路批次追溯、台账与库存年结【全开放】
- **全面质量 (QMS)**：来料/首件/过程/成品检验、**`.docx` 检验记录单解析与预置模板一键导入**、AQL 2.5 抽样库（6 组实测值）、量具、SPC、不合格品处置与 8D 报告【全开放】
- **业财一体财务**：折叠科目树、从业务单据生成发票与凭证、**USD 8 位小数多币种记账**、**财务报表中心（4 报表 + 5 本穿透账簿）**、三单匹配、大额付款审批、银行对账单匹配、成本、固定资产、预算 (AI)、税务、月结与年度结转【全开放】
- **人事与设备**：组织员工、考勤导入、请假加班、绩效、技能、工资对接总账审批；设备台账、保养、点检复检闭环与故障报修【全开放】
- **系统核心支撑**：27 个受管岗位基线与 22 项价格隔离、全局年度选择器 (`dataYear`)、常用功能自定义（12 项）、工作流引擎、通知治理、即时通讯、加密定时备份与全站审计【全开放】

---

## 仓库结构

```text
.
├── backend/                 # 后端 API 服务（50 个 /api 路由族、356 个 Knex 迁移）
│   ├── migrations/          # 数据库正向迁移与 checksums.json
│   ├── seeds/               # 开发初始化数据
│   ├── src/                 # 业务源码、权限基线、AI 工具与定时任务
│   └── tests/               # 单元 / 集成测试
├── frontend/                # PC 管理端（Vue 3.5 + Vite 8 + Element Plus）
├── mobile/                  # 移动端（Vue 3.5 + Vite 8 + Vant 4）
├── deploy/                  # 设备自动分流网关 (18083) 与 TLS 续期脚本
├── docs/                    # 业务/技术文档、审计报告与架构示意图
├── scripts/                 # 不可变发布脚本、卫生检查与图文手册构建工具
├── docker-compose.yml       # 容器编排 (kacon-erp)
└── .env.docker.example      # 生产环境变量模板
```

---

## 功能亮点

- **业财一体与单据内财审**：业务完成 → 单据内独立财审（制单/业务审核/财审分离，反审四方分离）→ 凭证页签预览生成应收/应付、税票与成本凭证；CNY 可合并，USD 逐单生成
- **AI 协同安全闭环**：28 个业务工具受当前用户权限与脱敏约束，所有写操作经 `ai_operations` 事务锁预览与用户确认后原子落库
- **全站年度视图与快捷交互**：全局年度选择器覆盖 78 个列表/统计接口；表格工具栏化、列配置云端记忆与全站表头智能排序
- **权限与车间隔离**：统一功能共享 + 27 个岗位基线 + 22 项价格权限隔离，精准保留生产子车间任务隔离（`ProductionTaskScope`）
- **安全与即时通讯**：JWT + Refresh Token 轮换、`token_version` 30 秒 Socket 重检踢线、CSRF、登录锁定、分级 `/uploads` 鉴权与幂等聊天
- **多主题 / 多语言**：默认浅色高对比度经典主题（12–18px 双端字号同步），支持中/英/韩界面文案
- **可运维与高可用**：迁移完整性校验、14 类定时任务、AES-256-GCM 自动备份、设备分流网关与工作区不可变发布流水线

---

## 在线入口与演示说明

| 环境 / 平台 | 访问地址 | 说明 / 默认凭据 |
| --- | --- | --- |
| **官方网站** | [https://kairum.xyz](https://kairum.xyz) | 凯润智造官方主页与产品全景 |
| **公网演示 PC 端** | [https://erp.kairum.xyz](https://erp.kairum.xyz) | 管理员：`admin` / 密码：`123456`<br>备用体验：`demo` / 密码：`123456` |
| **内网同域名分流入口** | `http://e.kacon.ai`（或 `:18083`） | 由设备分流网关按设备自动分流到桌面端或移动端 |
| **内网开发 PC 端** | `http://192.168.1.251:18081` | 局域网开发环境前端服务 |
| **内网移动端** | `http://192.168.1.251:18082` | 车间现场与移动端作业端 |
| **后端直连（内网）** | `http://192.168.1.251:18080` | 后端服务 API 直连接口 |

> 建议不要在同一浏览器会话中混用内网 HTTP 与公网 HTTPS，以免 Cookie 状态冲突。

---

## 快速开始（本地开发）

### 1. 环境要求

- Node.js 22.12+（前端依赖 Vue I18n 11；Docker 与 CI 均使用 Node 22）
- MySQL 8+
- Redis 7+（可按环境关闭，但生产建议开启）
- npm

### 2. 克隆项目

```bash
git clone https://github.com/MarlynnLeo/Enterprise-ERP-System.git
cd Enterprise-ERP-System
```

### 3. 配置后端

```bash
cd backend
cp .env.example .env   # 若无 example，可参考仓库根目录 .env.docker.example
npm install
npm run migrate
npm run seed           # 首次初始化账号与基础数据
npm run dev
```

后端默认端口：`8080`

`npm run dev` 和 `npm start` 均启动持续运行的 API，不监听源码修改。日常使用、
联调和验收使用此模式；后端代码修改完成后，在后端终端按 `Ctrl+C`，再执行
`npm run dev` 加载新代码。前端仍使用 Vite 热更新。

仅在需要保存源码后自动重启 API 的独立开发会话中执行 `npm run dev:watch`。
单进程自动重启期间 API 会短暂离线，正在访问的页面可能收到代理 502，因此不要
将此模式用于正在录单或验收的环境。修改启动命令不会改变已经运行的监控进程；
从旧版本升级后，须先停止原后端终端中的进程，再按上述方式启动一次。

### 4. 启动 PC 前端

```bash
cd frontend
npm install
npm run dev
```

### 5. 启动移动端（可选）

```bash
cd mobile
npm install
npm run dev
```

---

## Docker / 生产部署

仓库提供统一 Compose 项目名：`kacon-erp`

主要服务：

| 服务 | 宿主机端口 | 说明 |
| --- | --- | --- |
| backend | 18080 | API 服务 |
| frontend | 18081 | PC 前端（Nginx 反代 /api） |
| mobile | 18082 | 移动端 |
| redis | 内部 | 缓存 / 会话 / 限流支撑 |

### 1. 准备环境变量

```bash
cp .env.docker.example .env
# 编辑 .env，至少配置：
# DB_* / JWT_* / CSRF_SECRET / REDIS_PASSWORD / ALLOWED_ORIGINS / PUBLIC_API_BASE_URL
```

### 2. 生产发布

生产 Compose 只引用带发布号的镜像，不包含 `build:` 配置。不要在服务器目录执行
`docker compose build` 或 1Panel 的“重建”操作，否则会绕过发布校验。本地修改完成后统一发布当前工作区：

```powershell
# 首次配置：复制示例并填写当前机器的 SSH 私钥路径。
Copy-Item .env.deploy.example .env.deploy
# 后续每次完成修改并通过相关检查：
npm run deploy:latest
npm run deploy:check
```

`.env.deploy` 只放部署连接信息，已从 Git 和发布包排除；已有终端环境变量优先。
`deploy:latest` 先读取服务器当前提交，再用独立暂存区封存本地全部应用源码，包含
未提交、新增和删除的文件，保留用户分支和原暂存区。后端、电脑端和手机端一起构建、
切换和校验，不会因为本地 `HEAD` 较旧而遗漏修改。源码在封存或发布过程中变化时，
命令会报错，须以修改后的完整源码重新检查和发布。

`deploy:check` 只读比较当前工作区、服务器源码和三端运行版本；有差异时列出待发布
文件并返回失败。发布也会在服务器切换后逐文件验证源码集合及 SHA-256，并检查两端
静态版本和 `/api/health`。`.env.example` 等模板随源码同步，真实环境配置、数据库、
上传文件、日志、缓存和 `node_modules` 由服务器保留。发布前仍须执行与变更有关的测试；
部署工具本身的回归命令为 `npm run test:release`。

首次部署、服务器尚无可核实的发布提交时，先用 `node scripts/deploy_to_server.js --ref=<初始化提交>`
建立首个发布。以后用 `deploy:latest`，它会自动继承服务器当前版本。

本机试用入口使用同一服务器 API：`frontend/.env` 与 `mobile/.env.development` 中的
`VITE_API_TARGET=http://192.168.1.251:18081`。分享试用地址时使用服务器的 18081/18082，
并在本轮修改检查通过后执行上述发布命令。单次编辑保存不会自动发布尚未验证的中间代码。

需要离线审查发布包时，明确提供最近核实的线上提交：

```powershell
node scripts/deploy_to_server.js --working-tree --dry-run --parent-ref=<线上提交>
```

若任务明确要求只发布某个已审核提交，可以使用 `--ref=<提交>`；此模式只归档该提交，
不代表当前工作区已完整同步。无参数的底层命令仍要求干净工作区。`--allow-dirty`
和服务器直接源码构建入口保持停用。

仅当任务明确要求单独发布桌面前端时，使用限定范围的发布：

```powershell
node scripts/deploy_to_server.js --frontend-only --ref=<已审核提交>
```

此模式只更新前端与发布工具，保留后端和移动端的运行镜像，不执行数据库迁移。
前端版本通过 `ERP_FRONTEND_RELEASE_TAG` 固定；完整发布会同时更新该值与
`ERP_RELEASE_TAG`。发布清单的 `services` 记录本次更新范围，`serviceImages`
记录三个应用服务的实际镜像及 ID，因此单独发布前端后可明确追溯每个服务的版本。
不要手动将不同服务的标签统一成旧值。

每次发布会校验归档 SHA-256、服务器当前版本与 Git 祖先关系；旧提交、分叉提交、
并发发布和预检后服务器版本发生变化的发布会被拒绝。同一发布号的镜像只构建一次，
再次执行会复用已校验镜像。前端构建必须通过菜单、列宽和缓存恢复的回归测试。

两端镜像会将 Nginx 静态目录设为 `755`、文件设为 `644`，防止发布归档在
`umask 077` 下解压后，`public` 图片因保留 `600` 权限而返回 403。前端候选检查
使用 `nginx` 用户读取静态资源，健康检查同时访问默认头像框图片；部署目录与
环境文件继续使用原有受限权限。

所有候选镜像验证通过后才切换源码和发布标签。切换过程中的迁移、容器启动、健康检查
或版本核验失败，会恢复上一次源码、环境文件、发布清单和原镜像，并记录失败阶段。
数据库迁移仍遵循向前兼容规则，不自动逆向迁移业务数据。
完整发布会在切换前核对数据库迁移历史；数据库存在提交中缺失的迁移时直接拒绝，
不修改在线源码或重启服务。应先将对应业务迁移及其代码审计提交，再进行完整发布。

含不可逆迁移或新数据库结构与旧后端不兼容时，必须使用维护发布：

```powershell
node scripts/deploy_to_server.js --maintenance --ref=<已审核提交>
```

执行前先停写并验证数据库加密备份可用。`--maintenance` 仅适用于完整发布，
不能与 `--frontend-only` 同用。候选镜像和迁移历史预检、源码备份完成后，发布工具
停止后端并确认停止，再切换源码和环境文件；迁移命令运行前记录 `migrationStarted`。
维护模式通过独立 `docker run` 执行迁移预检和迁移，复用后端已解析的环境、网络和数据卷，
不会通过 Compose 启动已停止的服务；迁移前后均核验原后端保持停止。
迁移开始前失败仍可恢复旧发布。迁移开始后，任何失败都再次停止后端，禁止自动恢复旧镜像，
并将 `.last-deployment.json` 状态记为 `forward-recovery-required`。
此时保留新源码、环境文件、候选目录、归档、候选及正式发布镜像，以及
`.deploy-backups/<运行号>/` 的旧源码、旧环境、`candidate-env` 和 `candidate-manifest.json`。
应保持后端停止，修复新版本并核对迁移状态后进行前向恢复；不要直接启动旧后端或使用普通发布模式重试。
维护发布成功后会正常启动服务并执行健康、版本及镜像核验。此选项不代替数据库备份，
也不会自动逆向迁移或恢复数据库。

服务器状态文件：

- `.deployed-release.json`：已成功发布的 Git 提交、源码指纹和构建号。
- `.last-deployment.json`：最近一次发布的结果、失败阶段和恢复结果。
- `.deploy-backups/<运行号>/`：失败后保留的恢复资料，目录仅部署用户可读。

GitHub CD 只发布明确版本的镜像，不再写入会被较慢旧流水线覆盖的 `latest` 标签。
HTML 和版本清单禁止缓存，带哈希的资源继续长期缓存。

### 3. 执行迁移

```bash
docker compose run -T --rm --no-deps backend npm run migrations:verify
docker compose run -T --rm --no-deps backend npm run migrate
```

### 4. 健康检查

```bash
curl http://127.0.0.1:18081/api/health
```

正常响应示例：

```json
{
  "status": "healthy",
  "version": "1.0.0",
  "database": "connected"
}
```

1Panel 的正式项目目录固定为：

```text
/opt/1panel/docker/compose/KACON-ERP
```

`scripts/deploy_1panel.sh` 只保留停用提示，不能再从服务器上的旧源码重建镜像。
重启服务应保持当前 `ERP_RELEASE_TAG`；更新代码统一使用本地 Git 快照发布入口。

发布工具回归测试：`npm run test:release`。它在临时目录中模拟失败与恢复，不连接业务服务。
Windows 可通过 `ERP_TEST_PYTHON` 指定 Python 3 可执行文件，`ERP_TEST_BASH` 指定 Git Bash。

---

## 常用命令

### 后端

```bash
cd backend
npm run lint                 # 代码检查
npm test                     # 单元 / 集成测试
npm run migrate              # 执行数据库迁移
npm run migrations:verify    # 校验迁移完整性
npm run bootstrap:verify     # 校验启动基础状态
```

### 前端 / 移动端

```bash
cd frontend && npm run build
cd mobile && npm run build
```

### 仓库根目录

```bash
npm run lint                 # 后端 + 前端 + 移动端联合检查
npm run build:frontend
npm run build:mobile
```

---

## 配置说明（关键项）

| 变量 | 说明 |
| --- | --- |
| `DB_HOST` / `DB_PORT` / `DB_USER` / `DB_PASSWORD` / `DB_NAME` | MySQL 连接 |
| `JWT_SECRET` / `JWT_REFRESH_SECRET` | 登录令牌密钥 |
| `CSRF_SECRET` | CSRF 防护密钥 |
| `REDIS_PASSWORD` | Redis 密码 |
| `ALLOWED_ORIGINS` | 允许的前端来源（CORS） |
| `PUBLIC_API_BASE_URL` | 对外 API 根地址 |
| `COOKIE_SECURE` | Cookie Secure 策略，生产可设 `auto` |
| `COOKIE_SAME_SITE` | Cookie SameSite，建议 `lax` |
| `DEFAULT_ADMIN_PASSWORD` | 初始管理员密码（仅首次种子） |

完整模板见：[`.env.docker.example`](.env.docker.example)

---

## 开发约定

1. **数据库变更必须走 migrations**，并保持 `checksums.json` 同步
2. **库存数量变更统一经库存服务**，避免直接插入台账旁路
3. **财务凭证金额、借贷必须平衡**，合并凭证需与业务价税合计一致
4. **权限校验前后端双重控制**：接口鉴权 + 菜单/按钮显隐
5. **生产部署前执行检查**：lint、format:check、tests、migrations:verify、build；CI 同时检查后端格式
6. **生成的审计 JSON 写入各端 `reports/`**，不提交一次性改写脚本或历史生成结果；`npm run check:repository` 检查脚本入口与遗留产物

---

## 测试

先运行仓库静态检查与发布事务回归：

```bash
npm run lint
npm run test:release
```

发布事务回归使用隔离命令替身，需要 Bash 和 Python 3；Windows 可通过
`ERP_TEST_BASH`、`ERP_TEST_PYTHON` 指定解释器路径。

后端测试基于 Jest。数据库集成测试必须先配置专用测试库（如 `erp_test`）并完成迁移、种子初始化，连接配置不得指向实际业务库：

```bash
cd backend
npm test
```

仅运行后端单元测试：

```bash
cd backend
node node_modules/jest/bin/jest.js --runInBand --testPathPattern=tests/unit
```

PC 前端测试（移动端在 `mobile` 目录执行相同命令）：

```bash
cd frontend
npm test
```

---

## 文档与图文手册

仓库提供配套专题说明与图文手册构建工具：

- [凭证数据来源与美元记账契约](docs/finance-voucher-data.md)
- [渲染性能与主题图表约定](frontend/RENDERING_PERFORMANCE.md)
- [内网同域名设备分流网关说明](deploy/device-gateway/README.md)
- [全站前后端与业务闭环审计](docs/audits/full-flow-audit-2026-10-25.md)
- [主题审计与修复记录](docs/audits/workspace-theme-audit-2026-11-05.md)

如需生成完整的图文 Word 版《操作手册与业务流程》《部门业务操作手册》《技术开发与交接文档》（V2.0），可在安装 `python-docx` 后执行：

```powershell
python scripts/build_erp_manual.py all
```

---

## 路线图（持续完善）

- [x] 采购 / 销售 / 生产 / 库存主链路及单据内独立财审闭环
- [x] 财务应收应付、USD 多币种记账、报表中心五大账簿与月/年结
- [x] 通知治理、27 岗位基线、车间隔离与工作流审批闭环
- [x] MES 全域 Kopilot AI 协同助手（两阶段安全确认 + 跨端历史）
- [x] 移动端扫码、到货送检、报工与 `18083` 同域名自动分流
- [x] Docker / 1Panel 不可变发布与 `deploy:check` 一致性核验
- [ ] 更细粒度的经营驾驶舱与 AI 预测排程增强
- [ ] 多组织 / 多账套能力增强

---

## 贡献与反馈

欢迎提交 Issue 与 Pull Request。

1. Fork 本仓库
2. 新建功能分支：`git checkout -b feature/your-feature`
3. 提交变更：`git commit -m "feat: your feature"`
4. 推送分支并创建 PR

---

## 许可证与开源声明

凯润智造 ERP 遵循开放源码协议。
- **100% 免费开源**：企业可自由用于内部信息化治理、二次开发与生产运营。
- **零额外费用**：绝无“商业版、专业版、授权许可费、并发年费”等任何套路。
- **全功能交付**：仓库即全部，所见即所得。

---

## 维护信息与商务咨询

- **项目名称**：凯润智造 ERP / Enterprise ERP System (100% 免费开源零阉割版)
- **官方网站**：[https://kairum.xyz](https://kairum.xyz)
- **在线体验**：[https://erp.kairum.xyz](https://erp.kairum.xyz)（管理员：`admin` / 密码：`123456`）
- **技术交流 / 商务咨询**：QQ `510076394` ｜ 邮箱 `510076394@qq.com`
- **Compose 项目名**：`kacon-erp`
- **默认管理端端口**：`18081`
- **默认 API 端口**：`18080`

如需私有化部署协助、定制二次开发、企业业务手册或技术交流，欢迎通过上述联系方式沟通或在仓库 Issue 中发起讨论。
