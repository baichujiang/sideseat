# 2026-12-30 日历提醒与通知授权

活跃分支 `codex/ios-uxui-20260922`，详见[实测及截图](../qa/2026-12-30-reminder-permissions.md)和[机器记录](../qa/2026-12-30-reminder-permissions.json)。

| 阶段 | 已推送提交 |
| --- | --- |
| 日历同行人验收基线 | `c154652c41e1f9cc454cb97a23350e3ff7e6d115` |
| 浏览器通知和日历提醒调度 | `e0093fcb1add2bd3c3f25c6273a21312c293e028` |
| iOS 权限及本机提醒更新 | `f3cf4091184aca2fe943121dee371db71e5803dd` |

- 后端部署 ID 及 Preview 构建号均无新增。5 项运行源文件已列入候选清单，7 个 TypeScript 文件通过 ESLint 和局部类型检查。本机构建生成 132 个静态页面。未修改生产数据库，也未添加迁移。
- UTC 07:46 及 08:04，指定 iPhone 14 Plus 在 CoreDevice 不可用，Xcode 显示离线，USB 未匹配到该机。本轮真机安装、启动及通过用例均为 0。仅在临时 iPhone 14 Plus 模拟器上运行 Development。
- 保持 88 条全流程真机验收和原目标未完成。保留月末系列分段锚点、单连接媒体写入超时和 iOS 26.5 StoreKitTest 的既有问题。Neon 历史 6 小时仍不足 7 天，未增加费用。未代签协议、填写需本人确认的 Apple 商务资料、归档、送审或正式发布。
