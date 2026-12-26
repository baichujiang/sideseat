# SideSeat Plus 订阅值守手册

2026-12-26 · 本地候选 · 分支 `codex/ios-uxui-20260922`，基线 `59d7fa5d`，提交与实测见[候选记录](2026-12-26-commercial-candidate.md)。尚未证明已部署、真实 Apple 交易核验通过、德国区可售或收到款项。最终放行须按 [发布流程](../RELEASE.md) 绑定提交、签名包、生产部署及数据库版本。

## 上线前

| 负责人 | 要核对的内容 |
| --- | --- |
| App Store Connect 管理员 | 核对 Bundle ID `app.sideseat.mobile`、数字 App ID、德国区可用性、订阅组和唯一月订阅 `app.sideseat.plus.monthly`。展示价格取 StoreKit。核实协议、税务、收款、商品审核和 App 审核状态。 |
| 支付值守 | 在受控环境核对 Apple 凭据、独立告警、两套服务器通知、专用沙盒账号和管理员查单权限。保留脱敏的验收时间、候选版本和结果。 |
| 服务端值守 | 确认备份和还原演练、已授权迁移、通知入口及两个定时任务健康。核实停卖开关和恢复路径。 |
| 客服 | 核实支持邮箱有人值守，在授权工单内处理查单和退款问题。账号持有人已确认本人负责发布、值守与回退。联系方式沿用 App Store Connect 内的核验记录。 |

**首版限定个人购买。** 在 App Store Connect 保持[家人共享](https://developer.apple.com/help/app-store-connect/configure-in-app-purchase-settings/turn-on-family-sharing-for-in-app-purchases/)和[账单宽限期](https://developer.apple.com/help/app-store-connect/manage-subscriptions/enable-billing-grace-period-for-auto-renewable-subscriptions)关闭。服务端只接收 `PURCHASED`，家人共享通知不发放权益。权益依据已验签的 `expiresDate` 到期，未实现延长至 `gracePeriodExpiresDate`。若商品已启用这些功能，暂停放行并核实商品与实现的相容性。

1. 核对 `20261226010000_weekly_plans`、`20261226011000_storekit_plus`、`20261226012000_plan_milestones`、`20261226013000_storekit_transaction_reason`、`20261226014000_weekly_reminder_retry`、`20261226015000_idempotency_owner`。核对更早的协作迁移 `20261030220000_time_poll_collaboration` 是否已执行。旧赠期在首次购入或兑换时保留，赠期与订阅各自计时，取较晚者为有效期。先完成回执归属迁移，再切换后端。若服务回退，保留新增的表、可空字段和索引。旧版本写入的回执仅按到期时间清理。核对 `/api/cron/chat-realtime-retention` 每日运行并清理过期回执，避免回退后停止清理。
2. 通过受控环境配置 `STOREKIT_APPLE_APP_ID`、`STOREKIT_APPLE_ISSUER_ID`、`STOREKIT_APPLE_KEY_ID`、`STOREKIT_APPLE_PRIVATE_KEY`。核对 Apple 服务器 API 权限和外网证书状态检查能力。禁止将私钥、令牌、签名交易、告警地址或生产日志贴入文档。
3. `STOREKIT_PLUS_SANDBOX_USER_IDS` 仅填专用测试与审核的 SideSeat 用户 ID，以逗号分隔。沙盒只支持这些账号。移除后读权益立即忽略沙盒订阅，独立赠期仍有效。已产生正式订单的账号不能转作沙盒账号。
4. 将 Apple 生产和沙盒 [V2 通知](https://developer.apple.com/documentation/appstoreservernotifications/responding-to-app-store-server-notifications)指向核实后的 `https://api.sideseat.de/api/v1/storekit/notifications`。完成 Apple 测试通知和真实沙盒生命周期测试，分别核对环境与查单结果。未签名、本地 StoreKit 配置、Xcode 和 LocalTesting 不能激活服务端 Plus。
5. 配置 `CRON_SECRET`、`CRON_MONITOR_URLS` 及单独的 `STOREKIT_PLUS_ALERT_URL`。后者应为受控公网 HTTPS 告警接收器，支持 JSON POST，成功返回 2xx，不使用重定向。预检只核对配置格式。须另行在获授权环境验收值守人收到通知、失败通知和漏跑告警。
6. 开新购使用 `STOREKIT_PLUS_SALES_ENABLED=1`。首发打赏保持 `STOREKIT_SUPPORT_ENABLED=0`。配置后运行 `npm run check:production -- --plus`，核对无占位配置并完成真机验证。停卖且保留订阅交付时明确设置 `STOREKIT_PLUS_SALES_ENABLED=0`，执行 `npm run check:production -- --plus-delivery`。两种预检均要求管理员、已核实的公开经营者名称与地址，检查独立告警和密钥格式。还会分别解析 `APNS_SANDBOX` 与 `APNS_PRODUCTION` 的密钥，核对关联域与推送使用同一开发团队和包名。Apple 的授权、实际推送和服务器 API 访问还需单独验证。
7. 用指定 iPhone 14 Plus 的签名候选和独立网页会话完成沙盒购买、续订、停续订、过期、退款、恢复、断网重试和换号隔离。核对同账号能生成私密草稿，并在确认前不产生公开计划。仅在商店、订阅和正式依赖全部通过后交由持有人手动发布。

## 每周草稿提醒

准备好草稿后，仅通知组织者。没有已注册设备时，可直接在「计划」中查看。APNs 或网页推送暂时故障会令本次任务返回 500 并发送失败心跳。修复后重新触发同一路由，复核草稿所属账号和状态，只重试失败的设备。若任务意外中断，等六分钟租约到期后重试，或等待次日排程。已经过时的草稿直接推进至下一期。如果服务商已经接收、进程尚未写入结果就中断，补送会带相同合并键，设备仍可能重复展示。

## 收到支付告警

| 事件类别 | 值守操作 |
| --- | --- |
| `APPLE_VERIFICATION_UNAVAILABLE` | 核对 Apple 服务、API 权限与凭据、证书状态查询网络、服务器通知的交易字段。先确认故障范围。已付款者应保留原账号并等待重试。 |
| `ENTITLEMENT_DELIVERY_FAILED` | 核对数据库连接、迁移、连接池、事务失败与后台异常数。先暂停新购，保留验单、通知、恢复及补偿。恢复后用已知订单核对权益。 |
| `plus-reconcile` 或 `weekly-plans` 的 `CRON_FAILED`、任务漏跑 | 在受控平台核对任务执行状态、密钥、数据库和 Apple/推送连通性。修复后按下面的补偿流程重试。不得将原始异常转发给第三方。 |

支付告警只发 `event=plus.purchase.failure` 和上述固定类别。无效输入、账号不符、用户取消及未验证的客户端声明不会触发支付告警。每个类别按 15 分钟固定窗口全局限发一次，同一服务实例也有 15 分钟冷却。共享限流超过 750 毫秒或数据库异常时退回实例限流，多实例可能产生重复告警。请求超时 2 秒，失败只记固定分类，原有下单接口错误原样返回。告警地址无效或缺失时不发请求。检查本地 `plus.alert.rejected`、`plus.alert.unavailable` 与接收端健康。所有定时任务对外只发送任务名、时间、耗时、结果和固定错误枚举。

## 查单、停卖与恢复

- 已完成引导的现有管理员进入 `/admin/subscriptions`。推荐使用固定 `ADMIN_USER_IDS`。只在受控工单中取得环境与 Apple 数字交易编号。该编号与付款收据上的其他订单引用可能不同。禁止索取密码、验证码、签名交易串、账号令牌、私密计划链接或完整付款凭据。
- 按正式或沙盒环境精确查询当前交易，返回尾号、类型、柏林时间及状态。已开通时核对用户是否登录原 SideSeat 账号并刷新网页。已撤销或本期已结束时解释对应期间，另核对后续续订。权益异常或查无记录时执行补单。删除账号会级联清理本地订单和草稿，历史记录须与 Apple 报告核对，不能自动转移至新账号。
- 停卖时由授权值守人将 `STOREKIT_PLUS_SALES_ENABLED` 置为 `0`，使正式服务加载新配置并验证会员接口返回 `storeKit.purchasingEnabled=false`。核对新打开的客户端、已有会员、恢复购买和免费约成。已打开的购买界面可能缓存销售状态。此开关仅关闭客户端新购入口，无法中止 Apple 已发起的交易、自动续订或商店销售。保留 Apple 凭据、通知和定时任务。不要删除订单、清库、直接改会员有效期或发码抵扣。
- 重开前先完成原因修复、告警确认、恢复与权益回归，再由获授权者重新启用并执行商业预检。涉及商店销售变更时另按持有人授权处理。用户可在 Apple 订阅管理中取消续订。暂停草稿或删除账号不会替用户取消 Apple 订阅。

## 换号、删号与重购

- 账号仍在时，在原账号恢复。不能凭 Apple ID 相同、截图或旧交易号，把订阅转给其他账号。退出登录或删除账号前，到 Apple 管理订阅。删除账号不会终止 Apple 续订，旧订阅的访问权和本地订单会随账号移除。
- 原账号已删除时，用户应先在 Apple 关闭续订并等到旧周期自然结束。iPhone 发现另一令牌的过期记录，会先向 `POST /api/v1/me/membership/resubscription` 提交设备的已签名历史。只有销售开启、当前账号无有效权益、旧令牌和原交易链都已清理、Apple 最新签名交易与旧记录一致且状态已到期，才允许继续发起新购买。遇到退款撤销、账单重试、宽限、归属不明或服务不可用，保留免费功能，转交客服核实。
- 预检不更改权益或转移订单。只有 Apple 新交易能通过当前账号令牌、环境及归属验证后，才开放 Plus。沙盒复验时查验旧账号仍在、删号且未到期、删号后已自然到期三个场景。第三种要再验新交易令牌、新账号恢复、后续续订与原订单迟到通知，不得使用真实扣款。
- 手机回到前台及断网重连后会重新检查未完成交易。在原账号核对到账后，确认付费预览可直接继续。换号后到达的旧回执不得改变新会话。

## 补单与复核

1. 在原 SideSeat 和 Apple 账号下使用 iPhone 的恢复购买。服务端核验设备 JWS 后调用 Apple [Get Transaction Info](https://developer.apple.com/documentation/appstoreserverapi/get-transaction-info)，再次验签并核对账号 token、环境和交易归属。晚到的普通通知无法覆盖已退款记录。只有更新的 Apple 当前状态或已验签的退款反转可以恢复同一笔退款权益。
2. 服务器通知和设备上报共用账本。同环境同交易去重，退款不移除其他有效续订或独立赠期。停续订后仍可使用至有效期结束。若返回 409，先确认原账号，禁止人工重绑。若返回 422，核对商品、应用、环境和沙盒名单。若返回 5xx，保持未完结交易，修复后重试。
3. `GET /api/cron/plus-reconcile` 每天 UTC 05:45 运行，早于 UTC 06:15 的私密草稿任务。仅允许携带受控 `CRON_SECRET` 的 Bearer 请求。授权值守人可在平台触发同一路由，禁止把密钥放进 URL。成功只返回尝试数。任务按最久未复核优先，处理已知且有效或最近 7 天结束的链，距上次更改或尝试至少 6 小时。单次至多 24 次 Apple 状态查询，并发 3，超过 180 秒停止启动新批次。失败链下个符合条件的运行再试。
4. 任务使用 [Get All Subscription Statuses](https://developer.apple.com/documentation/appstoreserverapi/get-all-subscription-statuses) 核对已知原始交易链的最新签名周期。不能凭空发现从未收到的首笔交易，也不回填整份历史账单。超过当前容量时可能排队多日。新购完全丢失、旧退款或已删除账号等须另核对 Apple 侧记录。查明原因后核对只读查单、同账号网页与 App 权益及下一场草稿。

停卖演练应保留一个已验证的可交付版本。2026 年 10 月的服务器没有订阅处理和私密草稿能力。首笔付费后回退到该版会中断恢复、续订与退款处理。回退时保留新表与字段，针对故障向前修复。

## 报表口径

- 近 30 或 90 天按首次可验证的分享时间入组。发送给其他人，或可识别的非发起人打开链接才计分享。复制、匿名探测和本人预览不计。按计划去重，已发布且至少一个非发起人接受当前版本才算约成。取消、仅填空闲、旧版本以及内部测试账号不计。历史沙盒账号也排除。独立浏览器身份无法证明现实中是另一位真人。
- 漏斗按同一组织者依次统计分享、约成、预览、正式付费、再次约成和续订。首购和续订取 Apple 的交易原因及正金额，排除撤销。免费复用率取无订阅记录、无覆盖入组时段赠期且已约成的人。14 天第二场、30 天付费分别观察满相应时段后计入分母，不要求依次经过全部步骤。
- 订单按所选期间的购买日统计，正金额含续订，退款或撤销率按交易笔数。欧元金额按 Apple 价格毫单位换算并剔除已撤销交易。其他币种、金额资料缺失、沙盒、赠期分别列示。权益异常统计本期内未撤销且尚有效、未正确投影到会员记录的正式交易。看板无法涵盖从未送达或随账号删除的订单。
- 欧元订单金额只供运营追踪。按地区、商品与期间另行核对 [Apple 财务报告](https://developer.apple.com/help/app-store-connect/getting-paid/view-payments-and-proceeds/)及银行到账。实际利润按开发者净收入减同期全部经营成本计算，避免重复扣除平台费用、税费及退款。

## 月份台账

在管理员订阅页按月份录入欧元净收入、银行到账、服务器、邮件、AI、获客、支持、其他人工和其余成本。没有成本时填零，尚未到账可留空。报表金额与银行到账分开，避免将相同金额重复计入利润。页面仅在本次浏览器会话的内存中保存数据，刷新前将 JSON 导出到受控位置，下次导入继续核对。不要将台账提交到 Git 或附在公开工单。最近三个连续月份各自为正才提示盈利趋势，输入资料需由运营者与原始财务报告核对。

## 本地证据

| 日期与环境 | 可复核结果 |
| --- | --- |
| 2026-12-26 00:45 UTC，工作区与隔离 PostgreSQL | 17/17 通过。覆盖 [支付告警](../../tests/membership/plus-alert.test.ts)、[Apple 校验边界](../../tests/membership/plus-storekit.test.ts)、[账本与补偿](../../tests/membership/plus-postgres.test.ts)、[任务授权和限额](../../tests/membership/plus-reconcile.test.ts)、[查单和转化](../../tests/membership/plus-report-postgres.test.ts)、[跨版本邀请](../../tests/time-polls/invitation-version-postgres.test.ts)。Apple 成功回包和告警接收器由测试替身模拟。|
| 2026-12-26 00:44 UTC，工作区 | 支付告警、任务与 [监控配置](../../tests/ops/cron-monitor-config.test.ts)、[生产预检](../../tests/release/production-readiness.test.ts)合计 28/28 通过。与上行有重叠。 |
| 2026-12-26，早期本地生产构建和独立数据库 | 会员 [HTTP](../../tests/membership/plus-http.test.ts)、原有徽标与兑换 HTTP 合计 4/4 通过。早于最后的补偿、告警、运营和沙盒修订，最终候选须重验。 |

**仍待实测**　最终签名候选、真实沙盒与生产依赖、Apple 测试通知及状态 API、部署后的告警接收、备份恢复、管理员查单和停卖演练。以上本地数据不证明付费审核、公开销售、收入或盈利。
