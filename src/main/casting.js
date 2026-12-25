"use strict";
const net = require("node:net"), http = require("node:http"), dgram = require("node:dgram"), crypto = require("node:crypto"), { Readable } = require("node:stream"), { pipeline } = require("node:stream/promises");
const { XMLParser, XMLBuilder } = require("fast-xml-parser");
const { fault } = require("./libraryData");
function lan(address) {
  if (net.isIP(address) !== 4) return false;
  const n = address.split(".").map(Number);
  return n[0] === 10 || n[0] === 192 && n[1] === 168 || n[0] === 172 && n[1] >= 16 && n[1] <= 31;
}
function packet(opcode, body) {
  const data = body === void 0 ? Buffer.alloc(0) : Buffer.from(JSON.stringify(body));
  if (data.length > 31999) throw fault("CAST_PACKET_TOO_LARGE");
  const header = Buffer.alloc(5);
  header.writeUInt32LE(data.length + 1);
  header[4] = opcode;
  return Buffer.concat([header, data]);
}
function deviceUrl(value, host) {
  try {
    const url = new URL(value);
    return url.protocol === "http:" && url.hostname === host && !url.username && !url.password && !url.hash ? url : null;
  } catch {
    return null;
  }
}
async function small(response) {
  if (!response.ok) throw fault("CAST_DEVICE_REQUEST_FAILED");
  let bytes = 0;
  const chunks = [];
  for await (const chunk of response.body || []) {
    bytes += chunk.length;
    if (bytes > 262144) throw fault("CAST_DESCRIPTION_TOO_LARGE");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString();
}
function createCasting({ youtube, emit = () => {
}, fetcher = fetch, discoverySeeds = [] }) {
  const devices = /* @__PURE__ */ new Map(), parser = new XMLParser({ ignoreAttributes: false, processEntities: false, removeNSPrefix: true }), builder = new XMLBuilder({ ignoreAttributes: false, format: false });
  let discovering = null, session = null, generation = 0, disposed = false;
  const status = () => ({ active: Boolean(session), device: session ? publicDevice(session.device) : null, playing: session?.playing || false, position: session?.position || 0, error: session?.error || "" });
  function publicDevice(d) {
    return { id: d.id, name: d.name, protocol: d.protocol };
  }
  function add(value) {
    if (!lan(value.host) || devices.size >= 100) return;
    const key = `${value.protocol}:${value.host}:${value.port || ""}`;
    if (!devices.has(key)) devices.set(key, { ...value, id: crypto.randomUUID() });
  }
  for (const device of discoverySeeds) add(device);
  async function discover() {
    if (discovering) return discovering;
    discovering = (async () => {
      const udp = dgram.createSocket("udp4"), mdns = require("multicast-dns")(), records = /* @__PURE__ */ new Map(), tasks = [];
      const locationSeen = /* @__PURE__ */ new Set();
      udp.on("error", () => {
      });
      mdns.on("error", () => {
      });
      udp.on("message", (bytes, remote) => {
        if (bytes.length > 8192 || !lan(remote.address)) return;
        const headers = new Map(bytes.toString().split(/\r?\n/).slice(1).map((line) => {
          const i = line.indexOf(":");
          return [line.slice(0, i).toLowerCase(), line.slice(i + 1).trim()];
        }));
        const url = deviceUrl(headers.get("location"), remote.address);
        if (!url || locationSeen.has(url.href) || locationSeen.size >= 100) return;
        locationSeen.add(url.href);
        tasks.push((async () => {
          const text = await small(await fetcher(url, { redirect: "error", signal: AbortSignal.timeout(2500) }));
          if (/<!DOCTYPE|<!ENTITY/i.test(text)) return;
          const root = parser.parse(text).root?.device;
          if (!root) return;
          const pending = [root];
          while (pending.length) {
            const device = pending.pop();
            let services = device.serviceList?.service || [];
            if (!Array.isArray(services)) services = [services];
            const service = services.find((item) => /^urn:schemas-upnp-org:service:AVTransport:\d+$/.test(item.serviceType));
            if (service) {
              const control = deviceUrl(new URL(service.controlURL, url).href, remote.address);
              if (control) add({ host: remote.address, name: String(device.friendlyName || root.friendlyName || remote.address).slice(0, 200), protocol: /sonos/i.test(String(root.manufacturer)) ? "sonos" : "dlna", control: control.href, serviceType: service.serviceType });
            }
            let children = device.deviceList?.device || [];
            if (!Array.isArray(children)) children = [children];
            pending.push(...children.slice(0, 50));
          }
        })().catch(() => {
        }));
      });
      mdns.on("response", (response) => {
        for (const record of [...response.answers || [], ...response.additionals || []]) {
          if (records.size < 1e3) records.set(`${record.type}:${record.name}`, record);
        }
        for (const record of records.values()) {
          if (record.type !== "SRV") continue;
          const protocol = record.name.endsWith("._googlecast._tcp.local") ? "googlecast" : record.name.endsWith("._fcast._tcp.local") ? "fcast" : null;
          if (!protocol) continue;
          const host = records.get(`A:${record.data.target}`)?.data;
          if (lan(host)) add({ host, port: record.data.port, name: record.name.split("._")[0].slice(0, 200), protocol });
        }
      });
      try {
        await new Promise((resolve) => udp.bind(0, "0.0.0.0", resolve));
        const request = Buffer.from('M-SEARCH * HTTP/1.1\r\nHOST: 239.255.255.250:1900\r\nMAN: "ssdp:discover"\r\nMX: 2\r\nST: urn:schemas-upnp-org:device:MediaRenderer:1\r\n\r\n');
        udp.send(request, 1900, "239.255.255.250", () => {
        });
        mdns.query([{ name: "_googlecast._tcp.local", type: "PTR" }, { name: "_fcast._tcp.local", type: "PTR" }]);
        await new Promise((resolve) => setTimeout(resolve, 3e3));
        await Promise.allSettled(tasks);
        return [...devices.values()].map(publicDevice);
      } finally {
        udp.close();
        mdns.destroy();
      }
    })().finally(() => {
      discovering = null;
    });
    return discovering;
  }
  async function soap(device, action, args) {
    const xml = builder.build({ "s:Envelope": { "@_xmlns:s": "http://schemas.xmlsoap.org/soap/envelope/", "@_s:encodingStyle": "http://schemas.xmlsoap.org/soap/encoding/", "s:Body": { [`u:${action}`]: { "@_xmlns:u": device.serviceType, InstanceID: 0, ...args } } } });
    await small(await fetcher(device.control, { method: "POST", redirect: "error", signal: AbortSignal.timeout(6e3), headers: { "Content-Type": "text/xml; charset=utf-8", SOAPAction: `"${device.serviceType}#${action}"` }, body: xml }));
  }
  async function relay(device, upstream) {
    if (!/^https:\/\/[^/]+\.googlevideo\.com\//.test(upstream)) throw fault("CAST_MEDIA_UNAVAILABLE");
    const route = net.createConnection({ host: device.host, port: device.port || Number(new URL(device.control).port) || 80 });
    route.on("error", () => {
    });
    await new Promise((resolve, reject) => {
      route.once("connect", resolve);
      route.once("error", reject);
      route.setTimeout(3e3, () => route.destroy(fault("CAST_CONNECT_TIMEOUT")));
    });
    const local = route.localAddress;
    route.destroy();
    const token = crypto.randomBytes(32).toString("hex"), controllers = /* @__PURE__ */ new Set(), sockets = /* @__PURE__ */ new Set();
    const server = http.createServer((req, res) => {
      void (async () => {
        if (req.socket.remoteAddress !== device.host || req.url !== `/${token}` || !["GET", "HEAD"].includes(req.method)) {
          res.writeHead(403).end();
          return;
        }
        if (req.headers.range && !/^bytes=\d*-\d*$/.test(req.headers.range)) {
          res.writeHead(416).end();
          return;
        }
        const controller = new AbortController();
        controllers.add(controller);
        res.on("close", () => controller.abort());
        req.socket.setTimeout(9e5, () => controller.abort());
        const deadline = setTimeout(() => controller.abort(), 15e3);
        try {
          const response = await fetcher(upstream, { method: req.method, redirect: "error", headers: req.headers.range ? { Range: req.headers.range } : {}, signal: controller.signal });
          clearTimeout(deadline);
          if (![200, 206, 416].includes(response.status)) {
            await response.body?.cancel();
            res.writeHead(502).end();
            return;
          }
          const type = response.headers.get("content-type") || "application/octet-stream";
          if (/text|json|html/i.test(type)) {
            await response.body?.cancel();
            res.writeHead(502).end();
            return;
          }
          res.statusCode = response.status;
          for (const key of ["content-type", "content-length", "content-range", "accept-ranges"]) if (response.headers.has(key)) res.setHeader(key, response.headers.get(key));
          res.setHeader("Cache-Control", "no-store");
          if (req.method === "HEAD") {
            await response.body?.cancel();
            res.end();
          } else await pipeline(Readable.fromWeb(response.body), res);
        } finally {
          clearTimeout(deadline);
          controllers.delete(controller);
        }
      })().catch(() => {
        if (!res.headersSent) res.writeHead(502);
        res.end();
      });
    });
    server.on("connection", (socket) => {
      sockets.add(socket);
      socket.on("close", () => sockets.delete(socket));
    });
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, local, resolve);
    });
    return { url: `http://${local}:${server.address().port}/${token}`, close() {
      for (const controller of controllers) controller.abort();
      for (const socket of sockets) socket.destroy();
      server.close();
    } };
  }
  async function stop() {
    generation++;
    const old = session;
    session = null;
    if (!old) return status();
    try {
      await old.command("stop");
    } catch {
    } finally {
      old.close();
      old.relay.close();
    }
    emit("cast.state", status());
    return status();
  }
  async function start(id, track, position = 0) {
    if (disposed) throw fault("CAST_CLOSED");
    const device = [...devices.values()].find((value) => value.id === id);
    if (!device) throw fault("CAST_DEVICE_NOT_FOUND");
    if (!/^[\w-]{11}$/.test(track?.videoId || track?.id || "") || track.local) throw fault("CAST_TRACK_UNSUPPORTED");
    await stop();
    const token = ++generation;
    const stream = await youtube.playback(track.videoId || track.id, null, "balanced"), r = await relay(device, stream.streamUrl);
    let client, transport;
    try {
      if (device.protocol === "googlecast") {
        const { PersistentClient, DefaultMediaApp } = require("@jlaramie/chromecast-client");
        const silent = () => {
        };
        client = new PersistentClient({ host: device.host, port: device.port || 8009, timeout: 3e3, requestTimeout: 6e3, logger: { error: silent, warn: silent, info: silent, debug: silent, verbose: silent } });
        await client.connect({ signal: AbortSignal.timeout(5e3) });
        const media = (await DefaultMediaApp.launchAndJoin({ client })).unwrapAndThrow();
        (await media.load({ media: { contentId: r.url, contentType: String(stream.mimeType || "audio/mp4").split(";")[0], streamType: "BUFFERED", metadata: { metadataType: 3, title: String(track.title || "").slice(0, 512) } }, currentTime: position, autoplay: true })).unwrapAndThrow();
        transport = { command: async (action, value) => {
          const result = await (action === "seek" ? media.seek({ currentTime: value }) : action === "pause" ? media.pause() : action === "resume" ? media.play() : media.stop());
          result.unwrapAndThrow();
        }, close: () => client.close() };
      } else if (device.protocol === "fcast") {
        const socket = net.createConnection({ host: device.host, port: device.port || 46899 });
        client = socket;
        socket.on("error", () => {
        });
        await new Promise((resolve, reject) => {
          socket.once("connect", resolve);
          socket.once("error", reject);
          socket.setTimeout(5e3, () => socket.destroy(fault("CAST_CONNECT_TIMEOUT")));
        });
        socket.setTimeout(0);
        let input = Buffer.alloc(0);
        socket.on("data", (data) => {
          input = Buffer.concat([input, data]);
          while (input.length >= 4) {
            const size = input.readUInt32LE();
            if (size < 1 || size > 32e3) {
              socket.destroy();
              return;
            }
            if (input.length < size + 4) break;
            const op = input[4];
            if (op === 12) socket.write(packet(13));
            input = input.subarray(size + 4);
          }
        });
        socket.write(packet(11, { version: 3 }));
        socket.write(packet(1, { container: String(stream.mimeType || "audio/mp4").split(";")[0], url: r.url, time: position, speed: 1 }));
        transport = { command: async (action, value) => {
          if (socket.destroyed) throw fault("CAST_DISCONNECTED");
          socket.write(packet({ pause: 2, resume: 3, stop: 4, seek: 5 }[action], action === "seek" ? { time: value } : void 0));
        }, close: () => socket.destroy() };
      } else {
        await soap(device, "SetAVTransportURI", { CurrentURI: r.url, CurrentURIMetaData: "" });
        await soap(device, "Play", { Speed: 1 });
        if (position > 0) await soap(device, "Seek", { Unit: "REL_TIME", Target: new Date(position * 1e3).toISOString().slice(11, 19) });
        transport = { command: (action, value) => soap(device, { pause: "Pause", resume: "Play", stop: "Stop", seek: "Seek" }[action], action === "seek" ? { Unit: "REL_TIME", Target: new Date(value * 1e3).toISOString().slice(11, 19) } : action === "resume" ? { Speed: 1 } : {}), close() {
        } };
      }
      if (token !== generation || disposed) throw fault("CAST_CANCELLED");
      session = { device, relay: r, ...transport, playing: true, position };
      emit("cast.state", status());
      return status();
    } catch (error) {
      transport?.close();
      client?.close?.();
      client?.destroy?.();
      r.close();
      throw fault(error.code || "CAST_START_FAILED");
    }
  }
  async function command(action, value) {
    if (!session) throw fault("CAST_NOT_ACTIVE");
    if (!["pause", "resume", "stop", "seek"].includes(action)) throw fault("INVALID_CAST_COMMAND");
    if (action === "stop") return stop();
    if (action === "seek" && (!Number.isFinite(value) || value < 0 || value > 86400)) throw fault("INVALID_CAST_POSITION");
    await session.command(action, value);
    if (action === "seek") session.position = value;
    else session.playing = action === "resume";
    emit("cast.state", status());
    return status();
  }
  return { discover, status, devices: () => [...devices.values()].map(publicDevice), start, command, async dispose() {
    disposed = true;
    await stop();
  } };
}
module.exports = { createCasting, lan, packet, deviceUrl };
