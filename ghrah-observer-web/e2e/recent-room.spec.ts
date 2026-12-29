import { expect, test } from "@playwright/test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { start, writeAgentconfManifest } from "./observer-runtime.ts";

test("项目侧栏按项目隔离继续上次对话，刷新与翻页保留记录，已归档对象不可继续", async ({ page, request }) => {
  test.setTimeout(90000);
  const directory = await mkdtemp(join(tmpdir(), "ghrah-recent-room-"));
  let runtime: Awaited<ReturnType<typeof start>> | undefined;
  try {
    const manifest = await writeAgentconfManifest(directory, join(directory, "config.db"));
    runtime = await start(manifest, join(directory, "control.sock"));
    const url = runtime.url;

    const call = async (action: string, data: Record<string, unknown> = {}) => {
      const response = await request.post(`${url}/api/subject/project/${action}`, { data });
      expect(response.ok(), await response.text()).toBeTruthy();
      return response.json();
    };

    const projectA = await call("project-create", { request_id: "proj-a", name: "甲研发项目" });
    const roomA1 = await call("room-create", {
      request_id: "room-a1", project_id: projectA.project_id, name: "甲需求讨论",
    });
    const roomA2 = await call("room-create", {
      request_id: "room-a2", project_id: projectA.project_id, name: "甲架构评审",
    });

    const projectB = await call("project-create", { request_id: "proj-b", name: "乙制造项目" });
    const roomB1 = await call("room-create", {
      request_id: "room-b1", project_id: projectB.project_id, name: "乙工艺复盘",
    });

    const projectC = await call("project-create", { request_id: "proj-c", name: "丙多会话项目" });
    for (let index = 1; index <= 22; index += 1) {
      await call("room-create", {
        request_id: `room-c-${index}`,
        project_id: projectC.project_id,
        name: `丙会话-${String(index).padStart(2, "0")}`,
      });
    }
    const cPage1 = await call("room-list", {
      project_id: projectC.project_id, cursor: null, include_archived: true,
    });
    expect(cPage1.next_cursor).not.toBeNull();
    const cPage2 = await call("room-list", {
      project_id: projectC.project_id, cursor: cPage1.next_cursor, include_archived: true,
    });
    const cPage2Room = cPage2.items[0];

    await page.goto(url);
    await page.evaluate(() => {
      localStorage.setItem("ghrah.subject.recent-rooms.v1", "{corrupted-json");
    });
    await page.reload();

    const rail = page.getByRole("navigation", { name: "项目列表" });
    const roomNav = page.getByRole("region", { name: "Room 导航" });
    const views = page.getByRole("navigation", { name: "项目管理视图" });
    const resumeButton = roomNav.getByRole("button", { name: "继续上次对话", exact: true });

    await rail.getByRole("button", { name: "甲研发项目", exact: true }).click();
    await expect(resumeButton).toHaveCount(0);

    await roomNav.locator(".room-list-row").filter({ hasText: "甲架构评审" }).click();
    await expect(page).toHaveURL(new RegExp(`room=${roomA2.room_id}`));
    await expect(resumeButton).toHaveCount(0);

    await rail.getByRole("button", { name: "乙制造项目", exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`project=${projectA.project_id}&room=${roomA2.room_id}`));
    await expect(resumeButton).toHaveCount(0);

    await roomNav.locator(".room-list-row").filter({ hasText: "乙工艺复盘" }).click();
    await expect(page).toHaveURL(new RegExp(`project=${projectB.project_id}&room=${roomB1.room_id}`));
    await views.getByRole("button", { name: "项目设置" }).click();
    await expect(resumeButton).toBeVisible();

    await rail.getByRole("button", { name: "甲研发项目", exact: true }).click();
    await expect(resumeButton).toBeVisible();
    await resumeButton.click();
    await expect(page).toHaveURL(new RegExp(`project=${projectA.project_id}&room=${roomA2.room_id}`));
    await expect(page.getByRole("tab", { name: /甲架构评审/ })).toHaveCount(1);
    await expect(resumeButton).toHaveCount(0);

    await views.getByRole("button", { name: "项目设置" }).click();
    await page.getByRole("button", { name: /关闭标签 甲架构评审/ }).click();
    await page.reload();
    await expect(page.getByRole("region", { name: "项目详情" })
      .getByRole("heading", { name: "甲研发项目" })).toBeVisible();
    await expect(resumeButton).toBeVisible();
    await resumeButton.click();
    await expect(page).toHaveURL(new RegExp(`project=${projectA.project_id}&room=${roomA2.room_id}`));

    await page.goto(`${url}?project=${projectC.project_id}&room=${cPage2Room.room_id}`);
    await expect(rail.getByRole("button", { name: "丙多会话项目", exact: true }))
      .toHaveAttribute("aria-pressed", "true");
    await views.getByRole("button", { name: "项目设置" }).click();
    await page.getByRole("button", { name: new RegExp(`关闭标签 ${cPage2Room.name}`) }).click();
    await page.reload();
    await expect(resumeButton).toHaveCount(0);
    const savedBeforeMore = await page.evaluate(() =>
      JSON.parse(localStorage.getItem("ghrah.subject.recent-rooms.v1") ?? "{}"));
    expect(savedBeforeMore[projectC.project_id]).toBe(cPage2Room.room_id);
    await roomNav.getByRole("button", { name: "加载更多" }).click();
    await expect(resumeButton).toBeVisible();
    await resumeButton.click();
    await expect(page).toHaveURL(new RegExp(`project=${projectC.project_id}&room=${cPage2Room.room_id}`));

    await rail.getByRole("button", { name: "乙制造项目", exact: true }).click();
    await expect(resumeButton).toBeVisible();
    await call("room-archive", {
      project_id: projectB.project_id, room_id: roomB1.room_id, expected_revision: roomB1.revision,
    });
    await rail.getByRole("button", { name: "乙制造项目", exact: true }).click();
    await expect(resumeButton).toHaveCount(0);

    await rail.getByRole("button", { name: "甲研发项目", exact: true }).click();
    await roomNav.locator(".room-list-row").filter({ hasText: "甲需求讨论" }).click();
    await views.getByRole("button", { name: "项目设置" }).click();
    await expect(resumeButton).toBeVisible();
    await page.getByRole("region", { name: "危险区域" }).getByRole("button", { name: "归档项目" }).click();
    await expect(page.getByRole("region", { name: "危险区域" })
      .getByRole("button", { name: "恢复项目" })).toBeVisible();
    await expect(resumeButton).toHaveCount(0);
    expect(roomA1.room_id).toBeTruthy();
  } finally {
    await runtime?.stop();
    await rm(directory, { recursive: true, force: true });
  }
});
