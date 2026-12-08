# v0.4.6 发布记录

2026-12-08（Europe/Berlin）。用户授权打包并发布当前支线的 12 月桌面变更，包含 Windows x64 安装版、便携版及验证附件。功能范围和已有 UI、同步与兼容验证见 [12 月更新记录](update-directions-2026-12-07.md)。

构建使用与上版相同的打包范围和锁定依赖，仅更新应用版本。保留实际前端和 MCP 第三方许可。发布前核对应用归档、安装版及便携版的内容，使用保持开启的 Defender 扫描本地安装包，并验证 GitHub 草稿所下载的实际文件。任何检测或未完成验证都会阻止正式发布。

应用和安装包的对应提交、文件摘要、扫描结论与最终发布状态见本机 release/release-manifest-v0.4.6.json 及 [GitHub Release](https://github.com/Leehau-w/Anvilite/releases/tag/v0.4.6)。

## 本地验收

- 完整构建和打包命令通过，72 个文件 / 1064 项应用回归通过。双语界面与原生同步重启的现有验收报告见 12 月更新记录。
- 应用目录、安装版及便携版的本机扫描明确未检出威胁。Defender 平台 4.18.26100.4，引擎 1.1.26100.4，安全情报 1.463.660.0，防病毒和实时防护持续开启。
- 两个安装器提取的应用文件、打包目录及源码构建一致，隔离的打包应用运行与 MCP 10 项通过。没有在本机执行安装程序。

| 附件 | 字节 | SHA256 |
| --- | ---: | --- |
| Anvilite-Setup-0.4.6.exe | 100989429 | 0f461e6ed48bfd6045b70e2220552aa41ce50703dde70b68e73cd30fb967ca70 |
| Anvilite-0.4.6-portable.exe | 100408631 | ea232f6dd082ef98e607dcb78c94280c33fbb6c0581de85054a2f3334202e28b |
| Anvilite-Setup-0.4.6.exe.blockmap | 106023 | 619d3f6cdd3c296e20705ae1b77e1b8ddbcecc4e3c36faceaa6cd2d5d066a0ff |
| security-scan-v0.4.6.json | 2670 | 6552d7e299098c8b6cf4f117bdc59b42362b3694d7648b70bd58ffe8821c4ec5 |
| SHA256SUMS-v0.4.6.txt | 377 | 0ac92f866dbbaed1d8a04deb815588b7212cb307c1c5a2153204985af83d8601 |
