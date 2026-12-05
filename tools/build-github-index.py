#!/usr/bin/env python3
"""Tạo index.html (chạy trên GitHub Pages) từ apps-script/Index.html.
Chỉ chèn khối BCN-GITHUB vào ngay sau thẻ <head>, không sửa phần nào khác."""
import re, sys, pathlib
root = pathlib.Path(__file__).resolve().parent.parent
src = (root / 'apps-script' / 'Index.html').read_text(encoding='utf-8')
app_url = sys.argv[1]
block = (root / 'tools' / 'github-head.html').read_text(encoding='utf-8').replace('__APP_URL__', app_url)
src = re.sub(r'<!-- BCN-GITHUB:START -->.*?<!-- BCN-GITHUB:END -->\n?', '', src, flags=re.S)
m = re.search(r'<head[^>]*>\n?', src, re.I)
out = src[:m.end()] + block + src[m.end():]
(root / 'index.html').write_text(out, encoding='utf-8')
print('index.html OK', len(out))
