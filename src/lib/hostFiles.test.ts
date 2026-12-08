import { describe, expect, it } from 'vitest';
import {
  canPreviewAsText,
  hostErrorMessage,
  isHostAbortError,
  isHostFolderSupported,
  isTextLikeName,
  sortHostEntries,
  HOST_TEXT_MAX_BYTES,
} from './hostFiles';

describe('isHostFolderSupported', () => {
  it('is false when the picker API is missing', () => {
    expect(isHostFolderSupported()).toBe(false);
  });
});

describe('isTextLikeName', () => {
  it('accepts common text extensions case-insensitively', () => {
    expect(isTextLikeName('notes.md')).toBe(true);
    expect(isTextLikeName('README.md')).toBe(true);
    expect(isTextLikeName('data.JSON')).toBe(true);
    expect(isTextLikeName('archive.CSV')).toBe(true);
    expect(isTextLikeName('Dockerfile')).toBe(true);
    expect(isTextLikeName('makefile')).toBe(true);
  });

  it('rejects binaries and extensionless unknowns without a text mime', () => {
    expect(isTextLikeName('photo.png')).toBe(false);
    expect(isTextLikeName('archive.zip')).toBe(false);
    expect(isTextLikeName('mystery')).toBe(false);
    expect(isTextLikeName('mystery', 'application/octet-stream')).toBe(false);
  });

  it('trusts a text-like mime type when the extension is unknown', () => {
    expect(isTextLikeName('mystery', 'text/plain')).toBe(true);
    expect(isTextLikeName('mystery.log.bak', 'application/json')).toBe(true);
  });
});

describe('canPreviewAsText', () => {
  it('enforces the byte cap', () => {
    expect(canPreviewAsText('small.txt', 1024)).toBe(true);
    expect(canPreviewAsText('big.txt', HOST_TEXT_MAX_BYTES + 1)).toBe(false);
    expect(canPreviewAsText('photo.png', 1024)).toBe(false);
  });
});

describe('sortHostEntries', () => {
  it('orders directories first, then case-insensitive names', () => {
    const sorted = sortHostEntries([
      { name: 'zebra.txt', kind: 'file' as const },
      { name: 'Beta', kind: 'directory' as const },
      { name: 'apple.txt', kind: 'file' as const },
      { name: 'alpha', kind: 'directory' as const },
    ]);
    expect(sorted.map((entry) => entry.name)).toEqual(['alpha', 'Beta', 'apple.txt', 'zebra.txt']);
  });
});

describe('hostErrorMessage', () => {
  it('returns null for user-cancelled operations', () => {
    expect(isHostAbortError(new DOMException('cancelled', 'AbortError'))).toBe(true);
    expect(hostErrorMessage(new DOMException('cancelled', 'AbortError'))).toBeNull();
  });

  it('maps permission failures to a reconnect hint', () => {
    expect(hostErrorMessage(new DOMException('no', 'NotAllowedError'))).toMatch(/Reconnect/);
    expect(hostErrorMessage(new DOMException('no', 'SecurityError'))).toMatch(/Reconnect/);
  });

  it('maps missing files and other DOMExceptions', () => {
    expect(hostErrorMessage(new DOMException('gone', 'NotFoundError'))).toMatch(/no longer exists/);
    expect(hostErrorMessage(new DOMException('busy', 'NoModificationAllowedError'))).toMatch(/read-only/);
    expect(hostErrorMessage(new Error('boom'))).toBe('boom');
    expect(hostErrorMessage(42)).toBe('The host folder operation failed.');
  });
});
