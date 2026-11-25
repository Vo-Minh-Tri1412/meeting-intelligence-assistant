export function requestMeetingMedia(socket, event, payload = {}) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = window.setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error("The meeting media server did not respond."));
    }, 15000);

    try {
      socket.emit(event, payload, (response) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        if (response?.ok) resolve(response.data);
        else reject(new Error(response?.error || "Meeting media request failed."));
      });
    } catch (error) {
      settled = true;
      window.clearTimeout(timer);
      reject(error);
    }
  });
}

export async function connectMediasoupMedia(
  socket,
  { onRemoteTrack, onRemoteTrackClosed, onRemotePeerLeft, onConnectionState, onError } = {},
) {
  const { Device } = await import("mediasoup-client");
  let closed = false;
  let recvTransport = null;
  const consumers = new Map();
  const consuming = new Set();
  const closedProducerIds = new Set();
  const pendingProducers = new Map();
  const localProducers = new Map();
  const localProducersByTrack = new Map();
  let device;

  const reportError = (error) => {
    if (!closed) onError?.(error);
  };

  const removeConsumer = (producerId) => {
    const record = consumers.get(producerId);
    if (!record) return;
    consumers.delete(producerId);
    record.consumer.close();
    onRemoteTrackClosed?.({
      producerId,
      peerId: record.peerId,
      identity: record.identity,
      track: record.consumer.track,
    });
  };

  const consumeProducer = async (producerInfo) => {
    const { producerId } = producerInfo;
    if (closed || closedProducerIds.has(producerId) || consumers.has(producerId) || consuming.has(producerId)) return;
    consuming.add(producerId);
    try {
      const parameters = await requestMeetingMedia(socket, "meeting:media:consume", {
        transportId: recvTransport.id,
        producerId,
        rtpCapabilities: device.recvRtpCapabilities,
      });
      if (closed || closedProducerIds.has(producerId)) return;
      const consumer = await recvTransport.consume(parameters);
      if (closed || closedProducerIds.has(producerId)) {
        consumer.close();
        return;
      }
      const record = {
        consumer,
        peerId: parameters.peerId,
        identity: parameters.identity,
      };
      consumers.set(producerId, record);
      consumer.on("transportclose", () => removeConsumer(producerId));
      consumer.on("trackended", () => removeConsumer(producerId));
      onRemoteTrack?.({
        producerId,
        peerId: record.peerId,
        identity: record.identity,
        displayName: parameters.displayName,
        track: consumer.track,
      });
      await requestMeetingMedia(socket, "meeting:media:resumeConsumer", { consumerId: consumer.id });
    } catch (error) {
      if (!closed && !closedProducerIds.has(producerId)) reportError(error);
    } finally {
      consuming.delete(producerId);
      pendingProducers.delete(producerId);
    }
  };

  const onNewProducer = (producerInfo) => {
    if (!producerInfo?.producerId || closedProducerIds.has(producerInfo.producerId)) return;
    pendingProducers.set(producerInfo.producerId, producerInfo);
    if (recvTransport) void consumeProducer(producerInfo);
  };

  const onProducerClosed = ({ producerId }) => {
    if (!producerId) return;
    closedProducerIds.add(producerId);
    pendingProducers.delete(producerId);
    removeConsumer(producerId);
  };

  const onPeerLeft = ({ identity }) => {
    for (const [producerId, record] of consumers) {
      if (record.identity === identity) onProducerClosed({ producerId });
    }
    if (identity) onRemotePeerLeft?.({ identity });
  };

  const onMediaError = ({ message }) => reportError(new Error(message || "Meeting media server error."));
  socket.on("meeting:media:newProducer", onNewProducer);
  socket.on("meeting:media:producerClosed", onProducerClosed);
  socket.on("meeting:media:peerLeft", onPeerLeft);
  socket.on("meeting:media:error", onMediaError);

  let sendTransport;
  try {
    const { routerRtpCapabilities } = await requestMeetingMedia(
      socket,
      "meeting:media:getRouterRtpCapabilities",
    );
    device = new Device();
    await device.load({ routerRtpCapabilities });

    const [sendOptions, recvOptions] = await Promise.all([
      requestMeetingMedia(socket, "meeting:media:createTransport", { direction: "send" }),
      requestMeetingMedia(socket, "meeting:media:createTransport", { direction: "recv" }),
    ]);
    sendTransport = device.createSendTransport(sendOptions);
    recvTransport = device.createRecvTransport(recvOptions);

    const connect = (transport) => {
      transport.on("connect", ({ dtlsParameters }, callback, errback) => {
        requestMeetingMedia(socket, "meeting:media:connectTransport", {
          transportId: transport.id,
          dtlsParameters,
        }).then(() => callback()).catch(errback);
      });
      transport.on("connectionstatechange", (state) => onConnectionState?.(state));
    };
    connect(sendTransport);
    connect(recvTransport);
    sendTransport.on("produce", ({ kind, rtpParameters, appData }, callback, errback) => {
      requestMeetingMedia(socket, "meeting:media:produce", {
        transportId: sendTransport.id,
        kind,
        rtpParameters,
        appData,
      }).then(({ id }) => callback({ id })).catch(errback);
    });

    const { producers } = await requestMeetingMedia(socket, "meeting:media:getProducers");
    for (const producer of producers) pendingProducers.set(producer.producerId, producer);
    await Promise.all([...pendingProducers.values()].map(consumeProducer));

    const closeProducer = async (producerId) => {
      const producer = localProducers.get(producerId);
      if (!producer) return;
      localProducers.delete(producerId);
      localProducersByTrack.delete(producer.track.id);
      producer.close();
      await requestMeetingMedia(socket, "meeting:media:closeProducer", { producerId });
    };

    return {
      async produceTrack(track, appData = {}) {
        if (closed) throw new Error("Meeting media connection is closed.");
        const producer = await sendTransport.produce({ track, appData });
        localProducers.set(producer.id, producer);
        localProducersByTrack.set(track.id, producer);
        producer.on("transportclose", () => localProducers.delete(producer.id));
        producer.on("transportclose", () => localProducersByTrack.delete(track.id));
        producer.on("trackended", () => {
          void closeProducer(producer.id).catch(reportError);
        });
        return producer;
      },
      closeProducer,
      closeTrack(trackId) {
        const producer = localProducersByTrack.get(trackId);
        return producer ? closeProducer(producer.id) : Promise.resolve();
      },
      close() {
        if (closed) return;
        closed = true;
        socket.off("meeting:media:newProducer", onNewProducer);
        socket.off("meeting:media:producerClosed", onProducerClosed);
        socket.off("meeting:media:peerLeft", onPeerLeft);
        socket.off("meeting:media:error", onMediaError);
        for (const producerId of consumers.keys()) removeConsumer(producerId);
        localProducers.clear();
        sendTransport.close();
        recvTransport.close();
      },
    };
  } catch (error) {
    closed = true;
    socket.off("meeting:media:newProducer", onNewProducer);
    socket.off("meeting:media:producerClosed", onProducerClosed);
    socket.off("meeting:media:peerLeft", onPeerLeft);
    socket.off("meeting:media:error", onMediaError);
    sendTransport?.close();
    recvTransport?.close();
    throw error;
  }
}
