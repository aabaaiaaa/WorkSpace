import { invoke } from "@tauri-apps/api/core";

const MIME_TO_EXT: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/bmp": "bmp",
};

export interface PasteImageResult {
  path: string;
  filename: string;
}

/**
 * Inspects a ClipboardEvent for image data. If found, sends it to the backend
 * which writes a temp file and returns the path.
 */
export async function tryHandleImagePaste(
  event: ClipboardEvent,
  sessionId: string
): Promise<PasteImageResult | null> {
  const items = event.clipboardData?.items;
  if (!items) return null;

  for (const item of Array.from(items)) {
    if (item.kind !== "file") continue;
    const ext = MIME_TO_EXT[item.type];
    if (!ext) continue;
    const file = item.getAsFile();
    if (!file) continue;
    const bytes = new Uint8Array(await file.arrayBuffer());
    const path: string = await invoke("cache_pasted_image", {
      sessionId,
      bytes: Array.from(bytes),
      ext,
    });
    const filename = path.split(/[\\/]/).pop() ?? path;
    return { path, filename };
  }
  return null;
}
