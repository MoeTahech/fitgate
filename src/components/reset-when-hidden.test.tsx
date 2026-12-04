import { describe, expect, it } from "vitest";
import { renderMarkup, type MarkupNode } from "../../tests/support/markup";
import { ResetWhenHidden } from "./reset-when-hidden";

type Shape = string | { tag: string; attrs: Record<string, string>; children: Shape[] };

/** The rendered tree without parent links, so two renders compare structurally. */
function shape(node: MarkupNode): Shape {
  return typeof node === "string" ? node : { tag: node.tag, attrs: node.attrs, children: node.children.map(shape) };
}

describe("ResetWhenHidden", () => {
  it("renders its children without adding markup", () => {
    const content = (
      <form>
        <input name="email" />
        <p role="status">Sent</p>
      </form>
    );
    expect(shape(renderMarkup(<ResetWhenHidden>{content}</ResetWhenHidden>))).toEqual(shape(renderMarkup(content)));
  });

  it("renders several children in order without adding markup", () => {
    const children = [<h1 key="title">Title</h1>, <input key="email" name="email" />];
    expect(shape(renderMarkup(<ResetWhenHidden>{children}</ResetWhenHidden>))).toEqual(shape(renderMarkup(<>{children}</>)));
  });
});
