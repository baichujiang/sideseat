# SideSeat 分发归档离线核验

在装有 Xcode 的 macOS 上，使用同一次 Production 归档及其本地导出的、尚未上传的 App Store IPA。执行位置为活跃仓库根目录。脚本不签名、不上传，也不安装到设备。核验前从发布记录确认版本号、构建号与所属团队，防止把旧包当作本次候选。

```sh
python3 -B tests/ios-release/test_app_store_export.py -v

# 在发布终端设置 ARCHIVE_PATH、IPA_PATH 和预期的 DEVELOPMENT_TEAM。
# 示例构建号仍须与 App Store Connect 核对。
DEVELOPMENT_TEAM="${DEVELOPMENT_TEAM:?}" python3 -B ios-native/scripts/verify-app-store-export.py \
  --archive "${ARCHIVE_PATH:?}" --ipa "${IPA_PATH:?}" --version 1.0.0 --build 261
```

[核验脚本](../../ios-native/scripts/verify-app-store-export.py)成功时向标准输出写入单行 JSON。将该行与源代码提交、生产部署及迁移批次一并保存到受控发布记录。失败时退出码非零，先定位失败项再复验。不要把签名材料、私有路径、完整描述文件或 Sentry 配置提交到 Git。

- 检查 `SideSeat-Production` 归档元数据、归档 App 和导出 App 的版本、包名、正式 API、运行环境、Sentry 配置一致性、iPhone 设备族、最低 iOS 17.0、隐私清单文件存在性、推送后台模式和加密声明。
- 用系统 `codesign` 核对嵌套签名、Apple 签名链要求、团队与包名。比对实际签名证书和描述文件允许的证书，检查证书到期、描述文件生效区间、应用标识、关联域及 APNs。自动签名的归档可以在导出时重签。最终 IPA 必须具有分发签名、生产 APNs、关闭调试和 App Store 分发授权，不允许设备名单或企业全设备授权。描述文件字段按 [Apple TN3125](https://developer.apple.com/documentation/technotes/tn3125-inside-code-signing-provisioning-profiles) 作辅助核验。仅解码本地 CMS 内容并比对相关字段，不能证明在线吊销状态或 Apple 服务端最终验收。
- 逐一比对归档二进制、主应用 dSYM 和导出二进制的 arm64 UUID，记录 IPA 的 SHA-256。按照[发布流程](../RELEASE.md)另行验证实际上传、Sentry 脱敏事件符号化、TestFlight、指定真机推送与购买。不要用 Apple 已重签的商店下载包代替待上传 IPA。

## 2026-12-26 本地证据

[测试](../../tests/ios-release/test_app_store_export.py)在 Python 3.9.6 和 3.14.7 下各通过 8 组。使用临时 plist 和 ZIP，替代签名工具返回值，覆盖归档重新签名、错误版本和配置、过期或设备限定描述文件、缺失签名校验、UUID 不一致和异常路径。另用 macOS 系统工具验证签名要求表达式和证书导出参数。尚未读取或核验真实 SideSeat 归档和分发包。
