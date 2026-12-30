# SideSeat 计划编辑、课程和提醒回归交付

2026-12-30 · `codex/ios-uxui-20260922` · 起点 `d21e799246243fc74760288e5d404bb3164c97aa`

[用户操作、复现方法与并发决策](../qa/2026-12-30-concurrent-edits.md) · [88 条原用例](../qa/2026-12-29-flow-stress.md)

| 阶段 | 当前同名远端分支已核对的提交 |
| --- | --- |
| 日历翻页、账号切换、提醒清理及课程退出 | `d845d40ed165b9a789934bb9899c5fe2673b95a9` |
| 计划跨设备编辑、回执、服务端契约与 Swift 生成物 | `3329ce73b939d3ce65d4124e94420b5368b57d67` |
| 本地 StoreKit 配置失败时明确报错 | `310c0f11ef13fec0f772414bc33e1887f80d77f7` |
| 原生计划编辑、重试归属及界面测试 | `b32c275bb79a4d54cd001692fa4534383534a377` |

## 验证范围

- Xcode 26.6 (17F113)，Development，两个独立的 iPhone 14 Plus 模拟器。iOS 17.0 全量单测 623/623 通过，iOS 26.5 全量单测 621/623 通过，均零跳过。在 iOS 17.0 以 `-test-iterations 3` 复跑 `HomeScheduleTests`、`CourseModelsTests`、`TimePollTests`。三轮各 91 项，日志记录执行 273 次，无失败，结果包按唯一项汇总为 91 项。
- iOS 26.5 (23F77) 当前模拟器开发构建执行了 Xcode 默认的本机签名。按月购买和家庭审批两项都在 `SKTestSession` 配置阶段失败，出现 `SKInternalErrorDomain Code=3`，`disableDialogs` 读回为 false，日志中 `storekitd` 提示应用未按开发方式安装。两项单测在 iOS 17.0 通过。未跳过、改签或替换商品，未用 iOS 17 结果抵销失败。可对照 [Apple 开发者论坛的同类问题和 DTS 回复](https://developer.apple.com/forums/thread/826971)，本机表现以此次实测为准。
- iOS 26.5 连接本机测试服务，`PlanInformationEditorPhoneUITests/testDirectInformationEditingKeepsLabelsActionsAndAvailabilityDraft` 与 `PlanReliabilityUITests/testAvailabilityToggleSubmitAndReopen` 最终 2/2 通过。前者覆盖中文正常字号和德语深色最大辅助字号，含两个编辑入口、取消、空标题、长文本、只读参与者、私有空闲草稿。首轮德语失败录屏显示键盘出现时全选未生效，只删除一字。测试调整为核对清空后的输入值，最多重试三次，原按钮与布局断言保持。第二次德语输入实际执行两次清空后通过。后者覆盖提交、撤销、重新打开与接口数据核对。使用临时用户和测试启动参数，不代表真实账号登录或真机运行。
- 隔离 PostgreSQL、两套浏览器引擎和本机 Next.js 生产模式构建。浏览器和接口流程合计 61 项通过，服务与契约 97 项通过。候选源文件校验通过。所有身份均为隔离测试数据，未调用真实付费服务。

## 发布与运行状态

没有新的后端部署 ID、生产迁移或 Preview 构建号。指定 iPhone 14 Plus 不在线，未安装、启动或验收真机版本。未上传 TestFlight 或提交审核，未发版。新客户端依赖本轮接口的可选字段及部分更新语义，需先上线对应服务端，再更新客户端。旧客户端提交整组快照的限制见复验记录。

备份门槛仍按至少 7 天执行。沿用此前核实的 6 小时免费保留窗口，未升级套餐。Apple 的协议、经营者核验、版权与审核联系人继续由所有者处理，未据旧记录判断此刻已获核准。未新增费用、未代签、未真实扣款。
