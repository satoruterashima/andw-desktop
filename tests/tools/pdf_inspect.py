"""Inspect a PDF's real structure (PyMuPDF): page boxes, text bounding boxes, and internal link annotations with the text found at each destination.
Usage: python pdf_inspect.py file.pdf  -> JSON on stdout. Used by tests/e2e/pdf-boundary.spec.ts (verification only; never part of the app)."""
import json
import sys
import pymupdf as fitz

doc = fitz.open(sys.argv[1])
pages, links = [], []
names = doc.resolve_names()
for i, p in enumerate(doc):
    blocks = [b for b in p.get_text('blocks') if b[4].strip()]
    pages.append({
        'w': round(p.rect.width, 1), 'h': round(p.rect.height, 1),
        'text': p.get_text(),
        'bbox': [round(min((b[0] for b in blocks), default=0), 1), round(min((b[1] for b in blocks), default=0), 1),
                 round(max((b[2] for b in blocks), default=0), 1), round(max((b[3] for b in blocks), default=0), 1)],
        'images': len(p.get_images()),
        'drawings': len(p.get_drawings()),
    })
for i, p in enumerate(doc):
    for l in p.get_links():
        kind = l.get('kind')
        name = None
        if kind == fitz.LINK_NAMED:
            name = l.get('nameddest') or l.get('name')
            r = names.get(name) if name else None
            if not r:
                links.append({'from': i, 'kind': kind, 'ok': False, 'name': name})
                continue
            page_no, to = r['page'], r.get('to')
        elif kind == fitz.LINK_GOTO:
            page_no, to = l['page'], l.get('to')
        else:
            links.append({'from': i, 'kind': kind, 'ok': False})
            continue
        y = float(to[1] if isinstance(to, (tuple, list)) else to.y) if to is not None else 0.0
        dest = doc[page_no]
        y = dest.rect.height - y  # destinations are in PDF space (origin bottom-left); text boxes are top-left
        lines = []
        for b in dest.get_text('dict')['blocks']:
            for ln in b.get('lines', []):
                t = ''.join(s['text'] for s in ln['spans']).strip()
                if t:
                    lines.append((ln['bbox'][1], t))
        lines.sort()
        label = p.get_textbox(l['from']).strip()
        same = [ly for (ly, t) in lines if t == label]
        below = [t for (ly, t) in lines if ly >= y - 6]
        links.append({'from': i, 'kind': kind, 'name': name, 'ok': True, 'text': p.get_textbox(l['from']).strip(), 'to_page': page_no, 'to_y_top': round(y, 1),
                      'target': below[0] if below else None, 'label_ys': [round(v, 1) for v in same], 'target_next': below[1] if len(below) > 1 else None})
print(json.dumps({'pages': pages, 'links': links}, ensure_ascii=True))
