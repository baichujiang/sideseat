# SideSeat 1.0 德国区送审资料

**1.0.0（261）处于准备提交。** [2026-12-27 复核](../2026-12-27-production-recheck.md#apple-商店和归档复核)记录了已保存的 Apple 草稿、签名归档和未通过项。审核说明中的演示账号和付费场景尚未在正式环境准备好。

## 可提交的内容

| 材料 | 使用方式 |
| --- | --- |
| [商店文案与试点邀请](storefront.json) | 按 de-DE、en-US、zh-Hans 选择对应语言。前六项是商店文案和支持地址，隐私地址填到 App Privacy。订阅字段单独录入。invite 仅为招募草稿，不能放进商品描述。 |
| [审核说明](review-notes.txt) | 仅在下方审核账号、样例计划与功能真实就绪后复制到 App Review Information 的 Notes。仅用 App Store Connect 专用凭据字段保存账号和密码。 |
| [订阅审核说明](subscription-notes.txt) | 用于首个自动续订商品的 Review Notes。附上最终版本完整付费页的截图。 |
| [隐私与年龄分级核查](privacy-and-rating.md) | 逐项对照签名包、生产配置和实际数据处理后填入。 |
| [本地核对](verify.mjs) | 仓库根目录执行 `node --import tsx docs/releases/2026-12-26-store-review/verify.mjs`。加上 `--app "$APP"` 并指向正式归档内的 `Products/Applications/SideSeat.app`，一并核对主程序和 Sentry 的 18 类合并声明。该检查不会访问商店或发布内容。 |

## 验证商店公开链接

先核实本机服务的进程、目录和端口。用以 `.test` 结尾的测试客服邮箱构建本地候选。下方示例使用 3767，按实测端口替换。部署后再将地址改为 `https://www.sideseat.de`，仅运行指定文件。

```sh
PLAYWRIGHT_STORE_LISTING=1 PLAYWRIGHT_SKIP_WEBSERVER=1 PLAYWRIGHT_BASE_URL=http://127.0.0.1:3767 \
  node_modules/.bin/playwright test e2e/store-listing.spec.ts --reporter=list
```

[六项匿名检查](../../../e2e/store-listing.spec.ts)按三语商店地址核实窄屏正文、恢复购买说明、退款和取消链接、隐私政策、条款及客服入口。正式域名另查经营者信息是否显示。测试不登录、不发送邮件、不点击外链。经营者名称和地址仍须对照已核验的公开资料逐字核实，实际收件另测。

## 发行与商品设置

| 字段 | 候选值与核对方式 |
| --- | --- |
| 平台与版本 | iPhone，`app.sideseat.mobile`。版本号与构建号以选中的 Production 归档为准，排除 Preview 与旧包。 |
| 地区与分类 | 持有人已确认且已保存仅德国供应、免费下载、主分类社交、次分类效率。持有人仍需核实名称及内容授权，填写版权主体。 |
| 购买项目 | 复用已创建的 SideSeat Plus 群组 `22763817`。协议更新完成后创建首个月订阅。内部名称 Plus Monthly，商品 ID `app.sideseat.plus.monthly`。已有消耗型打赏商品不授予 Plus。 |
| 价格与期限 | 每月续订。负责人已确认德国区 €2.99，仍须在商店核实价位。展示使用 StoreKit 返回的当地价格。首版不宣传试用，不开家庭共享或账单宽限期，账号绑定校验当前只接受直接购买。 |
| 使用条款 | 当前客户端链接至 [Apple 标准许可协议](https://www.apple.com/legal/internet-services/itunes/dev/stdeula/)。确认 App Store Connect 选择和服务条款适用范围。 |
| 审核与发布 | [首个订阅随新版与订阅组一起送审](https://developer.apple.com/help/app-store-connect/manage-submissions-to-app-review/submit-an-in-app-purchase/)。已选择[手动发布](https://developer.apple.com/help/app-store-connect/manage-your-apps-availability/select-an-app-store-version-release-option/)，审批结束后停在 Pending Developer Release。 |

[应用元数据](https://developer.apple.com/help/app-store-connect/reference/app-information/platform-version-information/)限制描述 4,000 字符、宣传语 170 字符、关键词 100 字节。[商品本地化](https://developer.apple.com/help/app-store-connect/reference/in-app-purchases-and-subscriptions/in-app-purchase-information/)的显示名与描述分别限 30 和 45 字符。德国区销售和本地化语言分开设置，商店选择哪些语言须与最终 App 可见内容一致。网页活动编辑器与访客页的语言范围要单独验证。

## 审核前实测

| 等待核实的项目 | 谁执行 | 通过后应记录的证据 |
| --- | --- | --- |
| 签约及收款 | 账号持有人 | [付费协议](https://developer.apple.com/help/app-store-connect/manage-agreements/sign-and-update-agreements/)有效，银行、税务及[欧盟经营者声明](https://developer.apple.com/help/app-store-connect/manage-compliance-information/manage-european-union-digital-services-act-trader-requirements/)状态完整。只记录结果与时间。 |
| 正式候选 | 发布负责人 | 提交 SHA、迁移批次、生产部署、分发签名、版本、符号文件和负责回退的人。分别核对旧客户端和候选版本。 |
| 公共链接 | 运营负责人 | 对每个语言地址执行未登录访问，验证实际内容、邮箱收件、隐私政策、条款和订阅支持。确认所有需要公开的运营方信息。 |
| 截图 | 客户端负责人 | 从同一最终版本获取符合 [Apple 规格](https://developer.apple.com/help/app-store-connect/reference/app-information/screenshot-specifications/) 的 iPhone 画面。建议依次展示创建计划、比较时间、确认后入历、同行和每周草稿。另交付含价格、周期、续订、恢复、隐私与条款的商品审核截图。使用专用演示数据，隐藏所有私人链接及真实个人资料。 |
| 审核账号 | 测试负责人 | 提供专用可登录账号，完成引导，能够免短信和外部校园网络复核基本流程。预先准备一场仍有效、已发布且当前版本至少有另一人明确接受的计划，一段含他人来信的对话。来信者与接受计划的人必须使用两个不同的专用账号，避免审核员先测试屏蔽导致示例计划被取消。审核账号保留免费身份，不用赠期盖住购买流程。测试账号还需有合规的同行功能访问条件，并能复核举报和拉黑。免校园验证的承诺限于已实测的计划、消息与订阅前置路径。若因区域或认证限制无法操作，先修复再使用审核说明。 |
| 购买准备 | 支付负责人 | 在签名真机用专用账号完成购买、实际使用草稿、恢复、续订、过期、退款、换号隔离。区分 Sandbox 和 Production，核对正式 Apple App ID、商品可见性、专用沙盒账号授权和服务器通知。V2 通知候选地址为 `https://api.sideseat.de/api/v1/storekit/notifications`，先确认已部署并接收 Apple 测试通知。 |
| 订阅交付 | 支付负责人 | 测试关闭新销售后已购用户可恢复、到期不会生成新草稿，暂停草稿不会停止续订。确认账号删除后 Apple 仍可能续费的提示和客服处理方案。 |
| 社区与权限 | 安全及客服负责人 | 用专用账号完成过滤、举报、管理员处理、屏蔽、删除及权限拒绝。记录受理渠道和实际处理时效。验证拒绝外部 AI 分享后无第三方转发。 |
| 正式审核 | 账号持有人和发布负责人 | 核准本次提交权限，填写真实联系人、版权年份与主体、分级、内容授权及加密问答。App 与订阅均无待处理审核项、德国可销售且 App 等待手动发布后，才满足本次目标。 |

## 首批用户试用

先在愿意参与的单一校园寻找每周组织学习、球局的同学。获准后使用 `invite` 文案，实际发送前确认网页日程入口已在目标语言下可用。试用者用自己的账号完成两轮。演示从分享一个时间表到另一人确认，再展示下一周的草稿如何变成全新计划。记录首轮耗时、第二轮是否再次约成以及不愿意付费的具体步骤。测试订单、赠期和真实订阅分别统计。
