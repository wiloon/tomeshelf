import { expect, type Locator } from "@playwright/test";

export async function controlContrast(
  control: Locator,
  colors?: { foreground: string; background: string },
) {
  return control.evaluate((element, colors) => {
    const style = getComputedStyle(element);
    const luminance = (color: string) => {
      // Canvas resolves CSS colours (including oklch) into sRGB bytes.
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 1;
      const context = canvas.getContext("2d");
      if (!context) throw new Error("No canvas context");
      context.fillStyle = color;
      context.fillRect(0, 0, 1, 1);
      const channels = [...context.getImageData(0, 0, 1, 1).data]
        .slice(0, 3)
        .map((byte) => {
          const value = byte / 255;
          return value <= 0.04045
            ? value / 12.92
            : ((value + 0.055) / 1.055) ** 2.4;
        });
      return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
    };
    const fg = luminance(colors?.foreground ?? style.color);
    let background = colors?.background ?? style.backgroundColor;
    for (
      let parent = element.parentElement;
      background === "rgba(0, 0, 0, 0)" && parent;
      parent = parent.parentElement
    ) {
      background = getComputedStyle(parent).backgroundColor;
    }
    const bg = luminance(background);
    return (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05);
  }, colors);
}

export async function expectQuietControl(control: Locator) {
  await control.page().mouse.move(0, 0);
  await expect(control).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await expect(control).toHaveCSS("border-top-width", "0px");
  await expect(control).toHaveCSS("text-decoration-line", "none");
  const box = (await control.boundingBox())!;
  expect(box.height).toBeGreaterThanOrEqual(44);
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(
    control.page().viewportSize()!.width,
  );
  await control.hover();
  if (await control.isDisabled()) {
    await expect(control).toHaveCSS("opacity", "0.5");
    await expect(control).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    return;
  }
  await expect(control).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  expect(await controlContrast(control)).toBeGreaterThanOrEqual(4.5);
  const hover = await control.evaluate(
    (el) => getComputedStyle(el).backgroundColor,
  );
  await control.page().mouse.down();
  await expect(control).not.toHaveCSS("background-color", hover);
  expect(await controlContrast(control)).toBeGreaterThanOrEqual(4.5);
  await control.page().mouse.move(0, 0);
  await control.page().mouse.up();
  expect(await controlContrast(control)).toBeGreaterThanOrEqual(4.5);
  await control.focus();
  await control.page().keyboard.press("Tab");
  await control.page().keyboard.press("Shift+Tab");
  await expect(control).toBeFocused();
  await expect(control).toHaveCSS("outline-style", "solid");
  await expect(control).toHaveCSS("outline-width", "2px");
}
