import { ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { fileChipMenu, fileChipShareSource, resolveFileChipTarget } from "./fileChipMenu";

describe("resolveFileChipTarget", () => {
  it("resolves a workspace-relative link to both paths", () => {
    expect(resolveFileChipTarget("src/app.ts:12", "/repo")).toEqual({
      fullPath: "/repo/src/app.ts",
      relativePath: "src/app.ts",
    });
  });
});

describe("file chip downloads", () => {
  const threadId = ThreadId.make("thread-1");

  it.each([
    [
      "/tmp/maria-counter/maria-counter-final.mp4",
      "/tmp/maria-counter/maria-counter-final.mp4",
      "video/mp4",
    ],
  ])("offers a host download for %s", (href, path, mimeType) => {
    const target = resolveFileChipTarget(href, "/repo")!;
    expect(fileChipMenu(target, true).actions).toContainEqual({
      id: "save",
      title: "Save or share",
    });
    expect(fileChipMenu(target, true, undefined, () => "video").actions).toEqual(
      expect.arrayContaining([
        { id: "save-to-library", title: "Save video" },
        { id: "save", title: "Share" },
      ]),
    );
    expect(fileChipShareSource(target, threadId)).toEqual({
      name: path.split("/").at(-1),
      mimeType,
      resource: { _tag: "media-file", threadId, path, disposition: "attachment" },
    });
  });

  it.each([
    ["src/app.ts", "/repo/src/app.ts"],
    ["/tmp/archive.7z", "/tmp/archive.7z"],
    ["/tmp/clip.mp4.txt", "/tmp/clip.mp4.txt"],
    ["/tmp/Makefile", "/tmp/Makefile"],
  ])("offers a generic download for %s", (href, path) => {
    const target = resolveFileChipTarget(href, "/repo")!;
    expect(fileChipMenu(target, true).actions).toContainEqual({
      id: "save",
      title: "Save or share",
    });
    expect(fileChipShareSource(target, threadId)).toEqual({
      name: path.split("/").at(-1),
      mimeType: "application/octet-stream",
      resource: { _tag: "media-file", threadId, path, disposition: "attachment" },
    });
  });

  it.each(["src/", "/tmp/build/", "/Applications/Foo.app"])(
    "offers no download for the directory %s",
    (href) => {
      const target = resolveFileChipTarget(href, "/repo")!;
      expect(fileChipMenu(target, true).actions).not.toContainEqual({
        id: "save",
        title: "Save or share",
      });
      expect(fileChipShareSource(target, threadId)).toBeNull();
    },
  );

  it("offers no download without filesystem read access", () => {
    const target = resolveFileChipTarget("src/app.ts", "/repo")!;
    expect(fileChipMenu(target, false).actions).not.toContainEqual({
      id: "save",
      title: "Save or share",
    });
  });
});
