# SideSeat 1.0 审核账号本地演练

2026-12-26 01:21 UTC，使用 `codex/ios-uxui-20260922` 工作区的[演练脚本](../../scripts/qa/rehearse-app-review.mjs)，对本机候选服务连续执行两次，均通过并清理。新销售关闭。本轮仅验证原生客户端所依赖的 API 和数据库状态，未运行 iOS 界面、调用 Apple 或操作生产账号。

## 实测结果

| 测试 | 观察到的结果 |
| --- | --- |
| 登录 | 审核员通过注册接口建立账号，再用用户名和密码登录。未绑定邮箱或手机，学生认证为 `UNVERIFIED`，已完成引导。重新登录后 `readiness.canUseApp=true`，`readiness.ready=false`。 |
| 示例计划 | 审核员创建未来的固定时间球局并发布。无人接受时，每周预览返回 404。同伴明确接受当前邀请版本后，审核员在列表中看到自己组织的 `CONFIRMED` 计划，详情包含另一人的有效接受记录，两人各有一条日历记录。 |
| 每周预览 | 原活动为柏林时间 12 月 29 日，预览日期为次年 1 月 5 日，地点相符。初版错误地沿用了 09:00–17:00 的原始可选窗口。追加固定时段断言后，旧版如期失败。01:40 UTC 在修正构建 `GGs1IJOEsovli7hns4ENJ` 验证下周沿用实际确认的 13:00–14:00，审核演练重新通过。会员为 `FREE`，无订阅到期日。商品 ID 为 `app.sideseat.plus.monthly`，有账号绑定标识，`purchasingEnabled=false`。尝试开启自动草稿得到 403 和 `PLUS_REQUIRED`，列表为空。 |
| 独立来信 | 第三人发来的文字出现在收件箱和对话中。审核员屏蔽该账号后，在已屏蔽列表中能找到它。原计划、两条日历记录和每周预览仍然有效。 |
| 最后删号 | 删除审核员后，原访问凭据读取个人资料返回 401。清理后核查本轮账号、会话、计划、日历、屏蔽关系、会话消息、实时事件、购买账号绑定及各次写入的幂等记录均无残留。 |

另测非回环地址被拒绝，退出码为 2。故意指向无服务的回环端口时首次登录失败，退出码为 1，预先创建的同伴账号已清理。脚本不清空数据库或重置共享限流计数器。

01:54 UTC 在候选构建 `z7k3FibDVhOo6iyVanYv1` 上重跑同一脚本通过。一次性账号及关联数据已清理。该轮使用隔离库，正式审核账号仍待建立。

02:36 UTC 在修正每周计划重启逻辑的 `HpNnOCPt54DZBXzPQ6wBH` 上再次运行。三名一次性账号的登录、已确认计划、日历、来信、屏蔽、每周预览、免费权限和删除流程通过。清理成功。未登记新 Apple 审核账号。

02:58 UTC 在 `WkVO-FMoIzJ1N7k-0BXA2` 与 159 项迁移的隔离库运行加强版演练。删除前，审核员和发信人各有两份请求回执。删除审核员后，先检查其账号、回执归属与两份私人结果均已移除，访问凭据返回 401，删除确认只含 `{"deleted":true}`，发信人的两份结果仍可重试。随后清理所有临时账号和关联数据，通过复核。新购关闭，没有使用 Apple 账号。

## 核对审核说明

- [审核说明](../releases/2026-12-26-store-review/review-notes.txt)中的 `Plans → Confirmed → 示例计划 → Plan again next week → Explore Plus membership` 与[计划详情](../../ios-native/SideSeat/Features/Chat/UnifiedPlanViews.swift)及[每周预览](../../ios-native/SideSeat/Features/Chat/WeeklyPlanView.swift)的展示条件一致。上述登录与预览没有使用短信、学校邮箱、校园网或定位。[应用导航](../../ios-native/SideSeat/Features/Shell/AppShellView.swift)对 Together 另有资格检查。
- [会员页](../../ios-native/SideSeat/Features/Settings/MembershipView.swift)仅在从预览进入、会员未开通、服务允许购买且 StoreKit 返回商品时显示价格和订阅按钮。本轮对应“订阅暂不可用”。恢复和管理入口可从会员页进入。按钮、价格与实际操作仍需在最终签名包验证。
- 本轮固定时间计划用于准备审核样例。自由选时、访客接受与下周重约另见[网页邀约验收](2026-12-26-weekly-plans.md)。本脚本没有验证真机分享、长按举报、可选 AI 同意、推送、订阅购买或恢复。

## 送审前仍需完成

1. 按[送审准备说明](../releases/2026-12-26-store-review/README.md)准备持续有效的专用免费账号。由两人分别接受计划、发送消息。如果让唯一接受者兼任来信者，先测试屏蔽可能影响后续的计划入口。临近审核时复查计划仍在未来，且当前版本已被接受。
2. 仅将专用审核账号的用户 ID 加入服务端允许接收沙盒凭据的 `STOREKIT_PLUS_SANDBOX_USER_IDS` 范围。核对正式部署、德国区商品与新销售配置。用另一个专用测试账号在指定 iPhone 14 Plus 完成沙盒购买、交付、恢复及失效测试，保留审核账号的免费状态。
3. 在非校园网络用审核账号走到德国区月订阅价格页，核对无须额外验证码。凭据只填入 App Store Connect 专用字段。删除账号安排在审核测试最后。若需复审，先确认账号仍有效，必要时更换账号并同步更新沙盒配置和审核资料。

## 复现

使用已完成迁移、关闭新销售及外发服务的独立本机测试环境。在仓库根目录先检查监听进程及工作目录。初始 3767 指向候选副本 `sideseat-candidate-03m1ll6l`，固定时段复测时切到 `sideseat-candidate-ycwqgksa`，01:54 使用 `sideseat-candidate-5nd90f_w`，02:36 使用 `sideseat-candidate-qniqaeyq`，02:58 使用 `sideseat-candidate-d10h48gl`。15526 指向隔离 PostgreSQL。脚本不会启动服务。

```sh
lsof -nP -iTCP:3767 -sTCP:LISTEN
lsof -nP -a -p "$(lsof -t -iTCP:3767 -sTCP:LISTEN)" -d cwd
lsof -nP -iTCP:15526 -sTCP:LISTEN
LOCAL_PG_PORT=15526 LOCAL_TEST_DB_NAME=sideseat_launch_20261226 \
  node scripts/with-local-test-db.mjs node scripts/qa/rehearse-app-review.mjs
```

脚本默认访问 `http://127.0.0.1:3767`。如需改端口，`REVIEW_LOCAL_ORIGIN` 只接受同一回环主机的 HTTP 地址。两名同伴通过本地数据库创建，脚本先核对首个登录会话确实写入同一测试库，再注册审核员。每次运行使用全新的临时账号，不登记推送设备，不发送邮件，不注入付费权益。结束时删除本次数据，不能用这个脚本创建供 Apple 持续登录的账号。

## 2026-12-27 补测管理员处置

同一台本机候选服务和全新测试库，保持停售。默认路径继续保留 OPEN 断言。新增可选步骤，先确认普通举报人无法替自己结案，再用独立临时账号处理同一条已被个人屏蔽的来信。平台封禁和解封、结案及备注共四条审计记录通过逐项核对。平台解封后，个人屏蔽在 API 和数据库中都还有效。二人计划、日历和下周预览仍有效。删号、跨账号收据隔离及测试数据清理通过。

仅在隔离本机测试服务启动前生成一个新 UUID v4，将它作为唯一的 `ADMIN_USER_IDS` 同时传给服务和演练脚本。沿用上方测试库配置，运行脚本时额外传 `REVIEW_LOCAL_ADMIN_ID="$ADMIN_USER_IDS"`。两者不一致时退出码 2。通过新建用户获得权限，撞号即中止，不复用已有用户。脚本不改变生产管理员。

初次演练只开同行列表，网页可浏览但举报报错。此时 `/contact` 无法为举报准备私有草稿。演练现在会拒绝这种开关组合。要测试完整同行，需同时打开 `V2_EXPLORE_INTENTS_ENABLED`、`V2_WEEKLY_INTENT_ENABLED` 和 `V2_MUTUAL_OPPORTUNITY_ENABLED`。按线上公开配置打开后，默认和带管理员两条路径均通过。单独运行 [网页举报测试](../../e2e/web-safety.spec.ts) 也覆盖管理员结案后用户再屏蔽的顺序。
