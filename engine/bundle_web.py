"""WP-03: 合并真实与合成切片，执行盲态匿名化泄露扫描，导出 web/data/episodes.js。"""

import datetime
import json
import re
import sys
from pathlib import Path

import numpy as np

from metadata import REGIMES_META, STRATEGIES_META

ROOT = Path(__file__).resolve().parent.parent
PROC_DIR = ROOT / "data" / "processed"
WEB_DATA_DIR = ROOT / "web" / "data"
WEB_DATA_DIR.mkdir(parents=True, exist_ok=True)

LEAK_REGEX = re.compile(
    r"(19[789]\d|20[012]\d|真实|合成|\breal\b|\bsynthetic\b|沃尔克|雷曼|疫情|石油危机|科网|次贷|LTCM|Taper)",
    re.IGNORECASE,
)


def main() -> int:
    real_eps = json.loads((PROC_DIR / "real_episodes.json").read_text(encoding="utf-8"))
    syn_eps = json.loads((PROC_DIR / "synthetic_episodes.json").read_text(encoding="utf-8"))

    combined = real_eps + syn_eps
    rng = np.random.default_rng(20261215)
    order = rng.permutation(len(combined))
    shuffled = [combined[int(i)] for i in order]

    # 统一重新分配完全盲态的顺序 ID，并扫描 prompt 零泄露
    for idx, ep in enumerate(shuffled, start=1):
        ep["id"] = f"ep_{idx:04d}"
        prompt_blob = json.dumps(ep["prompt"], ensure_ascii=False)
        m = LEAK_REGEX.search(prompt_blob)
        if m:
            raise AssertionError(f"Leak detected in {ep['id']} prompt: matched '{m.group(0)}'")

    bundle = {
        "schema_version": "1.0.0",
        "generated_at": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "strategies": STRATEGIES_META,
        "regimes": REGIMES_META,
        "episodes": shuffled,
    }

    js_path = WEB_DATA_DIR / "episodes.js"
    payload = json.dumps(bundle, ensure_ascii=False, separators=(",", ":"))
    js_path.write_text(f"window.STRATEGY_ARENA_BUNDLE = {payload};\n", encoding="utf-8")

    size_mb = js_path.stat().st_size / (1024 * 1024)
    print(
        f"[OK] Bundled {len(shuffled)} episodes ({len(real_eps)} real + {len(syn_eps)} synthetic) "
        f"-> {js_path} ({size_mb:.2f} MB)"
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
