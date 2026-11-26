# 开发日志

## 2026-11-26 · 步骤 1：新版 Steam 市场批量上架

- 实现提交：`cbf5d634cd2476c852193283b9f58eb925edb8d9`。
- 初始基础提交：`1ffa491`。独立项目位于 `E:\keyan\steam-inventory-helper`，未改动 Starlink 仓库或用户原脚本。
- 直接在用户登录的独立 Edge 调试窗口检查：Steam 已切换 React 出售弹窗，旧脚本等待的 DOM ID 不存在。库存对象及分页方法仍存在。
- 新实现使用独立面板，读取实时手续费，预览买家与卖家金额；经用户勾选及二次确认后串行调用当前原生窗口所用上架接口。
- 本机提交记录先于请求写入；异常结果停止且不重试；支持停止后续请求及同浏览器标签页互斥；待确认与已上架分开显示。
- 验证：`node --check steam-inventory-helper.user.js` 通过；`node --test tests/core.test.cjs` 共 13 项通过。
- 金额验证：9,979 个目标金额满足不超价和最高可表示值；13 组真实原生窗口填价与新算法逐分一致，验收阈值为 0 分差异，实际全部为 0。
- 浏览器验证：当前页读取、完整库存加载、未同意协议时禁用提交、Web Locks 重复申请被阻止均通过。用户卸载旧插件后刷新，重新注入的新助手当前页预览通过。
- 未验证：真实出售请求、手机确认、最终成交、账户限流及 Tampermonkey 持久安装。没有在真实账户提交上架或勾选原生协议；临时测试价格已清空。
- 当前结论：读取与价格计算已验证；队列状态机通过模拟测试。完整真实交易链路仍需用户选定物品和价格后验证。
- 审阅：已创建 [Draft PR #1](https://github.com/MaigoCyan/steam-inventory-helper/pull/1)，base 为 `main`，head 为 `feat/react-market-bulk-sell`；未合并。完整 PR 正文保留在 `PR_REVIEW.md`。
- 远端：`https://github.com/MaigoCyan/steam-inventory-helper`，独立私有仓库。验证记录提交：`d967d8b`。
