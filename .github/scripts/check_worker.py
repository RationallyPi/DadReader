"""Ask the packaged app to read one PDF the way an import does."""

import json
import struct
import subprocess
import sys

app, pdf = sys.argv[1:]
request = json.dumps({"path": pdf, "want": "text"}).encode()
out = subprocess.run(
    [app, "--pdf-worker"],
    input=struct.pack("<I", len(request)) + request,
    stdout=subprocess.PIPE,
    timeout=60,
    check=True,
).stdout
(length,) = struct.unpack("<I", out[:4])
pages = json.loads(out[4 : 4 + length])["Ok"]
assert len(pages) == 8 and any("climate" in p["text"] for p in pages), pages
print(f"read {len(pages)} pages")
