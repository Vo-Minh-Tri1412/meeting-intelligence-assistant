"""CPU router inference over a private UTF-8 JSON Lines subprocess channel."""

import argparse
import json
import sys
from dataclasses import dataclass
from pathlib import Path

import joblib
import torch
from pydantic import BaseModel, ConfigDict, Field

from meeting_intelligence.ml.config import TrainConfig
from meeting_intelligence.ml.data import file_sha256
from meeting_intelligence.ml.features import RouterFeatures
from meeting_intelligence.ml.model import make_router
from meeting_intelligence.ml.vi_real_holdout import BATCH as VI_TEST_BATCH
from meeting_intelligence.settings import AgentSettings
from meeting_intelligence.tools.definitions.live_advice import LIVE_PROMPT_VERSION


class Request(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    id: int
    text: str = Field(min_length=1, max_length=50_000)
    context: str = Field(max_length=50_000)
    draft_context: str = Field(max_length=50_000)


@dataclass
class Router:
    encoder: RouterFeatures
    model: torch.nn.Module
    config: TrainConfig
    version: str
    qualified: bool

    def predict(self, item: Request) -> str | None:
        encoded = self.encoder.transform([item])
        if not encoded.nnz:
            return None
        features = torch.from_numpy(encoded.toarray())
        with torch.inference_mode():
            call, effort = self.model(features).sigmoid().squeeze(0).tolist()
        if call < self.config.call_threshold:
            return "non"
        return "deep" if effort >= self.config.deep_threshold else "fast"


def load_router(directory: Path) -> Router:
    manifest_path = directory / "manifest.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    if manifest["schema_version"] != "1.0" or manifest["outputs"] != ["call_llm", "needs_deep"]:
        raise ValueError("Unsupported router bundle")
    for name, key in (("config.json", "saved_config_sha256"), ("features.joblib", "features_sha256"),
                      ("weights.pt", "weights_sha256")):
        if file_sha256(directory / name) != manifest[key]:
            raise ValueError("Router bundle integrity check failed")

    config = TrainConfig.model_validate_json((directory / "config.json").read_bytes())
    encoder = joblib.load(directory / "features.joblib")  # Only load server-provisioned bundles.
    if not isinstance(encoder, RouterFeatures) or encoder.input_dim != manifest["input_dim"]:
        raise ValueError("Router input dimensions differ")
    model = make_router(config, encoder.input_dim)
    model.load_state_dict(torch.load(directory / "weights.pt", map_location="cpu", weights_only=True))
    model.eval()
    settings = AgentSettings()
    fast, deep = settings.profile("fast"), settings.profile("deep")
    qualified = (
        config.input_policy == "live-window-v1"
        and manifest.get("acceptance", {}).get("passed") is True
        and (config.architecture != "window-linear" or (
            bool(manifest.get("independent_test_sha256"))
            and bool(manifest.get("independent_real_vi_source_sha256"))
            and manifest.get("independent_test_batch_id") == VI_TEST_BATCH
        ))
        and config.profiles == ((fast.provider, fast.model, fast.effort), (deep.provider, deep.model, deep.effort))
        and config.prompt_version == LIVE_PROMPT_VERSION
    )
    return Router(encoder, model, config, file_sha256(manifest_path)[:12], qualified)


def send(message: dict) -> None:
    print(json.dumps(message), flush=True)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("bundle", type=Path)
    args = parser.parse_args()
    torch.set_num_threads(1)
    sys.stdin.reconfigure(encoding="utf-8")
    try:
        router = load_router(args.bundle)
    except Exception as exc:
        print(f"Router initialization failed ({type(exc).__name__})", file=sys.stderr, flush=True)
        return 2
    send({"ready": True, "version": router.version, "qualified": router.qualified})
    for line in sys.stdin:
        request_id = None
        try:
            payload = json.loads(line)
            request_id = payload.get("id") if isinstance(payload, dict) else None
            request = Request.model_validate(payload)
            decision = router.predict(request)
            result = {"reason": "no_features"} if decision is None else {"decision": decision}
            send({"id": request.id, **result})
        except Exception:
            send({"id": request_id, "error": "prediction_failed"})
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
