# SCTranslationData-zh

偶像大师闪耀色彩（THE iDOLM@STER SHINY COLORS）新一代结构化中文汉化资源仓库，承接并清洗整理自社区仓库 [`ShinyGroup/SCTranslationData`](https://github.com/ShinyGroup/SCTranslationData)，为 [**ShinyColors-zh**](https://github.com/Yiyiko/ShinyColors-zh) 网页版汉化插件与 [**SC Translation Studio**](https://github.com/Yiyiko/SCTranslationStudio) 可视化译者工作台提供统一数据源。

> **版权与致谢声明**：
> - 所有历史社区人工译文均完整保留原作者署名，版权归原译者与 ShinyGroup 社区所有。
> - 录制包含他人译文的剧情视频发布至公开平台前，请先征得对应译者同意。

---

## 目录结构

| 目录 | 说明 | 优先级 |
|---|---|---|
| `data/` | **人工译文主库**（完全兼容老仓库目录布局：`story/`、`type-text/`、`etc/`、`image/`、`picture/` 及顶层词典表） | 1（最高） |
| `ai/` | **AI 兜底补译层**（与人工译文物理分离；一旦对应剧情有了人工译文，构建时自动退让） | 2（兜底） |
| `templates/story/` | **未译剧情原文模板库**（11,000+ 段标准空白 CSV，供译者一键导出直接开翻） | 参考原文 |
| `meta/` | **机器可读索引与归属保护账本**（`manifest.json`、`catalog-status.json`、`ownership.json`，由 CI 自动维护） | 索引元数据 |
| `packages/lint-core/` | 共享 CSV 解析、规范化命名与 `lint` 规则库 | 工具代码 |

---

## 译者投稿与防删改机制

推荐使用桌面端工具 [**SC Translation Studio**](https://github.com/Yiyiko/SCTranslationStudio) 登录 GitHub 一键检索、导出原文、重命名校验并投稿：

1. **GitHub Contribution 留名**：所有投稿均以译者本人 GitHub 账号提交 Commit 并发起 PR，合入后自动计入本仓库 Contributors 列表与个人主页贡献图。
2. **双层防删改保护**：
   - `main` 分支开启保护，严禁直接推送或删除文件。
   - **未译剧情 / 纯 AI 剧情**提交人工译文并通过规范检验后，云端 `Submission Gatekeeper` 机器人自动合入并登记归属。
   - **本人已上传译文**支持随时自助更新；**他人译文**受归属账本严格保护，无法被他人删除或覆写。
   - **老仓库历史部分漏译剧情**支持仅补齐空白行并追加联合署名；若需整篇重译历史人工译文，则自动进入仓库管理员复核队列。
