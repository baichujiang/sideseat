# SideSeat 分发归档离线核验

在装有 Xcode 的 macOS 上，从活跃仓库根目录执行。按[发布流程](../RELEASE.md)核对本次签名、符号与 TestFlight 授权，确认 App Store Connect 中的团队、版本及构建号。下例使用候选 1.0.0 (261)，正式操作前按实际记录填写。

## 本地导出与离线核验

先运行本地测试。将 `ARCHIVE_PATH` 指向本次 Production 归档，`RELEASE_DIR` 设为仓库外尚不存在的私有目录，设置核准的 `DEVELOPMENT_TEAM`。使用[本地导出配置](../../ios-native/ExportOptions-LocalValidation.plist)。原有 `ExportOptions-TestFlight.plist` 会直接上传，本流程不能使用。Xcode 导出可能需要分发重签，后续核验脚本只在本机读取产物。

```sh
(
set -eu
umask 077
node --import tsx --test tests/ios-release/export-options.test.ts
python3 -B tests/ios-release/test_app_store_export.py -v
mkdir "${RELEASE_DIR:?}"
xcodebuild -exportArchive -archivePath "${ARCHIVE_PATH:?}" \
  -exportPath "$RELEASE_DIR/export" \
  -exportOptionsPlist ios-native/ExportOptions-LocalValidation.plist
DEVELOPMENT_TEAM="${DEVELOPMENT_TEAM:?}" python3 -B ios-native/scripts/verify-app-store-export.py \
  --archive "$ARCHIVE_PATH" --ipa "$RELEASE_DIR/export/SideSeat.ipa" \
  --version 1.0.0 --build 261 > "$RELEASE_DIR/verified.json"
cat "$RELEASE_DIR/verified.json"
)
```

[核验脚本](../../ios-native/scripts/verify-app-store-export.py)成功时向标准输出写入单行 JSON。将该行与源代码提交、生产部署及迁移批次一并保存到受控发布记录。失败时退出码非零，先定位失败项再复验。不要把签名材料、私有路径、完整描述文件或 Sentry 配置提交到 Git。

- 检查 `SideSeat-Production` 归档元数据、归档 App 和导出 App 的版本、包名、正式 API、运行环境、Sentry 配置一致性、iPhone 设备族、最低 iOS 17.0、隐私清单文件存在性、推送后台模式和加密声明。
- 用系统 `codesign` 核对嵌套签名、Apple 签名链要求、团队与包名。比对实际签名证书和描述文件允许的证书，检查证书到期、描述文件生效区间、应用标识、关联域及 APNs。自动签名的归档可以在导出时重签。最终 IPA 必须具有分发签名、生产 APNs、关闭调试和 App Store 分发授权，不允许设备名单或企业全设备授权。描述文件字段按 [Apple TN3125](https://developer.apple.com/documentation/technotes/tn3125-inside-code-signing-provisioning-profiles) 作辅助核验。仅解码本地 CMS 内容并比对相关字段，不能证明在线吊销状态或 Apple 服务端最终验收。
- 逐一比对归档二进制、主应用 dSYM 和导出二进制的 arm64 UUID，记录 IPA 的 SHA-256。按照[发布流程](../RELEASE.md)另行验证实际上传、Sentry 脱敏事件符号化、TestFlight、指定真机推送与购买。不要用 Apple 已重签的商店下载包代替待上传 IPA。

## 仅上传已核验的 IPA

先在受控发布记录中锁定上一步输出的 `ipa_sha256`。确认归档验收、Sentry 主程序符号上传及 TestFlight 前置检查通过。使用本次授权的 App Store Connect 上传身份，私钥留在仓库外，供 `altool` 读取。把已保存的摘要设为 `VERIFIED_IPA_SHA256`，不得从待上传文件重新生成预期值。以下命令会向 Apple 发送文件，须与上面的纯本地步骤分开执行。

```sh
(
set -eu
ipa="${RELEASE_DIR:?}/export/SideSeat.ipa"
actual=$(shasum -a 256 "$ipa")
test "${actual%% *}" = "${VERIFIED_IPA_SHA256:?}"
xcrun altool --upload-package "$ipa" --api-key "${ASC_KEY_ID:?}" \
  --api-issuer "${ASC_ISSUER_ID:?}" --wait
)
```

摘要不一致立即停止。导出后如有重签、重新打包或构建变化，重新执行离线核验并更新发布记录。不要再次从归档导出上传。保存 Apple 回执，进入 App Store Connect 核实处理状态和相同构建号，再进行 TestFlight 测试。上传成功不代表审核通过。

## 2026-12-26 本地证据

已核对本机 Xcode 26.6 (17F113) 的 `xcodebuild -help` 和 `xcrun altool --help`。两份 plist 的 `plutil -lint` 均通过。[配置测试](../../tests/ios-release/export-options.test.ts)确认分发方式、签名团队、符号与构建号策略一致，唯一差异为 `destination` 取值 `export` 与 `upload`。本次仅验证配置和工具参数，未导出或上传真实 IPA。

[测试](../../tests/ios-release/test_app_store_export.py)在 Python 3.9.6 和 3.14.7 下各通过 8 组。使用临时 plist 和 ZIP，替代签名工具返回值，覆盖归档重新签名、错误版本和配置、过期或设备限定描述文件、缺失签名校验、UUID 不一致和异常路径。另用 macOS 系统工具验证签名要求表达式和证书导出参数。尚未读取或核验真实 SideSeat 归档和分发包。
