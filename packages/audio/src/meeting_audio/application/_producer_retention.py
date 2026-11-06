"""Opt-in retirement of exclusively owned coordinator data, without source edits.

This compatibility layer deliberately refuses refinement-enabled producers:
their public promotion API has no revision-closure acknowledgement.
"""


def value(enum):
    return getattr(enum, "value", enum)


def revision_closed(producer, record, event):
    if producer.has_refinement or record is None:
        return False
    if value(record.offline_state) != "completed":
        return False
    if event.projected_result != record.offline_projected_result:
        return False
    effective = record.effective_revision
    if event.text == "":
        return effective is None or effective.source_track == "S01"
    return (effective is not None and effective.source_track == "S02"
            and effective.sequence_number == event.revision
            and effective.raw_text == event.text and record.refinement_text is None)


def prune_owned_producer(binding):
    """Only delivered public-final units in a monotonic prefix can be retired."""
    producer = binding.coordinator
    if producer.has_refinement or not binding.producer_lifecycle:
        return
    with producer._lock:
        # Private fields are used only for this explicitly selected ownership
        # policy; no public query/port definition is changed in the checkout.
        if not isinstance(producer._events, list) or not isinstance(producer._utterances, dict):
            raise RuntimeError("unsupported producer storage; retirement not performed")
        state = getattr(binding.bridge.router.fsm, "_reliable_state", None)
        if state is None or binding.bridge.router.pending_output:
            return
        queued = {p.event.utterance_id for p in binding._queue}
        eligible = []
        for source, record in sorted(producer._utterances.items()):
            if source == producer.active_utterance_id or source in queued:
                break
            matching = [item for item in state.history.values() if item.identity.ordinal == source]
            observed = max(matching, key=lambda item: item.identity.epoch) if matching else None
            unit = None if observed is None else state.contents.get(observed.identity.unit)
            if observed is None or (unit is not None and not all(s.is_final for s in unit.snapshots)):
                break
            if value(record.offline_state) != "completed":
                break
            eligible.append(source)
        retire = eligible[:-binding.retained_closed] if binding.retained_closed else eligible
        if not retire:
            return
        through = retire[-1]
        binding.bridge.router._retire_closed((binding.epoch, through))
        removed = set(retire)
        for source in removed:
            del producer._utterances[source]
        kept, removed_before_cursor = [], 0
        for index, event in enumerate(producer._events):
            if index < binding._cursor and event.utterance_id in removed:
                removed_before_cursor += 1
            else:
                kept.append(event)
        producer._events[:] = kept
        binding._cursor -= removed_before_cursor
        # The handoff buffer uses its latest emitted crop to mark EOF metadata;
        # counts/segment IDs live separately and are never reset by retirement.
        handoff = producer.handoff_buffer
        if hasattr(handoff, "_emitted_segments"):
            old = handoff._emitted_segments
            if old:
                handoff._emitted_segments[:] = [s for s in old[:-1]
                    if any(r.segment_audio is s for r in producer._utterances.values())] + old[-1:]
        binding._retired_source = max(binding._retired_source, through)
