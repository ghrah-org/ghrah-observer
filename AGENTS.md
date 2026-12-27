# ghrah-observer 开发约定

- Observer 维护者在本仓 `main` 或其派生分支维护桌面、普通页面、发布接口和 Tauri 宿主。`migration/observer` 保留历史导入点。原 monorepo 副本和旧交付工作树均已冻结，不再回写。
- `contracts/observer/` 维护发布客户端、宿主类型归档、契约样本和交付脚本。`ghrah-observer-backend/` 维护登记、路由、会话、服务声明和[后端配方](ghrah-observer-backend/ghrah/recipe.toml)。发布客户端复用后端的发布实现。
- `ghrah-observer-web/` 与 `ghrah-web-style/` 通过[壳配方](ghrah/observer-web.toml)交付。保留系统包 ID `ghrah-observer`、`ghrah-observer-backend` 和服务 ID `observer`。由组合方选择应用，验证登记、标签、选区借还、能力协商和降级行为。勿把应用源码或私有数据带入壳。
- `ghrah-observer-tauri/`、`observer-desktop.toml`、`scripts/export_desktop.py` 维护宿主、文件授权、更新入口和原生导出。工具链维护实例事务和快照。发行仓选择锁定输入并组织整包、升级和渠道发布。不要在本仓复制发行清单或修改原实例。
- Python 使用 uv 和 CPython 3.15，公开函数带类型和中文说明。生产文件上限 600 行，测试文件上限 800 行。Web 使用严格 TypeScript、Node 26 和 pnpm 12。文档和提交描述用中文，提交遵循 Conventional Commits。
- 按 [README](README.md) 从干净检出构建，核对摘要、安装态与浏览器行为。运行 `ruff check .`、`ruff format --check .`。宿主改动另按[原生交付说明](ghrah-observer-tauri/README.md)检查 Cargo 锁、平台制品及隔离实例。不要发布同版本同修订但内容不同的系统包。
- 独立测试只依赖本仓、公开制品与工具缓存。需要复核旧组合时，可将 `OBSERVER_INTEGRATION_ROOT` 指向锁定的旧源码检出，再跑后端、壳及主题测试，增加旧服务定义、三条上传路由、应用导入和样式检查。其余依赖完整源码布局的历史浏览器场景在原组合中复验。

## 版权与 SPDX

- 按 [README](README.md#许可与署名) 保留原署名。新增源码优先在文件头写明真实的 `SPDX-FileCopyrightText` 和 `SPDX-License-Identifier`。不能写注释时用相邻的 `.license` 文件或 [REUSE.toml](REUSE.toml) 中的明确路径。不要从 Git 作者名推定版权归属。
- 引入或更新外部材料时核对出处、版本、许可、版权和适用的 NOTICE。保留上游声明，避免套用项目默认署名。同步核对包清单及 [LICENSE](LICENSE) 与 [标准许可副本](LICENSES/Apache-2.0.txt)，在仓库根运行 `reuse lint`。
