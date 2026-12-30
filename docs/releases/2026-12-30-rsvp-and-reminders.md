# SideSeat 报名、订阅和日历提醒阶段交付

2026-12-30 德国时间凌晨 · 分支 `codex/ios-uxui-20260922` · 起点 `89e5fcdb2a4a76acccd6be219938639230c69981`

[用例与复现](../qa/2026-12-30-rsvp-and-reminders.md) · [隔离测试结果摘要](../qa/2026-12-30-rsvp-results.json) · [原 88 个用例](../qa/2026-12-29-flow-stress.md)

| 已推送阶段 | 已核对同名远端分支的提交 |
| --- | --- |
| 购买前复核权益、待批准订单补交与失败提示 | `2c09a8401080b80f4c171e4962440ff7797fd23c` |
| 同一邀请版本的迟到报名、退出与周草稿准备日 | `759d502345c1ef2599e61f3dea1b7bfc003faac0` |
| 两周独立约伴与本地退款集成回归 | `9e526d0af82ea29a3cf6ef3287127a78d46cfda6` |
| 取消时验证阶段、开场时间和版本，网页防止旧状态覆盖新结果 | `a1daffc4b3e235fe08d81bab26d4810d1a9a8d5a` |
| 午夜边界、宿主时区和跨系列首尾的日程调整 | `143848ad04d898d4a5034a0c75a5a349d07b7f5e` |
| 单次改期后重置本场提醒、标出柏林时间偏移 | `5399cde73215199dba528ee94a39a5a8fdc1790a` |
| 浏览器提醒写回执前在系列锁下核对最新日程 | `419f185c200ff5303000db94c1417eeea27219d6` |

## 本地验证

- Xcode 26.6，Development 模拟器构建。iPhone 14 Plus 模拟器 iOS 17.0 全部单测 631/631，新增退出和取消界面流程 1/1。iOS 26.5 定向单测 76/78，界面流程 2/2。两组均无跳过。对应构建包含截至 `a1daffc4` 的客户端改动。
- iOS 26.5 的 `PlusSubscriptionTests.localStoreKit` 与 `localAskToBuy` 仍在 `SKTestSession` 配置阶段失败，出现 `SKInternalErrorDomain Code=3`，`disableDialogs` 读回为 false。保留原断言。未把模拟器测试当作真机沙盒购买、家庭审批或续订证据。
- 最新服务源代码在临时 PostgreSQL 上通过 197/197 项日历、计划、Plus 账本和接口回归，无跳过。使用 `node --import tsx --test --test-concurrency=1 tests/time-polls/*.test.ts tests/calendar/*.test.ts tests/membership/plus-postgres.test.ts tests/openapi/launch-contract.test.ts`，只允许指向独立本地测试库。摘要中的各组 Red 记录故障复现，含父用例，未与最终通过数相加。
- 分阶段使用本地构建运行 40 项 Playwright 检查，按项目、文件和测试名去重。Chromium 与 WebKit 各运行 5 项回复、取消、会员流程和 7 项周计划与访客恢复流程。另有 Chromium 的会话及日历 5 项、日历 API 5 项、WebKit 的时区与系列编辑 6 项。最后的提醒并发调整由独立 PostgreSQL 回归验证。未在浏览器触发真实推送。
- 变更文件定向 TypeScript 和 ESLint 通过。OpenAPI 核对 209 个已实现操作，更新了 Swift 生成类型。最终隔离 Next.js 生产模式构建通过，生成 132 个静态页面。构建目录的 17 个变更业务与接口文件逐一与提交源文件比对一致。候选源文件校验通过。

## 发布阻塞

德国时间 02:18，CoreDevice 报告指定 iPhone 14 Plus 为 unavailable，Xcode 归入离线设备，USB 未匹配到该机。本阶段没有真机安装或启动，没有新增 Preview 构建号、后端部署 ID 或生产数据库变更。上线顺序仍要求先部署兼容接口。未上传 TestFlight、送审或发布。

沿用已确认的 Neon 免费历史保留 6 小时与至少 7 天门槛之间的差距，未开通付费资源。Apple 协议、经营者核验、版权和审核联系人仍由所有者处理。本轮未核实它们出现新状态，未代签、未扣款。商业目标仍未完成。
