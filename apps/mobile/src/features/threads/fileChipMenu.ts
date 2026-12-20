import { formatFilePathForClipboard } from "@t3tools/client-runtime/media-actions";
import { fileBasename } from "@t3tools/shared/path";
import type { ThreadId } from "@t3tools/contracts";
import { resolveMarkdownLinkPresentation } from "../../lib/markdownLinks";
import type { MarkdownFileContextMenu } from "../../native/SelectableMarkdownText.types";
import { hostPreviewMimeTypeFromExtension } from "@t3tools/shared/filePreview";
import { mSource, msg } from "gt-react-native";

import type { MessageResolver } from "../../i18n/messages";

import {
  isAbsolutePath,
  resolveFileLinkPath,
  resolveWorkspaceFilePath,
  resolveWorkspaceRelativeFilePath,
} from "../files/filePath";

export interface FileChipTarget {
  readonly fullPath?: string;
  readonly relativePath?: string;
  readonly directory?: true;
}

export function fileChipClipboardPath(
  target: FileChipTarget,
  action: "copy-full-path" | "copy-relative-path",
): string | undefined {
  const path = action === "copy-full-path" ? target.fullPath : target.relativePath;
  return path === undefined ? undefined : formatFilePathForClipboard(path, target.fullPath);
}

export function resolveFileChipTarget(
  href: string,
  workspaceRoot: string | null | undefined,
  homeDirectory?: string,
): FileChipTarget | null {
  const presentation = resolveMarkdownLinkPresentation(href);
  if (presentation.kind !== "file") return null;
  const path = resolveFileLinkPath(workspaceRoot, presentation.path, homeDirectory);
  if (path === null) return null;
  const relativePath = resolveWorkspaceRelativeFilePath(workspaceRoot, path);
  const fullPath = isAbsolutePath(path)
    ? path
    : workspaceRoot && relativePath
      ? resolveWorkspaceFilePath(workspaceRoot, relativePath)
      : undefined;
  if (!fullPath && !relativePath) return null;
  return {
    ...(fullPath ? { fullPath } : {}),
    ...(relativePath ? { relativePath } : {}),
    ...(/[\\/]$/.test(presentation.path) ? { directory: true as const } : {}),
  };
}

function downloadablePath(target: FileChipTarget) {
  const path = target.fullPath ?? target.relativePath;
  // Folders and app bundles are directories, which the host cannot serve as one file.
  return !path || target.directory || path.endsWith(".app") ? null : path;
}

function previewMimeType(name: string) {
  const dot = name.lastIndexOf(".");
  return dot < 0 ? null : hostPreviewMimeTypeFromExtension(name.slice(dot));
}

/** Use literal resolved paths so encoded filename characters are not decoded twice. */
export function fileChipShareSource(target: FileChipTarget, threadId: ThreadId) {
  const path = downloadablePath(target);
  if (!path) return null;
  const name = fileBasename(path);
  return {
    name,
    mimeType: previewMimeType(name) ?? "application/octet-stream",
    // Download disposition lets the host serve types it would not preview inline.
    resource: { _tag: "media-file" as const, threadId, path, disposition: "attachment" as const },
  };
}

export function fileChipMenu(
  target: FileChipTarget,
  canReadFiles: boolean,
  resolve: MessageResolver = mSource,
  resolveLibraryKind?: (mimeType: string) => "image" | "video" | null,
): MarkdownFileContextMenu {
  const path = canReadFiles ? downloadablePath(target) : null;
  const mimeType = path ? previewMimeType(fileBasename(path)) : null;
  const libraryKind = mimeType ? (resolveLibraryKind?.(mimeType) ?? null) : null;
  return {
    title: target.fullPath ?? target.relativePath ?? "",
    actions: [
      ...(target.fullPath ? [{ id: "copy-full-path", title: resolve(msg("Copy full path")) }] : []),
      ...(target.relativePath
        ? [{ id: "copy-relative-path", title: resolve(msg("Copy relative path")) }]
        : []),
      { id: "open-file", title: resolve(msg("Open in file viewer")) },
      ...(libraryKind !== null
        ? [
            {
              id: "save-to-library",
              title:
                libraryKind === "video" ? resolve(msg("Save video")) : resolve(msg("Save image")),
            },
          ]
        : []),
      ...(path
        ? [
            {
              id: "save",
              title:
                libraryKind !== null
                  ? resolve(msg({ context: "verb, opens the system share sheet" })`Share`)
                  : resolve(msg("Save or share")),
            },
          ]
        : []),
    ],
  };
}
