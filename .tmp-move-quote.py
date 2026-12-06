import io, sys

ROOT = 'D:\\\u6587\u6863\\deepseek-harness\\default-workspace\\Rhythm\\'

def read(rel, nl):
    with io.open(ROOT + rel, 'r', encoding='utf-8') as f:
        return f.read()

def write(rel, text, nl):
    with io.open(ROOT + rel, 'w', encoding='utf-8', newline=nl) as f:
        f.write(text)

# ---------- panel-model.ts (LF) ----------
p = read('src/panel-model.ts', '\n')
three = [
    "    bool('contextAware', t.contextAwareTitle, t.contextAwareDescription),\n",
    "    bool('contextQuotes', t.contextQuotesTitle, t.contextQuotesDescription),\n",
    "    num('contextStaleMinutes', t.contextStaleTitle, t.contextStaleDescription, 0, 1440, { unit: 'min' }),\n",
]
for line in three:
    if line not in p:
        print('MISSING in advanced:', line.strip())
        sys.exit(2)
    p = p.replace(line, '', 1)

anchor = "  return [\n    { id: 'state'"
block = (
    "  /** \u5bf9\u8bdd\u5e26\u6765\u7684\u90a3\u51e0\u9879\uff1a\u5e26\u4e0d\u5e26\u4e8b\u5b9e\u3001\u4ec0\u4e48\u65f6\u5019\u5f15\u539f\u8bdd\u3001\u591a\u4e45\u7b97\u9648\u65e7\u3002\u548c\u6e20\u9053\u8868\u540c\u4e00\u9875\u3002 */\n"
    "  const quote: PanelField[] = [\n"
    "    bool('contextAware', t.contextAwareTitle, t.contextAwareDescription),\n"
    "    bool('contextQuotes', t.contextQuotesTitle, t.contextQuotesDescription, { child: true, dependsOn: 'contextAware' }),\n"
    "    num('contextStaleMinutes', t.contextStaleTitle, t.contextStaleDescription, 0, 1440, { unit: 'min', child: true, dependsOn: 'contextAware' }),\n"
    "  ];\n\n"
)
if anchor not in p:
    print('no return anchor')
    sys.exit(2)
p = p.replace(anchor, block + anchor, 1)
old = "    { id: 'channels', ...s.channels, fields: [] },"
if old not in p:
    print('no channels row')
    sys.exit(2)
p = p.replace(old, "    { id: 'channels', ...s.channels, fields: quote },", 1)
write('src/panel-model.ts', p, '\n')
print('panel-model ok')

# ---------- client.js (CRLF) ----------
c = read('src/webui/client.js', '\n')

sig = "async function mountForm(ctx, panelId) {"
if sig not in c:
    print('no mountForm sig')
    sys.exit(2)
c = c.replace(sig, "async function mountForm(ctx, panelId, options = {}) {\n  /** append = \u8fd9\u4e00\u9875\u5df2\u7ecf\u753b\u4e86\u81ea\u5df1\u7684\u4e1c\u897f\uff08\u6e20\u9053\u8868\uff09\uff0c\u8bbe\u7f6e\u53ea\u5f80\u540e\u63a5\u4e00\u5757\u3002 */\n  const appendMode = options.append === true;", 1)

# 只有普通模式才清空 root
first = "    root.replaceChildren();"
idx = c.find(first)
if idx < 0:
    print('no replaceChildren')
    sys.exit(2)
c = c[:idx] + "    if (!appendMode) root.replaceChildren();" + c[idx + len(first):]

old_card = "    const card = ui.sheet({ title: panel.title, desc: panel.description });"
if old_card not in c:
    print('no card line')
    sys.exit(2)
c = c.replace(
    old_card,
    "    const card = ui.sheet({ title: appendMode ? S.quoteSection : panel.title, desc: appendMode ? S.quoteSectionDesc : panel.description });",
    1,
)

# channels 页在表格后面接上设置块
tail = "    card.body.append(bar, message);\n    root.append(card.el);\n  }\n\n  await load();\n}"
if tail not in c:
    print('no mountChannels tail')
    sys.exit(2)
new_tail = (
    "    card.body.append(bar, message);\n"
    "    root.append(card.el);\n\n"
    "    // \u6e20\u9053\u8868\u4e0b\u9762\u63a5\u4e0a\u300c\u5f15\u7528\u4e0e\u4e0a\u4e0b\u6587\u300d\u90a3\u51e0\u9879\uff1a\u5b83\u4eec\u8bb2\u7684\u662f\u540c\u4e00\u4ef6\u4e8b\u3002\n"
    "    const page = (payload.panels ?? []).find((entry) => entry.id === 'channels');\n"
    "    if ((page?.fields ?? []).length > 0) await mountForm(ctx, 'channels', { append: true });\n"
    "  }\n\n  await load();\n}"
)
c = c.replace(tail, new_tail, 1)

zh_anchor = "  channelsTrust: "
if zh_anchor not in c:
    print('no ZH anchor')
    sys.exit(2)
c = c.replace(
    zh_anchor,
    "  quoteSection: '\u5f15\u7528\u4e0e\u4e0a\u4e0b\u6587',\n"
    "  quoteSectionDesc: '\u5524\u9192\u65f6\u8981\u4e0d\u8981\u5e26\u4e0a\u6700\u8fd1\u5bf9\u8bdd\u7684\u4e8b\u5b9e\uff0c\u4ee5\u53ca\u4ec0\u4e48\u65f6\u5019\u628a\u539f\u8bdd\u5f15\u8fdb\u6765\u3002',\n"
    + zh_anchor,
    1,
)

# EN 那一份
en_i = c.find(zh_anchor)
en_anchor = "  channelsTrust: "
en_i = c.find(en_anchor, en_i + 10) if en_i >= 0 else -1
# 找第二个 channelsTrust（EN 表）
positions = []
start = 0
while True:
    k = c.find(en_anchor, start)
    if k < 0:
        break
    positions.append(k)
    start = k + 1
if len(positions) < 2:
    print('EN anchor not found, positions=', positions)
    sys.exit(2)
k = positions[1]
c = c[:k] + (
    "  quoteSection: 'Quotes & context',\n"
    "  quoteSectionDesc: 'Whether a wake-up carries what was said lately, and when the exact words come along.',\n"
) + c[k:]

write('src/webui/client.js', c, '\r\n')
print('client ok')
