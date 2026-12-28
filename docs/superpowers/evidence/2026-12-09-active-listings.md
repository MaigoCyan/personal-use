# 当前挂单功能实施记录

## 进度

- 设计已获用户确认，实施计划已提交；继续在现有功能分支实现。
- 2026-12-09 已打开可见 Edge，通过真实登录页面的只读请求确认分页数据格式。
- Git 推送多次连接重置。已核对旧仓库和新仓库的 GitHub ID 均为 1472632668，确认只是改名。

## 已核对接口

原生列表模块 `https://cdn.akamai.steamstatic.com/steamcommunity/public/ssr/DsVMi11M.js` 调用 `/market/actions` 的 `QueryMyListings`。查询参数为 `q=QueryMyListings` 与 JSON 数组 `qp=[offset,count,{category:"active",bGetAllData:true}]`，请求头为 `x-valve-request-type: queryAction`。实际只读响应 HTTP 200，外层 `data` 内含 `eResult=1,rgItems,cTotal`。

单项含 `listing`、`description`、`recent_price`、`recent_price_currency` 和 `market_low`。通常价格来自 `recent_price`，而不是最低卖价 `market_low`。市场变体来自 `description.market_hash_name`。人民币挂单的 `currencyid` 为 2023，通常价格币种为 23。单件买家价由单件卖家价加单件费用构成。挂单还提供 `has_pending_price_change`、`time_can_reprice` 和状态字段。

原生修改模块 `https://cdn.akamai.steamstatic.com/steamcommunity/public/ssr/CiAmd5ah.js` 调用 `UpdateSellListingPrice(listingID,sellerPrice,currencyID)`。成功要求 `eResult===1 && eUpdateResult===1`；`bRequiresConfirmation` 表示需要确认。接口属于原生改价流程。未发送真实改价请求。手续费与错误结果的细节继续核对。

## 约定

所有账户标识、挂单 ID、资产 ID 和私人描述仅留在调试会话，不写入提交文件。后续浏览器截图使用合成数据。

Ruling: 在当前功能分支继续，避免改变用户指定工作区和已建立发布流程。

## 原生请求契约补充

- `C5ufoEOu.js` 确认 POST `/market/actions`，JSON `{m:"UpdateSellListingPrice",mp:["synthetic-listing-id",sellerCents,2023]}`，请求头 `x-valve-request-type: mutationAction`、`Content-Type: application/json; charset=utf-8`，同源登录会话。响应读取外层 `data`。
- `CHX6YqDS.js` 确认分页参数为 offset/count。`QueryUserBillingInfo` 返回 `wallet_info`；`QueryFeeStructure(appid,23)` 返回人民币 Steam/发行商费率与封顶值，复用原整数费用算法。
- 挂单每件买家价为 `original_price_per_unit + steam_fee_per_unit + publisher_fee_per_unit`。`recent_price_currency` 必须与挂单币种一致才参与标红。
- 从原生行 React fiber 的 `activeListing` 只读取值，不修改 React 状态。真实页面初次 50 行中标红 18 行；翻到下一页后显示 50 行并重标红 41 行。

## 实施账本

- Pre-flight：Task 1 原生契约供 Task 2 归一化与 Task 4 提交消费；Task 2 精确身份/分页供 Task 3 预览及 Task 4 再校验消费。统一 listingId 字符串、整数分、人民币 23（接口 currencyid 2023）。
- Task 1：可见 Edge 原生页面只读调查完成；没有撤单、出售或改价请求。
- Task 2：分页/身份/阈值测试缺失函数时失败，实现后通过。原生字段归一化增加独立断言。
- Task 3：浏览器先报告面板缺失；实现后跨页匹配、报价、阈值、分页重标红和点击行为通过。初次接入发现入口早返回导致查询常量未初始化，改为函数声明后通过。
- Task 4：队列测试缺失函数时失败，实现后成功、待确认、超时、拒绝、记录失败、重复计划与身份变化通过。可见浏览器验证真实 1.5 秒等待、双击、互斥、部分失败和旧记录。
- Task 5：语法检查、25 项 Node 测试、4 个库存浏览器场景及 13 个挂单浏览器场景全部通过；合成截图已人工查看。真实页面读取 218 条挂单、完整匹配 9 条、展示 12 档报价；真实翻页标红验证通过。
- Final review：独立审阅未发现 Critical；Important 为同商品重新读取使慢报价永久失效。增加 `reload-quote` 场景先失败后通过，使用独立报价序号修复。完整挂单浏览器回归通过。
- 截图发现默认表格黑字对暗背景对比不足；增加 computedStyle 断言先失败后通过，明确设置表格文字颜色。
- Final: minor (deferred)：部分函数行较密，后续可单独整理排版；当前已按纯逻辑、传输、行读取、UI、执行队列分区，此项不影响功能。

Ruling: 沙箱禁止 Node 测试子进程，使用 `node --test --test-isolation=none` 执行相同断言，避免更改系统权限；代价是测试文件共用进程，因此测试不依赖进程隔离。

Ruling: “重新读取”只更新挂单预览，不重复请求订单簿，遵守用户只在切换选品时请求报价的要求；报价失败时提示手动填价或切换商品重试。

Ruling: 将五个任务的实现与证据集中提交，保留已有设计与计划提交；测试与接口调查未省略，代价是实现提交不能按任务独立回退。

## 验证命令和证据

```powershell
node --check steam-inventory-helper.user.js
node --test --test-isolation=none tests/core.test.cjs tests/active-listings.test.cjs
node tests/browser-regression.cjs
node tests/active-listings-browser.cjs
```

浏览器均通过 localhost:9223 连接可见 Edge。交易测试只创建合成 about:blank 标签页，并使用模拟 fetch、账户及存储；不访问真实 Steam 接口。真实页面验证注入只读 fetch 包装，阻止 POST，未点击确认改价。没有声称实测真实改价成功、手机确认或限流行为。

![合成挂单预览：左右两栏、12 档报价及默认阈值](active-listings-synthetic.png)

发布前核对 PR #2：OPEN、Draft，base `feat/react-market-bulk-sell`，head `feat/purchase-price-ratio`。GitHub 仓库已改名为 `MaigoCyan/personal-use`，仓库 ID 1472632668；更新同一个仓库，不合并 PR。

## 发布结果

- 功能提交 `729b3c3d1e267fa156fdac9f47c7a104941b16cd` 已推送；`v0.7.0` 标签指向该提交。
- Release：<https://github.com/MaigoCyan/personal-use/releases/tag/v0.7.0>。标题和正文仅“私人使用插件”。
- 已核对 latest 为 v0.7.0，下载附件 SHA-256 与本地一致：`24dcf19a0eacd144ffab288324ec8f7aa9573e72ac7ef70f49db7f266e6747a3`。
- 自动更新及安装地址：<https://github.com/MaigoCyan/personal-use/releases/latest/download/steam-inventory-helper.user.js>。
- 后续提交仅更新 package 元数据、PR 说明和本发布记录，未改变已验证的发行版脚本。

## 0.7.1 点击修复

- 根因：原点击处理器对 `a,button,input,select,[role=button]` 一概返回，Steam 商品名与图片都在商品链接中，所以不会进入选品逻辑并执行详情导航。
- 回归测试先失败后修复。现在捕获阶段拦截 `/market/listings/` 链接并选品；原生按钮跳过助手处理。
- 可见 Edge 浏览器 13 个挂单场景全部通过，另 4 个库存场景通过；语法及 25 个 Node 测试通过。
- Release v0.7.1：<https://github.com/MaigoCyan/personal-use/releases/tag/v0.7.1>；标题与正文仅“私人使用插件”。自动更新地址仍为 latest 下载链接。
- Release 附件 SHA-256 与本地完全一致：`611cedb51d51bb4c3804019d8abb3d8a071279693adaa1d3d9fae760669f70f0`。提交 `b9901067496fed4a88ad87dfa1f7b3df0d4b106c` 已推送到 PR #2，PR 仍为 OPEN Draft。

## 0.7.2 购买比例与一键下架

- 单件购买价复用人民币金额和费用反算；`¥2.00 / ¥8.00 买家价` 得到 `¥6.97 到手、0.2869（28.69%）`。买家价改为 ¥8.10 后即时变为 ¥7.05 和 28.37%；无效购买价显示提示。
- 一键下架当前匹配并勾选的挂单，默认为全选，支持逐条取消；数量大于 1 的堆叠在行内注明数量。使用已在原生模块确认的 `CancelSellListing(listingID)`，与改价共用标签锁，串行 1.5 秒。
- 下架成功、部分失败、超时、旧未知记录及账户切换拦截均在 Edge 合成页面验证；所有 POST 都被测试页模拟。没有真实下架或改价。
- 验收：语法检查、27 项 Node 测试、4 个库存浏览器场景和 18 个挂单浏览器场景通过。最终 Edge 截图已检查。

- Release v0.7.2：<https://github.com/MaigoCyan/personal-use/releases/tag/v0.7.2>；标题和正文仅“私人使用插件”，且已设为 Latest。
- Release 附件 SHA-256 与本地脚本一致：`be6d73222d5baa933ade609421236aee90beedff57d2dee136ee10b76e7a8b46`；发布目标为 `6335880c8bed4471d2d2b0ca16e0386e5ef99adc`。PR #2 更新后仍为 OPEN Draft，base/head 保持不变，未合并。
