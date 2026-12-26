# SideSeat 的 Apple V2 测试通知核对

**当前只完成本地模拟。** 2026-12-26 01:34 UTC，[命令测试](../../tests/release/apple-notification-check.test.ts)和[服务端测试](../../tests/membership/plus-storekit.test.ts)使用临时生成的测试密钥、Apple 接口与验签替身，12/12 通过。覆盖发送前拦截、两种环境、验签错误、旧消息、重试上限、日志脱敏及普通交易不产生 TEST 日志。未访问真实 Apple 账号、发送通知或验证部署。

## 本机复验

在活跃仓库根目录执行。无参数的[命令](../../scripts/qa/check-apple-notification.mjs)只给出用法，退出码为 2。单元测试不会读取正式环境的密钥。

```sh
node scripts/qa/check-apple-notification.mjs
./node_modules/.bin/tsx --test tests/release/apple-notification-check.test.ts tests/membership/plus-storekit.test.ts
```

## 真人值守时的外部检查

以下两条命令都会请求 Apple 向对应的已配置服务器发送一条真实的 `TEST`。只在已授权、值守人在场且已核实目标的发布终端运行。按[值守手册](../releases/2026-12-26-storekit-ops.md)先核实 Apple 后台中的应用、两个环境的 V2 通知地址、正式域名、部署编号和服务端时钟。仅对照当前部署，预期路径为 `https://api.sideseat.de/api/v1/storekit/notifications`。命令无法读取后台已填的目标 URL。

安全注入 `STOREKIT_APPLE_APP_ID`、`STOREKIT_APPLE_ISSUER_ID`、`STOREKIT_APPLE_KEY_ID` 与 `STOREKIT_APPLE_PRIVATE_KEY`。禁止把值放入命令行、Git、日志或聊天。先单独核对 Sandbox。

```sh
node scripts/qa/check-apple-notification.mjs --environment Sandbox --send-test --on-duty
```

确认沙盒到达正确服务并留存脱敏记录后，在正式环境值守期间单独执行 Production 核对。

```sh
node scripts/qa/check-apple-notification.mjs --environment Production --send-test --on-duty
```

[请求测试通知](https://developer.apple.com/documentation/appstoreserverapi/request-a-test-notification)只执行一次。返回的令牌仅在进程内用于[查询状态](https://developer.apple.com/documentation/appstoreserverapi/get-test-notification-status)。若尚无尝试，最多读取 10 次，间隔 4 秒。CLI 总时限 75 秒。收到明确失败或 API 出错立即停止，避免重复触发。

- **退出码 0**　`APPLE_ACKNOWLEDGED` 表示[Apple 记录的最近投递](https://developer.apple.com/documentation/appstoreserverapi/checktestnotificationresponse)为 `SUCCESS`，并已用项目受信根及 Apple 官方库开启在线验证，核对签名、时间、V2 TEST 类型、包名和环境。正式环境须匹配数字 App ID，沙盒返回该字段时也须一致。
- **退出码 1**　配置、网络、验签或投递尚未通过。按输出阶段检查凭据与应用、网络、时钟、证书状态查询、V2 地址和服务端响应。`NO_ATTEMPT_OBSERVED`、`TIMEOUT` 和请求异常都可能已有通知在途，应先核查服务端。不要自动重发。
- **退出码 2**　参数缺失或不匹配。未请求 Apple。

## 服务端确认

记录本次提交、部署、环境、UTC 时间、结果及 `notificationSha256`。在受控日志中确认同一时刻预期部署的[通知路由](../../app/api/v1/storekit/notifications/route.ts)收到 POST、[通过验签并识别 TEST](../../lib/membership/plus-storekit.ts)、返回成功且没有发放权益。关联值为验签后原始 `notificationUUID` 的 UTF-8 字节计算出的 SHA-256 小写十六进制。不得保存整份 JWS、令牌、请求体或其他用户信息。

候选服务在验签成功、V2 TEST 身份和时间字段有效、无交易及续订数据后记录一条 JSON。查询 `event=plus.notification.test`，核对 `environment` 和 `notificationSha256` 与命令输出完全一致。摘要使用原始大小写，不包含换行。重复投递同一通知时摘要相同，按摘要核对，勿重复计数。

如果平台只能提供时间、路径及响应码，须注明缺少逐条关联证据，保留待验收状态。Apple 的成功回执不能独自证明目标部署处理了请求。另需真机沙盒购买、续订、恢复、退款、停卖与生产告警验证。测试通知不能证明商品获批、发生扣费或产生收入。
