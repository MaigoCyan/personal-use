# 当前挂单管理 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox syntax for tracking.

**Goal:** 在当前挂单页按阈值标红，按完整市场变体跨页批量改价，并提供 12 档报价。

**Architecture:** 保持单个可安装用户脚本，共享纯金额算法、订单簿读取及串行队列。以页面入口隔离库存与挂单功能，挂单模块内部区分数据读取、标红、面板及执行记录。真实接口以当前 Steam 原生代码及只读调试结果为依据。

**Tech Stack:** 原生 JavaScript、Tampermonkey、Node.js 测试、可见 Edge 与 CDP。

**Spec:** `docs/superpowers/specs/2026-12-09-active-listings-design.md`

## Global Constraints

- 仅支持 Dota 2（570）、CS2（730）人民币钱包。
- 完整匹配市场变体，跨全部分页，无件数上限；CS2 区分磨损档位和特殊版本。
- 标红阈值默认 10%，严格大于才标红；使用买家支付要价与页面通常价格。
- 右栏最多 12 档，点击回填；仅选品变化时读取报价。
- 用户确认后串行改价，间隔 1.5 秒，异常停止。
- 打开可见浏览器完成验证；测试不执行真实交易。
- 设计、计划、开发日志、测试记录及代码提交到 GitHub。Release 标题和正文只用“私人使用插件”，保留 Draft PR。

## Review Focus

- 分页中发生新增、删除或重复行，不能漏报不完整加载，也不能重复改价。
- 中文同名但磨损、StatTrak 或纪念品不同，不能合并处理。
- A 商品的慢请求晚于 B 商品返回，不能覆盖 B 的报价或匹配结果。
- 超时发生在服务端处理后，不能自动重试导致重复修改。
- 改价中更换账户、另页操作或刷新，必须使旧预览失效并保留未知结果。

## 文件与边界

- 修改 `steam-inventory-helper.user.js`，用命名函数和注释划分共享核心、库存入口、挂单入口。保持可独立安装，暂不新增构建依赖。
- 修改 `tests/core.test.cjs`、`tests/browser-regression.cjs`，保留既有库存验证。
- 新增 `tests/active-listings.test.cjs`、`tests/active-listings-browser.cjs`，分别验证挂单纯逻辑和浏览器交互。
- 新增 `docs/superpowers/evidence/2026-12-09-active-listings.md`，记录接口调查、命令结果及脱敏截图路径。只保存合成数据截图，禁止提交账户标识、Cookie、sessionid 或个人挂单原始转储。
- 更新 `README.md`、`DEVELOPMENT_LOG.md`、`USER_REQUIREMENTS.md` 和本计划勾选状态。

## Task 1：确认原生数据契约

产物为证据文档中的分页、挂单字段、通常价格、改价输入、成功和待确认返回格式。后续任务使用这些实测契约实现适配器。

- [x] 在可见 Edge 打开已登录当前挂单页，检查分页行为、原生修改展开区和公开前端源码。仅请求读取接口，不点击提交或撤单。
- [x] 在证据文档记录原生分页读取、改价入口、会话/币种要求及响应判定依据，引用公开脚本地址，示例用合成标识。
- [x] 若发现需要显式撤单后再上架，停止依赖该流程的实现，按设计要求向用户说明差异。否则将确定的请求契约写入文档后继续。
- [x] 提交并上传调查记录。

## Task 2：全页读取与纯逻辑

接口放在脚本共享核心并导出供 Node 测试：`listingKey({appid,marketHash}) -> string`；`isOverpriced(askingCents, usualCents, thresholdPercent) -> boolean`；`collectListings(loadPage) -> Promise<Listing[]>`。`Listing` 包含 `id, appid, marketHash, name, exterior, wear, askingCents, usualCents, currency`。`loadPage(cursor)` 返回 `{items,nextCursor,total}`，原生适配器从 Task 1 的实测数据转换。

- [x] 在 `tests/active-listings.test.cjs` 写失败测试：1000/900/10 不标红，1000/899/10 标红；价格无效不标红；非法阈值报错；两页重复 ID 去重；相同 ID 数据冲突、分页循环、总数不符及失败页应拒绝生成完整预览。
- [x] 执行 `node --test tests/active-listings.test.cjs`，确认以上测试因缺失实现而失败。
- [x] 实现三个纯函数和读取适配器；对缺失完整市场身份的 CS2 条目禁止批量修改。
- [x] 增加完整市场名称区别磨损、StatTrak、纪念品的断言，运行测试通过后提交。

## Task 3：面板、标红与报价

`initActiveListings()` 仅在 `/market/activelistings` 入口调用，库存页面继续使用原入口。`selectListing(listing)` 管理选品世代编号，只允许当前世代写回视图。复用订单簿请求和金额算法，提取共享函数时维持库存行为。

- [x] 在 `tests/active-listings-browser.cjs` 写失败场景：点击挂单行选品，完整匹配跨页商品；原有链接及原生修改按钮不被劫持；阈值调整与翻页正确重标红；没有百分比标签。
- [x] 在可见 Edge 的合成页面运行，确认缺失入口导致测试失败。
- [x] 实现可拖动双栏面板、阈值保存、12 档纵向报价、逐件旧价和新价预览与复选框。金额变化重新计算预览并要求重新确认。
- [x] 增加慢请求 A 晚于 B 返回、同项重复点击不重复请求、报价失败、同款多件不同磨损值可取消选择测试。
- [x] 在可见 Edge 验证以上场景和中文文字，保存合成界面截图到证据目录并提交。

## Task 4：批量改价与恢复状态

`runReprice(plan, io)` 消费冻结的 `{listingId,appid,marketHash,oldBuyerCents,newBuyerCents}` 数组；`io` 提供身份校验、日志读写、原生改价提交、显示更新和延迟。挂单日志按账户与 listingId 隔离，状态为 submitting、updated、pending、unknown。只有旧记录明确允许时才能再次执行。

- [x] 写失败测试：同价跳过、两件依次成功、第一件超时后第二件不提交、拒绝或错误 JSON 停止、手机确认明确标记 pending、日志写入失败不发送、旧 submitting/unknown 不自动重试。
- [x] 运行测试确认失败，随后实现基于 Task 1 原生契约的改价适配器，使用 Web Locks 防止并发。逐件确认账户、身份、原价及币种，变化时报错停止。
- [x] 浏览器测试覆盖双击、另一标签持锁、预览期间挂单成交或被改价、刷新后旧未知记录阻止自动续跑、部分成功后错误保留结果。
- [x] 完成测试后提交执行模块及记录。

## Task 5：验收、记录和发布

- [x] 运行 `node --check steam-inventory-helper.user.js`、`node --test tests/core.test.cjs tests/active-listings.test.cjs`。
- [x] 在可见 Edge 运行库存回归与挂单回归，保留真实 1.5 秒等待，检查测试退出码。
- [x] 在真实挂单页验证读取、点击选择、跨页匹配和颜色；在合成数据页面核对最终 UI 截图。记录真实交易未执行及尚未验证的边界。
- [x] 更新 README、开发日志和证据文档，完成代码审阅并修复发现的问题，只有改动后再重跑对应测试。
- [x] 更新脚本版本号、提交全部任务相关记录，推送功能分支，保留 PR 状态。
- [x] 发布用户脚本附件，标题和正文为“私人使用插件”，核对 latest 版本与附件 SHA-256，再报告安装方式与验证范围。

## 计划自查

设计需求已覆盖到五个任务；五项 Review Focus 各在 Task 2、3、4 中有具体测试。原生接口已通过源码与只读请求调查。执行与审查结果见实施证据，未发送真实交易。

## Task 6：购买比例与批量下架（用户追加）

- [x] 先增加浏览器断言并观察购买价输入缺失、下架执行函数缺失时失败。
- [x] 复用手续费反算即时显示购买价/到手价比例，验证金额变化和非法输入。
- [x] 使用独立账户日志添加已选挂单批量取消，提交前校验账户及现存挂单；超时、部分失败和旧未知记录均停止/拦截。
- [x] 在 Edge 中用模拟响应验证成功、部分失败、超时和旧记录；运行完整核心及浏览器回归。
- [x] 更新 README、开发日志、证据、PR 和 0.7.2 发布记录。
