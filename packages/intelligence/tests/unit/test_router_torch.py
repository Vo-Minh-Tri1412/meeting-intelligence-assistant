"""Forward/loss/encoding checks only; no backward call, optimizer step or model training."""

import pytest

torch = pytest.importorskip("torch")
pytest.importorskip("sklearn")

from meeting_intelligence.ml.config import TrainConfig  # noqa: E402
from meeting_intelligence.ml.data import RouterSample  # noqa: E402
from meeting_intelligence.ml.features import RouterFeatures  # noqa: E402
from meeting_intelligence.ml.model import (  # noqa: E402
    DecisionLinearRouter,
    JointLinearRouter,
    TwoHeadRouter,
    masked_router_loss,
)
from meeting_intelligence.ml.window_features import _call_evidence, _decision_signals  # noqa: E402
from meeting_intelligence.ml.worker import Request, Router  # noqa: E402


def test_two_head_forward_shapes_and_masked_unknown_effort():
    model = TwoHeadRouter(input_dim=4, hidden_dim=8, dropout=0)
    model.eval()
    with torch.inference_mode():
        assert model(torch.zeros(3, 4)).shape == (3, 2)
        targets = torch.tensor([[1.0, 1.0], [0.0, 0.0]])
        logits = torch.tensor([[0.0, 0.0], [0.0, 100.0]])
        mask = torch.tensor([True, False])
        loss = masked_router_loss(logits, targets, mask)
        assert loss.item() == pytest.approx(2 * torch.log(torch.tensor(2.0)).item())
        assert torch.isfinite(masked_router_loss(logits, targets, torch.zeros(2, dtype=torch.bool)))


def test_joint_route_preserves_call_and_conditional_effort_probabilities():
    router = JointLinearRouter(2)
    features = torch.tensor([[1., 2.], [3., 4.]])
    with torch.inference_mode():
        probabilities = router.outcomes(features).softmax(dim=1)
        call, deep = router(features).sigmoid().unbind(dim=1)
        torch.testing.assert_close(call, probabilities[:, 1:].sum(dim=1))
        torch.testing.assert_close(call * deep, probabilities[:, 2])


def test_conditional_effort_does_not_change_call_score():
    model = DecisionLinearRouter(2)
    with torch.no_grad():
        data = torch.tensor([[1.0, 2.0]])
        initial = model(data)
        model.effort_head.bias.add_(10)
        final = model(data)
        torch.testing.assert_close(initial[:, 0], final[:, 0])
        assert final[0, 1] > initial[0, 1]


def test_decision_signals_distinguish_topic_mentions_from_action():
    discussion = _decision_signals("Hồi nãy test chức năng deadline và upload tài liệu.")
    request = _decision_signals("Các em gửi báo cáo trước thứ Sáu.")
    grounded = _decision_signals("Trợ lý ơi, hãy đọc tài liệu và phân tích giúp tôi.")
    assert discussion[:10] == [0.0] * 10
    assert discussion[10] == 1.0
    assert request[1] == request[5] == 1.0
    assert grounded[0] == grounded[1] == grounded[6] == 1.0


def test_call_evidence_recognizes_split_obligations_and_agreed_changes():
    assert _call_evidence("Đầu tiên cả nhóm sẽ phải\nviết một bản kế hoạch.") == [1., 0., 0.]
    assert _call_evidence("Có thể rút ngắn khoảng cách. Để họp sau bàn tiếp.") == [0., 0., 0.]
    assert _call_evidence("Rút ngắn khoảng cách lại. Ừ, vậy cũng được.") == [0., 1., 0.]
    assert _call_evidence("Trợ lý\ncho tôi biết cuộc họp tới bàn gì.") == [0., 0., 1.]


def test_router_abstains_when_intercepts_are_the_only_signal():
    config = TrainConfig(data_dir="data/processed/intelligence/fixture",
                         output_dir="artifacts/intelligence/fixture",
                         fast_model="fast", deep_model="deep", prompt_version="fixture",
                         min_df=1, call_threshold=0.65, deep_threshold=0.45)
    train = [RouterSample(sample_id="t", source="fixture", source_id="t", group_id="t",
                          split="train", text="gửi báo cáo")]
    encoder = RouterFeatures(config).fit(train)
    model = JointLinearRouter(encoder.input_dim)
    with torch.no_grad():
        model.outcomes.weight.zero_()
        model.outcomes.bias.zero_()
    router = Router(encoder, model, config, "fixture", False)
    assert router.predict(Request(id=1, text="…", context="", draft_context="")) is None
    assert router.predict(Request(id=2, text="gửi báo cáo", context="", draft_context="")) == "deep"


def test_feature_encoder_fits_training_only_and_roundtrips(tmp_path):
    import joblib
    import numpy as np

    config = TrainConfig(data_dir="data/processed/intelligence/fixture",
                         output_dir="artifacts/intelligence/fixture",
                         fast_model="fast", deep_model="deep", prompt_version="fixture",
                         min_df=1, ngram_min=1, ngram_max=2)
    train = [RouterSample(sample_id="t", source="fixture", source_id="t", group_id="t",
                          split="train", text="báo cáo", context="giao việc")]
    test = [train[0].model_copy(update={"split": "test", "text": "🌋🌋🌋", "context": ""})]
    with pytest.raises(ValueError, match="training records"):
        RouterFeatures(config).fit(train + test)
    encoder = RouterFeatures(config).fit(train)
    assert "🌋" not in encoder.vectorizer.vocabulary_
    assert encoder.transform(test).shape == (1, encoder.input_dim)
    assert encoder.transform(test).nnz == 0
    path = tmp_path / "features.joblib"
    joblib.dump(encoder, path)
    restored = joblib.load(path)
    np.testing.assert_array_equal(encoder.transform(train).toarray(), restored.transform(train).toarray())
