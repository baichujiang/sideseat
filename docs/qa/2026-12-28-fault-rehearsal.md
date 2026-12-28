# SideSeat 故障复验 · 2026 年 12 月 28 日

**仍有可复现缺陷。指定真机完整验收 0/88。** 以 14 组原始用户流程的编号为准，逐项设计故障并核对 88 个场景。原始用例编号不连续。表内每一条结果只对应实际测到的步骤。未用模拟器代替真机签字。

## 环境和边界

- 使用本机隔离数据库、合成账号、回环接口与测试替身。对测试计划取消、重试、删除和模拟断线。未操作生产数据或真实用户，未发真实推送、邮件或购买。没有新增费用。
- 按设备标识多次复查 iPhone 14 Plus，CoreDevice 报 unavailable，Xcode 归入 Devices Offline。没有安装、启动或验收实体手机。未切换至另一部设备。
- iOS 17.0 的两台 iPhone 14 Plus 模拟器上使用 Development 1.0.0 (261)。两项界面测试接入本机 HTTP 接口，核对旧账号跳过找回提醒后重新进入，以及注册时发现用户名已被占用。其余界面以测试数据驱动。模拟器不证明 App Store、系统日历、APNs、锁屏和相册等端到端行为。
- 继续保留备份阻塞。Neon 已知历史保留 6 小时，项目要求至少 7 天，未变更套餐。商业上线目标未完成。

## 复测和计数

| 范围 | 结果 | 解释 |
| --- | --- | --- |
| 原生单元测试 | 577 通过，0 跳过 | 以最终一次完整 SideSeatTests 的 XCTest 汇总为准。较早的 574 项未重复相加。 |
| 原生界面 | 38 个方法通过 | 按测试名去重并取最后一轮。覆盖 28 个用例的相关操作。新增修正控件定位和手势后补测。 |
| 网页与本机接口 | 70 次通过 | 最终 Chromium 24、WebKit 24、Chromium 项目附加 22 次。附加项目含切换浏览器的推送检查。独立复测未相加。 |
| 日历与会员服务 | 120 个检查已运行 | 首轮通过 117，3 个 HTTP 条件用例跳过。启用本地 HTTP 后对应套件 9 项全通过，含这 3 项。 |
| 其他定向验证 | 推荐、聊天和周计划 84 项及示例 1 项，计划与分享逻辑 57 项 | 各子集有重叠。另跑计划并发、隔离 PostgreSQL、组件故障注入、课程 9 项及账户和隐私回归。照片上传用合成响应，未调用外部存储。 |
| 单列诊断 | UC12.7 仍失败 | tests/chat/repro-delayed-receipt.ts 使用单独的本机社交测试库和合成记录。它是明确标为失败的诊断脚本，未计入通过的测试。 |
| 构建和契约 | 候选源 1,472 文件一致，OpenAPI 209 项操作通过 | 35 个改动脚本和组件 ESLint 无错误。示例用例中原有 _period 未使用告警仍在。 |

早期构建先观察到订阅操作被迟到的列表覆盖、旧复制入口残留、访客匿名草稿互相影响、聊天历史误发已读等问题。修复后用相同故障条件复查。过期计划测试分别验证老访客恢复和新访客被拒。早期课程与资料测试缺少合成认证或关系，补全数据后重跑。隐私反馈、跨账号请求、历史阅读和访客并发在两个浏览器内复验。

中途连续运行登录场景触发隔离服务的 429 限流，待原窗口自然结束后再跑。多标签页回归曾将系统播报容器也计为提示，页面切换期间聊天输入框也有两个匹配，现按明确文案和可访问角色查找。再运行 Chromium 3 次、WebKit 2 次后台回执用例及 WebKit 2 次聊天长历史和重试用例。未放宽业务结果的断言。

## 统一决策清单

### UC12.7　迟到的已读回执

已复现。两个会话未读数从 [2, 1] 变成 [0, 1]，实际只看到了第一条，预期 [1, 1]。网页现在等到用户滚至末尾才发新回执，已在路上的旧回执仍会越过未见消息。

建议客户端只报告实际看过的最后一条消息 ID，服务端按发送时间和 ID 单调推进，旧端仅推进到可证明已下发的位置。需确定历史滚动和手工标未读的优先级。

### UC03.4　换人后创建访客的回执丢失

风险推演。新身份已经建立但浏览器没收到回执，重试可能多建一份空身份。匿名草稿已改为仅当前标签暂存，刷新可恢复，关页可能丢失。

建议每次明确换人生成一次操作编号，服务器在限定时间内按计划和创建意图去重。重新领取同一身份需要保留绑定依据，不能靠昵称认人。需决定可恢复时长及关闭标签后的保留边界。

### UC08.3–4　不同版本同时修改每周计划

已验证新端能拦截同周过期操作。旧端没有携带 expectedRevision，仍可能覆盖较新的操作。提醒任务也会更新时间，存在无可见变更仍提示冲突的风险。

建议增设只随用户决定变动的版本号。先让新版完整上报，明确旧端最低版本和过渡期，再对高风险修改强制校验。

### UC14.10　换号后旧页是否立即遮挡

实测旧页在再读取和再提交时被拒，新登录仍有效。此保护不能抹去旧标签已经显示的文字。

建议跨标签广播换号，立即遮挡私密页面并清除缓存。默认清除未发的私密草稿，如需恢复只允许原账号重新确认后取回。需要决定共享电脑上的保留策略。

## 逐例记录

| 用例 | 故障与操作 | 已观察到的结果 | 复查依据 | 缺口 |
| --- | --- | --- | --- | --- |
| UC01.1 在 iPhone 建立第一个账号 | 注册已落库但手机没收到应答，再次按下提交，观察是否凭空显示已登录。 | 用户名和在校状态校验、注册成功但登录未完成时的状态处理均通过。 | SessionStoreTests.signupResponseBoundary。tests/auth/signup-identity.test.ts · requires graduation year for alumni and normalizes username / testSignupChecksUsernameBeforeSubmissionWithLiveAPI / testProfileInputExplainsLimitsAndPreservesDraftWhileCorrecting | 未在真机切换网络或采用真实校邮注册。 |
| UC01.2 用网页按真实在校状态注册 | 网页把身份从在读切成校友后仍只传学期，或从校友改为交换生后漏填学期。 | 缺少毕业年份或学期被正确拦下，补齐后可规范化用户名。 | tests/auth/signup-identity.test.ts · student identity validation | 检验了请求字段。浏览器完整引导和真机键盘另验。 |
| UC01.3 通过学校邮箱认证并回到同行 | 两个账号几乎同时用同一学校地址确认校籍，另一个请求在第一笔提交后才完成。 | 隔离库只把校籍授予一人，没有代替任一账号绑定找回邮箱。 | tests/auth/recovery-email-postgres.test.ts · Concurrent school confirmations | 合成确认链接，未在真实学校邮箱接收并跳回应用。 |
| UC01.4 没有学校邮箱时提交人工证明 | 证明上传等待期间换号，分别放行旧成功、旧 401 及刷新重试后的成功回执。 | 原生合成上传与普通读取分开测试。过期响应被忽略，旧账号的请求不会在新账号下刷新重试。 | SessionStoreTests.delayedAuthorizedResponses、authorizedFileRefresh。ProfileStoreTests.replaceVerificationProof。tests/verification/policy.test.ts | 使用合成文件，无真实证件或外部存储。 |
| UC01.6 首次看教学并从设置重播 | 甲关闭教学时掉线，乙随后在同一浏览器登录，甲的补发请求最后才送达。 | 旧标签提交被拒绝，乙主动关闭后只在乙名下保存，甲重新登录后教学状态未变。 | tests/auth/web-push-session-postgres.test.ts · Switching the browser login rejects old tutorial, privacy and support writes。SessionStoreTests.tutorialClosesBeforeSynchronization / testProductTutorialShowsCustomerFacingCopy | 数据库复核了状态归属。真机教学中断及旁白另验。 |
| UC01.7 只把界面改为德语，保留交流语言 | 把应用改成德语但未选择交流语言，确认界面语言不会冒充可交流语言。 | 空交流语言仍为未完成。本机三语页面按显式选择显示，德语显示账单帮助。 | tests/profile/native-mvp-readiness.test.ts · requires real coordination languages rather than app locale。app/support/page.tsx · SupportPage / testLanguageAndPrivacySheetsAtLargestGermanText | 未实测系统弹窗的德语或真机重启。 |
| UC02.1 发起一场时间待定的球局 | 重复且乱序提交两天，中间空一天，读取创建后的日期和格子。 | 通过，保留两天共 24 个十五分钟格，没有补回中间日。 | 隔离 PostgreSQL，non-consecutive dates and a time rollback | 服务层直接传入离散日期。未实测 iPhone 上取消中间日及队友视角。 |
| UC02.2 固定场馆与开场时间后直接邀人 | 使用跨夏令时回拨的固定开场，分别传错时区、日期及持续时间。 | 通过，合法时间按真实区间落位，错误组合被拦截。 | plan-recovery.test.ts 的 A fixed invitation across the fold，固定球场 PG 并发测试 | 验证的是固定时间边界及固定邀请创建。没有实测从协商模式切回固定模式后收件人是否仍见旧候选。 |
| UC02.3 中断后续写活动和地点备选 | 同账号在两页编辑，第二页写下新草稿后才放回第一页的成功回执。 | 修复后通过。原来新草稿会被清空，现在刷新仍恢复第二场标题。 | Chromium 和 WebKit 真实 ActivityCreateEditor，注入延迟响应。另见两引擎 plan-recovery.spec.ts 的 a late creation receipt 回归 | 同账号双页测试与 UC02.5 共享证据。未验证跨账号的私人地点隔离、真机重启或磁盘不可用。 |
| UC02.4 临时征集当天还能参加的时段 | 模拟截止前后、整段过期、午夜收尾和跳时边界，检查历史日期不能入库。 | 通过，合法未过期区间保留，整段过期未新建计划。 | plan-recovery.test.ts 的 reject only expired collections，隔离 PG 退回 422 后计数。另见 Chromium plan-expiry.spec.ts 固定邀请与征集过期后，已知身份只读恢复，首次和显式新身份、改名均 409 | 未在实体手机跨午夜锁屏后实测，也未核对超时提交仍保留标题。过期页面提示在双引擎三语言三布局注入测试通过，只有 Chromium 本次已核验完整过期接口链。 |
| UC02.5 弱网下重试创建同一场活动 | 第一场提交后模拟回执丢失再重试。另测第一场回执延迟，另一页保存第二场标题。 | 修复后通过。重试返回幂等重放标识，只落一场。迟到回执没有清空另一页的第二场标题。 | Chromium、WebKit 实际调用本地接口，plan-recovery.spec.ts 的 one creation retry 和 a late creation receipt | 没有发布第二场并按地点比较两条链接，跨设备弱网未实测。 |
| UC03.1 未登录时从收到的计划链接进入 | 不带身份打开计划，随后装入私人恢复链接，检查匿名初始值和地址片段清除。 | 通过，初始匿名无选择，恢复成功后地址栏不再带私人片段。 | 双引擎真实 useSharedTimePoll，模拟网络，workspace-routing.test.ts | 未完整执行从两张不同邀请进入登录页、登录后核对活动再答复的路径。 |
| UC03.2 两名同名游客分别提交并改名 | 相同显示名的两位访客交替恢复，给第一人保存新草稿，再切第二人。 | 通过，草稿按访客身份隔离。改名不改变获邀对象。 | 双引擎真实访客状态组件，模拟不同身份。隔离 PG 同名名单改名复测。双引擎 plan-recovery.spec.ts 的 same-name guests 五个独立请求上下文 | 实际五人测试同名两人都被选中，排除的是另一名。仅邀请同名二者之一用 PG 账号验证，尚未实测两部手机。 |
| UC03.3 换手机找回已提交的选择并确认 | 恢复甲后编辑，换到乙再返回甲。最后传入失效的恢复链接。 | 通过，甲的草稿重新出现，乙没有看到甲的选择。失效链接报错并清理地址片段。 | Chromium、WebKit 真实访客状态组件，模拟有效及 401 恢复回执 | 模拟的是同一场的两名访客，不同场次交叉恢复与两台手机传递链接未实测。 |
| UC03.4 共用一部手机替第二位朋友填报 | 换人后刷新并尝试撤销旧选择。两个匿名标签同名填写，先提交者拿到 cookie，后提交者收到 resumed 后应停止，刷新选择换人后再提交。 | 旧版两页共用了未提交的时段。新版本拦截意外恢复的身份，刷新后点「其他人填写」可取回当前标签的时段和地点。 | Chromium、WebKit 的 plan-recovery.spec.ts 已核验换人刷新、撤销、取消。两个引擎真实组件双标签注入普通和协作回执共 4 组。另用 Hook 注入时段、偏好、确认、提议四路共 8 组 / an anonymous tab never writes into another tab’s newly created guest | 关闭标签可能丢失匿名草稿。显式创建新身份成功但回执丢失时，重试可能多建空身份。未验真机自动填充。 |
| UC03.8 把应用介绍卡发给德国同学 | 轮换中、德、英、德语言，检查介绍文本只含官网且没有私人计划或恢复链接。 | 通过，四次均只生成一个官网链接。 | macOS Swift 隔离提取 SideSeatAppShareContent，读取三套实际 Localizable.strings / testSettingsCanPrepareSideSeatInviteForXiaohongshu | 语言入口使用测试适配器。未执行从私人计划切至系统分享面板再粘贴并检查预览，未向外发送。 |
| UC04.1 在长时间表中批量标记空闲 | 正在长按涂选时注入触控取消或第二根手指，马上纵向滑动再重新涂选。 | 通过，两种中断都未写入，紧接的滑动未误选，重新长按可正常提交一次。 | Chromium、WebKit 真实 useAvailabilityGesture，合成触控事件 | 未模拟真实来电或操作系统强制中断。 |
| UC04.2 识别拼不成完整半小时的空档 | 将十五分钟格合并，核对尾格不足半小时和相邻时段人数相同、人却不同的组合。 | 通过，保留旧时间格编号，没有把不同人的部分时段拼成完整同一窗口。 | availability-cells.test.ts，domain.test.ts 的 equal attendance with different people | 未实测 18:15–18:45 的两个半选格如何呈现，也未核对小屏配色、旁白。 |
| UC04.3 首次提交仍在等待时补选另一晚 | 提交时延迟保存回执，另选两个格子，回执到达后刷新页面。 | 通过，服务模拟端只收到首份，后改的两格刷新仍在，不会自动发布。 | Chromium、WebKit 真实访客状态组件，模拟回执。提交 [0,2] 后改为 [1,3] | 本次模拟已有答复的访客延迟修改。未验证首次提交时组织者转邀请，亦未测实体手机断网切后台。 |
| UC04.4 协作投票中明确区分未表态和没空 | 分别验证仅偏好、明确无空闲、原有非空时段后仅改偏好，以及换人时清空上一个人的偏好后刷新和撤销。 | 修复后通过。仅提交地点不伪造空闲答复。新访客不再继承上一人的选择。 | collaboration.test.ts，双引擎 React 表单故障注入及 plan-recovery.spec.ts 的 a host can distinguish preference-only | 未串联「已答没空」后只换场地再查看空数组，真机接力及真实键盘输入仍未测。 |
| UC04.5 跨时区核对协作计划的选时与正式邀请 | 用柏林回拨的两个相同钟点及缺失钟点构造选时，核对固定邀请锁定的时刻。 | 通过，重复时间保留各自的真实次序及偏移，错误选择被拒。 | plan-recovery.test.ts、domain.test.ts 及 invitation-timetable.test.ts | 未在手机上切换时区后复核系统显示和提醒。 |
| UC05.1 从协作候选定下正式安排与名单 | 发新邀请时提交过时的旧名单快照，再传完整原名单并保留一人。 | 通过，过时快照返回 409，有效确认只保留指定人员。 | 隔离 PG 的 closing link admission and moving a poll，collaboration.test.ts | 持有过时快照后重新提交，不含真实新人在邀请前并发加入与真机名单刷新。 |
| UC05.2 五人中仅邀请能参加的四人 | 五人中去掉一人的可用性，另用未入名单者尝试确认。 | 通过，候选人数为四。五个独立请求身份中，名单外第五人提交被 403 拒绝，持旧名单不能加入。 | domain.test.ts 的 five people share an hour，隔离 PG 的 An old selected row。双引擎 plan-recovery.spec.ts 的 same-name guests 五选四 | 未复现受邀者拒绝腾位后的再次提交及界面说明，未用五部实体设备联测。 |
| UC05.3 游客对确定时间的邀请稍后作答并重试 | 访客接受请求断网，模拟可见性恢复后邀请升版，检查重试回调和旧版提交。另在同一版本下真实点击重试。 | 通过，升版后旧答复重试回调被撤销，旧版本交服务端被 409 拒绝。同一版本仍可点重试。 | 双引擎 useSharedTimePoll 模拟升版。plan-recovery.spec.ts 的 one creation retry 同版本恢复。隔离 PG 的 invitation-version-postgres.test.ts | 新版本分支未在真实页面点击旧重试按钮，移动数据与 Wi-Fi 切换时系统行为未测。 |
| UC05.4 部分人已确认时发布，其他人稍后加入 | 同一人双端同时答应，组织者同时点两次发布。 | 通过，四轮都只有发起人与接受者各一条日历记录。 | 隔离 PG，publishing, two-device retries and a late acceptance，四轮 | 并发通过数据库请求产生，非真机实联。 |
| UC05.5 最后一个开放名额被别人先拿到 | 两个不同身份抢最后一席，同一人重复确认，再从满员状态向服务端尝试加入。 | 通过，同一人只占一席，另一位抢满员返回 409，人数没有超出上限。 | 隔离 PG，Current invitations alone 和 publishing, two-device retries，四轮 | 尚需真机观察冲突提示出现后的重新加载。 |
| UC06.1 改期后要求原班人马重新确认 | 版本 2 接受后，版本 3 把开场改晚半小时，版本 4 改回原时刻，再提交版本 2 的接受。 | 通过，改回原钟点也需要重新确认，旧答复返回 409。 | 隔离 PG，non-consecutive dates and a time rollback | 未验证真实通知在跨设备改期后到达。 |
| UC06.2 将已发出的开放邀请改为仅限名单 | 开放改为仅名单，未入名单者分别携旧版和新版提交。 | 通过，旧版本返回 409，最新版本下非名单成员仍被 403 拒绝。 | 隔离 PG，closing link admission and moving a poll，四轮 | 尚未核对真机收到拒绝后的界面和旁白。 |
| UC06.3 退出已发布的一场球局并尝试重新加入 | 重复并发退出，替补者加入，然后原成员再次退出并尝试重新加入。 | 通过，退出幂等，替补不被挤掉，满员时原成员无法重新加入。 | 隔离 PG，publishing, two-device retries and a late acceptance，四轮 | 未验证真实设备离线队列及日历应用外部同步。 |
| UC06.4 取消已发布的活动并让旧链接保留说明 | 已发布时并发接受和取消，再次取消、迟到接受及重新发布。 | 通过，最终都是已取消、日历零条，后续接受和发布均被拒。 | 隔离 PG，publishing, two-device retries and a late acceptance，四轮 | 未用两台实体设备验证双方重开页面及锁屏后已送达的旧提醒。 |
| UC06.5 仅改时间时保留先前排除的名单 | 两名同名队员只留一名，另一位改名后把日程改回原时间再发。 | 通过，仍由原身份获邀，排除者无法接受，最终日历无串人。 | 隔离 PG，non-consecutive dates and a time rollback | 未用真实设备调整名单排序及通讯录。 |
| UC07.1 把已有日历文件导入新账户 | 导入文件时断开响应，直接重试，再改动文件重传。 | 同一未确认的导入复用请求键，成功或改文件后换新键。服务端重复导入只写一次。 | retryCalendarWrites / 真实本机 API 的 imports once, replays retries and exports / testCalendarConnectionsExposeAppleSubscriptionAndFileTransfer | 未在真机文件选择器中中断。 |
| UC07.2 将日程订阅到已有日历后撤销 | 打开订阅列表时故意拖慢刷新，同时新增或撤销订阅。再从另一端撤销并刷新。 | 先复现旧列表覆盖新操作和已撤销的链接仍能复制。修复后保留期间发生的变更，刷新确认撤销后移除复制入口。 | overlappingSubscriptionRefresh / remoteRevocationClearsCopyLink / retryCalendarWrites / serves a refreshable ICS feed / testCalendarConnectionsAtLargestDynamicType / testCalendarConnectionsExposeAppleSubscriptionAndFileTransfer | 未连真实 Apple 日历订阅客户端。链接可能已在外部复制。 |
| UC07.3 采用官方课程时间并安全退课 | 让本学期的匹配资格失效，再恢复身份、采用官方课程时间并重复退课。 | 合成学生认证状态补齐后，加入与退出课表、重复退出和未认证限制均通过。 | api-v1-courses.spec.ts · expires matching access / leaves idempotently | 未连真实学校系统。 |
| UC07.4 记录同行联系人但不发出邀请 | 保存只作个人备注的同行人，移除后重新选择，检查是否误发邀请。 | 在隔离数据库核对同行备注仍为私有，创建、移除和再次添加均未产生邀请。 | companions-private-postgres.test.ts | 未使用真实联系人或读屏。 |
| UC07.5 把文字安排整理为日程并纠正识别 | 批量保存文字识别结果时丢失回执，分别重试原文、修改草稿、重新解析和切换账号。 | 原样重试沿用上一次请求键，修改、重新解析和换号不会沿用旧键。本机 API 核对单批次只写一次。 | retryLostBatchResponse / changedBatchAfterLostResponse / creates a validated batch exactly once / testSmartSchedulePreviewsAndSavesAParsedDraft | 保留编辑页的情况下模拟回执丢失。杀进程重启和真实跨账号事务待核对，未调用付费识别。 |
| UC07.6 为课表与个人事件接收本地提醒 | 移动系列中单次活动，检查已发提醒、取消项和全天活动能否正确重算。 | 本机调度计算和数据库日程修改测试通过。 | calendarReminderPlanning / calendarReminderReconciliationInputs / allDayReminderPlanning / future scope transfers independent changes | 未实测拒绝通知、锁屏、静音与系统实际投递。 |
| UC07.7 把指定年份的日程备份到文件 | 将跨年的课程按柏林时区分别导出，核对冬季学期及年度边缘。 | 年份范围、课程裁切和可写文件通过。 | calendar-export-window.test.ts / exportDocument / testCalendarExportYearPickerDefaultsToCurrentYearAtAccessibilityTextSize / testCalendarExportYearPickerDefaultsToCurrentYearAtAccessibilityTextSize | 未在手机上通过文件 App 或第三方分享目标接收。 |
| UC07.8 首次拒绝通知后从系统设置重新允许 | 网页权限被拒、退订失败、换号和旧标签再启用。 | 浏览器和隔离服务验证旧登记无法覆盖新登录。 | web-push-session.spec.ts / tests/auth/web-push-session-postgres.test.ts | 仅以网页推送做对照，未验 iOS 设置恢复授权、系统注册与 APNs 实际投递。 |
| UC07.9 给重复日程改名并保留单次变动 | 让单次日程跨夏令时移动，删除另一项，再做从此以后修改，保留原来的例外。 | 重复事件的改动、删除和例外项保留通过，数据库保留已发送提醒。 | api-v1-calendar.spec.ts / series-edit-postgres.test.ts / lateJumpClampsViewport / testRecurringEventSaveOffersThreeUpdateScopes / testNewEventDistinguishesTheTwoBerlinTimes | 真机拖拽、多个终端同时修改同一例外仍待复测。 |
| UC07.12 处理邀请通知并在换号后保留已读状态 | 收到邀请后切换账号，模拟失去参与资格、丢失通知和原邀请过期。 | 邀请读状态按账号区分，失去资格及过期的邀请不能当作新邀请继续处理。 | readPersistenceAndAccountIsolation / accessRemoval / recoverMissedInvitations / expiredInvitation | 通知收件箱和聊天消息的未读状态分开验证。聊天另有遗留问题，见 UC12.7。 |
| UC08.1 从已发布计划预览下一周 | 用模拟会员回调，在确认状态不变时取消唯一同伴的入选，再以旧预览启用。 | 唯一同伴取消入选后返回 404，重新选中后才允许启用。 | 隔离 PostgreSQL，weekly-plan-postgres 的 same-week stale enable | 未测完整退出再接受及真实购买后的手机返回页面。 |
| UC08.2 跨德国夏令时重复固定活动 | 连续 9 年对柏林 3、10 月最后一个周日 01:45–02:15 运行周计划，只让结束时间落入时钟跳变。 | 通过。18 个日期均跳过且只跳过当周，标明具体日期。 | weekly-plan.test，Berlin Sunday runs with only the end inside the transition | 未验 iPhone 区域与时区切换时的提示。 |
| UC08.3 弱网重复确认只创建一个新计划 | 改场地后用旧预览确认，刷新后并发确认两次，再改新活动场地并模拟会员过期后的回执重试。 | 修复后通过。过时确认返回 409，并发确认及回执重试返回同一链接，保留新场地。 | 隔离 PostgreSQL，same-week stale enable, stop and confirmation | 新客户端请求附带 expectedRevision。未验证旧版本设备并行，未在真机断网。 |
| UC08.4 两台设备间跳过、暂停与恢复 | 同周依次启用、停止、重启、暂停、恢复，然后交错重放此前的启用、停止、跳过和暂停。 | 新客户端附带版本时，早先的启用无法覆盖较新的停止，冲突响应为 409。已成功的操作可以取回原回执。 | 隔离 PostgreSQL，same-week stale enable。OpenAPI launch-contract | 没有版本字段的旧端只沿用日期和状态校验。提醒调度更新时间可能引发额外冲突，尚待实测。 |
| UC08.5 会员到期后停止草稿并保留旧活动 | 会员失效时停止系列，模拟恢复会员权益后再次读取每周准备和既有计划。 | 通过。准备列表为空，原活动和已确认的下一周活动均存在。 | 隔离 PostgreSQL，same-week stale enable, stop and confirmation。weekly cron reports failures | 未触发真实订阅变动或投递。 |
| UC09.1 在我页第一次了解 Plus | 分别以免费、有效与过期会员进入，检查过期时间已过的会员会不会继续展示有效标志。 | 会员状态逻辑与每周方案展示在本地核对。 | membership / testPersonalBadgeOnlyForActivePlus / testFreeWeeklyOffer / testPersonalBadgeOnlyForActivePlus / testRecommendationBadgeInDarkModeAndLargeText | 未使用德国真实商店商品。 |
| UC09.2 不升级也能再约一场 | 在不升级的情况下创建第一场，再从不同草稿创建另一场，延迟第一份响应。 | 第一场的延迟回执不再清掉后来编辑的草稿，免费流程保留。 | weeklyDraft / weeklyReminderSelection / a late creation receipt leaves a newer plan draft | 未与另一台真实手机共同约成。 |
| UC09.3 用德语核对月价、续费和购买条件 | 提供错误商品、非月度订阅、错误环境或关闭销售，再核对本地每周方案展示。 | 错误交易不授予权益，已区分开发测试与销售环境。 | membership / testFreeWeeklyOffer / Only a complete monthly Plus transaction | 核对交易逻辑。未在德国店面逐字验价、续费条款和可销售状态。 |
| UC09.4 核对苹果订阅和赠送的有效期 | 赠送天数与订阅相叠，退款后检查赠送部分，再对照已经过期的权益。 | 退款不把赠送权益当作付费续订，也不吞掉赠送时长。 | Existing gift and a new redemption survive a refund / membership | 未等待真实商店日期边界。 |
| UC09.5 免费用户从网页了解开通条件 | 以免费、有效和已过期身份切换查看网页，检查是否意外开放网页购买或兑换。 | 在浏览器核对同一账号的权益状态和购买入口边界。 | web-membership.spec.ts | 未从真实 iPhone 购买后同步网页。 |
| UC10.1 在合格计划中首次开通 Plus | 分别提交重复交易、错误账号及不合格的购买条件。 | 本机 StoreKit 和隔离服务核对确认交易才交付权益。 | localStoreKit / plus-postgres.test.ts / plus-http.test.ts | 没有使用真实商店或扣款。 |
| UC10.2 等待家庭购买批准时避免重复下单 | 在等待家庭批准期间重开、换号和重复进入购买入口。 | 本机等待状态按商品与账号区分，不把另一账号的历史审批当成本人的批准。 | pendingApproval / localAskToBuy | 未连接真实家庭共享账号。 |
| UC10.3 已购买但断网重启后补领权益 | 支付确认后让服务不可达，再以正确或错误账号重启补领。 | 本机未完成交易在回执成功前保留，旧账号的应答不能更新新账号。 | localStoreKit / onlineRecovery / offlineRecovery / deliveryEpoch | 未模拟杀进程后的真实 Apple 服务器回调。 |
| UC10.4 停售后处理续费重试与退款 | 停售后重复通知，打乱续订、退款和撤销退款顺序，再模拟漏掉通知。 | 隔离库核对重复通知、补偿、退款及续费失败告警。 | plus-notification-postgres.test.ts / plus-reconcile.test.ts / plus-postgres.test.ts | Apple 通知与告警服务为本机替身。 |
| UC10.5 停售时老会员核对可用渠道 | 停用新购买，重放已删除账号的旧交易，再用有效老会员读取权益。 | 过期历史不能充当新账号的有效订阅，已有权益与新购资格分开。 | restoreEvidence / plus-resubscription.test.ts / web-membership.spec.ts | 未在实体机打开 Apple 管理订阅页面。 |
| UC11.1 未认证新生找到同行推荐的准入条件 | 先不认证，再认证，最后撤销，观察示例列表。 | 通过。示例返回数按 0、5、0 变化。 | 示例专用 PostgreSQL，Explicit examples reach ordinary and QA readers | 验证标志由合成数据库切换，未使用真人认证。 |
| UC11.2 暂时退出推荐后自行恢复 | 先取旧匹配快照，再启用匹配，旧请求最后抵达。同时测试隐私关闭、暂停和恢复。 | 隐私设置保存与推荐读取通过。原生模拟乱序时丢弃过时结果。 | 隔离 PostgreSQL，start requires an active intent。privacy opt-out, pause, block。新增原生 olderMatchingReadDoesNotUndoStart / testIntentionPauseResume | 未在实体手机中切换可见性。 |
| UC11.3 保存未发意向并在暂停时修改 | 让暂停前意向读取晚于暂停写入完成，再检查关闭可见性后的草稿发送。 | 服务端拒绝已失效的联系草稿。原生测试验证旧意向读取不会撤销暂停。 | 隔离 PostgreSQL，Drafts recheck public visibility。新增原生 olderIntentReadDoesNotUndoPause / testTogetherDraftRestoreAndClear | 尚未核对本人未发布意向跨账号的恢复及真机草稿隔离。 |
| UC11.4 辨别示例意向并发起自己的活动 | 混排示例、普通学生及 QA 作者，隐藏、过期、双向屏蔽示例作者，再恢复。 | 普通读者在任一方向被屏蔽时看不到示例。示例单独标注，隐藏或过期后被过滤。 | 示例专用 PostgreSQL，Explicit examples reach ordinary and QA readers | 未实测真机编辑示例后取消发布。 |
| UC11.5 浏览多批同校推荐并收藏后撤销隐藏 | 在推荐刷新未返回时收藏第一人，再释放旧响应。另测受众变化后已收藏卡片是否仍可操作。 | 服务端通过。原生收藏状态变化后废弃旧快照。 | 新增原生 olderRecommendationReadKeepsBookmark。隔离 PostgreSQL，saved Explore drafts stop granting access。Saved and contacted exploration cards / testBookmarkSurvivesAnotherDismissUndoAndRefresh / testSavedIntentionsHaveTheirOwnPage | 隐藏第二人、撤销、返回收藏列表的真机连贯操作待验。 |
| UC11.6 从已结束的意向复制一次新安排 | 意向到期后读取历史和收藏，重新发布产生独立对象。分别切换到 UTC、柏林和纽约数据库时区。 | 通过。旧对象与新供给分开，各时区的过期判定一致。 | 隔离 PostgreSQL，Expired intentions retain history and bookmarks。intention expiry uses UTC storage / testExpiredIntentionRepublishesWithNewTime | 未验真机复制一半后取消。 |
| UC11.7 冷启动后查看同校推荐 | 先返回空推荐，改变资格及可见性后再次读，新增真实同校意向与隐藏 QA 意向并检验补位。 | 普通读者看到一条真实意向，合成 QA 读者看到两条。 | 示例专用 PostgreSQL，Explicit examples reach ordinary and QA readers。Saved and contacted exploration cards leave the feed / testRecommendationInitialFailureCanRetryWithoutShowingMore / testTogetherOfflineCachedLaunchShowsExplicitOfflineState | 没有断言最终补满五项，未验冷启动首帧提示遮挡。 |
| UC12.1 发一条带活动背景的招呼并等待回复 | 同时提交两条不同招呼，第三人访问和屏蔽后再读取，活动过期后核对聊天上下文。 | 通过。并发只有一个请求成功，屏蔽时双方不可见，已建立会话保留三条上下文和消息。 | 隔离 PostgreSQL，bookmark → first message → recipient reply / testOpportunityMessageRetryPreservesText / testOpportunityBookmarkAndSendMessage / testExploreGreetingOpensComposerWithoutSavingOrSendingOnCancel | 验证已建会话后原意向过期。未测等待回复时撤回意向、真机通知或回跳。 |
| UC12.2 收到招呼后回复并回到同一对话 | 对同一招呼并行发出两次回复，再重复回复并核对会话。 | 通过。仅一个回复成功，另一请求明确不可再操作，只生成一条回复并解锁原会话。 | 隔离 PostgreSQL，recipient reply preserves context and opens one chat | 并发测试在服务端，未操作两个实体通知入口。 |
| UC12.3 在尚未互相回复的私聊中控制连续发送 | 把系统或机会卡片放在真实首条消息前后。另在计划卡占一个名额时并发两条文字，再让对方实际回复。 | 已修复旧聊天界面把自动卡片计入真人回复。并发只剩一个名额，对方实际回复后恢复可发。 | unreplied-direct-message-limit，generated context cards。隔离 PostgreSQL，same-named contacts stay distinct。repeated unresponded proposal-withdraw | 未验真机解除限制后草稿与按钮状态。 |
| UC12.4 在长对话中找回旧计划与上课地点 | 长历史翻页中断、游标重复、部分消息撤回，再补取 161 条连续消息。 | 通过。拒绝重复游标，断网不截断已加载内容，重试去重且撤回内容不复现。 | direct-history.test，failed or repeated cursors。a previous page is refreshed on retraction / testDenseDirectChatFirstFrameStartsAtLatestMessage | 未验真机同名教室搜索和旧计划定位。 |
| UC12.5 谈妥时间后确认或改约并核对双方日历 | 在首次协商中还价后确认旧提议，随后再确认新时间。另让两个接受同时到达。 | 通过。旧确认返回 409，旧时间日历数为零，新确认只产生双方各一条。并发一胜一冲突。 | 隔离 PostgreSQL，counter preserves one INITIAL negotiation。concurrent INITIAL acceptance / testAcceptingPlanUpdatesTheCardAndOpensCalendar / testChatSwitchingOnlyStartOffsetKeepsSelectedEnd | 未覆盖已确认行程再改期或系统日历接入。 |
| UC12.6 连续发送时保留第二条未发文字 | 发送第一条期间继续编辑，另在文字入库后丢失回执。发图时分别中断上传和发消息，在原图重试期间再改文字。 | 原图重试分开保留上传和发送的请求键，未清除第二份草稿。文字已写入后中断回执，再发原文，数据库仍只有一条，编辑框保留后来输入的草稿。 | e2e/web-calendar-conversation.spec.ts，older chat stays contiguous。定向 TypeScript 检查 / testDirectChatPlanSheetPreservesComposerAndDraft / testInboxOpensDirectChatAndSendsMessage | 上传使用本地替身。未连接真实存储，未验真机发图。 |
| UC12.7 阅读旧消息时收到了新消息 | 只看见第一条时延迟回执，第二条已落库再确认。另设对照会话及错误账号。网页隐藏后恢复并中止首次回执。 | 仍失败。只见第 1 条，旧回执使同一会话从 2 条未读降至 0，应剩 1。另一会话仍为 1。网页隐藏或停在历史时不再发新回执，回到末尾后再发。 | 隔离 PostgreSQL，tests/chat/repro-delayed-receipt.ts。新增网页 a background chat retries a failed receipt / tests/chat/repro-delayed-receipt.ts / web-calendar-conversation.spec.ts | 服务端仍无法区分回执发出后才到的消息。历史滚动、键盘与旧端兼容需要实机核对。 |
| UC12.8 从同名联系人中选对计划收件人 | 同名两人中一人关系失效，试图混发，再重复提交正确收件人的 ID 和重试整次分享。 | 通过。失效组合整体拒绝，没有部分写入。正确收件人只得到一份邀请，另一人没有消息。 | 隔离 PostgreSQL，same-named contacts stay distinct under retry, withdrawal and concurrent sends | 未验真机清空搜索后的选中展示，使用合成用户及通知桩。 |
| UC13.1 举报一条收到的骚扰消息 | 打开举报页后切到别的聊天，原消息被撤回，提交时会话编号和发件人都来自后来一页。 | 隔离库先复现举报被挂到另一段聊天。修正后，消息、发件人和会话三者均来自原消息，第三者无权举报该消息。 | tests/auth/push-and-blocks-postgres.test.ts · Switching conversations before reporting a withdrawn message / testDirectReportKeepsEmojiAfterFailureAndSavesOneCorrection | 未向真实审核员发送内容。 |
| UC13.2 对尚未打招呼的同行发起举报或屏蔽 | 在未打招呼时保存同行意向，另一方屏蔽后再用旧草稿发出问候。 | 屏蔽后双方推荐消失，旧草稿发送被拦下。 | tests/v2/explore-interest-postgres.test.ts · Pre-contact blocking。Drafts recheck public visibility and blocks | 未实测两台设备同时操作。 |
| UC13.3 屏蔽已约成计划的发起人 | 已约成后同时重试举报及屏蔽，再通过原计划入口回看，检查旁边另一份计划是否受影响。 | 重复操作回放原结果，相关日历按规则清理，受限入口不再返回计划，其他计划不受影响。 | tests/time-polls/safety-postgres.test.ts · Report and block resolve the organizer privately | 未实测多人端提醒撤销、真机系统日历。 |
| UC13.4 访客不暴露邀请链接地求助并隐藏计划 | 把含私人恢复参数的邀请粘进求助内容，再用客服编号尝试访问计划。 | 客服编号不能充当访问链接，入库的举报未保留私人参数。本机三语渲染均保留无来源引用策略。 | tests/time-polls/safety-postgres.test.ts · Report and block resolve the organizer privately。components/time-polls/plan-safety.tsx · PlanSafety | 未实际唤起系统邮件或向客服投递。 |
| UC13.5 解除误屏蔽并确认历史关系未自动恢复 | 两名同昵称用户同时被屏蔽，只解开其中一人后立即重取旧对话。 | 另一人的屏蔽保留，旧对话不能因解封而重开。 | tests/auth/push-and-blocks-postgres.test.ts · Unblocking one of two namesakes / testBlockedUsersLoadFailureOffersRetryAndKeepsBlocksIntact / testSettingsUnblocksUserAndShowsEmptyState | 未在真机长名单里操作同名条目。 |
| UC13.6 屏蔽后避免对方再通过反馈区留言 | 账号曾在旧反馈上留言，之后换号并拉取支持列表，检查历史留言能否使新账号读到正文。 | 隔离库及浏览器验证留言历史没有赋予读取权限，屏蔽变化后仍按私密对话处理。 | tests/auth/web-push-session-postgres.test.ts · Switching the browser login rejects old tutorial, privacy and support writes。e2e/private-support.spec.ts · support conversations stay private / private-support.spec.ts · support conversations stay private | 无法撤回历史截图。没有授权或使用正式客服账号。 |
| UC14.1 原账号换机恢复购买 | 原购买重复回调，中途退款再撤销退款，换到另一账号提交原交易。 | 隔离账本复查了乱序回调和账号归属，其他账号不获得这笔权益。 | tests/membership/plus-postgres.test.ts · Verified Plus。tests/membership/plus-resubscription.test.ts · A deleted account permits a new purchase | 未调用真实商店或发生扣款，换机恢复仍需真机。 |
| UC14.2 未绑定邮箱时忘记登录密码 | 同一人只有学校邮箱及过期找回码，随后另一位用户将该地址绑定为独立找回方式。 | 学校认证没有赋予重置权限，验证码只对当时绑定的本人有效。 | tests/auth/recovery-email-postgres.test.ts · Recovery requires a separate proof。Verified mailbox resets only its owner / testLegacyAccountDefersReminderAndCanStillAddRecoveryBeforeLogout | 合成验证码，未实际收信或进行人工找回。 |
| UC14.3 转校后保留原来的恢复方式 | 换校完成后，旧学校资料的延迟回执最后才到，核对已绑定的找回方式及新学校。 | 更换学校后保留原找回邮箱。原生资料保存优先于较早的读取结果。 | tests/auth/recovery-email-postgres.test.ts · Recovery requires a separate proof。ProfileStoreTests.delayedProfileRead / testMeProfileSchoolChangeRequiresNewVerification | 未使用真实校籍或两台设备切换。 |
| UC14.4 网页改密后核对其他设备状态 | 两个窗口并发改密，旧手机此时刷新令牌，旧标签稍后才提交账户修改。 | 隔离库拒绝过时改密，旧会话没有在刷新竞争中继续有效。 | tests/auth/recovery-email-postgres.test.ts · Web password change keeps only the active browser。tests/auth/push-and-blocks-postgres.test.ts · Concurrent native refresh | 真实设备离线数日后重联未测。 |
| UC14.5 带着有效订阅永久注销 | 带着订阅注销账号，同时重放推送登记和旧订单，再以新身份进入。 | 合成账号删除后地址和身份摘要被清理，旧登记不能恢复，原订单不能转到新账号。 | tests/auth/native-push-retention-postgres.test.ts · Account erasure removes push addresses。tests/membership/plus-resubscription.test.ts · A deleted account permits a new purchase / testDeleteAccountRequiresConfirmationAndSignsOut | 仅删除了合成数据，系统订阅管理需另验。 |
| UC14.6 断网退出后确认原账号通知停止 | 旧标签退订失败后重新登录同一账号，延迟的退出及服务商回执此时才到。 | 旧授权不能更新新会话，错误的旧标识也不会清掉新登录的 cookie。 | tests/auth/web-push-session-postgres.test.ts · Same-account reactivation。An old settings page cannot use a later browser login / testOfflineColdLaunchShowsSavedHomeInsteadOfLogin | 完全离线尚未送达的退出请求、真实锁屏和在途通知仍需验证。 |
| UC14.7 决定同班同学能否在课程成员表中看到自己 | 旧标签改课程可见性时换账号，手机端同时回放改校前的旧资料。 | 网页旧标签提交被拒，新账号名单设置未变。原生丢弃保存前的过时读取。 | tests/auth/web-push-session-postgres.test.ts · Switching the browser login rejects old tutorial, privacy and support writes。ProfileStoreTests.delayedProfileRead / testMePrivacySettingsSaveAsOneFocusedFlow | 未在真实同学两台设备上核对名单。 |
| UC14.8 用相册照片替换系统头像 | 头像上传后本机换号，旧上传失败并要求刷新，且较早的资料请求晚于头像保存返回。 | 系统头像与自定义照片映射、模拟文件响应跨账号隔离、旧资料回执延迟到达均通过。 | SessionStoreTests.delayedAuthorizedResponses。ProfileStoreTests.delayedProfileRead、avatarPhotoRace。tests/profile/system-avatars.test.ts | 没有连接外部媒体存储，真实头像及生活照上传未测。 |
| UC14.9 更改应用深浅色并预览个人资料样式 | 会员预览尚未确认时权益过期，再撤销样式并回看原设置。 | 隔离库核对权益失效后样式回退，保留原选择且不能由客户端新增会员权限。 | tests/profile/appearance-postgres.test.ts · persisted profile style。tests/profile/appearance.test.ts · free selections stay available / testDarkThemeSurvivesDiscardedPlusPreview | 深色模式及预览撤销在真机未测。 |
| UC14.10 给产品团队提一条建议并查看回应 | 私密反馈在另一个标签换号后才提交。另一次已写入但成功回执丢失，再点一次提交。 | 换号后旧标签的读写被拒，新登录仍有效。丢失反馈回执后重试，库内保留一条。 | tests/auth/web-push-session-postgres.test.ts · Switching the browser login rejects old tutorial, privacy and support writes。e2e/private-support.spec.ts · A stale feedback draft / private-support.spec.ts · A stale feedback draft / testPrivateFeedbackCreatesAndFollowsUpWithoutVotes | 不包含真实邮件投递和运营支持团队处理。 |
| UC14.11 在德语界面找私下处理账单问题的客服 | 德语支持地址附带额外收据、邮箱和私人标记，检查页面链接是否带出这些内容。 | 德语帮助仍含取消与退款入口。中英德三页均没有泄漏合成参数，邮件链接仅含通用主题。 | app/support/page.tsx · SupportPage 本机 React 渲染。SessionStoreTests.supportLinkLanguage | 未按下真实发送键，也未向商店发起退款。 |
