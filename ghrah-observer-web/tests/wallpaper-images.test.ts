// SPDX-License-Identifier: Apache-2.0
import { test } from "node:test";
import assert from "node:assert/strict";
import { inspectImage, maxBytes } from "../src/desktop/wallpaper-images.ts";

test("先按文件内容和像素数检查，再交给浏览器解码", () => {
  assert.throws(() => inspectImage(new ArrayBuffer(maxBytes + 1)), /limit/);
  assert.throws(() => inspectImage(new TextEncoder().encode("<svg></svg>").buffer), /invalid/);
  const png = new ArrayBuffer(45), view = new DataView(png);
  for (const [index, word] of [0x89504e47, 0x0d0a1a0a, 13, 0x49484452, 10000, 6000].entries()) {
    view.setUint32(index * 4, word);
  }
  view.setUint32(37, 0x49454e44);
  assert.equal(inspectImage(png), "image/png");
  view.setUint32(20, 6001);
  assert.throws(() => inspectImage(png), /limit/);
  view.setUint32(20, 6000);
  view.setUint32(37, 0x6163544c);
  assert.throws(() => inspectImage(png), /animated/);
  const webp = new TextEncoder().encode("RIFFxxxxWEBPVP8Xxxxx0000000000");
  const header = new DataView(webp.buffer);
  header.setUint32(4, webp.length - 8, true);
  header.setUint32(16, 10, true);
  webp[20] = 2;
  assert.throws(() => inspectImage(webp.buffer), /animated/);
  const jpeg = Uint8Array.of(255,216,255,192,0,8,8,255,255,255,255,3,255,217);
  assert.throws(() => inspectImage(jpeg.buffer), /limit/);
});
