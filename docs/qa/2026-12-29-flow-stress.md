# SideSeat 88 个用例的压力复验

2026-12-29 · iOS 17.0 与 26.5 模拟器和隔离服务 · 原生 Development 1.0.0 (261)

## 验收边界

14 组共 88 个用户目标沿用[上次索引](2026-12-29-reminder-receipts.md)。本次按编号将断点、观察、对应测试和未验环节配对。42 条有原生界面步骤。其余由组件、网页、原生逻辑或数据库测试交叉核对。表内路径和场景前提延续上次记录，涉及重试、提醒和发布时机的观察已更新。测试可共享同一条证据，不能把相加的测试数视作独立的完整用户旅程。

指定 iPhone 14 Plus 在 CoreDevice 显示 unavailable，Xcode 列为 Devices Offline，USB 未识别。未使用其他人的手机，未安装、启动或验收真机版本。**真机完整通过 0/88**。商店付款、实际 APNs、实体设备撤权后再授权、弱信号冷启动和真实账户间操作待测。无新增付费服务。Neon 历史 6 小时，项目要求 7 天，备份阻塞保持。

## 故障与复验

- 网页旧版在双标签页误清后写的草稿。改动后，新增选项、仅改偏好、明确没有空闲以及改换访客都有不同的恢复结果。旧婉拒未到、另一页已同意时，刷新后撤下旧重试按钮。两处新增回归先在旧页面失败，修复后两个浏览器均通过。
- 原生计划页在三个读取同时失败时只展示一个重试按钮，允许继续创建。主列表正在加载时叠加刷新合并补读。周预览单独加载。邀约流程按参与者答应、发起人发布、双方入历、取消清理分别断言。邀请真实跨过截止时间。过期征集使用预设的隔离数据。
- 缓存会话补历史两次出现约 1,371 点的位置变化。现在贴底时由布局保持位置，主动上翻保留阅读位置。保留原 0.7 秒和 12 点限制。另抽看一次修复后的模拟器录屏，14 帧内目标气泡上下边界未变。该样本不能代表所有屏幕或真实输入法。
- 日历在主请求成功、订阅读取失败时曾把订阅当成清空。两条回归先在修复前模块失败。按失败源保留对应旧内容，成功空结果仍清除。跨月翻页并重启后回到原月也验证了恢复，页外只保留未来 45 天内最多 48 项。切号、改源、退课和退订分别清理。独立 Swift 复验覆盖整批超时 20 次、部分失败 20 次、成功空 40 次、跨月重启 20 次、换源和限额 20 次。系统待发通知用本地模型核对。
- 反馈重试在原请求上复用原始内容和编号，保留下一条草稿。客户端与服务端截取首行标题。解除屏蔽的条件删除使用原关系 ID，防止误删另一端后建的记录。向后兼容旧请求，新保护依赖先发布服务端。
- iOS 17 模拟器录得三次进程异常退出。同行意向操作前一次，首次拒绝通知后两次。三份系统崩溃记录的首两帧均为 `_platform_strcmp` 和 `XCTAutomationSupport.runtime_issue_os_log_fault_callback`，栈内业务代码仅见应用入口。意向流程重跑通过。已拒绝权限的设备也已跑通预览。登录提交前收起密码键盘后，iOS 17 又在全新安装中实际点拒绝，验明通知关闭并成功打开周预览。该结果只能说明复跑时未再发生，未能证明崩溃一定由键盘焦点造成。iOS 26.5 追加对照中，同行增删改和首次拒绝通知后查看周预览均通过。缺少脱离自动化的真机证据，不能据此排除产品风险。已授权的模拟器不满足拒绝通知前提，另使用本轮的全新模拟器测试。两次双账号用例和一次周计划用例在登录时停住，隔离接口正常。合成输入改为失焦后核对账号并检查掩码长度，随后按真实计划标识查看双方周历。首次失败的输入原因未完全确认。三轮后续复验均查到已接受计划的两条日历记录分别归属两个账号。创建后直接进入填写界面，测试需主动点分享再核对邀请入口。网页测试曾因上次残留的合成审核样本冲突，重置该条后通过。媒体上传曾命中 429，等窗口恢复后成功，没有关闭限流。

## 可复核证据

- iOS 17.0 最后三次完整单测各 609 项通过，无跳过，最后一次包含登录焦点调整。原生 UI 测试按测试方法统计末次结果，共 88 项，通过 88 项。下表列出逐例证据，末尾为界面测试运行次数。
- 网页两轮各 95 项通过，每轮包含 Chromium 与 WebKit 各 36 项、另 23 项注册、隐私、推送、到期等流程。额外两轮各跑了 66 项接口和两项本机媒体上传。访客、草稿、手势组件以合成事件在双引擎各跑两次。
- 两轮隔离逻辑测试各有 353、19、36 和 1 项通过。两组需要 HTTP 的检查在普通套件各跳过 1 项，另用本地服务执行对应的 13 项，两轮均通过。补测屏蔽与反馈 13 项、订阅解析和窗口边界在三个时区各 47 项。OpenAPI 23 项和 209 个接口检查通过。
- 网页采用隔离的 Git 源码加本轮改动，生产配置编译，本机回环服务与一次性 PostgreSQL。无生产流量或真实发信。TypeScript 全量检查、改动文件 ESLint、Swift 构建和候选差异表核验通过。

## iOS 26.5 对照结果

- iPhone 14 Plus 模拟器另测 5 项界面步骤。同行意向操作、首次拒绝通知与周预览、聊天底部定位、错误密码保留和断网恢复均通过。前两项在登录焦点调整前启动，其后三项在调整后执行。与 iOS 17 相同的方法不重复计数。
- iOS 26.5 重启前后两轮完整单测均为 607/609，两项未通过。`PlusSubscriptionTests.localAskToBuy` 与 `localStoreKit` 在取得月订阅商品前停止。首次错误出现在 SKTestSession 写入本地配置时，报 `SKInternalErrorDomain Code=3`。同一时段隔离模拟器的 storekitd 记录 `app.sideseat.mobile is not installed for development`。单独运行、改用项目方案、卸载后重新编译安装均为 11/13。未改动购买校验或放宽断言，未触发真实交易。此前的[交付记录](../releases/2026-12-27-production-recheck.md)也记录过相同报错。
- 后续需在具备正常本地测试会话的运行时及指定手机的沙盒分别核验购买、审批等待、补单和恢复。现有证据不能推导真实商店行为。

## 如何复测

使用 Development 测试方案，先运行 SideSeatTests，再按界面方法定位用例。两台 iOS 17.0 的 iPhone 14 Plus 模拟器承载合成数据与本地 API 流程，另用全新 iOS 26.5 同型号模拟器对照。对照模拟器首次启动卡在 CoreLocation 迁移，重启该临时模拟器及其中的后台调度服务后完成初始化。真实接口类测试仅使用隔离库及回环地址。用例需要两个已建立会话的合成账号，以及两位已互为好友的测试用户。不要把本轮临时凭据写入代码或归档。

PlanReliabilityUITests 的 SIDESEAT_PLAN_RELIABILITY_QA_JSON 要有 owner、peer、peerIdentifier、peerPassword、api 和 expiredCollectionToken。最后一个字段须指向同一隔离库中由 owner 建立、日期已过的征集。可在临时库内正常创建，随后将该条征集的日期调整为过去，先核实详情返回已过期再运行。邀请过期用例让时间自然走过截止点。双账号用例通过真实登录、发消息和约定，最后查询该次合成计划的 CalendarEntry 数量和不同 userId 数量，两者都应为 2。

## 用例清单

| 编号和用户目标 | 打断方式 | 观察结果 | 核对依据 | 剩余缺口 |
| --- | --- | --- | --- | --- |
| UC01.1 在 iPhone 建立第一个账号 | 注册已落库但手机没收到应答，再次按下提交，观察是否凭空显示已登录。再输错一次密码，检查重新聚焦时内容是否保留。 | 注册完成与自动登录失败分开处理。提交登录时先结束密码输入。失败时恢复焦点，并保留输入。 | SessionStoreTests.signupResponseBoundary。tests/auth/signup-identity.test.ts · requires graduation year for alumni and normalizes username / testSignupChecksUsernameBeforeSubmissionWithLiveAPI / testProfileInputExplainsLimitsAndPreservesDraftWhileCorrecting / testIncorrectPasswordIsPreservedWhenFieldIsRefocused | 未在真机切换网络或采用真实校邮注册。 |
| UC01.2 用网页按真实在校状态注册 | 网页把身份从在读切成校友后仍只传学期，或从校友改为交换生后漏填学期。 | 缺少毕业年份或学期被正确拦下，补齐后可规范化用户名。 | tests/auth/signup-identity.test.ts · student identity validation | 检验了请求字段。浏览器完整引导和真机键盘另验。 |
| UC01.3 通过学校邮箱认证并回到同行 | 两个账号几乎同时用同一学校地址确认校籍，另一个请求在第一笔提交后才完成。 | 隔离库只把校籍授予一人，没有代替任一账号绑定找回邮箱。 模拟器额外检查空邮箱禁用提交，填写合成邮箱后出现交付提示。 | tests/auth/recovery-email-postgres.test.ts · Concurrent school confirmations / testMeSchoolIdentityOpensVerificationFromProfileCard | 合成确认链接，未在真实学校邮箱接收并跳回应用。 |
| UC01.4 没有学校邮箱时提交人工证明 | 证明上传等待期间换号，分别放行旧成功、旧 401 及刷新重试后的成功回执。 | 原生合成上传与普通读取分开测试。过期响应被忽略，旧账号的请求不会在新账号下刷新重试。 模拟器验证待处理与驳回状态均可重返认证。 | SessionStoreTests.delayedAuthorizedResponses、authorizedFileRefresh。ProfileStoreTests.replaceVerificationProof。tests/verification/policy.test.ts / testMePendingAndRejectedSchoolIdentityRemainActionable | 使用合成文件，无真实证件或外部存储。 |
| UC01.6 首次看教学并从设置重播 | 甲关闭教学时掉线，乙随后在同一浏览器登录，甲的补发请求最后才送达。 | 旧标签提交被拒绝，乙主动关闭后只在乙名下保存，甲重新登录后教学状态未变。 | tests/auth/web-push-session-postgres.test.ts · Switching the browser login rejects old tutorial, privacy and support writes。SessionStoreTests.tutorialClosesBeforeSynchronization / testProductTutorialShowsCustomerFacingCopy | 数据库复核了状态归属。真机教学中断及旁白另验。 |
| UC01.7 只把界面改为德语，保留交流语言 | 把应用改成德语但未选择交流语言，确认界面语言不会冒充可交流语言。 | 空交流语言仍为未完成。本机三语页面按显式选择显示，德语显示账单帮助。 | tests/profile/native-mvp-readiness.test.ts · app locale / private-support.spec.ts · in-app language / testLanguageAndPrivacySheetsAtLargestGermanText | 未实测系统弹窗的德语或真机重启。 |
| UC02.1 发起一场时间待定的球局 | 重复且乱序提交两天，中间空一天，读取创建后的日期和格子。再让计划、邀请与周列表同时断网，检查重试按钮及创建入口。 | 日期归一化后仅保留所选两天。三路读取失败时只展示一个重试按钮，仍能打开创建表单。列表读取期间连续刷新会合并补读，周计划加载不再占用列表刷新状态。 | tests/time-polls/invitation-version-postgres.test.ts · closing link admission and moving a poll，日期去重、改名、改回原时刻及旧答复断言 · PlanGuidanceTests.refreshWhileReading / testChineseDarkLargeTextKeepsInputsDatesAndCreateReachable / testDefaultFormNeedsOnlyActivityAndOneCreateAction / testEmptyHomeWaitsForInitialLoadBeforeShowingItsActions / testFirstHomeOpensCreateDirectlyWithoutLinkEntry / testMessagesEntryUsesFirstLevelPlans / testOfflinePlanFailuresShareOneRetryAndKeepCreationReachable / testPlansCreateCancelReturnsToPlansInOneStep / testChineseDarkGuidanceAndAccessibleCreation / testGuidedCreationExplainsSharingAndPersistsMyTime | 服务层直接传入离散日期。未实测 iPhone 上取消中间日及队友视角。 |
| UC02.2 固定场馆与开场时间后直接邀人 | 使用跨夏令时回拨的固定开场，分别传错时区、日期及持续时间。 | 合法时间按真实区间落位，错误组合被拦截。 | plan-recovery.test.ts 的 A fixed invitation across the fold，固定球场 PG 并发测试 | 验证的是固定时间边界及固定邀请创建。没有实测从协商模式切回固定模式后收件人是否仍见旧候选。 |
| UC02.3 中断后续写活动和地点备选 | 同账号在两页编辑，第二页写下新草稿后才放回第一页的成功回执。移动端新开两页并复查首次显示及标题保存。在中文大字号下反复勾选协作选项。 | 首次渲染与草稿恢复正常。切换协作选项不另开页面，不会清掉标题。勾选时详情有活动提议入口且数据库含 activityTopic，取消勾选时两处均无。分享后返回，标题保持。 | Chromium 和 WebKit 真实 ActivityCreateEditor，注入延迟响应。另见两引擎 plan-recovery.spec.ts 的 a late creation receipt 回归 / plan-recovery.spec.ts · one creation retry / testSuggestionCheckboxCreatesTheChosenPlanKindOnTheRealAPI / testActivityIdeasCheckboxKeepsTheSameFormAndDraft / testChineseDarkLargeTextKeepsInputsDatesAndCreateReachable | 未验证跨设备编辑。旧候选 WebKit 曾有一次首场标题空白，最终套件及三次单独复验未重现。 |
| UC02.4 临时征集当天还能参加的时段 | 模拟截止前后、整段过期、午夜收尾和跳时边界，检查历史日期不能入库。打开已过期征集。 | 拒绝不合法的历史时间。过期征集展示只读状态，不能再次填写。 | plan-recovery.test.ts 的 reject only expired collections，隔离 PG 退回 422 后计数。另见 Chromium plan-expiry.spec.ts 固定邀请与征集过期后，已知身份只读恢复，首次和显式新身份、改名均 409 / testExpiredCollectionIsReadonlyInChineseDarkMode | 未在实体手机跨午夜锁屏后实测，也未核对超时提交仍保留标题。过期页面提示在双引擎三语言三布局注入测试通过，只有 Chromium 本次已核验完整过期接口链。 |
| UC02.5 弱网下重试创建同一场活动 | 第一场提交后模拟回执丢失再重试。另测第一场回执延迟，另一页保存第二场标题。 | 修复后通过。重试返回幂等重放标识，只落一场。迟到回执没有清空另一页的第二场标题。 | Chromium、WebKit 实际调用本地接口，plan-recovery.spec.ts 的 one creation retry 和 a late creation receipt | 没有发布第二场并按地点比较两条链接，跨设备弱网未实测。 |
| UC03.1 未登录时从收到的计划链接进入 | 不带身份打开计划，随后装入私人恢复链接，检查匿名初始值和地址片段清除。 | 初始匿名无选择，恢复成功后地址栏不再带私人片段。 | 双引擎真实 useSharedTimePoll，模拟网络，workspace-routing.test.ts | 未完整执行从两张不同邀请进入登录页、登录后核对活动再答复的路径。 |
| UC03.2 两名同名游客分别提交并改名 | 相同显示名的两位访客交替恢复，给第一人保存新草稿，再切第二人。 | 草稿按访客身份隔离。改名不改变获邀对象。 | 双引擎真实访客状态组件，模拟不同身份。隔离 PG 同名名单改名复测。双引擎 plan-recovery.spec.ts 的 same-name guests 五个独立请求上下文 | 实际五人测试同名两人都被选中，排除的是另一名。仅邀请同名二者之一用 PG 账号验证，尚未实测两部手机。 |
| UC03.3 换手机找回已提交的选择并确认 | 恢复甲后编辑，换到乙再返回甲。最后传入失效的恢复链接。 | 甲的草稿重新出现，乙没有看到甲的选择。失效链接报错并清理地址片段。 | Chromium、WebKit 真实访客状态组件，模拟有效及 401 恢复回执 | 模拟的是同一场的两名访客，不同场次交叉恢复与两台手机传递链接未实测。 |
| UC03.4 共用一部手机替第二位朋友填报 | 同一标签换人后丢失创建回执，再刷新、并发重试。另让浏览器拿到新身份但读不到响应正文，编辑后离线取消，再联网取消，查询最终人数和本人选中的时段。 | 每个标签页的换人操作独立编号。丢回执、刷新和并发重试不重复建人，交接后不显示上一位的个人链接。已收到新身份但丢掉响应正文时，离线取消保留草稿，联网取消先重新核对当前身份。 | e2e/plan-recovery.spec.ts · handoff survives / handoff clears × 普通与协作计划。tests/time-polls/plan-recovery.test.ts | 去重只覆盖限定时效和身份条件，关闭标签、浏览器清理存储或更换设备不能保证恢复未提交草稿。未验真机自动填充。 |
| UC03.8 把应用介绍卡发给德国同学 | 轮换中、德、英、德语言，检查介绍文本只含官网且没有私人计划或恢复链接。 | 四轮均只有一条官网链接，未携带私人计划或找回链接。 | DiscoverStoreTests.appShareContent / 取自本次代码的 Swift 分享文案及实际中德英资源，依次切换四次 / testSettingsCanPrepareSideSeatInviteForXiaohongshu | 语言入口使用测试适配器。未执行从私人计划切至系统分享面板再粘贴并检查预览，未向外发送。 |
| UC04.1 在长时间表中批量标记空闲 | 正在长按涂选时注入触控取消或第二根手指，马上纵向滑动再重新涂选。 | 两种中断都未写入，紧接的滑动未误选，重新长按可正常提交一次。 | Chromium、WebKit 真实 useAvailabilityGesture，合成触控事件 / testCoordinationLanguagesExplainSelectionAndKeepSavingUnambiguous / testAvailabilityToggleSubmitAndReopen / testRoleGuidanceFromTimetableToInvitationAndCalendar | 未模拟真实来电或操作系统强制中断。 |
| UC04.2 识别拼不成完整半小时的空档 | 将十五分钟格合并，核对尾格不足半小时和相邻时段人数相同、人却不同的组合。 | 保留旧时间格编号，没有把不同人的部分时段拼成完整同一窗口。 | availability-cells.test.ts，domain.test.ts 的 equal attendance with different people | 未实测 18:15–18:45 的两个半选格如何呈现，也未核对小屏配色、旁白。 |
| UC04.3 首次提交仍在等待时补选另一晚 | 提交时延迟保存回执，另选两个格子，回执到达后刷新页面。第一页的旧回执晚到，第二页已经改了空闲与地点，再从第三页核对。 | 网页仅清除与回执一致的草稿。新改动可恢复，不被旧回执删除或提前发布。 | Chromium、WebKit 真实访客状态组件，模拟回执。提交 [0,2] 后改为 [1,3] · plan-recovery.spec.ts · a late preference receipt | 本次模拟已有答复的访客延迟修改。未验证首次提交时组织者转邀请，亦未测实体手机断网切后台。 |
| UC04.4 协作投票中明确区分未表态和没空 | 分别验证仅偏好、明确无空闲、原有非空时段后仅改偏好，以及换人时清空上一个人的偏好后刷新和撤销。再让组织者新增地点，第二页勾选后才放行旧回执。 | 未表态、只投地点与明确没空分别保留。旧回执携带的选项少于新草稿时，也不会误删新增地点。 | collaboration.test.ts / plan-recovery.spec.ts · a host can distinguish preference-only / handoff clears · plan-recovery.spec.ts · guest with a new option | 未串联「已答没空」后只换场地再查看空数组，真机接力及真实键盘输入仍未测。 |
| UC04.5 跨时区核对协作计划的选时与正式邀请 | 用柏林回拨的两个相同钟点及缺失钟点构造选时，核对固定邀请锁定的时刻。 | 重复时间保留各自的真实次序及偏移，错误选择被拒。 | plan-recovery.test.ts、domain.test.ts 及 invitation-timetable.test.ts / testRoleGuidanceFromTimetableToInvitationAndCalendar | 未在手机上切换时区后复核系统显示和提醒。 |
| UC05.1 从协作候选定下正式安排与名单 | 发新邀请时提交过时的旧名单快照，再传完整原名单并保留一人。 | 过时快照返回 409，有效确认只保留指定人员。 | 隔离 PG 的 closing link admission and moving a poll，collaboration.test.ts / testRoleGuidanceFromTimetableToInvitationAndCalendar | 持有过时快照后重新提交，不含真实新人在邀请前并发加入与真机名单刷新。 |
| UC05.2 五人中仅邀请能参加的四人 | 五人中去掉一人的可用性，另用未入名单者尝试确认。 | 候选人数为四。五个独立请求身份中，名单外第五人提交被 403 拒绝，持旧名单不能加入。 | domain.test.ts 的 five people share an hour，隔离 PG 的 An old selected row。双引擎 plan-recovery.spec.ts 的 same-name guests 五选四 | 未复现受邀者拒绝腾位后的再次提交及界面说明，未用五部实体设备联测。 |
| UC05.3 游客对确定时间的邀请稍后作答并重试 | 访客接受请求断网，模拟可见性恢复后邀请升版，检查重试回调和旧版提交。另在同一版本下真实点击重试。甲页婉拒未送达，乙页接受，回到甲页刷新。另测已送达却丢失确认。 | 在本人、名单版本或本人状态变化后，旧错误和重试一起消失。旧的婉拒不能通过这个按钮释放已接受名额。同一邀请尚未解决、状态未变时仍可重试。 | 双引擎 useSharedTimePoll 模拟升版。plan-recovery.spec.ts 的 one creation retry 同版本恢复。隔离 PG 的 invitation-version-postgres.test.ts · plan-recovery.spec.ts · one creation retry | 新版本分支未在真实页面点击旧重试按钮，移动数据与 Wi-Fi 切换时系统行为未测。 |
| UC05.4 部分人已确认时发布，其他人稍后加入 | 同一人双端同时答应，组织者同时点两次发布。双方都同意后先不发布，核对双方日历，再由发起人发布。 | 同意后先等待发起人，双方日历均没有这条安排。发布后每人恰好一条。并发回执不会重复生成安排。 | 隔离 PG，publishing, two-device retries and a late acceptance | 并发通过数据库请求产生，非真机实联。 |
| UC05.5 最后一个开放名额被别人先拿到 | 两个不同身份抢最后一席，同一人重复确认，再从满员状态向服务端尝试加入。另让打开中的邀请跨过截止时间。 | 同一人只占一席，另一位抢满员返回 409，人数没有超出上限。 | 隔离 PG，Current invitations alone 和 publishing, two-device retries · PlanReliabilityUITests · 到期后现场转为只读并进入历史 / testOpenInvitationExpiresAndReturnsToEndedPlans | 尚需真机观察冲突提示出现后的重新加载。 |
| UC06.1 改期后要求原班人马重新确认 | 版本 2 接受后，版本 3 把开场改晚半小时，版本 4 改回原时刻，再提交版本 2 的接受。 | 改回原钟点也需要重新确认，旧答复返回 409。 | tests/time-polls/invitation-version-postgres.test.ts · closing link admission and moving a poll，日期去重、改名、改回原时刻及旧答复断言 | 未验证真实通知在跨设备改期后到达。 |
| UC06.2 将已发出的开放邀请改为仅限名单 | 开放改为仅名单，未入名单者分别携旧版和新版提交。 | 旧版本返回 409，最新版本下非名单成员仍被 403 拒绝。 | 隔离 PG，closing link admission and moving a poll | 尚未核对真机收到拒绝后的界面和旁白。 |
| UC06.3 退出已发布的一场球局并尝试重新加入 | 重复并发退出，替补者加入，然后原成员再次退出并尝试重新加入。 | 退出幂等，替补不被挤掉，满员时原成员无法重新加入。 | 隔离 PG，publishing, two-device retries and a late acceptance | 未验证真实设备离线队列及日历应用外部同步。 |
| UC06.4 取消已发布的活动并让旧链接保留说明 | 已发布时并发接受和取消，再次取消、迟到接受及重新发布。已发布后取消，回查双方日历。 | 取消后双方的相应日程都已清掉，旧详情保留取消说明。 | 隔离 PG，publishing, two-device retries and a late acceptance | 未用两台实体设备验证双方重开页面及锁屏后已送达的旧提醒。 |
| UC06.5 仅改时间时保留先前排除的名单 | 两名同名队员只留一名，另一位改名后把日程改回原时间再发。 | 仍由原身份获邀，排除者无法接受，最终日历无串人。 | tests/time-polls/invitation-version-postgres.test.ts · closing link admission and moving a poll，日期去重、改名、改回原时刻及旧答复断言 | 未用真实设备调整名单排序及通讯录。 |
| UC07.1 把已有日历文件导入新账户 | 导入文件时断开响应，直接重试，再改动文件重传。 | 同一未确认的导入复用请求键，成功或改文件后换新键。服务端重复导入只写一次。 | retryCalendarWrites / 真实本机 API 的 imports once, replays retries and exports / testCalendarConnectionsExposeAppleSubscriptionAndFileTransfer / testCalendarRendersImportedAllDayEventInWeekBand | 未在真机文件选择器中中断。 |
| UC07.2 将日程订阅到已有日历后撤销 | 打开订阅列表时故意拖慢刷新，同时新增或撤销订阅。再从另一端撤销并刷新。主日历成功时，分别让订阅请求超时、部分失败、成功返回空。再跳转三个月，重启后回到原月并让订阅请求超时。 | 常规日程仍更新，只有失败且地址未变的订阅沿用旧日程。成功返回空、退订或换源会清理，跨月可保留未来 45 天内最多 48 条页外订阅，提醒不因翻页和超时被误删。 | overlappingSubscriptionRefresh / remoteRevocationClearsCopyLink / retryCalendarWrites / serves a refreshable ICS feed · subscriptionRefreshFailure / subscriptionPartialFailure / ical-subscription.test.ts · subscriptionRecoveryAcrossPages / subscriptionReminderCleanup / testCalendarConnectionsAtLargestDynamicType / testCalendarConnectionsExposeAppleSubscriptionAndFileTransfer | 未连真实 Apple 日历订阅客户端。链接可能已在外部复制。 |
| UC07.3 采用官方课程时间并安全退课 | 让本学期的匹配资格失效，再恢复身份、采用官方课程时间并重复退课。翻到远月时退课，查看近期排程。 | 课程加入与重复退出可恢复，退课即时移除对应排程。 | api-v1-courses.spec.ts · expires matching access / leaves idempotently · CourseModelsTests / HomeScheduleTests | 未连真实学校系统。 |
| UC07.4 记录同行联系人但不发出邀请 | 保存只作个人备注的同行人，移除后重新选择，检查是否误发邀请。 | 在隔离数据库核对同行备注仍为私有，创建、移除和再次添加均未产生邀请。 | companions-private-postgres.test.ts | 未使用真实联系人或读屏。 |
| UC07.5 把文字安排整理为日程并纠正识别 | 批量保存文字识别结果时丢失回执，分别重试原文、修改草稿、重新解析和切换账号。 | 原样重试沿用上一次请求键，修改、重新解析和换号不会沿用旧键。本机 API 核对单批次只写一次。 | retryLostBatchResponse / changedBatchAfterLostResponse / creates a validated batch exactly once / testSmartSchedulePreviewsAndSavesAParsedDraft | 保留编辑页的情况下模拟回执丢失。杀进程重启和真实跨账号事务待核对，未调用付费识别。 |
| UC07.6 为课表与个人事件接收本地提醒 | 移动系列中单次活动，检查已发提醒、取消项和全天活动能否正确重算。翻到远月、返回、换号，模拟系统待发通知。 | 普通提醒按日历窗口更新，翻月保留窗口外排程，同一时刻按稳定次序取限额。切号时清理旧账号排程。 | calendarReminderPlanning / calendarReminderReconciliationInputs / allDayReminderPlanning / future scope transfers independent changes · HomeScheduleTests / CalendarReminderPlanner · subscriptionReminderCleanup · 退订、同名换源、跨页及限额 | 未实测拒绝通知、锁屏、静音与系统实际投递。 |
| UC07.7 把指定年份的日程备份到文件 | 将跨年的课程按柏林时区分别导出，核对冬季学期及年度边缘。 | 年份范围、课程裁切和可写文件通过。 | calendar-export-window.test.ts / exportDocument / testCalendarExportYearPickerDefaultsToCurrentYearAtAccessibilityTextSize | 未在手机上通过文件 App 或第三方分享目标接收。 |
| UC07.8 首次拒绝通知后从系统设置重新允许 | 网页权限被拒、退订失败、换号和旧标签再启用，另在模拟器拒绝通知，确认设置状态后打开免费账号的下一周预览。 | 登录请求提交时先结束密码输入。iOS 17.0 全新安装从拒绝通知到设置显示关闭，再到周预览和恢复入口均跑通。iOS 26.5 对照通过。真实 APNs 仍需核验。 | web-push-session.spec.ts / tests/auth/web-push-session-postgres.test.ts / testWeeklyFreePreviewAndRecoveryActions | 尚未在真机完成系统权限拒绝、重新允许、APNs 投递及点击返回。 |
| UC07.9 给重复日程改名并保留单次变动 | 让单次日程跨夏令时移动，删除另一项，再做从此以后修改，保留原来的例外。 | 重复事件的改动、删除和例外项保留通过，数据库保留已发送提醒。 | api-v1-calendar.spec.ts / series-edit-postgres.test.ts / lateJumpClampsViewport / testRecurringEventSaveOffersThreeUpdateScopes / testNewEventDistinguishesTheTwoBerlinTimes / testCalendarSearchAutoFocusesAndOpensExistingEventDetail / testRecurringEventContextDeleteOffersEveryScope | 真机拖拽、多个终端同时修改同一例外仍待复测。 |
| UC07.12 处理邀请通知并在换号后保留已读状态 | 收到邀请后切换账号，模拟失去参与资格、丢失通知和原邀请过期。 | 邀请读状态按账号区分，失去资格及过期的邀请不能当作新邀请继续处理。 | readPersistenceAndAccountIsolation / accessRemoval / recoverMissedInvitations / expiredInvitation / testLargestTypeKeepsTwoSeparateAccessibleTargets / testEmptyAndRefreshFailureAreDistinct / testParallelShortcutsReadAllAndExistingGreetings / testSingleReadAndProfileDestinationInDarkMode / testRealInvitationNotificationConfirmCalendarAndCancellation | 通知收件箱和聊天消息的未读状态分开验证。聊天另有遗留问题，见 UC12.7。 |
| UC08.1 从已发布计划预览下一周 | 用模拟会员回调，在确认状态不变时取消唯一同伴的入选，再以旧预览启用。另用本地双账号确认活动，免费账号进入下周预览，在会员页返回，拒绝通知后再跑一次。 | 唯一同伴取消入选后返回 404，重新选中后才允许启用。两次均保留柏林时间 13:00 至 14:00 和地点。销售关闭时能看到恢复与管理入口，没有购买按钮，也没有创建下一周的权限。 | 隔离 PostgreSQL，weekly-plan-postgres 的 same-week stale enable / testWeeklyFreePreviewAndRecoveryActions | 未发起商店交易，未在实体机确认正式权益和推送。 |
| UC08.2 跨德国夏令时重复固定活动 | 连续 9 年对柏林 3、10 月最后一个周日 01:45–02:15 运行周计划，只让结束时间落入时钟跳变。 | 18 个日期均跳过且只跳过当周，标明具体日期。 | weekly-plan.test，Berlin Sunday runs with only the end inside the transition | 未验 iPhone 区域与时区切换时的提示。 |
| UC08.3 弱网重复确认只创建一个新计划 | 在两个界面同时确认，另让提醒任务写入后再确认，最后重发旧确认并核对最终链接数。 | 有误的旧版本和缺少版本的有效变更均被拒绝。已完成操作可以取回结果。单纯的提醒调度不触发版本冲突。 | weekly-plan-postgres.test.ts / weekly-reminder-postgres.test.ts / e2e/weekly-plan.spec.ts | 旧端由省略版本的请求模拟。未在旧版手机和新版手机之间断网重试。 |
| UC08.4 两台设备间跳过、暂停与恢复 | 一台设备跳过或暂停，旧设备重发决定。旧提醒跨周、到期、缺字段或同页再次打开，列表和详情之间换周。手动选计划时延迟提醒查询。 | 旧决定无法覆盖新决定。只有本人、来源、周次、权益及草稿状态均匹配才打开。过期时给出提示，标识缺失或重复时回列表。手动选择优先。发送前也会重新核对。 | weekly-plan-postgres / weekly-reminder-postgres / weeklyReminderSelection / weeklyReminderColdStart / weeklyReminderListFallback / e2e/weekly-plan.spec.ts · UC08.4 / web-push-session.spec.ts | 未在实体手机接收锁屏推送，另一台设备同时操作和冷启动依靠模拟投递及隔离接口复核。 |
| UC08.5 会员到期后停止草稿并保留旧活动 | 会员失效时停止系列，模拟恢复会员权益后再次读取每周准备和既有计划。 | 准备列表为空，原活动和已确认的下一周活动均存在。 | 隔离 PostgreSQL，same-week stale enable, stop and confirmation。weekly cron reports failures | 未触发真实订阅变动或投递。 |
| UC09.1 在我页第一次了解 Plus | 分别以免费、有效与过期会员进入，检查过期时间已过的会员会不会继续展示有效标志。 | 会员状态逻辑与每周方案展示在本地核对。 | membership / testPersonalBadgeOnlyForActivePlus / testRecommendationBadgeInDarkModeAndLargeText | 未使用德国真实商店商品。 |
| UC09.2 不升级也能再约一场 | 在不升级的情况下创建第一场，再从不同草稿创建另一场，延迟第一份响应。 | 第一场的延迟回执不再清掉后来编辑的草稿，免费流程保留。 | weeklyDraft / weeklyReminderSelection / a late creation receipt leaves a newer plan draft | 未与另一台真实手机共同约成。 |
| UC09.3 用德语核对月价、续费和购买条件 | 提供错误商品、非月度订阅、错误环境或关闭销售，再核对本地每周方案展示。 | 错误交易不授予权益，已区分开发测试与销售环境。 | membership / Only a complete monthly Plus transaction | 核对交易逻辑。未在德国店面逐字验价、续费条款和可销售状态。 |
| UC09.4 核对苹果订阅和赠送的有效期 | 赠送天数与订阅相叠，退款后检查赠送部分，再对照已经过期的权益。 | 退款不把赠送权益当作付费续订，也不吞掉赠送时长。 | Existing gift and a new redemption survive a refund / membership | 未等待真实商店日期边界。 |
| UC09.5 免费用户从网页了解开通条件 | 以免费、有效和已过期身份切换查看网页，检查是否意外开放网页购买或兑换。 | 在浏览器核对同一账号的权益状态和购买入口边界。 | web-membership.spec.ts | 未从真实 iPhone 购买后同步网页。 |
| UC10.1 在合格计划中首次开通 Plus | 分别提交重复交易、错误账号及不合格的购买条件。 | iOS 17.0 上，本机 StoreKit 和隔离服务核对确认交易才交付权益。 | localStoreKit / plus-postgres.test.ts / plus-http.test.ts | iOS 26.5 的本地 StoreKit 配置写入失败，在取得商品前中止。没有使用真实商店或扣款。 |
| UC10.2 等待家庭购买批准时避免重复下单 | 在等待家庭批准期间重开、换号和重复进入购买入口。 | iOS 17.0 上，本机等待状态按商品与账号区分，不把另一账号的历史审批当成本人的批准。 | pendingApproval / localAskToBuy | iOS 26.5 的本地 StoreKit 配置写入失败，在取得商品前中止。未连接真实家庭共享账号。 |
| UC10.3 已购买但断网重启后补领权益 | 支付确认后让服务不可达，再以正确或错误账号重启补领。 | iOS 17.0 上，本机未完成交易在回执成功前保留，旧账号的应答不能更新新账号。 | localStoreKit / onlineRecovery / offlineRecovery / deliveryEpoch | iOS 26.5 的本地 StoreKit 配置写入失败，在取得商品前中止。未模拟杀进程后的真实 Apple 服务器回调。 |
| UC10.4 停售后处理续费重试与退款 | 停售后重复通知，打乱续订、退款和撤销退款顺序，再模拟漏掉通知。 | 隔离库核对重复通知、补偿、退款及续费失败告警。 | plus-notification-postgres.test.ts / plus-reconcile.test.ts / plus-postgres.test.ts | Apple 通知与告警服务为本机替身。 |
| UC10.5 停售时老会员核对可用渠道 | 停用新购买，重放已删除账号的旧交易，再用有效老会员读取权益。 | 过期历史不能充当新账号的有效订阅，已有权益与新购资格分开。 | restoreEvidence / plus-resubscription.test.ts / web-membership.spec.ts | 未在实体机打开 Apple 管理订阅页面。 |
| UC11.1 未认证新生找到同行推荐的准入条件 | 先不认证，再认证，最后撤销，观察示例列表。 | 示例返回数按 0、5、0 变化。 | 示例专用 PostgreSQL，Explicit examples reach ordinary and QA readers | 验证标志由合成数据库切换，未使用真人认证。 |
| UC11.2 暂时退出推荐后自行恢复 | 先取旧匹配快照，再启用匹配，旧请求最后抵达。同时测试隐私关闭、暂停和恢复。 | 隐私设置保存与推荐读取通过。原生模拟乱序时丢弃过时结果。 | 隔离 PostgreSQL，start requires an active intent。privacy opt-out, pause, block。原生 olderMatchingReadDoesNotUndoStart / testIntentionPauseResume / testFixtureCreateEditPauseResumeShareAndDelete | 未在实体手机中切换可见性。 |
| UC11.3 保存未发意向并在暂停时修改 | 让暂停前意向读取晚于暂停写入完成，再检查关闭可见性后的草稿发送。 | 服务端拒绝已失效的联系草稿。原生测试验证旧意向读取不会撤销暂停。 | 隔离 PostgreSQL，Drafts recheck public visibility。原生 olderIntentReadDoesNotUndoPause / testTogetherDraftRestoreAndClear / testFixtureCreateEditPauseResumeShareAndDelete | 尚未核对本人未发布意向跨账号的恢复及真机草稿隔离。 |
| UC11.4 辨别示例意向并发起自己的活动 | 混排示例、普通学生及 QA 作者，隐藏、过期、双向屏蔽示例作者，再恢复。 | 普通读者在任一方向被屏蔽时看不到示例。示例单独标注，隐藏或过期后被过滤。 | 示例专用 PostgreSQL，Explicit examples reach ordinary and QA readers | 未实测真机编辑示例后取消发布。 |
| UC11.5 浏览多批同校推荐并收藏后撤销隐藏 | 在推荐刷新未返回时收藏第一人，再释放旧响应。另测受众变化后已收藏卡片是否仍可操作。 | 服务端通过。原生收藏状态变化后废弃旧快照。 | 原生 olderRecommendationReadKeepsBookmark。隔离 PostgreSQL，saved Explore drafts stop granting access。Saved and contacted exploration cards / testBookmarkSurvivesAnotherDismissUndoAndRefresh / testSavedIntentionsHaveTheirOwnPage / testChineseNormalCombinedTilesRecommendationsAndSaved | 隐藏第二人、撤销、返回收藏列表的真机连贯操作待验。 |
| UC11.6 从已结束的意向复制一次新安排 | 意向到期后读取历史和收藏，重新发布产生独立对象。分别切换到 UTC、柏林和纽约数据库时区。 | 旧对象与新供给分开，各时区的过期判定一致。 | 隔离 PostgreSQL，Expired intentions retain history and bookmarks。intention expiry uses UTC storage / testExpiredIntentionRepublishesWithNewTime | 未验真机复制一半后取消。 |
| UC11.7 冷启动后查看同校推荐 | 先返回空推荐，改变资格及可见性后再次读，新增真实同校意向与隐藏 QA 意向并检验补位。 | 普通读者看到一条真实意向，合成 QA 读者看到两条。 | 示例专用 PostgreSQL，Explicit examples reach ordinary and QA readers。Saved and contacted exploration cards leave the feed / testRecommendationInitialFailureCanRetryWithoutShowingMore / testTogetherOfflineCachedLaunchShowsExplicitOfflineState / testEmptyIntentionsKeepRecommendationsAndAddEntry / testEmptyRecommendationsReturnToExistingIntentionRail | 没有断言最终补满五项，未验冷启动首帧提示遮挡。 |
| UC12.1 发一条带活动背景的招呼并等待回复 | 同时提交两条不同招呼，第三人访问和屏蔽后再读取，活动过期后核对聊天上下文。 | 并发只有一个请求成功，屏蔽时双方不可见，已建立会话保留三条上下文和消息。 | 隔离 PostgreSQL，bookmark → first message → recipient reply / testOpportunityMessageRetryPreservesText / testOpportunityBookmarkAndSendMessage / testExploreGreetingOpensComposerWithoutSavingOrSendingOnCancel | 验证已建会话后原意向过期。未测等待回复时撤回意向、真机通知或回跳。 |
| UC12.2 收到招呼后回复并回到同一对话 | 对同一招呼并行发出两次回复，再重复回复并核对会话。 | 仅一个回复成功，另一请求明确不可再操作，只生成一条回复并解锁原会话。 | 隔离 PostgreSQL，recipient reply preserves context and opens one chat | 并发测试在服务端，未操作两个实体通知入口。 |
| UC12.3 在尚未互相回复的私聊中控制连续发送 | 把系统或机会卡片放在真实首条消息前后。另在计划卡占一个名额时并发两条文字，再让对方实际回复。 | 已修复旧聊天界面把自动卡片计入真人回复。并发只剩一个名额，对方实际回复后恢复可发。 | unreplied-direct-message-limit，generated context cards。隔离 PostgreSQL，same-named contacts stay distinct。repeated unresponded proposal-withdraw / api-v1-direct-messages.spec.ts · blocks a third unreplied message | 未验真机解除限制后草稿与按钮状态。 |
| UC12.4 在长对话中找回旧计划与上课地点 | 长历史翻页中断、游标重复、部分消息撤回，再补取 161 条连续消息。从两条缓存消息开始，再补齐整段历史。从聊天记录打开历史空闲卡，选时间并提交，随后返回。 | 长历史断线重试去重，已撤回项不复现。两次测到缓存气泡跳动约 1,371 点。修复后保留原 0.7 秒与 12 点阈值，多次通过。主动上翻时收放键盘不把视图拉回底部。可从日程卡选时、提交并返回。 | direct-history.test，failed or repeated cursors。a previous page is refreshed on retraction / testDenseDirectChatFirstFrameStartsAtLatestMessage / testDirectChatShowsCachedLatestMessageBeforeHistoryRefresh / testDirectChatComposerPreservesHistoryPosition / testDirectChatUsesSystemNavigationAndEdgeSwipeBack / testDirectChatInfoKeepsSearchAndSafetyWithoutContactExchange / testScheduleShareRecipientSelectsAndSubmitsAConcreteTime | 未验真机同名教室搜索和旧计划定位。 |
| UC12.5 谈妥时间后确认或改约并核对双方日历 | 在首次协商中还价后确认旧提议，随后再确认新时间。另让两个接受同时到达。再以两个合成账号从消息列表互发邀请并确认。 | 旧确认被拒绝，新确认每人一条。模拟器轮流登录两个合成账号，在聊天里约定时间、接受邀请，两个账号的日历均显示该计划。重复三轮，数据库均为两条日程、两个不同的用户。 | 隔离 PostgreSQL，counter preserves one INITIAL negotiation。concurrent INITIAL acceptance / testAcceptingPlanUpdatesTheCardAndOpensCalendar / testChatSwitchingOnlyStartOffsetKeepsSelectedEnd / testListAndChatUseTheSameStatusAndConfirmationAction / testCrossAccountMessageAndPlanAcceptanceAddsBothCalendars / testCalendarKeepsConnectionsSeparateFromChatPlanning | 尚未在两部实体手机之间核验。 |
| UC12.6 连续发送时保留第二条未发文字 | 文字已写入但确认丢失，保留失败气泡并重试。改写输入框、切账号、延迟旧请求。复核图片上传和发送失败后分别恢复。 | 首次发文字和原位重试使用同一编号。服务端收到重复请求不重复落库。旧账号响应不写回新会话，重试保留下一条草稿。图片沿用分段重试。 | failedTextRetriesInPlace / lostTextAcknowledgement / previousAccountSend / e2e/api-v1-direct-messages.spec.ts / e2e/web-calendar-conversation.spec.ts / e2e/web-calendar-conversation.spec.ts，older chat stays contiguous。定向 TypeScript 检查 / testDirectChatPlanSheetPreservesComposerAndDraft / testInboxOpensDirectChatAndSendsMessage / testDenseDirectChatKeepsKeyboardForRapidConsecutiveSends / testDirectChatReplyAndDelete / testDirectChatReplyPreviewStaysCompact / testDirectChatDraftDoesNotExposeTheRetiredAttachmentTray | 旧版未保存的首次发送编号无法事后恢复。文件上传使用本地替身，真机和真实存储未验。 |
| UC12.7 阅读旧消息时收到了新消息 | 空回执、过时 ID、同一毫秒的两条消息、切号、回到前台、对话框遮挡、断网恢复。收件箱同时接收本人的发送预览和朋友的新消息。 | 空回执要求升级，仍可收发消息。明确的消息编号才能推进已读，迟到回执不清掉后一条。未发送的临时消息不进入收件箱预览。按账号隔离预览，服务端追平后丢弃旧预览。可见性与联网恢复分别检查。 | tests/chat/direct-read-postgres.test.ts / tests/auth/push-and-blocks-postgres.test.ts / InboxStoreTests.outboundPreviewIsolation / e2e/api-v1-inbox.spec.ts / e2e/api-v1-realtime.spec.ts / e2e/web-calendar-conversation.spec.ts / testInboxManualUnreadPersistsAndClearsOnOpen / testInboxAccessibilityWithUnreadMessages / testDirectChatBackgroundDismissesKeyboardAndKeepsLatestMessageVisible / testCrossAccountMessageAndPlanAcceptanceAddsBothCalendars | 未安装旧版客户端，空请求由本地接口模拟。已经安装的旧客户端不一定会显示升级提示。真机滚动、网络切换和锁屏仍待验证。 |
| UC12.8 从同名联系人中选对计划收件人 | 同名两人中一人关系失效，试图混发，再重复提交正确收件人的 ID 和重试整次分享。 | 失效组合整体拒绝，没有部分写入。正确收件人只得到一份邀请，另一人没有消息。 | 隔离 PostgreSQL，same-named contacts stay distinct under retry, withdrawal and concurrent sends | 未验真机清空搜索后的选中展示，使用合成用户及通知桩。 |
| UC13.1 举报一条收到的骚扰消息 | 打开举报页后切到别的聊天，原消息被撤回，提交时会话编号和发件人都来自后来一页。 | 举报的消息、发件人和会话三者均来自原消息。切换聊天后第三者仍无权举报。 | tests/auth/push-and-blocks-postgres.test.ts · Switching conversations before reporting a withdrawn message / testDirectReportKeepsEmojiAfterFailureAndSavesOneCorrection / testDirectChatReportReturnsWithoutOpeningLocation | 未向真实审核员发送内容。 |
| UC13.2 对尚未打招呼的同行发起举报或屏蔽 | 在未打招呼时保存同行意向，另一方屏蔽后再用旧草稿发出问候。 | 屏蔽后双方推荐消失，旧草稿发送被拦下。 | tests/v2/explore-interest-postgres.test.ts · Pre-contact blocking。Drafts recheck public visibility and blocks | 未实测两台设备同时操作。 |
| UC13.3 屏蔽已约成计划的发起人 | 已约成后同时重试举报及屏蔽，再通过原计划入口回看，检查旁边另一份计划是否受影响。 | 重复操作回放原结果，相关日历按规则清理，受限入口不再返回计划，其他计划不受影响。 | tests/time-polls/safety-postgres.test.ts · Report and block resolve the organizer privately | 未实测多人端提醒撤销、真机系统日历。 |
| UC13.4 访客不暴露邀请链接地求助并隐藏计划 | 把含私人恢复参数的邀请粘进求助内容，再用客服编号尝试访问计划。 | 客服编号不能充当访问链接，入库的举报未保留私人参数。本机三语渲染均保留无来源引用策略。 | tests/time-polls/safety-postgres.test.ts · Report and block resolve the organizer privately。components/time-polls/plan-safety.tsx · PlanSafety | 未实际唤起系统邮件或向客服投递。 |
| UC13.5 解除误屏蔽并确认历史关系未自动恢复 | 两名同昵称用户同时被屏蔽，只解开其中一人后立即重取旧对话。模拟断网丢确认、另一端先解除、解除后再次屏蔽、换号和旧列表晚到。 | 列表按屏蔽记录区分。重复操作沿用原请求，已解除会重新核对，原请求不会删除后来新建的屏蔽。原有聊天不会因解除而重开。 | tests/auth/push-and-blocks-postgres.test.ts · Unblocking one of two namesakes · ProfileStoreTests / push-and-blocks-postgres.test.ts · blockId / testBlockedUsersLoadFailureOffersRetryAndKeepsBlocksIntact / testSettingsUnblocksUserAndShowsEmptyState | 未在真机长名单里操作同名条目。 |
| UC13.6 屏蔽后避免对方再通过反馈区留言 | 账号曾在旧反馈上留言，之后换号并拉取支持列表，检查历史留言能否使新账号读到正文。 | 隔离库及浏览器验证留言历史没有赋予读取权限，屏蔽变化后仍按私密对话处理。 | tests/auth/web-push-session-postgres.test.ts · Switching the browser login rejects old tutorial, privacy and support writes。e2e/private-support.spec.ts · support conversations stay private / private-support.spec.ts · support conversations stay private | 无法撤回历史截图。没有授权或使用正式客服账号。 |
| UC14.1 原账号换机恢复购买 | 原购买重复回调，中途退款再撤销退款，换到另一账号提交原交易。 | 隔离账本复查了乱序回调和账号归属，其他账号不获得这笔权益。 | tests/membership/plus-postgres.test.ts · Verified Plus。tests/membership/plus-resubscription.test.ts · A deleted account permits a new purchase | 未调用真实商店或发生扣款，换机恢复仍需真机。 |
| UC14.2 未绑定邮箱时忘记登录密码 | 同一人只有学校邮箱及过期找回码，随后另一位用户将该地址绑定为独立找回方式。 | 学校认证没有赋予重置权限，验证码只对当时绑定的本人有效。 | tests/auth/recovery-email-postgres.test.ts · Recovery requires a separate proof。Verified mailbox resets only its owner / testLegacyAccountDefersReminderAndCanStillAddRecoveryBeforeLogout | 合成验证码，未实际收信或进行人工找回。 |
| UC14.3 转校后保留原来的恢复方式 | 换校完成后，旧学校资料的延迟回执最后才到，核对已绑定的找回方式及新学校。 | 更换学校后保留原找回邮箱。原生资料保存优先于较早的读取结果。 | tests/auth/recovery-email-postgres.test.ts · Recovery requires a separate proof。ProfileStoreTests.delayedProfileRead / testMeProfileSchoolChangeRequiresNewVerification / testMeProfileEditSheetProtectsUnsavedChanges | 未使用真实校籍或两台设备切换。 |
| UC14.4 网页改密后核对其他设备状态 | 两个窗口并发改密，旧手机此时刷新令牌，旧标签稍后才提交账户修改。 | 隔离库拒绝过时改密，旧会话没有在刷新竞争中继续有效。 | tests/auth/recovery-email-postgres.test.ts · Web password change keeps only the active browser。tests/auth/push-and-blocks-postgres.test.ts · Concurrent native refresh | 真实设备离线数日后重联未测。 |
| UC14.5 带着有效订阅永久注销 | 带着订阅注销账号，同时重放推送登记和旧订单，再以新身份进入。 | 合成账号删除后地址和身份摘要被清理，旧登记不能恢复，原订单不能转到新账号。 | tests/auth/native-push-retention-postgres.test.ts · Account erasure removes push addresses。tests/membership/plus-resubscription.test.ts · A deleted account permits a new purchase / testDeleteAccountRequiresConfirmationAndSignsOut | 仅删除了合成数据，系统订阅管理需另验。 |
| UC14.6 断网退出后确认原账号通知停止 | 旧标签退订失败后重新登录同一账号，延迟的退出及服务商回执此时才到。 | 旧授权不能更新新会话，错误的旧标识也不会清掉新登录的 cookie。 | tests/auth/web-push-session-postgres.test.ts · Same-account reactivation。An old settings page cannot use a later browser login / testOfflineColdLaunchShowsSavedHomeInsteadOfLogin | 完全离线尚未送达的退出请求、真实锁屏和在途通知仍需验证。 |
| UC14.7 决定同班同学能否在课程成员表中看到自己 | 旧标签改课程可见性时换账号，手机端同时回放改校前的旧资料。 | 网页旧标签提交被拒，新账号名单设置未变。原生丢弃保存前的过时读取。 | tests/auth/web-push-session-postgres.test.ts · Switching the browser login rejects old tutorial, privacy and support writes。ProfileStoreTests.delayedProfileRead / testMePrivacySettingsSaveAsOneFocusedFlow | 未在真实同学两台设备上核对名单。 |
| UC14.8 用相册照片替换系统头像 | 头像上传后本机换号，旧上传失败并要求刷新，且较早的资料请求晚于头像保存返回。 | 系统头像与自定义照片映射、模拟文件响应跨账号隔离、旧资料回执延迟到达均通过。 模拟器检查浅色、深色和大字号下的系统头像选择。 | SessionStoreTests.delayedAuthorizedResponses。ProfileStoreTests.delayedProfileRead、avatarPhotoRace。tests/profile/system-avatars.test.ts / testSystemAvatarSelectionLightDarkAndLargeType | 没有连接外部媒体存储，真实头像及生活照上传未测。 |
| UC14.9 更改应用深浅色并预览个人资料样式 | 会员预览尚未确认时权益过期，再撤销样式并回看原设置。 | 隔离库核对权益失效后样式回退，保留原选择且不能由客户端新增会员权限。 | tests/profile/appearance-postgres.test.ts · persisted profile style。tests/profile/appearance.test.ts · free selections stay available / testDarkThemeSurvivesDiscardedPlusPreview / testPersonalBadgeOnlyForActivePlus | 深色模式及预览撤销在真机未测。 |
| UC14.10 给产品团队提一条建议并查看回应 | 同时打开两个标签，换号后关闭广播能力再退出。另模拟页面缓存返回、无网络、临时 401 和 503，恢复同一会话后核对未提交反馈。补测首次回执丢失后输入等价的组合重音、不同换行、发送期间续写与切账号。 | 重复提交复用首次发送的内容和编号，等价重音不会引起冲突。服务端和客户端都取首行作为标题。发出上一条后保留下一条草稿。 | private-support.spec.ts · a second sign-in / a failed workspace check / A stale feedback draft / FeedbackPresentationStateTests.appendsCommentIdempotently · ProfileStoreTests / tests/feedback/title.test.ts / testPrivateFeedbackCreatesAndFollowsUpWithoutVotes | 仅测试受控浏览器和本机模拟数据，未验证真机系统缓存还原与真实客服处理。 |
| UC14.11 在德语界面找私下处理账单问题的客服 | 将浏览器语言与入口语言设为不同，在帮助地址附加合成标识，逐一检查对外链接及邮件主题。 | 三种语言的帮助页均包含 Apple 的取消和退款链接，公开链接不含输入的合成来源参数。德语入口文案可见。 | private-support.spec.ts · in-app language / SessionStoreTests.supportLinkLanguage | 未按下真实发送键，也未向商店发起退款。 |

## 原生 UI 运行明细

同名方法含修复前的失败和重跑。此处记录实际执行次数，不为未启动的筛选添加记录。

| 测试方法 | 先后结果 |
| --- | --- |
| `testAcceptingPlanUpdatesTheCardAndOpensCalendar` | 通过 |
| `testActivityIdeasCheckboxKeepsTheSameFormAndDraft` | 失败 → 失败 → 通过 |
| `testAvailabilityToggleSubmitAndReopen` | 失败 → 通过 |
| `testBlockedUsersLoadFailureOffersRetryAndKeepsBlocksIntact` | 通过 → 通过 |
| `testBookmarkSurvivesAnotherDismissUndoAndRefresh` | 通过 |
| `testCalendarConnectionsAtLargestDynamicType` | 通过 |
| `testCalendarConnectionsExposeAppleSubscriptionAndFileTransfer` | 通过 |
| `testCalendarExportYearPickerDefaultsToCurrentYearAtAccessibilityTextSize` | 通过 |
| `testCalendarKeepsConnectionsSeparateFromChatPlanning` | 通过 |
| `testCalendarRendersImportedAllDayEventInWeekBand` | 通过 |
| `testCalendarSearchAutoFocusesAndOpensExistingEventDetail` | 通过 |
| `testChatSwitchingOnlyStartOffsetKeepsSelectedEnd` | 通过 |
| `testChineseDarkGuidanceAndAccessibleCreation` | 失败 → 通过 |
| `testChineseDarkLargeTextKeepsInputsDatesAndCreateReachable` | 失败 → 失败 → 通过 |
| `testChineseNormalCombinedTilesRecommendationsAndSaved` | 通过 |
| `testCoordinationLanguagesExplainSelectionAndKeepSavingUnambiguous` | 通过 |
| `testCrossAccountMessageAndPlanAcceptanceAddsBothCalendars` | 失败 → 失败 → 通过 → 通过 → 通过 |
| `testDarkThemeSurvivesDiscardedPlusPreview` | 通过 |
| `testDefaultFormNeedsOnlyActivityAndOneCreateAction` | 失败 → 失败 → 通过 |
| `testDeleteAccountRequiresConfirmationAndSignsOut` | 通过 |
| `testDenseDirectChatFirstFrameStartsAtLatestMessage` | 通过 |
| `testDenseDirectChatKeepsKeyboardForRapidConsecutiveSends` | 通过 |
| `testDirectChatBackgroundDismissesKeyboardAndKeepsLatestMessageVisible` | 通过 |
| `testDirectChatComposerPreservesHistoryPosition` | 通过 |
| `testDirectChatDraftDoesNotExposeTheRetiredAttachmentTray` | 通过 |
| `testDirectChatInfoKeepsSearchAndSafetyWithoutContactExchange` | 通过 |
| `testDirectChatPlanSheetPreservesComposerAndDraft` | 通过 |
| `testDirectChatReplyAndDelete` | 通过 |
| `testDirectChatReplyPreviewStaysCompact` | 通过 |
| `testDirectChatReportReturnsWithoutOpeningLocation` | 通过 |
| `testDirectChatShowsCachedLatestMessageBeforeHistoryRefresh` | 失败 → 失败 → 通过 → 通过 → 通过 → 通过 → 通过 |
| `testDirectChatUsesSystemNavigationAndEdgeSwipeBack` | 通过 |
| `testDirectReportKeepsEmojiAfterFailureAndSavesOneCorrection` | 通过 |
| `testEmptyAndRefreshFailureAreDistinct` | 通过 |
| `testEmptyHomeWaitsForInitialLoadBeforeShowingItsActions` | 失败 → 通过 → 通过 |
| `testEmptyIntentionsKeepRecommendationsAndAddEntry` | 通过 |
| `testEmptyRecommendationsReturnToExistingIntentionRail` | 通过 |
| `testExpiredCollectionIsReadonlyInChineseDarkMode` | 失败 → 通过 |
| `testExpiredIntentionRepublishesWithNewTime` | 通过 |
| `testExploreGreetingOpensComposerWithoutSavingOrSendingOnCancel` | 通过 |
| `testFirstHomeOpensCreateDirectlyWithoutLinkEntry` | 通过 → 通过 |
| `testFixtureCreateEditPauseResumeShareAndDelete` | 失败 → 通过 → 通过 |
| `testGuidedCreationExplainsSharingAndPersistsMyTime` | 失败 → 通过 |
| `testInboxAccessibilityWithUnreadMessages` | 通过 |
| `testInboxManualUnreadPersistsAndClearsOnOpen` | 通过 |
| `testInboxOpensDirectChatAndSendsMessage` | 通过 |
| `testIncorrectPasswordIsPreservedWhenFieldIsRefocused` | 通过 → 通过 |
| `testIntentionPauseResume` | 通过 |
| `testLanguageAndPrivacySheetsAtLargestGermanText` | 通过 |
| `testLargestTypeKeepsTwoSeparateAccessibleTargets` | 失败 → 通过 → 通过 |
| `testLegacyAccountDefersReminderAndCanStillAddRecoveryBeforeLogout` | 通过 |
| `testListAndChatUseTheSameStatusAndConfirmationAction` | 通过 |
| `testMePendingAndRejectedSchoolIdentityRemainActionable` | 通过 |
| `testMePrivacySettingsSaveAsOneFocusedFlow` | 通过 |
| `testMeProfileEditSheetProtectsUnsavedChanges` | 通过 |
| `testMeProfileSchoolChangeRequiresNewVerification` | 通过 |
| `testMeSchoolIdentityOpensVerificationFromProfileCard` | 通过 |
| `testMessagesEntryUsesFirstLevelPlans` | 失败 → 通过 → 通过 |
| `testNewEventDistinguishesTheTwoBerlinTimes` | 通过 |
| `testOfflineColdLaunchShowsSavedHomeInsteadOfLogin` | 通过 |
| `testOfflinePlanFailuresShareOneRetryAndKeepCreationReachable` | 失败 → 通过 → 通过 → 通过 |
| `testOpenInvitationExpiresAndReturnsToEndedPlans` | 失败 → 失败 → 失败 → 通过 |
| `testOpportunityBookmarkAndSendMessage` | 通过 |
| `testOpportunityMessageRetryPreservesText` | 通过 |
| `testParallelShortcutsReadAllAndExistingGreetings` | 通过 |
| `testPersonalBadgeOnlyForActivePlus` | 通过 |
| `testPlansCreateCancelReturnsToPlansInOneStep` | 失败 → 通过 → 通过 |
| `testPrivateFeedbackCreatesAndFollowsUpWithoutVotes` | 通过 → 通过 |
| `testProductTutorialShowsCustomerFacingCopy` | 通过 |
| `testProfileInputExplainsLimitsAndPreservesDraftWhileCorrecting` | 通过 |
| `testRealInvitationNotificationConfirmCalendarAndCancellation` | 失败 → 通过 |
| `testRecommendationBadgeInDarkModeAndLargeText` | 通过 |
| `testRecommendationInitialFailureCanRetryWithoutShowingMore` | 通过 |
| `testRecurringEventContextDeleteOffersEveryScope` | 通过 |
| `testRecurringEventSaveOffersThreeUpdateScopes` | 通过 |
| `testRoleGuidanceFromTimetableToInvitationAndCalendar` | 失败 → 失败 → 通过 |
| `testSavedIntentionsHaveTheirOwnPage` | 通过 |
| `testScheduleShareRecipientSelectsAndSubmitsAConcreteTime` | 通过 |
| `testSettingsCanPrepareSideSeatInviteForXiaohongshu` | 通过 |
| `testSettingsUnblocksUserAndShowsEmptyState` | 通过 → 通过 |
| `testSignupChecksUsernameBeforeSubmissionWithLiveAPI` | 通过 |
| `testSingleReadAndProfileDestinationInDarkMode` | 通过 |
| `testSmartSchedulePreviewsAndSavesAParsedDraft` | 通过 |
| `testSuggestionCheckboxCreatesTheChosenPlanKindOnTheRealAPI` | 失败 → 通过 |
| `testSystemAvatarSelectionLightDarkAndLargeType` | 通过 |
| `testTogetherDraftRestoreAndClear` | 通过 |
| `testTogetherOfflineCachedLaunchShowsExplicitOfflineState` | 通过 |
| `testWeeklyFreePreviewAndRecoveryActions` | 通过 → 失败 → 失败 → 通过 → 失败 → 失败 → 通过 → 通过 |
