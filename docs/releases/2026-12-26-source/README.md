# SideSeat 生产源码比对

本次只读核对固定部署 `dpl_Bo5cBswyo7cxv6LGqfwA1MwQbGY3`。不代表当前域名一定指向它，也没有执行构建、迁移或发布。正式发布前另查域名、项目、环境、数据库与回退点。

## 证据和复验

[线上文件表](deployment.tsv)按路径排序，每行分别为文件原始字节的 SHA-1、八进制文件模式、相对路径。记录 [Vercel 文件树](https://vercel.com/docs/rest-api/deployments/list-deployment-files) 的 `src` 部分，排除构建产物 `out`。表的 SHA-256 已固定在[复验脚本](../../../scripts/verify-production-source.py)。Git blob 编号与内容哈希的计算方式不同。

- 已核对 1,440 份上传文件的路径、模式和哈希。在本机重建了 1,382 份源文件，并通过 [Vercel 文件接口](https://vercel.com/docs/rest-api/deployments/get-deployment-file-contents)逐份核验 58 份发布来源 JSON。仅保存后者的路径、模式和哈希。
- 其中 1,362 份源文件与 `59d7fa5d` 原始内容一致。另 16 份取该分支历史对象，4 份使用固定的生产编辑。组织者和访客页面使用 `e6129d55` 与 `1c2f35a0` 重建当时 20 人和单批分享行为。统计模块沿用线上内部账号排除项，私有媒体模块只比本地多一个换行。4 份均与部署文件逐一核对。
- [候选差异表](candidate-delta.tsv)是工作区提案。当前快照共新增 64 份、替换 84 份、保留 6 份历史差异、略过 81 份仅本地测试工具。12 月 27 日追加数据库和应用错误日志脱敏，其中 7 份此前与线上一致，3 份原有替换项更新了摘要。以最终复核时重新生成的表为准。列依次为处理方式、线上内容哈希、Git 基线内容哈希、工作区内容哈希、路径。横线表示尚无对应文件或该项不读取工作区。
- `add`、`replace` 使用经过表格核验的工作区字节。`keep` 保留线上字节。`omit` 排除未上线工具。`restored` 代表已重新与生产一致。未列入差异表的已有线上文件保持原样。工作区检查限网页、服务端、Prisma、OpenAPI、前端资源、依赖、构建和正式检查脚本。排除本地个人配置、环境文件、归档、iOS、文档、测试与临时证据。`tsconfig.json` 和 `next-env.d.ts` 始终使用已验证的生产版本。

## 在活跃仓库根目录执行

使用完整 Git 历史和 Python 3。默认离线运行。带 `--live` 的命令使用本机已登录且已关联 SideSeat 的 Vercel CLI，仅发起只读请求。

```sh
python3 -B scripts/verify-production-source.py
python3 -B scripts/verify-production-source.py --live
python3 -B scripts/verify-production-source.py --live --markers --export baseline
```

最后一条会将全部原始文件输出到本仓库 `dist/` 下全新的隔离目录，不修改当前分支和已有目录。离线使用 `--export baseline` 会略去 58 份历史溯源文件。若只比对现有部署，可在有工作区差异时单独导出基线。

工作区变更后，先更新候选表，人工复核所有路径和哈希，再导出。以下操作仍然仅生成本地源文件。

```sh
python3 -B scripts/verify-production-source.py --refresh
git diff -- docs/releases/2026-12-26-source/candidate-delta.tsv
python3 -B scripts/verify-production-source.py --export candidate
```

首次未跟踪的表应直接打开检查。候选导出重复计算并核对工作区差异，有漂移会停止。附加 `--live --markers` 可沿用完整历史来源文件。候选包含先前只在本机审阅的协作编辑和登录布局，另有新增迁移。逐一核实这些项目是否纳入最终版本。特别注意协作迁移 `20261030220000_time_poll_collaboration` 和本轮 `20261226` 迁移。核实生产数据库现状、变更顺序、兼容性与恢复办法后再决定后续操作。脚本没有调用任何迁移或部署命令。
