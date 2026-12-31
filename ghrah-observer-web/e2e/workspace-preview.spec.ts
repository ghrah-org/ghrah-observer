import { expect, test } from "@playwright/test";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { root, start } from "./observer-runtime.ts";

function minimalPng(): Buffer {
  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    crcTable[n] = c >>> 0;
  }
  const crc32 = (buf: Buffer) => {
    let crc = 0xffffffff;
    for (const byte of buf) crc = crcTable[(crc ^ byte) & 0xff]! ^ (crc >>> 8);
    return (crc ^ 0xffffffff) >>> 0;
  };
  const chunk = (tag: string, data: Buffer) => {
    const type = Buffer.from(tag, "ascii");
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const body = Buffer.concat([type, data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body), 0);
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0]);
  const idat = deflateSync(Buffer.from([0, 0x22, 0x88, 0xff]));
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", idat),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

test("Workspace 授权目录支持只读浏览、文本与图像预览，拦截越界符号链接并在项目归档后保持只读可读", async ({
  page, request,
}) => {
  test.setTimeout(90000);
  const dir = await mkdtemp(join(tmpdir(), "ghrah-ws-preview-"));
  let runtime: Awaited<ReturnType<typeof start>> | undefined;
  try {
    const outside = join(dir, "outside.txt");
    await writeFile(outside, "外部机密文本");
    const shared = join(dir, "shared");
    const sub = join(shared, "docs");
    const privateB = join(shared, "private-b");
    await mkdir(sub, { recursive: true });
    await mkdir(privateB, { recursive: true });
    await writeFile(join(sub, "guide.md"), "# 工艺规范\n只读内容验证");
    await writeFile(join(sub, "icon.svg"), "<svg><script>window.__xss=1</script></svg>");
    await writeFile(join(sub, "pixel.png"), minimalPng());
    await writeFile(join(shared, "data.bin"), Buffer.from([0, 1, 2, 255, 254]));
    await writeFile(join(privateB, "secret.txt"), "他项目独占内容");
    await symlink(outside, join(shared, "escape.txt"));

    const sample = await readFile(join(root, "examples/subject-project.toml"), "utf8");
    const manifest = join(dir, "test.toml");
    await writeFile(
      manifest,
      sample.replaceAll("../ghrah-", `${root}ghrah-`)
        .replace('".ghrah-data/subject-project"', JSON.stringify(join(dir, "subject-data"))),
    );
    runtime = await start(manifest, join(dir, "control.sock"));
    const url = runtime.url;

    const call = async (action: string, data: Record<string, unknown>) => {
      const response = await request.post(`${url}/api/subject/project/${action}`, { data });
      return { ok: response.ok(), status: response.status(), json: await response.json() };
    };

    const projA = (await call("project-create", { request_id: "pa", name: "预览项目甲" })).json;
    const projB = (await call("project-create", { request_id: "pb", name: "隔离项目乙" })).json;
    const wsA = (await call("workspace-attach", {
      request_id: "wa", project_id: projA.project_id, expected_revision: 0, name: "主代码库", path: shared,
    })).json;
    const wsB = (await call("workspace-attach", {
      request_id: "wb", project_id: projB.project_id, expected_revision: 0, name: "乙私有目录", path: privateB,
    })).json;

    const traversal = await call("workspace-file-preview", {
      project_id: projA.project_id, workspace_id: wsA.workspace_id, path: "../outside.txt",
    });
    expect(traversal.ok).toBe(false);
    expect(traversal.json.error).toBe("ACCESS_DENIED");

    const symlinkProbe = await call("workspace-file-preview", {
      project_id: projA.project_id, workspace_id: wsA.workspace_id, path: "escape.txt",
    });
    expect(symlinkProbe.ok).toBe(false);
    expect(symlinkProbe.json.error).toBe("ACCESS_DENIED");

    const privateProbe = await call("workspace-file-preview", {
      project_id: projA.project_id, workspace_id: wsA.workspace_id, path: "private-b/secret.txt",
    });
    expect(privateProbe.ok).toBe(false);
    expect(privateProbe.json.error).toBe("ACCESS_DENIED");

    const crossProject = await call("workspace-file-preview", {
      project_id: projA.project_id, workspace_id: wsB.workspace_id, path: "secret.txt",
    });
    expect(crossProject.ok).toBe(false);
    expect(crossProject.json.error).toBe("NOT_FOUND");

    await page.goto(url);
    await page.getByRole("navigation", { name: "项目列表" })
      .getByRole("button", { name: "预览项目甲", exact: true }).click();
    await page.getByRole("navigation", { name: "项目管理视图" })
      .getByRole("button", { name: "Workspace 管理" }).click();

    const panel = page.getByRole("region", { name: "Workspace 管理" });
    await panel.getByRole("button", { name: "浏览文件" }).click();

    const browser = panel.getByRole("region", { name: "Workspace 文件预览" });
    const listPane = browser.getByRole("region", { name: "目录内容" });
    const previewPane = browser.getByRole("region", { name: "文件内容预览" });

    await expect(listPane.getByRole("button", { name: /docs/ })).toBeVisible();
    await expect(listPane.getByRole("button", { name: /data\.bin/ })).toBeVisible();
    await expect(listPane.getByRole("button", { name: /escape\.txt/ })).toHaveCount(0);
    await expect(listPane.getByRole("button", { name: /private-b/ })).toHaveCount(0);

    await listPane.getByRole("button", { name: /data\.bin/ }).click();
    await expect(previewPane).toContainText("二进制格式");

    await listPane.getByRole("button", { name: /docs/ }).click();
    await listPane.getByRole("button", { name: /guide\.md/ }).click();
    await expect(previewPane.locator("code")).toContainText("只读内容验证");

    await listPane.getByRole("button", { name: /icon\.svg/ }).click();
    await expect(previewPane.locator("code")).toContainText("<script>");
    expect(await page.evaluate(() => (window as unknown as { __xss?: number }).__xss)).toBeUndefined();

    await listPane.getByRole("button", { name: /pixel\.png/ }).click();
    const img = previewPane.getByRole("img", { name: "pixel.png" });
    await expect(img).toBeVisible();
    await expect.poll(() => img.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBe(1);

    await browser.getByRole("button", { name: "上级目录" }).click();
    await expect(listPane.getByRole("button", { name: /data\.bin/ })).toBeVisible();

    const archived = await call("project-archive", {
      project_id: projA.project_id, expected_revision: projA.revision,
    });
    expect(archived.ok).toBe(true);
    await page.reload();
    await expect(panel.getByRole("button", { name: "解除关联" })).toHaveCount(0);
    await panel.getByRole("button", { name: "浏览文件" }).click();
    await listPane.getByRole("button", { name: /docs/ }).click();
    await listPane.getByRole("button", { name: /guide\.md/ }).click();
    await expect(previewPane.locator("code")).toContainText("只读内容验证");
  } finally {
    await runtime?.stop();
    await rm(dir, { recursive: true, force: true });
  }
});
