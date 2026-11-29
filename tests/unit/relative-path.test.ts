import { describe, expect, it } from 'vitest';
import { resolveLinkTarget, validateRelativePath } from '../../src/shared/relative-path';

describe('validateRelativePath', () => {
  it.each([
    ['docs/a.md', 'docs/a.md'],
    ['./docs//a.md', 'docs/a.md'],
    ['./ExampleProject', 'ExampleProject'],
    ['資料/要件定義書.md', '資料/要件定義書.md'],
    ['docs/📄 notes.md', 'docs/📄 notes.md'],
    ['a/./b.md', 'a/b.md'],
  ])('accepts %s', (input, normalized) => {
    expect(validateRelativePath(input)).toEqual({ ok: true, normalized });
  });

  it.each([
    ['', 'empty'],
    ['./', 'empty'],
    ['../outside.md', 'parent-segment'],
    ['docs/../../x.md', 'parent-segment'],
    ['docs/..', 'parent-segment'],
    ['/etc/passwd', 'absolute'],
    ['//server/share/x.md', 'absolute'],
    ['C:/Windows/win.ini', 'scheme-or-drive'],
    ['c:x.md', 'scheme-or-drive'],
    ['https://example.com/x.md', 'scheme-or-drive'],
    ['file:///C:/x.md', 'scheme-or-drive'],
    ['docs/a.md:stream', 'scheme-or-drive'],
    ['docs\\a.md', 'backslash'],
    ['\\\\server\\share', 'backslash'],
    ['docs/a\u0000.md', 'control-char'],
    ['docs/CON', 'windows-reserved'],
    ['docs/nul.md', 'windows-reserved'],
    ['docs/a.md.', 'trailing-dot-or-space'],
    ['docs /a.md', 'trailing-dot-or-space'],
  ])('rejects %j (%s)', (input, reason) => {
    expect(validateRelativePath(input)).toEqual({ ok: false, reason });
  });

  it('rejects non-strings and over-long input', () => {
    expect(validateRelativePath(42).ok).toBe(false);
    expect(validateRelativePath(null).ok).toBe(false);
    expect(validateRelativePath('a/'.repeat(1100)).ok).toBe(false);
  });
});

describe('resolveLinkTarget', () => {
  it('resolves relative links against the current document directory', () => {
    expect(resolveLinkTarget('docs/spec/a.md', 'b.md')).toBe('docs/spec/b.md');
    expect(resolveLinkTarget('docs/spec/a.md', '../req.md')).toBe('docs/req.md');
    expect(resolveLinkTarget('docs/a.md', '../README.md')).toBe('README.md');
    expect(resolveLinkTarget('a.md', '%E8%A6%81%E4%BB%B6.md')).toBe('要件.md');
  });

  it('never climbs above the root', () => {
    expect(resolveLinkTarget('a.md', '../x.md')).toBeNull();
    expect(resolveLinkTarget('docs/a.md', '../../x.md')).toBeNull();
    expect(resolveLinkTarget('docs/a.md', '%2E%2E/%2E%2E/x.md')).toBeNull();
    expect(resolveLinkTarget('docs/a.md', '/x.md')).toBeNull();
    expect(resolveLinkTarget('docs/a.md', '..%5C..%5Cx.md')).toBeNull();
  });
});
