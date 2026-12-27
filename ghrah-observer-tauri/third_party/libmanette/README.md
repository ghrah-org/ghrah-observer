<!-- SPDX-FileCopyrightText: 2026 chenxya <chenxya@ghrah.org> -->
<!-- SPDX-License-Identifier: Apache-2.0 -->

# libmanette 的使用、许可与源码

这里保留旧版 Linux 宿主随附的 WebKitGTK 所用的 libmanette 0.2.13 源码与许可。当前 Linux 系统包使用系统 WebKitGTK，不打包此目录。该库及其使用受 GNU 宽通用公共许可证第 2.1 版或任何后续版本（LGPL-2.1-or-later）约束。源码归档内的 COPYING 是许可全文。保留上游的免责条款和每个文件的原始署名。

- Copyright (C) 2017, 2018 Adrien Plazas <kekun.plazas@laposte.net>
- Copyright (C) 2024, 2025 Alice Mikhaylenko <alicem@gnome.org>

库内的 src/gamecontrollerdb 由上游筛选、调整字段并整理排序。ghrah 原样提供。前 255 条来自 [SDL](https://github.com/SDL-mirror/SDL/blob/master/src/joystick/SDL_gamecontrollerdb.h)，后 694 条与 [SDL_GameControllerDB 的 Linux 数据](https://github.com/gabomdq/SDL_GameControllerDB/tree/38fc811c715365e963a6942092cae147eddddc90)一致。两组各自适用 zlib 条款，原始版权和许可分别见 [SDL.txt](SDL.txt) 和 [SDL_GameControllerDB.txt](SDL_GameControllerDB.txt)。

## 取得和构建源码

同目录的 [libmanette-0.2.13.tar.xz](libmanette-0.2.13.tar.xz) 是完整的离线源码，包含映射表和 Meson 构建、安装及测试脚本。xz 解压后的 tar 与 [Arch 0.2.13-2 配方](https://gitlab.archlinux.org/archlinux/packaging/packages/libmanette/-/blob/0.2.13-2/PKGBUILD)锁定的归档一致。上游为 [GNOME 0.2.13](https://gitlab.gnome.org/GNOME/libmanette/-/tree/0.2.13) 的提交 `990f8797da563b32f15f56d5f297d9963aa59d9c`。配方未应用源码补丁，ghrah 未修改库。归档内没有顶层目录，请解压到新目录。

安装 C 编译器、Meson、Ninja、GLib 开发工具和 GUdev、libevdev、hidapi-hidraw 开发包后，可在有写权限的空目录中执行下列命令。将 SRC 指向本文件所在目录。示例只复建共享库及测试。

```sh
xz -dc "$SRC/libmanette-0.2.13.tar.xz" | sha256sum
# 应为 7ffa3e62bc27b2d140e15646a92ca9602303ec42ec2f2ac4c3901112062ee0d8
mkdir libmanette
tar -xJf "$SRC/libmanette-0.2.13.tar.xz" -C libmanette
meson setup --wrap-mode=nodownload build libmanette -Dintrospection=false -Dvapi=false -Ddemos=false
meson compile -C build
meson test -C build
```

## 使用自行修改的兼容库

可按上述许可修改库供自己使用，并对相关修改进行调试。请保留原安装和已校验的宿主文件。在构建目录的上一级执行下列命令之一，单次指定包含兼容 libmanette-0.2.so.0 的可信目录。APP 为原桌面的绝对安装路径，LAUNCHER 为受管启动器的绝对路径。系统提供的 WebKitGTK 可能采用不同的手柄支持方式。

```sh
LD_LIBRARY_PATH="$PWD/build/src" "$LAUNCHER" "$APP" open
LD_LIBRARY_PATH="$PWD/build/src" "$APP/ghrah-desktop"
```
