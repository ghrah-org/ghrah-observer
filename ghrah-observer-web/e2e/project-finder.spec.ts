import { expect, test } from "@playwright/test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { root, start } from "./observer-runtime.ts";

test("项目查找支持中文与大小写过滤、分页续载、已归档与当前标记、键盘切换及退出焦点恢复", async ({ page, request }) => {
  test.setTimeout(90000);
  const directory = await mkdtemp(join(tmpdir(), "ghrah-project-finder-"));
  let runtime: Awaited<ReturnType<typeof start>> | undefined;
  try {
    const sample = await readFile(join(root, "examples/subject-project.toml"), "utf8");
    const manifest = join(directory, "test.toml");
    await writeFile(
      manifest,
      sample.replaceAll("../ghrah-", `${root}ghrah-`)
        .replace('".ghrah-data/subject-project"', JSON.stringify(join(directory, "subject-data"))),
    );
    runtime = await start(manifest, join(directory, "control.sock"));
    const url = runtime.url;

    const call = async (action: string, data: Record<string, unknown> = {}) => {
      const response = await request.post(`${url}/api/subject/project/${action}`, { data });
      expect(response.ok(), await response.text()).toBeTruthy();
      return response.json();
    };

    const specs = [
      { key: "dup-1", name: "同名制造项目", description: "一号装配产线工艺核对" },
      { key: "dup-2", name: "同名制造项目", description: "二号检测产线质量追溯" },
      { key: "en", name: "AlphaEngine", description: "几何求解器核心" },
      { key: "arc", name: "历史夹具库", description: "旧版工装归档记录", archive: true },
      ...Array.from({ length: 18 }, (_, index) => ({
        key: `batch-${index + 1}`,
        name: `常规项目-${String(index + 1).padStart(2, "0")}`,
        description: `常规批次说明 ${index + 1}`,
      })),
    ];

    for (const item of specs) {
      const created = await call("project-create", {
        request_id: item.key, name: item.name, description: item.description,
      });
      if ("archive" in item && item.archive) {
        await call("project-archive", {
          project_id: created.project_id, expected_revision: created.revision,
        });
      }
    }

    const firstPage = await call("project-list", { cursor: null, include_archived: true });
    expect(firstPage.items).toHaveLength(20);
    expect(firstPage.next_cursor).not.toBeNull();
    const secondPage = await call("project-list", {
      cursor: firstPage.next_cursor, include_archived: true,
    });
    expect(secondPage.items.length).toBeGreaterThan(0);

    const firstTarget = firstPage.items.find((item: { archived: boolean }) => !item.archived) ?? firstPage.items[0];
    const secondPageTarget = secondPage.items.find((item: { archived: boolean }) => !item.archived) ?? secondPage.items[0];
    await call("project-update", {
      project_id: secondPageTarget.project_id,
      expected_revision: secondPageTarget.revision,
      name: secondPageTarget.name,
      description: "分页末端专属标识词",
    });

    await page.goto(url);
    const rail = page.getByRole("navigation", { name: "项目列表" });
    const trigger = rail.getByRole("button", { name: "查找项目" });
    await rail.getByRole("button", { name: firstTarget.name }).first().click();

    await trigger.click();
    const finder = page.getByRole("dialog", { name: "查找项目" });
    const search = finder.getByRole("searchbox", { name: "搜索项目" });
    await expect(finder).toBeVisible();
    await expect(search).toBeFocused();

    await expect(finder.getByText("当前项目", { exact: true })).toBeVisible();

    await search.fill("分页末端专属标识词");
    await expect(finder.getByRole("status")).toContainText("当前已加载项目中未找到匹配项");
    const moreButton = finder.getByRole("button", { name: "加载更多项目" });
    await expect(moreButton).toBeVisible();
    await moreButton.click();
    await expect(finder.getByRole("button", { name: new RegExp(secondPageTarget.name) })).toBeVisible();

    await search.fill("不存在的检索关键词XYZ");
    await expect(finder.getByRole("status")).toHaveText("已检索全部项目，未找到匹配项。");
    await expect(moreButton).toHaveCount(0);

    await search.fill("归档记录");
    const archivedOption = finder.getByRole("button", { name: /历史夹具库/ });
    await expect(archivedOption).toContainText("已归档");

    await search.fill("alphaengine");
    await expect(finder.getByRole("button", { name: /AlphaEngine/ })).toBeVisible();

    await search.fill("同名制造项目");
    const matches = finder.getByRole("list", { name: "匹配项目" }).getByRole("button");
    await expect(matches).toHaveCount(2);
    await search.press("ArrowDown");
    const secondName = (await matches.nth(1).locator(".project-finder-description").textContent())?.trim() ?? "";
    await search.press("Enter");
    await expect(finder).toBeHidden();
    await expect(trigger).toBeFocused();

    await page.getByRole("navigation", { name: "项目管理视图" }).getByRole("button", { name: "项目设置" }).click();
    await expect(page.getByRole("textbox", { name: "项目描述" })).toHaveValue(secondName);

    await page.emulateMedia({ colorScheme: "dark" });
    await page.setViewportSize({ width: 390, height: 570 });
    await trigger.click();
    await expect(finder).toBeVisible();
    await expect(finder).toBeInViewport();
    await page.keyboard.press("Escape");
    await expect(finder).toBeHidden();
    await expect(trigger).toBeFocused();
    await expect(page.getByRole("textbox", { name: "项目描述" })).toHaveValue(secondName);
  } finally {
    await runtime?.stop();
    await rm(directory, { recursive: true, force: true });
  }
});
