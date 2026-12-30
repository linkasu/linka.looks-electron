import { expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  cleanupE2EContext,
  createE2EContext,
  devServerUrl,
  firstTestWindow,
  launchTestElectron
} from "./helpers";

type GamepadFixture = {
  samples: number;
  events: Array<{ code: string; repeat: boolean }>;
  pad: {
    id: string;
    index: number;
    connected: boolean;
    mapping: string;
    timestamp: number;
    axes: number[];
    buttons: Array<{ value: number; pressed: boolean; touched: boolean }>;
  };
};

test("Windows settings capture SDK joystick input and restore mappings after restart", async () => {
  test.skip(process.platform !== "win32", "Desktop regression is owned by Windows CI");
  test.setTimeout(60000);
  const context = createE2EContext();
  let app: ElectronApplication | undefined;
  const config = () => JSON.parse(readFileSync(join(context.userDataDir, "config.json"), "utf8"));
  try {
    app = await launchTestElectron(context);
    let page = await firstTestWindow(app);
    await page.addInitScript(() => {
      const fixture: GamepadFixture = {
        samples: 0,
        events: [],
        pad: {
          id: "owned-joystick-bindings",
          index: 0,
          connected: true,
          mapping: "standard",
          timestamp: 0,
          axes: [0, 0, 0],
          buttons: Array.from({ length: 4 }, () => ({
            value: 0,
            pressed: false,
            touched: false
          }))
        }
      };
      Reflect.set(window, "__joystickBindingFixture", fixture);
      Object.defineProperty(navigator, "getGamepads", {
        configurable: true,
        value: () => {
          fixture.samples++;
          return [fixture.pad];
        }
      });
      document.addEventListener("joystick-keydown", (event) => {
        if (event instanceof KeyboardEvent) {
          fixture.events.push({ code: event.code, repeat: event.repeat });
        }
      });
    });
    await page.goto(`${devServerUrl}/#/settings`);
    await page.getByText("Назначить клавиши и кнопки джойстика", { exact: true }).click();
    const joystickActivation = page.getByRole("checkbox", { name: "Активация джойстиком" });
    await joystickActivation.uncheck();
    await expect(joystickActivation).not.toBeChecked();
    await expect.poll(() => config().button_joystickActivation).toBe(false);
    const disabledSample = await page.evaluate(
      () => (Reflect.get(window, "__joystickBindingFixture") as GamepadFixture).samples
    );
    await expect
      .poll(
        () =>
          page.evaluate(
            () => (Reflect.get(window, "__joystickBindingFixture") as GamepadFixture).samples
          ),
        { message: "The actual SDK must poll the owned neutral Gamepad provider" }
      )
      .toBeGreaterThan(disabledSample + 1);

    const up = bindingCard(page, "Вверх");
    await up.locator(".assign-key").click();
    await expect(up.getByRole("status")).toContainText("Ожидание");
    await page.evaluate(() => {
      const fixture = Reflect.get(window, "__joystickBindingFixture") as GamepadFixture;
      fixture.pad.axes[2] = 0.8;
    });
    await expect
      .poll(() => observedCodes(page), {
        message: "SDK input must be observed before judging the axis capture handler"
      })
      .toEqual(["joyaxis2+"]);
    await expect(
      up.getByRole("button", { name: "Удалить назначение joyaxis2+", exact: true })
    ).toBeVisible();
    await expect(up.getByRole("status")).toHaveCount(0);
    await expect.poll(() => config().keyMapping_up).toContain("joyaxis2+");

    const neutralSample = await page.evaluate(() => {
      const fixture = Reflect.get(window, "__joystickBindingFixture") as GamepadFixture;
      fixture.pad.axes[2] = 0;
      return fixture.samples;
    });
    await expect
      .poll(() =>
        page.evaluate(
          () => (Reflect.get(window, "__joystickBindingFixture") as GamepadFixture).samples
        )
      )
      .toBeGreaterThan(neutralSample + 1);
    const enter = bindingCard(page, "Выбрать");
    await enter.locator(".assign-key").click();
    await expect(enter.getByRole("status")).toContainText("Ожидание");
    await page.evaluate(() => {
      const fixture = Reflect.get(window, "__joystickBindingFixture") as GamepadFixture;
      fixture.pad.buttons[3] = { value: 1, pressed: true, touched: true };
    });
    await expect
      .poll(() => observedCodes(page), {
        message: "SDK input must be observed before judging the button capture handler"
      })
      .toEqual(["joyaxis2+", "joy3"]);
    await expect(
      enter.getByRole("button", { name: "Удалить назначение joy3", exact: true })
    ).toBeVisible();
    await expect(enter.getByRole("status")).toHaveCount(0);
    await expect.poll(() => config().keyMapping_enter).toContain("joy3");
    const saved = config();
    expect(saved.keyMapping_up.filter((code: string) => code === "joyaxis2+")).toHaveLength(1);
    expect(saved.keyMapping_enter.filter((code: string) => code === "joy3")).toHaveLength(1);
    expect(saved.button_joystickActivation).toBe(false);
    await page.screenshot({ path: test.info().outputPath("joystick-bindings.png"), timeout: 5000 });

    await app.close();
    app = undefined;
    app = await launchTestElectron(context);
    page = await firstTestWindow(app);
    await page.goto(`${devServerUrl}/#/settings`);
    await page.getByText("Назначить клавиши и кнопки джойстика", { exact: true }).click();
    await expect(
      bindingCard(page, "Вверх").getByRole("button", {
        name: "Удалить назначение joyaxis2+",
        exact: true
      })
    ).toBeVisible();
    await expect(
      bindingCard(page, "Выбрать").getByRole("button", {
        name: "Удалить назначение joy3",
        exact: true
      })
    ).toBeVisible();
    expect(config().keyMapping_up).toEqual(saved.keyMapping_up);
    expect(config().keyMapping_enter).toEqual(saved.keyMapping_enter);
    await expect(page.getByRole("checkbox", { name: "Активация джойстиком" })).not.toBeChecked();
  } finally {
    try {
      await app?.close();
    } finally {
      cleanupE2EContext(context);
    }
  }
});

function bindingCard(page: Page, title: string) {
  return page
    .locator(".v-card")
    .filter({ has: page.getByText(title, { exact: true }) })
    .last();
}

function observedCodes(page: Page) {
  return page.evaluate(() =>
    (Reflect.get(window, "__joystickBindingFixture") as GamepadFixture).events.map(
      (event) => event.code
    )
  );
}
