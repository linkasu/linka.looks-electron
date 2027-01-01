import { expect, test } from "@playwright/test";
import {
  cleanupE2EContext,
  createE2EContext,
  devServerUrl,
  firstTestWindow,
  launchTestElectron
} from "./helpers";

test("calibration keeps Done and all four targets accessible across native window sizes", async () => {
  const context = createE2EContext();
  const app = await launchTestElectron(context);
  try {
    const page = await firstTestWindow(app);
    const initialSize = await app.evaluate(({ BrowserWindow }) => {
      const { width, height } = BrowserWindow.getAllWindows()[0].getContentBounds();
      return { width, height };
    });
    await page.goto(`${devServerUrl}/#/calibration`);
    await expect(page).toHaveURL(/#\/calibration$/);
    const done = page.getByRole("button", { name: "Готово", exact: true });
    const targets = [1, 2, 3, 4].map((index) =>
      page.getByRole("button", { name: `Проверочная мишень ${index}`, exact: true })
    );
    const measure = () =>
      done.evaluate((done) => {
        const content = done.closest(".content")!;
        const corner = content.querySelector(".corner")!;
        const area = corner.getBoundingClientRect();
        const footer = document.querySelector(".footer")!.getBoundingClientRect();
        const targets = Array.from(corner.querySelectorAll("button"));
        const doneRect = done.getBoundingClientRect();
        const targetRects = targets.map((target) => target.getBoundingClientRect());
        const buttons = [done, ...targets];
        const rects = [doneRect, ...targetRects];
        const numericRect = (rect: DOMRect) => ({
          x: rect.x,
          y: rect.y,
          width: rect.width,
          height: rect.height,
          top: rect.top,
          right: rect.right,
          bottom: rect.bottom,
          left: rect.left
        });
        return {
          flags: {
            squareArea:
              area.width > 0 && area.height > 0 && Math.abs(area.width - area.height) <= 1,
            squareTargets: targetRects.every((rect) => Math.abs(rect.width - rect.height) <= 1),
            aboveFooter:
              Math.abs(area.bottom - (innerHeight - 40)) <= 1 &&
              area.bottom <= footer.top + 1 &&
              rects.every((rect) => rect.bottom <= footer.top + 1),
            inViewport: rects.every(
              (rect) =>
                rect.width > 0 &&
                rect.height > 0 &&
                rect.left >= 0 &&
                rect.top >= 0 &&
                rect.right <= innerWidth &&
                rect.bottom <= innerHeight
            ),
            centersHit: buttons.every((button, index) => {
              const rect = rects[index];
              return button.contains(
                document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)
              );
            }),
            noOverlap: targetRects.every(
              (rect) =>
                rect.right <= doneRect.left ||
                rect.left >= doneRect.right ||
                rect.bottom <= doneRect.top ||
                rect.top >= doneRect.bottom
            )
          },
          metrics: {
            viewport: { width: innerWidth, height: innerHeight },
            content: numericRect(content.getBoundingClientRect()),
            corner: numericRect(area),
            footer: numericRect(footer),
            buttons: rects.map(numericRect)
          }
        };
      });

    for (const [index, size] of [
      initialSize,
      { width: 800, height: 600 },
      { width: 640, height: 480 }
    ].entries()) {
      let lastSnapshot: Awaited<ReturnType<typeof measure>> | undefined;
      try {
        if (index > 0) {
          await app.evaluate(({ BrowserWindow }, size) => {
            const window = BrowserWindow.getAllWindows()[0];
            window.unmaximize();
            window.setContentSize(size.width, size.height);
          }, size);
        }
        await expect
          .poll(async () => ({
            content: await app.evaluate(({ BrowserWindow }) => {
              const { width, height } = BrowserWindow.getAllWindows()[0].getContentBounds();
              return { width, height };
            }),
            renderer: await page.evaluate(() => ({ width: innerWidth, height: innerHeight }))
          }))
          .toEqual({ content: size, renderer: size });
        await done.scrollIntoViewIfNeeded();
        for (const button of [done, ...targets]) await expect(button).toBeVisible();
        await expect
          .poll(async () => {
            lastSnapshot = await measure();
            return lastSnapshot.flags;
          })
          .toEqual({
            squareArea: true,
            squareTargets: true,
            aboveFooter: true,
            inViewport: true,
            centersHit: true,
            noOverlap: true
          });
        if (index === 1) {
          await page.screenshot({
            path: test.info().outputPath("calibration-800x600.png"),
            timeout: 2000,
            animations: "disabled"
          });
        }
      } finally {
        console.log(
          "CALIBRATION_LAYOUT_METRICS",
          JSON.stringify({ size, metrics: lastSnapshot?.metrics ?? "unavailable" })
        );
      }
    }

    await done.click();
    await expect(page).toHaveURL(/#\/(?:%C2%A7|§)$/);
    await expect(page.locator(".root")).toBeVisible();
  } finally {
    await app.close();
    cleanupE2EContext(context);
  }
});
