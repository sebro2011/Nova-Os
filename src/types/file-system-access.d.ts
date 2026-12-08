/**
 * Minimal File System Access API surface that TypeScript's DOM lib does not
 * ship. Everything here is a faithful subset of the spec: availability is
 * always feature-detected at runtime (`window.showDirectoryPicker`,
 * handle.values()) before use — nothing in this file makes the API real.
 */

interface FileSystemHandle {
  queryPermission(descriptor?: { mode?: 'read' | 'readwrite' }): Promise<PermissionState>;
  requestPermission(descriptor?: { mode?: 'read' | 'readwrite' }): Promise<PermissionState>;
}

interface Window {
  showDirectoryPicker?(options?: {
    id?: string;
    mode?: 'read' | 'readwrite';
    startIn?: 'desktop' | 'documents' | 'downloads' | 'music' | 'pictures' | 'videos';
  }): Promise<FileSystemDirectoryHandle>;
}
