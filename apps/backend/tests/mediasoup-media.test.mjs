import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createMeetingMediaServer } from "../meetings/mediasoup.js";

class FakeMediaEntity extends EventEmitter {
  constructor(id, kind = null) {
    super();
    this.id = id;
    this.kind = kind;
    this.observer = new EventEmitter();
    this.iceParameters = {};
    this.iceCandidates = [];
    this.dtlsParameters = {};
    this.sctpParameters = {};
    this.rtpParameters = {};
    this.type = "simple";
    this.appData = {};
  }

  async connect() {}
  async resume() {}
  close() {
    this.observer.emit("close");
    this.emit("transportclose");
    this.emit("producerclose");
  }
}

function fakeSocket(id, identity, meetingId = "room-a") {
  const handlers = new Map();
  const messages = [];
  return {
    id,
    data: { meetingRoom: `meeting:${meetingId}`, meetingName: identity },
    rooms: new Set([id, `meeting:${meetingId}`]),
    messages,
    on(event, handler) { handlers.set(event, handler); },
    emit(event, payload) { messages.push({ event, payload }); },
    fire(event, payload = {}) {
      return new Promise((resolve) => {
        handlers.get(event)(payload, resolve);
      });
    },
  };
}

function fakeWorker() {
  const worker = new EventEmitter();
  let routerCount = 0;
  let entityCount = 0;
  const producers = new Map();
  worker.createRouter = async ({ mediaCodecs }) => {
    routerCount += 1;
    const router = new EventEmitter();
    router.mediaCodecs = mediaCodecs;
    router.rtpCapabilities = { codecs: mediaCodecs };
    router.canConsume = () => true;
    router.close = () => router.emit("close");
    router.createWebRtcTransport = async (options) => {
      const transport = new FakeMediaEntity(`transport-${++entityCount}`);
      transport.options = options;
      transport.produce = async ({ kind }) => {
        const producer = new FakeMediaEntity(`producer-${++entityCount}`, kind);
        producers.set(producer.id, producer);
        return producer;
      };
      transport.consume = async ({ producerId }) => {
        const producer = [...producers.values()].find((item) => item.id === producerId);
        assert.ok(producer);
        return new FakeMediaEntity(`consumer-${++entityCount}`, producer.kind);
      };
      return transport;
    };
    return router;
  };
  worker.close = () => worker.emit("close");
  worker.getRouterCount = () => routerCount;
  return worker;
}

test("authorized meeting peers publish and consume media through one SFU router", async () => {
  const worker = fakeWorker();
  const mediaServer = await createMeetingMediaServer({
    io: {},
    createWorker: async () => worker,
    listenIp: "127.0.0.1",
    rtcMinPort: 40000,
    rtcMaxPort: 40010,
  });
  const alice = fakeSocket("alice", "alice@example.test");
  const bob = fakeSocket("bob", "bob@example.test");
  mediaServer.registerSocket(alice);
  mediaServer.registerSocket(bob);
  await mediaServer.join({
    meetingId: "room-a", identity: "alice@example.test", socket: alice, roomName: "meeting:room-a",
  });
  await mediaServer.join({
    meetingId: "room-a", identity: "bob@example.test", socket: bob, roomName: "meeting:room-a",
  });

  const capabilities = await alice.fire("meeting:media:getRouterRtpCapabilities");
  assert.equal(capabilities.ok, true);
  assert.equal(worker.getRouterCount(), 1);
  const send = await alice.fire("meeting:media:createTransport", { direction: "send" });
  const receive = await bob.fire("meeting:media:createTransport", { direction: "recv" });
  assert.equal(send.ok, true);
  assert.equal(receive.ok, true);
  assert.deepEqual(send.data.iceCandidates, []);

  const published = await alice.fire("meeting:media:produce", {
    transportId: send.data.id,
    kind: "audio",
    rtpParameters: {},
  });
  assert.equal(published.ok, true);
  const notification = bob.messages.find((message) => message.event === "meeting:media:newProducer");
  assert.equal(notification.payload.producerId, published.data.id);

  const consumed = await bob.fire("meeting:media:consume", {
    transportId: receive.data.id,
    producerId: published.data.id,
    rtpCapabilities: {},
  });
  assert.equal(consumed.ok, true);
  assert.equal(consumed.data.peerId, alice.id);
  assert.equal(consumed.data.identity, "alice@example.test");
  assert.equal((await bob.fire("meeting:media:resumeConsumer", { consumerId: consumed.data.id })).ok, true);

  assert.equal((await alice.fire("meeting:media:closeProducer", { producerId: published.data.id })).ok, true);
  mediaServer.leave(alice.id);
  assert.ok(bob.messages.some((message) => message.event === "meeting:media:peerLeft"));
  mediaServer.leave(bob.id);
  mediaServer.close();
});

test("media requests require an active authorized meeting membership", async () => {
  const mediaServer = await createMeetingMediaServer({
    io: {},
    createWorker: async () => fakeWorker(),
    listenIp: "127.0.0.1",
    rtcMinPort: 41000,
    rtcMaxPort: 41010,
  });
  const outsider = fakeSocket("outsider", "outsider@example.test");
  mediaServer.registerSocket(outsider);
  const unauthorized = await outsider.fire("meeting:media:getRouterRtpCapabilities");
  assert.equal(unauthorized.ok, false);

  await mediaServer.join({
    meetingId: "room-a", identity: "outsider@example.test", socket: outsider, roomName: "meeting:room-a",
  });
  outsider.rooms.delete("meeting:room-a");
  const leftRoom = await outsider.fire("meeting:media:getRouterRtpCapabilities");
  assert.equal(leftRoom.ok, false);
  assert.match(leftRoom.error, /authorized meeting/);
  mediaServer.close();
});

test("wildcard media binding requires an announced public address", async () => {
  await assert.rejects(
    createMeetingMediaServer({
      io: {},
      listenIp: "0.0.0.0",
      announcedAddress: "",
      rtcMinPort: 42000,
      rtcMaxPort: 42010,
    }),
    /MEDIASOUP_ANNOUNCED_ADDRESS/,
  );
});
