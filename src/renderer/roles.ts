import {
  BookOpen, ClipboardList, Network, PenTool, FileCode2, Workflow, Plug, FlaskConical,
  LifeBuoy, Map as MapIcon, ShieldCheck, Scale, FileText, type LucideIcon,
} from 'lucide-react';
import type { DocumentRole } from '../shared/model';

export interface RoleMeta {
  label: string;
  icon: LucideIcon;
  /** Hue family used for the role chip (CSS class suffix). */
  tone: 'teal' | 'blue' | 'violet' | 'amber' | 'rose' | 'slate';
}

export const ROLE_META: Record<DocumentRole, RoleMeta> = {
  overview: { label: '概要', icon: BookOpen, tone: 'slate' },
  requirements: { label: '要件定義', icon: ClipboardList, tone: 'teal' },
  architecture: { label: 'アーキテクチャ', icon: Network, tone: 'blue' },
  design: { label: '設計', icon: PenTool, tone: 'violet' },
  specification: { label: '仕様', icon: FileCode2, tone: 'blue' },
  workflow: { label: 'ワークフロー', icon: Workflow, tone: 'teal' },
  api: { label: 'API', icon: Plug, tone: 'violet' },
  testing: { label: 'テスト', icon: FlaskConical, tone: 'amber' },
  manual: { label: 'マニュアル', icon: LifeBuoy, tone: 'slate' },
  plan: { label: '計画', icon: MapIcon, tone: 'amber' },
  security: { label: 'セキュリティ', icon: ShieldCheck, tone: 'rose' },
  decision: { label: '意思決定', icon: Scale, tone: 'slate' },
  other: { label: 'その他', icon: FileText, tone: 'slate' },
};

export const ROLE_LABELS = Object.fromEntries(Object.entries(ROLE_META).map(([role, meta]) => [role, meta.label])) as Record<DocumentRole, string>;
