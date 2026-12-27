# 隐私和年龄分级核查

以下填报建议以 SideSeat 1.0.0（261）的签名归档为依据。主包申报 17 类数据，内嵌的 Sentry SDK 新增「其他诊断数据」，并为崩溃和性能数据补充「应用功能」用途。合并后共 18 类。提交前仍需对照 Xcode 隐私报告、实际服务商配置和线上数据流核实后台答案。

## App Privacy

建议回答收集数据。候选设计不进行跨公司广告追踪，不用于第三方广告或自营营销。具体分类见[逐项清单](../../PRIVACY.md)，分类依据见 [Apple 数据类别与用途](https://developer.apple.com/app-store/app-privacy-details/)。

| 类别 | 与身份关联 | 用途 |
| --- | --- | --- |
| 姓名、邮箱、手机号、其他联系方式 | 是 | 应用功能 |
| 精确位置、大致位置 | 是 | 应用功能。核对聊天主动分享位置的实际精度。 |
| 应用内联系人、其他用户内容 | 是 | 应用功能、产品个性化。前者指 SideSeat 中的联系关系，后者包括计划、活动意愿和日历内容。 |
| 邮件或短信、照片或视频、客户支持 | 是 | 应用功能。应用聊天归入消息类别，即使没有读取短信权限。 |
| 用户 ID、产品互动 | 是 | 应用功能、产品分析、产品个性化 |
| 设备 ID | 是 | 应用功能，例如 Apple 推送注册。 |
| 购买历史 | 是 | 应用功能、产品分析。Apple 处理付款，服务端核验、归属、恢复、退款和汇总分析使用订单数据。 |
| 崩溃数据、性能数据 | 否 | 应用功能、产品分析。主包申报产品分析，Sentry 申报应用功能。 |
| 其他诊断数据 | 否 | 仅应用功能。来自 Sentry 的 Other Diagnostic Data。 |

三类诊断数据均未声明追踪。用无个人信息的测试事件检查实际发送的字段，确认没有可关联身份的标识。按[归档核对步骤](../../PRIVACY.md#verifying-a-signed-archive)传入本次签名的 `.app` 目录，核对主包与 SDK 的数据类别、关联、追踪、用途和所需原因 API。

- 检查签名包内所有第三方隐私清单、追踪声明和所需原因 API，核对 [Apple 隐私清单说明](https://developer.apple.com/documentation/bundleresources/describing-data-use-in-privacy-manifests)。设备端识别本身不上传图片或音频。另行上传头像、反馈附件等仍需披露。核查最终版本是否新增音频、搜索历史、敏感信息或额外诊断采集。
- 用无个人信息的样例检查智能日历预览。允许一次才可将当前文字交给阿里云 DashScope，基础预览仅发往 SideSeat，取消时不发。复核实际启用的地区、服务商、跨境处理、保留和删除安排。检查许可提示遵循 [Apple 审核指南 5.1.2](https://developer.apple.com/app-store/review/guidelines/)。
- 用相同昵称的独立游客验证私人恢复链接只能控制自己的回复。用户可见的正文、草稿、恢复凭据、邀请链接、精确地点和 Apple 凭据不得出现在分析或运维报告中。
- 检查设置中删除账号入口、关联账号及媒体清理、定时任务和客服路径。核实用户能在删除前直接找到 Apple 订阅管理。删除账号和取消续订是两个操作。[Apple 账号删除说明](https://developer.apple.com/support/offering-account-deletion-in-your-app/)
- 运营方确认邮箱可收件后设置 `NEXT_PUBLIC_SUPPORT_EMAIL`。如果适用，设置 `SIDESEAT_PUBLIC_OPERATOR_NAME`、`SIDESEAT_PUBLIC_OPERATOR_ADDRESS`、`SIDESEAT_PUBLIC_OPERATOR_DETAILS`，仅填写获准公开的身份、地址和登记资料。在德国及欧洲经济区发行前，核对处理者、处理目的与依据、数据主体权利、留存及跨境安排，参照 [GDPR 第 13、14 条](https://eur-lex.europa.eu/eli/reg/2016/679/oj/eng)和[德国 DDG 第 5 条](https://www.gesetze-im-internet.de/ddg/__5.html)。页面支持展示资料不能代替实际法律审核。

## 年龄与内容

根据[苹果分级定义](https://developer.apple.com/help/app-store-connect/reference/app-information/age-ratings-values-and-definitions/)完成当期问卷。当前版本有用户生成内容、私信和聊天，对应能力应回答有。存在举报和屏蔽功能。校园身份认证不等于验证年龄。专用家长控制、年龄保障、广告和不受限制的网页浏览应按最终包实际能力回答。资料、聊天与分享链接可以包含用户内容，逐项检查频率和审核能力。不要因为产品面向大学生而预填一个年龄数字。

按 [App Review Guidelines 1.2](https://developer.apple.com/app-store/review/guidelines/) 用受控样例确认发出前的内容过滤、举报、处置、屏蔽和有效的公开联系方式。记录负责处置的人和复测结果。回访流程只在符合条件且双方同意后开放。必要时在真实送审备注补充可以复现的入口和必要说明。
