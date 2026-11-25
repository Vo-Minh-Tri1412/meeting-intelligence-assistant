import * as mediasoup from "mediasoup";

const MEDIA_EVENTS = {
  getCapabilities: "meeting:media:getRouterRtpCapabilities",
  createTransport: "meeting:media:createTransport",
  connectTransport: "meeting:media:connectTransport",
  produce: "meeting:media:produce",
  getProducers: "meeting:media:getProducers",
  consume: "meeting:media:consume",
  resumeConsumer: "meeting:media:resumeConsumer",
  closeProducer: "meeting:media:closeProducer",
};

function mediaCodecs() {
  return [
    { kind: "audio", mimeType: "audio/opus", clockRate: 48000, channels: 2 },
    { kind: "video", mimeType: "video/VP8", clockRate: 90000 },
  ];
}

function meetingIdFor(socket) {
  const room = socket.data.meetingRoom;
  if (typeof room === "string" && room.startsWith("meeting:")) {
    return room.slice("meeting:".length);
  }
  return typeof socket.data.pilotMeeting === "string" ? socket.data.pilotMeeting : null;
}

export async function createMeetingMediaServer({
  io,
  logger = console,
  createWorker = mediasoup.createWorker,
  listenIp = process.env.MEDIASOUP_LISTEN_IP?.trim() || "127.0.0.1",
  announcedAddress = process.env.MEDIASOUP_ANNOUNCED_ADDRESS?.trim() || "",
  announcedPort = Number(process.env.MEDIASOUP_ANNOUNCED_PORT || 0) || null,
  webRtcPort = Number(process.env.MEDIASOUP_PORT || process.env.MEDIASOUP_WEBRTC_PORT || 0) || null,
  rtcMinPort = Number(process.env.MEDIASOUP_RTC_MIN_PORT || 40000),
  rtcMaxPort = Number(process.env.MEDIASOUP_RTC_MAX_PORT || 49999),
} = {}) {
  if (!io) throw new Error("Socket.IO server is required for meeting media.");
  if (webRtcPort && (!Number.isInteger(webRtcPort) || webRtcPort < 1 || webRtcPort > 65535)) {
    throw new Error("Invalid mediasoup WebRTC port.");
  }
  if (announcedPort && (!Number.isInteger(announcedPort) || announcedPort < 1 || announcedPort > 65535)) {
    throw new Error("Invalid mediasoup announced port.");
  }
  if (!webRtcPort && (!Number.isInteger(rtcMinPort) || !Number.isInteger(rtcMaxPort) || rtcMinPort < 1 || rtcMaxPort <= rtcMinPort)) {
    throw new Error("Invalid mediasoup RTC port range.");
  }
  if (["0.0.0.0", "::"].includes(listenIp) && !announcedAddress) {
    throw new Error("MEDIASOUP_ANNOUNCED_ADDRESS is required when binding mediasoup to a wildcard IP.");
  }

  const worker = await createWorker(webRtcPort ? {} : { rtcMinPort, rtcMaxPort });
  let webRtcServer = null;
  if (webRtcPort && typeof worker.createWebRtcServer === "function") {
    const listenInfos = [
      {
        protocol: "udp",
        ip: listenIp,
        port: webRtcPort,
        ...(announcedAddress ? { announcedAddress } : {}),
      },
      {
        protocol: "tcp",
        ip: listenIp,
        port: webRtcPort,
        ...(announcedAddress ? { announcedAddress } : {}),
      },
    ];
    webRtcServer = await worker.createWebRtcServer({ listenInfos });
    logger.info?.(`[mediasoup] Single-port WebRtcServer listening on ${listenIp}:${webRtcPort} (announced: ${announcedAddress || listenIp}${announcedPort ? `:${announcedPort}` : ""})`);
  }
  const rooms = new Map();
  const peersBySocket = new Map();
  let workerAvailable = true;

  worker.on("died", (error) => {
    workerAvailable = false;
    webRtcServer = null;
    logger.error?.(`[mediasoup] Worker died: ${error?.message || "unknown error"}`);
    for (const peer of peersBySocket.values()) {
      peer.socket.emit("meeting:media:error", {
        message: "The meeting media server stopped. Rejoin after the server is restarted.",
      });
    }
    peersBySocket.clear();
    rooms.clear();
  });

  const getRoom = async (meetingId) => {
    if (!workerAvailable) throw new Error("The mediasoup worker is unavailable.");
    let roomPromise = rooms.get(meetingId);
    if (!roomPromise) {
      roomPromise = worker.createRouter({ mediaCodecs: mediaCodecs() }).then((router) => ({
        meetingId, router, peers: new Map(), producers: new Map(),
      }));
      rooms.set(meetingId, roomPromise);
    }
    try {
      const room = await roomPromise;
      const currentRoom = rooms.get(meetingId);
      if (currentRoom !== roomPromise && currentRoom?.router !== room.router) {
        throw new Error("Meeting media room was closed.");
      }
      if (currentRoom === roomPromise) rooms.set(meetingId, room);
      return room;
    } catch (error) {
      if (rooms.get(meetingId) === roomPromise) rooms.delete(meetingId);
      throw error;
    }
  };

  const notifyProducerClosed = (record) => {
    const { producer, peer, room } = record;
    if (!room.producers.delete(producer.id)) return;
    peer.producers.delete(producer.id);
    for (const other of room.peers.values()) {
      if (other.socket.id === peer.socket.id) continue;
      other.socket.emit("meeting:media:producerClosed", {
        producerId: producer.id,
        peerId: peer.socket.id,
        identity: peer.identity,
      });
    }
  };

  const leave = (socketId) => {
    const peer = peersBySocket.get(socketId);
    if (!peer) return;
    peersBySocket.delete(socketId);
    peer.room.peers.delete(socketId);
    for (const { producer } of peer.producers.values()) producer.close();
    for (const { consumer } of peer.consumers.values()) consumer.close();
    for (const { transport } of peer.transports.values()) transport.close();
    for (const other of peer.room.peers.values()) {
      other.socket.emit("meeting:media:peerLeft", { peerId: socketId, identity: peer.identity });
    }
    if (peer.room.peers.size === 0) {
      peer.room.router.close();
      rooms.delete(peer.meetingId);
    }
  };

  const join = async ({ meetingId, identity, displayName, socket, roomName }) => {
    if (!meetingId || !identity || !socket || !roomName) {
      throw new Error("Meeting media requires an authorized participant and room.");
    }
    const previous = peersBySocket.get(socket.id);
    if (previous?.meetingId === meetingId) {
      previous.identity = identity;
      previous.displayName = displayName || identity;
      previous.roomName = roomName;
      return { routerRtpCapabilities: previous.room.router.rtpCapabilities };
    }
    if (previous) leave(socket.id);

    const room = await getRoom(meetingId);
    if (socket.connected === false) {
      if (room.peers.size === 0) {
        room.router.close();
        rooms.delete(meetingId);
      }
      throw new Error("Meeting media setup was interrupted because the socket disconnected.");
    }
    const peer = {
      meetingId,
      roomName,
      identity,
      displayName: displayName || identity,
      socket,
      room,
      transports: new Map(),
      producers: new Map(),
      consumers: new Map(),
    };
    room.peers.set(socket.id, peer);
    peersBySocket.set(socket.id, peer);
    return { routerRtpCapabilities: room.router.rtpCapabilities };
  };

  const getPeer = (socket) => {
    const peer = peersBySocket.get(socket.id);
    const meetingId = meetingIdFor(socket);
    if (!peer || !meetingId || peer.meetingId !== meetingId || !socket.rooms.has(peer.roomName)) {
      throw new Error("Join the authorized meeting before connecting media.");
    }
    return peer;
  };

  const request = (socket, event, handler) => {
    socket.on(event, (payload, acknowledge) => {
      if (typeof acknowledge !== "function") return;
      Promise.resolve()
        .then(() => handler(getPeer(socket), payload || {}))
        .then((data) => acknowledge({ ok: true, data }))
        .catch((error) => acknowledge({ ok: false, error: error?.message || "Meeting media request failed." }));
    });
  };

  const createTransport = async (peer, direction) => {
    if (direction !== "send" && direction !== "recv") throw new Error("Invalid media transport direction.");
    const listenInfo = (protocol) => ({
      protocol,
      ip: listenIp,
      ...(announcedAddress ? { announcedAddress } : {}),
    });
    const transport = await peer.room.router.createWebRtcTransport({
      listenInfos: [listenInfo("udp"), listenInfo("tcp")],
      enableUdp: true,
      enableTcp: true,
      preferUdp: true,
      initialAvailableOutgoingBitrate: 1_000_000,
    });
    peer.transports.set(transport.id, { transport, direction });
    transport.observer.on("close", () => peer.transports.delete(transport.id));
    return {
      id: transport.id,
      iceParameters: transport.iceParameters,
      iceCandidates: transport.iceCandidates,
      dtlsParameters: transport.dtlsParameters,
      sctpParameters: transport.sctpParameters,
    };
  };

  const requestSocketHandlers = (socket) => {
    request(socket, MEDIA_EVENTS.getCapabilities, (peer) => ({
      routerRtpCapabilities: peer.room.router.rtpCapabilities,
    }));
    request(socket, MEDIA_EVENTS.createTransport, (peer, payload) => createTransport(peer, payload.direction));
    request(socket, MEDIA_EVENTS.connectTransport, async (peer, payload) => {
      const record = peer.transports.get(payload.transportId);
      if (!record) throw new Error("Media transport not found.");
      await record.transport.connect({ dtlsParameters: payload.dtlsParameters });
      return {};
    });
    request(socket, MEDIA_EVENTS.produce, async (peer, payload) => {
      const record = peer.transports.get(payload.transportId);
      if (!record || record.direction !== "send") throw new Error("Send transport not found.");
      if (!["audio", "video"].includes(payload.kind)) throw new Error("Unsupported media kind.");
      if ([...peer.producers.values()].some(({ producer }) => producer.kind === payload.kind)) {
        throw new Error(`A ${payload.kind} track is already published.`);
      }
      const producer = await record.transport.produce({
        kind: payload.kind,
        rtpParameters: payload.rtpParameters,
        appData: { ...(payload.appData || {}), identity: peer.identity },
      });
      const producerRecord = { producer, peer, room: peer.room };
      peer.producers.set(producer.id, producerRecord);
      peer.room.producers.set(producer.id, producerRecord);
      producer.observer.on("close", () => notifyProducerClosed(producerRecord));
      producer.on("transportclose", () => notifyProducerClosed(producerRecord));
      for (const other of peer.room.peers.values()) {
        if (other.socket.id === socket.id) continue;
        other.socket.emit("meeting:media:newProducer", {
          producerId: producer.id,
          peerId: socket.id,
          identity: peer.identity,
          displayName: peer.displayName,
          kind: producer.kind,
          appData: producer.appData,
        });
      }
      return { id: producer.id };
    });
    request(socket, MEDIA_EVENTS.getProducers, (peer) => ({
      producers: [...peer.room.producers.values()]
        .filter(({ peer: owner }) => owner.socket.id !== socket.id)
        .map(({ producer, peer: owner }) => ({
          producerId: producer.id,
          peerId: owner.socket.id,
          identity: owner.identity,
          displayName: owner.displayName,
          kind: producer.kind,
          appData: producer.appData,
        })),
    }));
    request(socket, MEDIA_EVENTS.consume, async (peer, payload) => {
      const transportRecord = peer.transports.get(payload.transportId);
      const producerRecord = peer.room.producers.get(payload.producerId);
      if (!transportRecord || transportRecord.direction !== "recv") throw new Error("Receive transport not found.");
      if (!producerRecord) throw new Error("The participant's media track has already ended.");
      if (!peer.room.router.canConsume({
        producerId: payload.producerId,
        rtpCapabilities: payload.rtpCapabilities,
      })) {
        throw new Error("The browser cannot decode this media track.");
      }
      const consumer = await transportRecord.transport.consume({
        producerId: payload.producerId,
        rtpCapabilities: payload.rtpCapabilities,
        paused: true,
      });
      peer.consumers.set(consumer.id, {
        consumer,
        producerId: producerRecord.producer.id,
        identity: producerRecord.peer.identity,
      });
      consumer.on("producerclose", () => {
        peer.socket.emit("meeting:media:producerClosed", {
          producerId: producerRecord.producer.id,
          peerId: producerRecord.peer.socket.id,
          identity: producerRecord.peer.identity,
        });
      });
      consumer.observer.on("close", () => peer.consumers.delete(consumer.id));
      return {
        id: consumer.id,
        producerId: producerRecord.producer.id,
        peerId: producerRecord.peer.socket.id,
        identity: producerRecord.peer.identity,
        displayName: producerRecord.peer.displayName,
        kind: consumer.kind,
        rtpParameters: consumer.rtpParameters,
        type: consumer.type,
        appData: consumer.appData,
      };
    });
    request(socket, MEDIA_EVENTS.resumeConsumer, async (peer, payload) => {
      const record = peer.consumers.get(payload.consumerId);
      if (!record) throw new Error("Media consumer not found.");
      await record.consumer.resume();
      return {};
    });
    request(socket, MEDIA_EVENTS.closeProducer, (peer, payload) => {
      const record = peer.producers.get(payload.producerId);
      if (record) record.producer.close();
      return {};
    });
  };

  const registeredSockets = new WeakSet();
  const registerSocket = (socket) => {
    if (registeredSockets.has(socket)) return;
    registeredSockets.add(socket);
    requestSocketHandlers(socket);
    socket.on("disconnect", () => leave(socket.id));
  };

  return {
    join,
    leave,
    registerSocket,
    close() {
      for (const socketId of [...peersBySocket.keys()]) leave(socketId);
      worker.close();
    },
  };
}
