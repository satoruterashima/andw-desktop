import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './styles/fonts.css';
import './styles/tokens.css';
import './styles/base.css';
import './styles/app.css';
import './styles/document.css';
import './styles/codex-ui.css';
import './styles/ui-hover.css';
import './styles/fx-rich.css';
import './styles/print-preview.css';
import './styles/print-doc.css';
import './styles/spec-index.css';
import './styles/git-history.css';
import './styles/diff-view.css';
import { App } from './App';

const container = document.getElementById('root');
if (!container) throw new Error('root element missing');
createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
