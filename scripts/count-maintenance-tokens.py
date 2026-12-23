"""Count the synthetic requests produced by measure-maintenance.mjs. No library access."""
import json
import sys

import tiktoken

encoding = tiktoken.get_encoding("o200k_base")
totals = [0, 0]
for line in sys.stdin:
    row = json.loads(line)
    counts = [
        sum(len(encoding.encode(text)) for call in batch for text in call)
        for batch in row["requests"]
    ]
    totals = [x + y for x, y in zip(totals, counts, strict=True)]
    print(row["scenario"], row["pairs"], counts, f"{1 - counts[1] / counts[0]:.1%}")
if not totals[0]:
    raise SystemExit("No requests to compare.")
print("Combined", totals, f"{1 - totals[1] / totals[0]:.1%}")
