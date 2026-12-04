import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { byAttr, find, renderMarkup } from "../../tests/support/markup";
import { ResetWhenHidden } from "./reset-when-hidden";

const content = (
  <form>
    <input name="email" />
    <p role="status">Sent</p>
  </form>
);

describe("ResetWhenHidden", () => {
  it("renders its children without adding markup", () => {
    expect(renderToStaticMarkup(<ResetWhenHidden>{content}</ResetWhenHidden>)).toBe(renderToStaticMarkup(content));
  });

  it("renders several children in order", () => {
    const root = renderMarkup(
      <ResetWhenHidden>
        <h1>Title</h1>
        <input name="email" />
      </ResetWhenHidden>,
    );
    expect(root.children.map((child) => (typeof child === "string" ? child : child.tag))).toEqual(["h1", "input"]);
    expect(find(root, byAttr("name", "email"))).toBeDefined();
  });
});
