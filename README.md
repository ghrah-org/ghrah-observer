# ghrah-observer

Observer 提供 ghrah 的普通页面和桌面。后端接收获准服务发布的界面，Web 壳按登记结果加载应用。桌面设置随壳提供，编辑器等应用由发行组合选装。浏览器可以单独访问服务，Tauri 宿主为桌面应用提供经用户授权的文件操作。

## 交付物

| 用途 | 入口 |
| --- | --- |
| 发布界面、编译应用 | [Python 发布客户端和 TypeScript 宿主类型](contracts/observer/README.md) |
| 提供后端、Web 壳、Vue 运行时和默认主题 | [两个系统包的构建和验收](contracts/observer/system/README.md) |
| 连到已安装实例、导出桌面更新 | [Tauri 宿主、启动器和基础环境](ghrah-observer-tauri/README.md) |

## 从独立检出开始

在 Linux x86_64 上准备 uv、CPython 3.15.2、Node 26、pnpm 12、mei 和 Bubblewrap。使用已核验的 Kernel wheel 和[依赖锁](contracts/observer/system/runtime-linux-x86_64.txt)对应的 wheel 目录。将它们的绝对路径分别赋给 `KERNEL_WHEEL` 和 `WHEELS`，预先准备构建工具与依赖缓存。正式制包从干净的 Git 提交运行，使用新的输出目录。

```sh
export UV_OFFLINE=1 UV_PYTHON_DOWNLOADS=never
python3.15 -I -B contracts/observer/build.py dist/sdk
python3.15 -I -B contracts/observer/system/deliver.py \
  --kernel-wheel "$KERNEL_WHEEL" --wheelhouse "$WHEELS" --out dist/observer
(cd dist/sdk && sha256sum -c SHA256SUMS)
(cd dist/observer && sha256sum -c SHA256SUMS)
```

开发时将交付的后端 wheel 安装到本仓虚拟环境。后端测试会核对安装包内的服务声明。主题和 Web 壳各自使用独立的依赖锁。

```sh
uv venv --python 3.15.2 .venv
uv pip install --no-index --find-links "$WHEELS" --require-hashes \
  -r contracts/observer/system/runtime-linux-x86_64.txt
uv pip install --no-deps "$KERNEL_WHEEL" dist/observer/*.whl
uv pip install pytest==9.2.0 pytest-asyncio==1.4.1.post1
uv pip check
.venv/bin/python -I -B -m pytest ghrah-observer-backend/tests -q -W error
for module in ghrah-web-style ghrah-observer-web; do
  pnpm --dir "$module" install --offline --frozen-lockfile --ignore-scripts
  pnpm --dir "$module" run build
  pnpm --dir "$module" run test:unit
done
```

按[接口验收说明](contracts/observer/README.md)从归档编译最小应用。将 `OBSERVER_SAMPLE_JS` 指向生成的 `demo.js`，备好 Playwright 对应的 Chromium 后可运行以下独立场景。

```sh
pnpm --dir ghrah-observer-web exec playwright test page-recovery native.spec --workers=1
```

使用可信的主版临时安装代进行联验时，把 `GENERATION` 设为其中含 `runtime-plan.json` 和 `env/` 的目录。不要指向正在使用的实例。首条命令也适用于空桌面。

```sh
node ghrah-observer-web/check-installed.mts "$GENERATION" dist/observer/receipt.json
GHRAH_CHAIN_ACCEPTANCE_GENERATION="$GENERATION" \
  pnpm --dir ghrah-observer-web exec playwright test creation-recovery project-actionchain-disclosure
```

## 已安装桌面的独立更新（预览版）

已有 Linux x86_64 或 Windows x64 整包的用户可以使用独立启动器。原安装目录和 `state` 必须保留。启动器不改旧快捷方式。完成接管后，使用新入口的 `open` 命令启动，使用 `stop` 停机。旧快捷方式仍会打开旧宿主。

新 Linux 系统包统一通过系统包管理器更新，无需接管。以下步骤用于旧实例和 Windows。启动器、宿主和基础环境分别交付。请从可信发行记录单独核对启动器、两个 `part.json` 的 SHA-256 和目标运行计划。示例中的 `APP` 是原安装目录，`OLD` 和 `NEW` 是可信本地索引目录，`PLAN` 是目标 `runtime-plan.json`。在普通用户图形会话中执行。Windows 使用同目录下的 `desktop-update.cmd`，参数顺序与 Linux 一致。

```sh
./desktop-update "$APP" preview --host host "$HOST_SHA256" --base base "$BASE_SHA256" \
  --plan "$PLAN" --index "$OLD" --index "$NEW"
# 核对变更、磁盘空间、停机及回退条件，保存文档并关闭窗口后再执行
./desktop-update "$APP" apply --saved --operation desk-01 \
  --host host "$HOST_SHA256" --base base "$BASE_SHA256" \
  --plan "$PLAN" --index "$OLD" --index "$NEW"
./desktop-update "$APP" open
```

只升级宿主时仅传 `--host 目录 摘要`。原版宿主只能使用随包解释器，首次切换基础环境时须已有支持接管的宿主，或同时提供 `--host`。之后可单独指定 `--base 目录 摘要`。应用更新只需指定 `--plan` 和索引。可用原代的计划先接管，再单独升级应用。每次新操作使用新操作号。没有保存好文档时，停留在预览即可。

中断后执行 `./desktop-update "$APP" status` 查看 `pending` 和历史回执。确认窗口已关闭后执行 `./desktop-update "$APP" recover --saved --operation desk-01`。恢复会核对系统代，保留当前用户数据。工具链已经确认时补齐桌面确认。显示 `manual` 时请保留两代、原程序、快照和回执，先检查数据兼容性。不要卸载原解释器或删除 `slots`。详情见[工具包导出与兼容条件](ghrah-observer-tauri/README.md)。

## 许可与署名

内置壁纸选自 Fedora [30](https://github.com/fedoradesign/backgrounds/blob/v30.1.2/Attribution-Extras) 和 [31](https://github.com/fedoradesign/backgrounds/blob/v31.0.4/Attribution-Extras) 的扩展图库，六张作品均为 [CC0 1.0](LICENSES/CC0-1.0.txt)。[清单](ghrah-observer-web/src/wallpapers/wallpapers.json)逐项列出作者、原作、授权记录和摘要。使用 FFmpeg 的 Lanczos 缩放和 libwebp 编码，将原始 JPEG 等比生成为宽 3840 和 400 像素的两份 WebP，质量参数分别为 86 和 78。构建在本机核对副本摘要，无需下载。

本仓项目源码采用 [Apache-2.0](LICENSE)。[REUSE.toml](REUSE.toml) 沿用原仓的版权声明，文件头和相邻 `.license` 文件中的明确标注优先。外部依赖和随附材料各自保留上游许可。

迁仓时的 Git 作者署名包括 chenxya、AndrewY。完整贡献记录见 `git log`。此处按历史记录致谢，版权归各自权利人所有。

原生宿主图标由[生成脚本](ghrah-observer-tauri/packaging/icons.mjs)从[启动页](ghrah-observer-tauri/startup/index.html)中的 SVG 生成。更新图标时同步核对原稿和三个输出文件。

Dock 启动器为原创图标。桌面设置采用 [Fluent UI System Color Icons](https://github.com/microsoft/fluentui-system-icons)。[图标清单与 MIT 许可](ghrah-observer-web/src/desktop/icons/Fluent-MIT.txt)随 `style.css` 交付。
