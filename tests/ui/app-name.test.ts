import { readdirSync, readFileSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { describe, expect, it } from "vitest";
import { APP_NAME } from "@/lib/brand";

const ROOT = resolve(__dirname, "../..");
const SCANNED = ["src", "tests"];
const ALLOWED = new Set([join("src", "lib", "brand.ts")]);
const GENERATED = join("src", "generated");

function occurrences(source: string): string[] {
  return source
    .split("\n")
    .flatMap((line, index) => (line.includes(APP_NAME) ? [`${index + 1}: ${line.trim()}`] : []));
}

function scannedFiles(): string[] {
  return SCANNED.flatMap((dir) =>
    readdirSync(join(ROOT, dir), { recursive: true, encoding: "utf8" })
      .filter((file) => file.endsWith(".ts") || file.endsWith(".tsx"))
      .map((file) => join(dir, file))
      .filter((file) => !file.startsWith(GENERATED + sep) && !ALLOWED.has(file)),
  );
}

describe("the app name lives only in APP_NAME", () => {
  it("scans the source and test folders", () => {
    expect(scannedFiles().length).toBeGreaterThan(50);
  });

  it.each(scannedFiles())("%s", (file) => {
    expect(occurrences(readFileSync(join(ROOT, file), "utf8"))).toEqual([]);
  });
});

describe("occurrences", () => {
  it.each([`Welcome to ${APP_NAME}`, `title: "${APP_NAME}"`])("flags %s", (line) => {
    expect(occurrences(line)).toEqual([`1: ${line}`]);
  });

  it("allows code that reads the name from APP_NAME", () => {
    expect(occurrences("const name = APP_NAME;")).toEqual([]);
  });
});
