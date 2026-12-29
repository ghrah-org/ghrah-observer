// SPDX-License-Identifier: Apache-2.0
// 先检查容器与像素上限，实际解码仍交给浏览器。
export const maxBytes = 25 * 1024 * 1024;
export const maxPixels = 60_000_000;

function check(width: number, height: number) {
  if (!width || !height) throw Error("invalid");
  if (width * height > maxPixels) throw Error("limit");
}

export function inspectImage(bytes: ArrayBuffer) {
  if (bytes.byteLength > maxBytes) throw Error("limit");
  const v = new DataView(bytes), n = bytes.byteLength;
  const u8 = (p: number) => v.getUint8(p);
  const text = (p: number, size: number) => String.fromCharCode(...new Uint8Array(bytes, p, size));
  if (n < 12) throw Error("invalid");
  if (v.getUint16(0) === 0xffd8 && v.getUint16(n - 2) === 0xffd9) {
    let valid = false;
    for (let i = 2; i + 3 < n;) {
      if (u8(i++) !== 0xff) break;
      while (i < n && u8(i) === 0xff) i++;
      const marker = u8(i++), length = v.getUint16(i);
      if (length < 2 || i + length > n) break;
      if (marker === 0xe2 && text(i + 2, 4) === "MPF\0") throw Error("animated");
      if (marker >= 0xc0 && marker <= 0xc3 && length >= 8) {
        check(v.getUint16(i + 5), v.getUint16(i + 3));
        valid = true;
      }
      if (marker === 0xda && valid) return "image/jpeg";
      i += length;
    }
  }
  if (v.getUint32(0) === 0x89504e47 && v.getUint32(4) === 0x0d0a1a0a && n >= 33 &&
      v.getUint32(8) === 13 && text(12, 4) === "IHDR") {
    check(v.getUint32(16), v.getUint32(20));
    for (let i = 8; i + 12 <= n;) {
      const type = text(i + 4, 4);
      i += 12 + v.getUint32(i);
      if (type === "acTL" || type === "fcTL") throw Error("animated");
      if (type === "IEND" && i === n) return "image/png";
    }
  }
  if (text(0, 4) === "RIFF" && text(8, 4) === "WEBP" && v.getUint32(4, true) + 8 === n) {
    let valid = false;
    for (let i = 12; i + 8 <= n;) {
      const type = text(i, 4), length = v.getUint32(i + 4, true), p = i + 8;
      i = p + length + length % 2;
      if (i > n) throw Error("invalid");
      if (type === "ANIM" || type === "ANMF") throw Error("animated");
      if (type === "VP8X" && length >= 10) {
        if (u8(p) & 2) throw Error("animated");
        const size = (at: number) => 1 + v.getUint16(at, true) + u8(at + 2) * 65536;
        check(size(p + 4), size(p + 7));
      }
      if (type === "VP8 " && length >= 10) {
        check(v.getUint16(p + 6, true) & 16383, v.getUint16(p + 8, true) & 16383);
        valid = true;
      }
      if (type === "VP8L" && length >= 5) {
        const bits = v.getUint32(p + 1, true);
        check(1 + (bits & 16383), 1 + ((bits >>> 14) & 16383));
        valid = true;
      }
    }
    if (valid) return "image/webp";
  }
  throw Error("invalid");
}

export async function decode(src: string) {
  const img = new Image();
  img.src = src;
  await img.decode();
  check(img.naturalWidth, img.naturalHeight);
  return img;
}

function copy(image: HTMLImageElement, bound: number, quality: number) {
  const canvas = document.createElement("canvas");
  const scale = Math.min(1, bound / Math.max(image.naturalWidth, image.naturalHeight));
  canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
  const ctx = canvas.getContext("2d");
  if (!ctx) throw Error("invalid");
  ctx.fillStyle = "#122131";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
  const data = canvas.toDataURL("image/jpeg", quality);
  canvas.width = canvas.height = 0;
  if (!data.startsWith("data:image/jpeg;base64,")) throw Error("invalid");
  return data;
}

export interface Photo { id: string; full: string; thumb: string }

export async function preparePhoto(file: File): Promise<Photo> {
  if (file.size > maxBytes) throw Error("limit");
  const data = await file.arrayBuffer();
  const type = inspectImage(data);
  const src = URL.createObjectURL(new Blob([data], { type }));
  try {
    // HTMLImageElement 按相机方向解码。画布只复制像素，不保留文件名、路径和 EXIF。
    const img = await decode(src);
    const full = copy(img, 3840, 0.9), thumb = copy(img, 400, 0.78);
    const hash = crypto.subtle ? new Uint8Array(await crypto.subtle.digest("SHA-256", data))
      : crypto.getRandomValues(new Uint8Array(32));
    return { id: "photo-" + Array.from(hash, x => x.toString(16).padStart(2, "0")).join(""), full, thumb };
  } finally { URL.revokeObjectURL(src); }
}
