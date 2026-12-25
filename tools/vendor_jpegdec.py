"""Vendor the jpeg-js decoder into src/pkjs, downgraded to ES5.

Why this exists
---------------
The watch firmware has no JPEG decoder (PebbleOS ships uPNG only), so the phone
must turn each news photo into plain pixels. jpeg-js is a pure-JS decoder with
no dependencies, which makes it a good fit for PebbleKit JS.

Why it needs patching
---------------------
jpeg-js 0.4.x uses a little modern syntax (default parameters, object spread,
template literals, one `const`). The Pebble SDK bundles pkjs with webpack
configured for an ES5 target, which fails on those constructs:

    ERROR in ./src/pkjs/jpegdec.js
    SyntaxError: Unexpected token (1109:14)

Only six lines are affected, so this script applies a targeted textual
downgrade rather than pulling in a transpiler.

Usage
-----
    npm install jpeg-js            # anywhere with node
    python tools/vendor_jpegdec.py <path-to-jpeg-js>/lib/decoder.js
"""
import os
import re
import shutil
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
DEST = os.path.join(ROOT, 'src', 'pkjs', 'jpegdec.js')

# (pattern, replacement) applied in order. Each pattern is expected to match.
PATCHES = [
    # Template literals -> string concatenation.
    (
        r"throw new Error\(`maxResolutionInMP limit exceeded by \$\{exceededAmount\}MP`\)",
        "throw new Error('maxResolutionInMP limit exceeded by ' + "
        "exceededAmount + 'MP')",
    ),
    (
        r"throw new Error\(`maxMemoryUsageInMB limit exceeded by at least "
        r"\$\{exceededAmount\}MB`\)",
        "throw new Error('maxMemoryUsageInMB limit exceeded by at least ' + "
        "exceededAmount + 'MB')",
    ),
    (
        r"throw new Error\(`first unknown JPEG marker at offset "
        r"\$\{malformedDataOffset\.toString\(16\)\}, second unknown JPEG marker "
        r"\$\{fileMarker\.toString\(16\)\} at offset "
        r"\$\{\(offset - 1\)\.toString\(16\)\}`\)",
        "throw new Error('first unknown JPEG marker at offset ' + "
        "malformedDataOffset.toString(16) + ', second unknown JPEG marker ' + "
        "fileMarker.toString(16) + ' at offset ' + "
        "(offset - 1).toString(16))",
    ),
    # Block-scoped const -> var.
    (r"\bconst nextOffset = readUint16\(\);", "var nextOffset = readUint16();"),
    # Default parameter -> explicit assignment.
    (
        r"function decode\(jpegData, userOpts = \{\}\) \{",
        "function decode(jpegData, userOpts) {\n  userOpts = userOpts || {};",
    ),
    # Object spread -> property copy.
    (
        r"var opts = \{\.\.\.defaultOpts, \.\.\.userOpts\};",
        "var opts = {};\n"
        "  for (var dk in defaultOpts) {\n"
        "    if (Object.prototype.hasOwnProperty.call(defaultOpts, dk)) "
        "opts[dk] = defaultOpts[dk];\n"
        "  }\n"
        "  for (var uk in userOpts) {\n"
        "    if (Object.prototype.hasOwnProperty.call(userOpts, uk)) "
        "opts[uk] = userOpts[uk];\n"
        "  }",
    ),
]


def main():
    if len(sys.argv) < 2:
        print(__doc__)
        return 1

    src = sys.argv[1]
    if not os.path.exists(src):
        print('no such file: %s' % src)
        return 1

    text = open(src, encoding='utf-8').read()

    for pattern, repl in PATCHES:
        new, n = re.subn(pattern, repl, text)
        if n == 0:
            print('WARNING: pattern did not match, decoder may have changed:')
            print('   ' + pattern[:80])
        text = new

    # Guard against anything modern slipping through.
    leftovers = []
    if re.search(r'(?<![=!<>])\.\.\.', text.split('module.exports', 1)[-1]):
        leftovers.append('spread')
    for m in re.finditer(r'\b(const|let)\s+\w', text):
        leftovers.append('const/let at offset %d' % m.start())

    os.makedirs(os.path.dirname(DEST), exist_ok=True)
    with open(DEST, 'w', encoding='utf-8', newline='') as f:
        f.write(text)

    print('wrote %s (%d bytes)' % (DEST, len(text)))
    if leftovers:
        print('possible remaining modern syntax: %s' % leftovers)
    return 0


if __name__ == '__main__':
    sys.exit(main())
