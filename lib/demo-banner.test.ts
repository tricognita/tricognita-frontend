import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { DemoBanner } from "../app/components/DemoBanner";

const render = (mode?: string) => renderToStaticMarkup(createElement(DemoBanner, { mode }));
test("demo banner requires explicit opt-in", () => {
  for (const mode of [undefined, "", "0", "true"]) assert.equal(render(mode), "");
});
test("demo identifies synthetic data and warns against real connections", () => {
  assert.match(render("1"), /aria-label="Demo environment"/);
  assert.match(render("1"), /All data is synthetic/);
  assert.match(render("1"), /without entering credentials/);
});
