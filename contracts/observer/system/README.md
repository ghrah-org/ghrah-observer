# Observer 系统包

后端提供登记、同源 HTTP 和桌面会话。Web 壳提供桌面、普通页、Vue 运行时和默认主题。两包可以分别构建。运行时由发行版把壳与主题挂到后端，应用按[发布接口和宿主契约](../README.md)登记。

| 包 | 版本和修订 | 直接依赖 | 安装内容 |
| --- | --- | --- | --- |
| [ghrah-observer-backend](../../../ghrah-observer-backend/ghrah/recipe.toml) | 0.1.0-alpha.0 / 12 | ghrah-kernel 0.1.0-alpha.0，最低修订 4 | wheel 0.1.0a0、[服务声明](../../../ghrah-observer-backend/observer.toml) |
| [ghrah-observer](../../../ghrah/observer-web.toml) | 0.3.0-alpha.0 / 19 | ghrah-observer-backend 0.1.0-alpha.0，最低修订 12 | `shell` 导出四个基础文件、六对壁纸与缩略图、清单及许可，`style` 导出 theme.css 和 tokens.json |

壳修订 19 可以在「桌面设置 → 桌面小组件」开启月历。点击箭头翻月，点「今天」返回本月。拖动月份移动，拖动任一底角调整大小。键盘用户可聚焦月份或底角，用方向键逐次调整 16 像素，按住 Shift 调整 32 像素。Esc 取消当前拖动。在设置中可分别恢复位置和尺寸，关闭月历会保留布局。

浏览器按同源保存开关、相对位置和尺寸。月历会避开快捷方式和 Dock，窗口变窄时临时缩小。原生桌面使用[宿主 0.3.0-alpha.7](../../../ghrah-observer-tauri/README.md#桌面偏好)在同一实例恢复布局，旧宿主仅在当前页生效。月历使用本机日期，不读取日程。

壳修订 18 在「我的壁纸」中增加个人照片。选择不超过 25 MiB 和 6000 万像素的静态 JPEG、PNG 或 WebP，预览后点「设为壁纸」才会保存。相同文件改名后再次导入会复用已有副本。移除当前照片会回到默认图，不会删除原件。个人图库不经过后端，也不会给应用或 Agent 授予文件权限。浏览器按当前配置和同源地址保存，清除站点数据或关闭隐私窗口会移除图库。同源页面共享这一存储范围。原生图库需使用宿主 0.3.0-alpha.6。

壳修订 17 在桌面设置中提供六张离线壁纸，首次使用显示蓝境，已有背景选择继续有效。每张图可分别选择铺满或完整显示。恢复默认不会重置 Dock。后端修订 12 仅按发行清单提供内置图片、来源和许可。浏览器在同源 IndexedDB 中保存选择，原生桌面使用[宿主 0.3.0-alpha.6](../../../ghrah-observer-tauri/README.md#桌面偏好)的实例存储。旧宿主只在当前页面切换背景。

后端修订 10 和壳修订 7 支持[本机目录选择](../README.md#选择本机目录)。升级壳后再启用对应的组合配置。

壳修订 14 支持保存 Dock 自动收起、紧凑模式、桌面快捷方式、应用固定状态和内置背景。浏览器在当前配置的同源站点存储中保存，清除站点数据会移除设置。旧标签页中的两个 Dock 开关只在新设置缺项时迁移。运行中的应用仍临时显示在 Dock 中，退出应用不会改变固定状态。

原生桌面需配合[宿主 0.3.0-alpha.5](../../../ghrah-observer-tauri/README.md#桌面偏好)才能跨端口恢复。旧宿主保留当前标签页的 Dock 设置。存储不可用时仍可调整当前桌面，设置页会说明保存失败。

壳修订 10 支持宿主 SDK 0.4.0 的可选桌面和会话接口。修订 11 可配合 Linux 原生宿主 0.3.0-alpha.4 使用[融合顶栏](../../../ghrah-observer-tauri/README.md#桌面顶栏)。两项均可独立降级。

壳修订 8 支持自动收起 Dock。修订 9 支持拖动标题栏到屏幕两侧并排、拖到四角分区、拖到顶部最大化。按 Esc 可取消拖动或缩放，拖离边缘可恢复自由窗口。

从后端修订 9 起，能力版本不符（`ABILITY_VERSION_MISMATCH`）与授权修订过期（`REVISION_CONFLICT`）都返回 HTTP 409。客户端应保留草稿、刷新现状并由用户重新确认。错误码和提供方的执行效果仍分别返回。

## 从干净检出离线构建

在 Linux x86_64 使用 CPython 3.15.2、uv、mei 和 Bubblewrap。准备后端的[构建约束](../../../ghrah-observer-backend/uv-build-constraints.txt)对应的 uv 缓存，把 Kernel 修订 5 交付的 wheel 路径赋给 `KERNEL_WHEEL`，把[运行依赖锁](runtime-linux-x86_64.txt)对应的本地 wheel 目录赋给 `WHEELS`。构建 Web 壳时备好 Node 26、pnpm 12 和[独立锁](../../../ghrah-observer-web/pnpm-lock.yaml)对应的离线缓存。以下命令从源码仓根执行，输出目录必须尚未创建。

```sh
python3.15 -I -B contracts/observer/system/deliver.py \
  --kernel-wheel "$KERNEL_WHEEL" --wheelhouse "$WHEELS" --out dist/observer
(cd dist/observer && sha256sum -c SHA256SUMS)
```

加 `--only backend` 可省去 Node、pnpm 和 Web 源码。使用 `--only web --out dist/shell` 可省去 Kernel wheel、后端、uv 缓存和运行依赖目录。试构建须显式传入 `--development`。也可以只用 mei 执行其中一份配方。

```sh
mei recipe build ghrah-observer-backend --out dist/backend-build
mei recipe build ghrah/observer-web.toml --out dist/web-build
```

后端的输入都在自身目录。Web 配方位于壳与主题的共同上级，仅读取配方所列的两个子目录文件和 `tsconfig.web.json`。主题生成器只用 Node 内置模块。两者均无需根级依赖锁、共享 node_modules、应用源码或示例服务定义。独立构建只接受后端自己的服务声明。

交付脚本检查 mei 回读记录、文件表、依赖、导出和来源提交。在独立环境中用锁定的依赖安装 Kernel 和后端，验证发布接口与服务声明。交付目录含系统包、构建记录、`receipt.json` 和 `SHA256SUMS`。交付后端时另附 wheel、服务声明和运行依赖锁。同名 wheel 按系统包的修订及摘要识别。

## 用安装代联验

[空桌面清单](minimal.toml)只组合四包。发行方将 Kernel 修订 5、服务管理器修订 14 和本仓两个系统包装入空根，按清单生成测试组合，再从本地软件源复装。也可选用包含这两个包的主版安装代。将 `GENERATION` 指向可信的临时安装代目录，保证本机测试端口空闲。先按[独立仓说明](../../../README.md)准备 Web 依赖和 Chromium。

```sh
node ghrah-observer-web/check-installed.mts "$GENERATION" dist/observer/receipt.json
```

浏览器验收器仅用于可信测试批次，会启动安装代中的程序。它先比对两包摘要和八个安装文件，再核验页面、静态资源、目录、桌面设置与正常停机。换成完整 ghrah 测试安装代时还会检查旧应用和浏览器读写副本。两种组合都使用一次性数据目录。

| 组合 | 预期 |
| --- | --- |
| 空桌面与显式空应用表 | 目录为空，桌面设置无标签，编辑器入口不存在 |
| 主版按需选入 `text-editor` | 无包时没有入口，选入时仅显示一个入口。浏览器缺少原生文件接口时可以选取文件并下载副本 |
| 旧 Subject 与管理器修订 6 | 旧应用缺少启动声明，安装预检拒绝，须配套切换 |
| 最低宿主版本高于 1 或缺必需能力的应用 | 隐藏且不加载。仅缺可选能力的应用可以降级运行 |
| Web 壳修订 6 与后端修订 7 | 依赖求解拒绝 |
| 旧 Web 壳修订 4 与新后端 | 旧壳无法识别新应用清单。旧包只声明最低修订，发行锁需阻止这种混装 |

升级时配套选择两包。需要退回时同时恢复旧 Web 壳修订 5 与后端修订 7，同时移除独立应用投影，沿用实例数据和应用配置。系统包不包含实例数据、原生宿主或独立的编辑器包。
