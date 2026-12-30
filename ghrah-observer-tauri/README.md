# 桌面宿主与基础环境的独立交付

新 Linux 桌面由系统包管理器安装、升级和卸载。外部启动器仅用于尚未迁移的旧实例和 Windows。接管、预览和出错后的命令见[使用说明](../README.md#已安装桌面的独立更新预览版)。

## Linux 任务栏图标

宿主 0.3.0-alpha.12 在 GTK 初始化前使用 Tauri 的 `identifier` 设置程序名。Wayland 窗口上报 `org.ghrah.observer.desktop`，对应系统包中的 `org.ghrah.observer.desktop.desktop`。KDE 从该入口的 `Icon=ghrah-desktop` 查找图标。修改标识时需同步核对发行仓的入口文件名。

在本目录编译后，可于 Wayland 会话中执行以下检查。测试会短暂显示一个指向空目录的窗口。隐藏验收窗口无法覆盖此路径。

```sh
GHRAH_WAYLAND_HOST="$PWD/target/release/ghrah-observer-tauri" \
  python -m pytest -q tests/test_clients.py::test_wayland_app_id
```

## 桌面顶栏

宿主 0.3.0-alpha.11 配合壳修订 33，点击左上角「九夏」或 Dock 的程序启动器打开开始菜单。可以最小化、最大化或还原九夏，从「更多操作」连接本机实例或在浏览器打开，也可以选择「退出桌面」。拖动顶栏空白处移动主窗口，双击切换最大化，右击打开窗口操作。应用右上角的按钮只操作该应用。

桌面关窗先询问用户。取消或最小化会保留原会话。确认退出后，如果应用报告未保存、仍在写入或无法完成检查，宿主会保留桌面，处理后可再次退出。退出只关闭本机窗口，后台实例仍运行。重新打开桌面前请保存需要保留的内容。

Linux X11 和 KDE Wayland 上，宿主先保留标题栏和菜单，等授权主窗口的 `/desktop` 挂载完成后再隐藏。窗口模式下可拖动边缘及四角调整大小。离开桌面、实例失联或 WebKit 渲染进程异常时恢复系统装饰。若恢复页再次崩溃或无法恢复系统栏，窗口会提供独立的「连接本机实例」和「退出桌面」按钮。重连可打开新桌面，不能找回渲染进程停止前尚未保存的输入。Windows、macOS、其他 Wayland 桌面以及新旧壳与宿主混用时保留原生栏。旧宿主不提供新版退出确认。普通浏览器只显示应用操作。窗口命令仅向当前本机桌面开放，不属于应用宿主 SDK。

## 桌面偏好

宿主 0.3.0-alpha.8 与壳修订 25 支持专注计时与便签。当前本机桌面通过 `desktop_widgets` 按字段更新，宿主按系统用户和实例在应用数据目录 `desktop-widgets-v1` 下独立保存。旧宿主更新桌面偏好不会重写该文件。运行时保存截止时刻，暂停时保存毫秒余量。便签为本地明文，写入时检查长度，写回执不携带正文。组件隐藏或恢复布局只改相应字段，不写入计时或正文。

宿主 0.3.0-alpha.7 与壳修订 19 支持按实例恢复月历。沿用 `desktop_preferences`，分别保存开关 `calendarVisible` 和布局 `calendarLayout`。布局包含横纵位置比例和以 CSS 像素表示的宽、高，松手时一起提交。旧宿主没有小组件存储标记，壳仅临时调整月历，Dock 和壁纸仍使用各自可用的存储。

宿主 0.3.0-alpha.6 为壳修订 17 起的壁纸库提供 `desktop_wallpaper`。本机受信主窗口按图库标识操作，实例分区沿用桌面偏好的规则，存放在应用数据目录的 `wallpapers-v1` 下。切换时校验版本再替换索引。并发修改时保留先写入的一次，另一窗口需重新打开桌面。

壳修订 18 可在预览后导入个人照片。宿主保存适屏 JPEG 副本和缩略图，不接收原文件路径。移走原图后仍可从「我的壁纸」切回，换实例则使用该实例自己的图库。恢复默认只切换背景，移除操作需确认。存储不可用时可以临时切换内置背景。

原生宿主 0.3.0-alpha.5 配合壳修订 14，重开同一具名实例会恢复背景、桌面快捷方式、Dock 显示方式和固定状态。更换端口或安装代不影响恢复。不同系统用户、不同实例和受管桌面分别保存，浏览器里的设置另行保留。

本机受信主窗口使用 `desktop_preferences` 读取或按字段更新。宿主根据启动来源选择应用数据目录下的 `desktop-prefs-v1` 文件，网页不能指定位置或切换实例。只保存显示选项和取消固定的入口名，写入失败保留原文件。旧版壳继续使用自身原有的存储方式。

## 导出制品

在仓库根使用 Python 3.15.2 和 uv。下例导出 Linux 版本。Windows 在相同的锁定工作区使用 `--features windows-bundle --target x86_64-pc-windows-gnu` 编译，平台参数改成 `windows-x86_64`，原生输出目录为 `ghrah-observer-tauri/target/x86_64-pc-windows-gnu/release`。跨平台时务必使用目标平台的原生运行目录。

```sh
cargo build --release --locked --manifest-path ghrah-observer-tauri/Cargo.toml
platform=linux-x86_64
out=dist/desktop-update/$platform
python3.15 -I -B scripts/export_desktop.py update --target tauri --platform "$platform" \
  --part launcher --out "$out/launcher"
python3.15 -I -B scripts/export_desktop.py update --target tauri --platform "$platform" \
  --part host --host ghrah-observer-tauri/target/release --out "$out/host"
python3.15 -I -B scripts/export_desktop.py update --target tauri --platform "$platform" \
  --part base --runtime "$RUNTIME" --tools "$TOOLS" --out "$out/base"
```

`RUNTIME` 指向已核验的 Linux `portable` 或 Windows `runtime`。使用其中的 `bin/`、`python/`、`wheels/`，不带入原发行版的业务包。离线池需覆盖目标运行计划的所有第三方依赖。`TOOLS` 只放已核验的 ghrah-toolchain 和 mei 的两个通用 wheel。导出后保存两个 `part.json` 摘要。归档 Linux 制品时保留相对符号链接和可执行权限。发行方应独立发布可信摘要，不能只依赖同一下载目录内的校验文件。

## 兼容条件

| 对象 | 当前接口与限制 |
| --- | --- |
| 系统组合和 Web 资源 | 由工具链重放 ghrah 组合包。Observer 在已核实的回环地址提供 `/desktop`，编辑器按登记结果加载。运行计划和索引来自发行方 |
| 原生宿主 | `--host-info` 输出版本与接口。宿主版本从 0.3.0-alpha.2 起支持 `--managed`，从 0.3.0-alpha.3 起支持[本机目录选择](../contracts/observer/README.md#选择本机目录)。Windows x64 需要 WebView2，Linux x86_64 使用 WebKitGTK 4.1。由系统提供匹配的 JavaScriptCore、辅助程序和传递依赖。 |
| 文件能力 1 | 通过 `window.__GHRAH_EDITOR__` 和 `editor_open`、`editor_save`、`editor_release` 提供。窗口仅向当前授权页签发文档令牌，导航后失效。接口样本见 [Observer 测试](../ghrah-observer-web/tests/files.test.ts) |
| 基础环境 | 当前固定 CPython 3.15.2。原生解释器、uv、工具组和离线 wheel 池分别计算摘要，作为一个环境并排安装。候选版本为 ghrah-toolchain 0.3.0a7 和 mei 0.1.0a4，支持本地包更新 |
| 原有安装代 | 保留 Windows 虚拟环境引用的 `pyvenv.cfg` 路径和 Linux 解释器链接目标。新安装代用选中的基础环境创建。需保留原整包和引用中的槽位 |

外部启动器在 `state/desktop-update.json` 保存当前选择、未完成操作与历史。每条记录含宿主和环境身份、前后安装代、工具链预览及回执。接管过程中原安装目录保持原样。候选在同一文件系统的 `slots/` 中暂存、重新核验和发布。受控启动器和新整包共用安装锁。旧整包本身不了解接管记录，升级过程中请不要从原快捷方式另开窗口。

工具链以同一操作号管理快照、当前代与最后确认代。新宿主须通过本机 WebView 启动检查，在真实服务就绪后加载授权页面，随后才确认系统代和桌面记录。程序锁定、工具链拒绝恢复或无法确认停机时，保留操作现场。系统代一旦确认，重试恢复只补齐桌面确认。启动器不会覆盖业务数据库。

## Python 字节码

Linux 和 Windows 整包在装好工具链后预编译随包标准库及工具依赖。独立基础环境替换工具 wheel 后也重新生成字节码。使用 CPython 3.15.2 的 checked-hash 模式，打包或解压改变源码时间戳后仍可复用。编译失败时停止导出。生成的文件随程序目录、原生归档或独立基础环境一起登记摘要，不要在封装时删除缓存。

工具链 0.3.0a7 在新建安装代时另行预编译服务依赖。仅更新宿主或复用同一安装代不会改写旧虚拟环境。

## Linux 系统包

Linux 的 `bundle` 动作只向发行仓导出 `portable/` 和 `checksums.json`。发行仓负责生成 DEB、RPM 和 Arch 包及系统菜单。应用直接链接系统 WebKitGTK 4.1 和 GTK 3，缺少库时应通过系统包管理器修复。禁止在桌面目录或宿主更新槽位提供私有浏览器引擎、辅助程序、libmanette 或 woff2。

`update --part host` 仅导出 Linux 宿主程序。旧实例接管时不再挂载旧安装目录中的库。带私有库的历史宿主槽位需要保留作历史回退，不要交给新启动器激活。标有 `system-package` 的安装由系统包管理器维护，不能再用独立宿主覆盖。

此前交付的 Arch 库仍按其实际版本保留原许可和源码材料。新的系统包继续告知系统库用途、许可和替换方法。

## 联合更新回归

运行 `cargo test --locked --manifest-path ghrah-observer-tauri/Cargo.toml` 和 `.venv/bin/python -I -B -m pytest ghrah-observer-tauri/tests -q`。在隔离的 Linux 图形会话中可设置 `GHRAH_DESKTOP_TRANSITION` 指向受信任的 JSON 文件。字段 `app`、`host`、`base`、`plan`、`old_index`、`index` 为绝对路径，`host_sha256` 和 `base_sha256` 是两份清单摘要。确保本机 4112 端口空闲。测试在临时用户目录安装并在首次确认前中断进程。对能验证兼容的两版组合，按原操作号恢复，再以新操作号完成升级。跨版本启动后无法证明数据兼容时指定 `rollback` 为 `manual-after-start`，验证保留新数据与人工处置记录。


## 兼容已有发行组合

只有从旧组合为目标平台准备成员包时才使用 `packaging/prepare_release.py prepare`。发行方通过 `--recipes` 传入与该批次匹配的集中配方目录，其中包含 `subject-project.toml`、`extensions.toml`、`recipe.toml`。目标机的 `assemble` 只消费准备好的归档和发行清单。独立导出宿主、启动器和基础环境无需集中配方。

## 退出与设置恢复

宿主 0.3.0-alpha.10 配合 Web 壳 r30，主动关窗和重新连接前向当前桌面核对保存状态。未保存、处理中、答复超时或无法识别时保留窗口。关闭桌面不停止后台服务。旧壳只支持离页事件检查。升级方可以调用 `window.__ghrahPrepareUpgrade()` 查询当次状态，只有 `ready` 时交接已打开的窗口入口，实际切换前仍须复核。

模型服务或系统设置重新登记后，同一桌面可恢复原窗口布局和模块交接的非敏感草稿。只有相同组件和界面制品能取回草稿。取消恢复、主动退出应用、整页刷新或更换桌面会清空内存记录。写入中断后需手动核对，宿主不重发操作。
