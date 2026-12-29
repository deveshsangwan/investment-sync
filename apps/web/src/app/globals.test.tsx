// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import postcss from "postcss";
import { afterEach, expect, it } from "vitest";
import { PortfolioIllustration } from "@/components/portfolio-illustration";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const stylesheet = readFileSync(
  join(import.meta.dirname, "globals.css"),
  "utf8",
);

// jsdom computes styles but does not evaluate viewport or motion queries.
function activeStyles(...media: string[]) {
  const css = postcss.parse(stylesheet);
  css.walkAtRules("import", (rule) => {
    rule.remove();
  });
  css.walkAtRules("media", (rule) => {
    if (rule.nodes && media.includes(rule.params))
      rule.replaceWith(...rule.nodes);
    else rule.remove();
  });

  return css.toString();
}

afterEach(cleanup);

it("keeps mobile marks and tap targets sized independently of the portfolio summary", () => {
  render(
    <>
      <style>{activeStyles("(max-width: 640px)")}</style>
      <button className="mono-asset">
        <span className="mono-mark">A</span>
      </button>
    </>,
  );

  expect(getComputedStyle(screen.getByText("A")).width).toBe("34px");
  const asset = getComputedStyle(screen.getByRole("button"));
  expect(asset.minHeight).toBe("44px");
  expect(asset.transition).toContain("border-color");
});

it.each(["reduce", "no-preference"])(
  "reveals the chart only with motion enabled (%s)",
  (preference) => {
    const { container } = render(
      <>
        <style>{activeStyles(`(prefers-reduced-motion: ${preference})`)}</style>
        <div className="home-art-scene" data-home-motion="pending">
          <PortfolioIllustration />
        </div>
      </>,
    );
    const scene = container.querySelector<HTMLElement>(".home-art-scene");
    const line = container.querySelector(".portfolio-draw");
    if (!scene || !line) throw new Error("Missing illustration");

    expect(getComputedStyle(line).animation).not.toContain(
      "portfolio-line-reveal",
    );
    scene.dataset.homeMotion = "visible";

    const visible = getComputedStyle(line);
    if (preference === "reduce") {
      expect(visible.animation).not.toContain("portfolio-line-reveal");
      return;
    }

    expect(visible.animation).toContain("portfolio-line-reveal");
    expect(visible.animationDelay).toBe("0.65s");
  },
);
