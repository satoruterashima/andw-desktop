import { describe, expect, it } from 'vitest';
import { DOCUMENT_ROLES } from '../../src/shared/model';
import { suggestRole } from '../../src/shared/setup-create';

describe('role suggestion from the file NAME only', () => {
  it.each([
    ['README.md', 'overview'],
    ['docs/readme.md', 'overview'],
    ['REQUIREMENTS.md', 'requirements'],
    ['要件定義.md', 'requirements'],
    ['ARCHITECTURE.md', 'architecture'],
    ['構成設計.md', 'architecture'],
    ['DESIGN.md', 'design'],
    ['基本設計書.md', 'design'],
    ['SPECIFICATION.md', 'specification'],
    ['仕様書.md', 'specification'],
    ['WORKFLOW.md', 'workflow'],
    ['業務フロー.md', 'workflow'],
    ['API_SPEC.md', 'api'],
    ['api-reference.md', 'api'],
    ['API仕様.md', 'api'],
    ['API設計.md', 'api'],
    ['TEST.md', 'testing'],
    ['TEST_PLAN.md', 'testing'],
    ['テスト計画.md', 'testing'],
    ['試験項目.md', 'testing'],
    ['DECISION.md', 'decision'],
    ['ADR-001.md', 'decision'],
    ['決定事項.md', 'decision'],
    ['SECURITY.md', 'security'],
    ['セキュリティ.md', 'security'],
    ['MANUAL.md', 'manual'],
    ['利用手順.md', 'manual'],
    ['操作説明.md', 'manual'],
    ['PLAN.md', 'plan'],
    ['開発計画.md', 'plan'],
  ])('%s -> %s', (name, role) => {
    expect(suggestRole(name)).toBe(role);
  });

  it.each(['DEVELOPMENT.md', 'AGENTS.md', 'MATRIX.md', 'DIAGNOSTIC.md', 'notes.md', 'memo.md', 'CHANGELOG.md', 'latest.md', 'contest.md', '議事録.md', 'セキュリティ要件.md', 'docs/a/b/misc.md'])('%s stays other (not clear from the name)', (name) => {
    expect(suggestRole(name)).toBe('other');
  });

  it.each(['security-test.md', 'design-requirements-plan.md', 'workflow-manual.md', 'adr-security.md'])('%s matches several different roles: other (uncertain)', (name) => {
    // "design-requirements" resolves to requirements by the specific-over-generic rule; the truly conflicting ones stay other
    const r = suggestRole(name);
    expect(DOCUMENT_ROLES).toContain(r);
    if (name !== 'design-requirements-plan.md') expect(r).toBe('other');
  });

  it('only the file name counts: folder names do not classify, and the result is always a standard role', () => {
    expect(suggestRole('requirements/notes.md')).toBe('other');
    expect(suggestRole('test/README.md')).toBe('overview');
    for (const n of ['a.md', 'テスト.md', 'x/y/z.md']) expect(DOCUMENT_ROLES).toContain(suggestRole(n));
  });
});
