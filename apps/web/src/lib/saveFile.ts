export function saveBlobAsFile(blob: Blob, fileName: string): void {
  // Blob downloads keep desktop's custom app scheme from navigating to an external browser.
  const downloadUrl = URL.createObjectURL(blob);
  // Scheduled before the click so the URL is revoked even if the click throws.
  setTimeout(() => URL.revokeObjectURL(downloadUrl), 30_000);
  const anchor = document.createElement("a");
  anchor.href = downloadUrl;
  anchor.download = fileName;
  anchor.click();
}

export async function saveFileFromUrl(url: string, fileName: string): Promise<void> {
  const response = await fetch(url);
  if (!response.ok) throw new Error("The file could not be loaded. Try again.");
  saveBlobAsFile(await response.blob(), fileName);
}
