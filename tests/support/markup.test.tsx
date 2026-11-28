import { Suspense, type ReactNode } from "react";
import { describe, expect, it } from "vitest";
import { byTag, find, renderMarkup, renderServerMarkup, textOf } from "./markup";

async function Delayed({ text }: { text: string }) {
  await new Promise((resolve) => setTimeout(resolve, 5));
  return <p>{text}</p>;
}

async function Outer() {
  await Promise.resolve();
  return (
    <Suspense fallback={<i>inner fallback</i>}>
      <Delayed text="inner" />
    </Suspense>
  );
}

async function Refused(): Promise<never> {
  await Promise.resolve();
  throw Object.assign(new Error("NEXT_HTTP_ERROR_FALLBACK;404"), { digest: "NEXT_HTTP_ERROR_FALLBACK;404" });
}

function tree(content: ReactNode) {
  return (
    <div>
      <h1>outside</h1>
      <Suspense fallback={<i>fallback</i>}>{content}</Suspense>
    </div>
  );
}

describe("renderMarkup", () => {
  it("shows the fallback of a boundary with a pending async component", () => {
    const root = renderMarkup(tree(<Delayed text="content" />));
    expect(textOf(find(root, byTag("h1"))!)).toBe("outside");
    expect(textOf(root)).toContain("fallback");
    expect(textOf(root)).not.toContain("content");
  });
});

describe("renderServerMarkup", () => {
  it("awaits nested async components in every boundary", async () => {
    const root = await renderServerMarkup(tree(<Outer />));
    expect(textOf(root)).toBe("outsideinner");
  });

  it("rejects with an error thrown inside a boundary", async () => {
    await expect(renderServerMarkup(tree(<Refused />))).rejects.toMatchObject({
      digest: "NEXT_HTTP_ERROR_FALLBACK;404",
    });
  });
});
