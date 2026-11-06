from meeting_intelligence.ml.source_policy import approved_training_sources


def test_local_use_override_requires_explicit_private_policy(tmp_path):
    registry = {"synthetic": {"training_allowed": False}}
    assert approved_training_sources(tmp_path, registry) == set()
    (tmp_path / "configs").mkdir()
    policy = tmp_path / "configs/annotation.toml"
    policy.write_text('[local_research.synthetic]\nenabled=true\ntraining_export_allowed=true\npush_allowed=false\n', encoding="utf-8")
    assert approved_training_sources(tmp_path, registry) == {"synthetic"}
    policy.write_text('[local_research.synthetic]\nenabled=true\ntraining_export_allowed=true\npush_allowed=true\n', encoding="utf-8")
    assert approved_training_sources(tmp_path, registry) == set()
