import { CircleAlert, TriangleAlert } from 'lucide-react';
import type { Issue } from '../../shared/model';

export function IssueList({ issues, compact = false }: { issues: Issue[]; compact?: boolean }) {
  if (issues.length === 0) return null;
  return (
    <ul className={`issue-list${compact ? ' is-compact' : ''}`}>
      {issues.map((issue, i) => {
        const Icon = issue.severity === 'error' ? CircleAlert : TriangleAlert;
        return (
          <li key={`${issue.code}-${i}`} className={`issue issue-${issue.severity}`}>
            <Icon aria-hidden="true" className="issue-icon" />
            <div className="issue-body">
              <span className="visually-hidden">{issue.severity === 'error' ? 'エラー：' : '警告：'}</span>
              <p className="issue-message">{issue.message}</p>
              {(issue.source || issue.pointer) && (
                <p className="issue-where">
                  {issue.source && <code>{issue.source}</code>}
                  {issue.pointer && <span>{issue.pointer}</span>}
                </p>
              )}
            </div>
          </li>
        );
      })}
    </ul>
  );
}
