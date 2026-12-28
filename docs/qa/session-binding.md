# 登录会话撤销与版本升级

## 签发与校验

- 网页登录和 Cookie 刷新签发的访问令牌绑定当前 WEB 会话 ID。浏览器继续使用 HttpOnly Cookie，兼容 `sideseat_refresh` 和旧 `sideseat_session`。读取与刷新只接受仍有效、未撤销的 WEB 行。网页退出只删除该浏览器会话。
- iOS 登录和刷新绑定该设备的会话族 ID。轮换时刷新凭证更新，普通并发请求持有的访问令牌仍能工作。服务端校验本人、IOS 类型、同一族、未被替换且未撤销，并同时检查行和会话族的到期时间。退出、撤销设备或替换同设备登录后，原会话族不能继续授权。
- 访问令牌有效期仍为 45 分钟。签名内容中的会话标识不包含刷新凭证或其摘要。每次新请求在校验签名和过期时间后，还要校验数据库中的绑定。显式 Bearer 无效时拒绝该身份，避免借用同时携带的其他账号 Cookie。
- 网页改密保留当前浏览器的原会话 ID 和已绑定的访问令牌，其他会话失效。找回密码成功后清除原会话并建立新的网页登录。删除账号会级联清除会话。
- 密码登录在创建会话前再次核对已验证的密码摘要。会话创建、原生轮换和撤销先锁相应用户行，再操作会话表，和改密、重置的顺序一致。PostgreSQL 的 `FOR NO KEY UPDATE` 允许推送登记写入时检查用户外键。原生退出与轮换重叠时，等待方读取上一事务提交后的会话行。

## 升级边界

会话绑定本身不需要数据库迁移、清理历史会话或更换密钥。本轮整包需先完成推送迁移，再统一切换签发、鉴权与投递实例，最后发布新版客户端。应同时切换所有签发与鉴权实例。旧服务器没有绑定检查，混合版本和回滚到旧鉴权代码期间不能依赖该撤销保证。已完成鉴权的在途请求和保持中的长连接不会被追溯中断。离线退出只有在服务端收到撤销或凭证到期后才会在服务端生效。

| 路径 | 切换时的预期 |
| --- | --- |
| 旧访问令牌 | 缺少会话标识时，受保护接口返回 401。保留有效的旧刷新凭证，避免猜测其对应的设备或浏览器。 |
| iOS | `SessionStore.swift` 对授权请求的 401 合并刷新并重试一次。原凭证仍有效时无需重登。缺少凭证或服务端明确拒绝刷新时需重新登录。离线缓存不能代替服务端鉴权。 |
| 主网页 | `lib/web/client.ts` 的 `/web` 请求使用 Cookie。有效的浏览器会话可继续使用。 |
| 遗留网页与短期脚本 | `lib/auth/api-fetch.ts` 不自动重试。已打开的旧页面若持有旧 Bearer，首次失败后要重载页面，由 `components/auth/auth-bootstrap.tsx` 使用 Cookie 换发。仅存旧访问令牌的短期脚本需重新登录。 |
| 游客 | WEB 游客保留普通 Cookie 刷新和游客标记。要求正式账号的 `requireV1User` 仍拒绝游客。公开时间投票的独立游客凭证保持原有范围。 |

## 本机复验

仅在完成迁移的隔离测试库执行。下面的测试使用合成账号，在进程内调用接口处理器。会员测试替换了 Apple 请求和签名校验。独立 HTTP 用例需要另行提供本机测试服务和一致的合成签名配置，此处有意关闭。

```sh
unset LAYER3_LOCAL_HTTP_URL
LOCAL_PG_PORT=17979 LOCAL_TEST_DB_NAME=sideseat_ux88_test \
  node scripts/with-local-test-db.mjs node_modules/.bin/tsx --test \
  tests/auth/push-and-blocks-postgres.test.ts tests/auth/recovery-email-postgres.test.ts \
  tests/membership/plus-resubscription.test.ts tests/v2/meet-again-repeat-postgres.test.ts
```

- `push-and-blocks-postgres.test.ts` 覆盖新旧 Cookie、旧访问令牌换发、游客、同账号多浏览器、跨账号 Cookie、原生登录与轮换、退出及到期。并发用例同时触发刷新与退出、撤销设备、改密或注销，并断言无可继续授权的会话。另验证旧密码已通过校验后发生改密时，延迟创建会话仍会被拒绝。
- `recovery-email-postgres.test.ts` 验证改密保留当前浏览器，其他设备和重置前的访问令牌失效，重置后的新登录可用。
- iOS 侧对应既有 `SessionStoreTests.swift` 的 `concurrentUnauthorizedRequestsShareRefresh`、`authorizedWriteRefreshesOnce`、`logoutThenLoginUsesNewAccount`、`offlineColdLaunchKeepsCachedSession` 和 `unauthorizedRefreshSignsOut`。以上数据库命令不执行 iOS 或浏览器测试。
