const authPanel = document.querySelector("#authPanel");
const workspace = document.querySelector("#workspace");
const authForm = document.querySelector("#authForm");
const registerButton = document.querySelector("#registerButton");
const authStatus = document.querySelector("#authStatus");
const roomForm = document.querySelector("#roomForm");
const roomIdInput = document.querySelector("#roomId");
const localVideo = document.querySelector("#localVideo");
const remoteVideos = document.querySelector("#remoteVideos");
const peopleList = document.querySelector("#peopleList");
const messages = document.querySelector("#messages");
const chatForm = document.querySelector("#chatForm");
const chatInput = document.querySelector("#chatInput");
const fileInput = document.querySelector("#fileInput");
const filesList = document.querySelector("#filesList");
const cameraButton = document.querySelector("#cameraButton");
const micButton = document.querySelector("#micButton");
const screenButton = document.querySelector("#screenButton");
const hangupButton = document.querySelector("#hangupButton");
const canvas = document.querySelector("#whiteboard");
const clearBoard = document.querySelector("#clearBoard");
const colorPicker = document.querySelector("#colorPicker");
const brushSize = document.querySelector("#brushSize");
const ctx = canvas.getContext("2d");

let token = localStorage.getItem("rtc-token");
let username = localStorage.getItem("rtc-user");
let clientId = crypto.randomUUID();
let roomId = "team-room";
let events;
let localStream;
let encryptionKey;
const peers = new Map();
const rtcConfig = { iceServers: [{ urls: "stun:stun.l.google.com:19302" }] };

async function requestJson(url, body, authorized = false) {
  const response = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(authorized ? { Authorization: `Bearer ${token}` } : {})
    },
    body: JSON.stringify(body)
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.message || "Request failed");
  return data;
}

async function authenticate(mode) {
  authStatus.textContent = "";
  const form = new FormData(authForm);
  try {
    const data = await requestJson(`/api/${mode}`, {
      username: form.get("username"),
      password: form.get("password")
    });
    token = data.token;
    username = data.username;
    localStorage.setItem("rtc-token", token);
    localStorage.setItem("rtc-user", username);
    showWorkspace();
  } catch (error) {
    authStatus.textContent = error.message;
  }
}

function showWorkspace() {
  authPanel.classList.add("hidden");
  workspace.classList.remove("hidden");
  joinRoom(roomIdInput.value);
}

function listen(type, handler) {
  events.addEventListener(type, (event) => handler(JSON.parse(event.data)));
}

async function joinRoom(nextRoomId) {
  roomId = String(nextRoomId || "team-room").trim() || "team-room";
  events?.close();
  peers.forEach((peer) => peer.close());
  peers.clear();
  remoteVideos.innerHTML = "";
  const params = new URLSearchParams({ token, roomId, clientId });
  events = new EventSource(`/api/events?${params}`);

  listen("room:joined", async ({ users, encryptionSalt }) => {
    encryptionKey = await makeEncryptionKey(roomId, encryptionSalt);
    renderPeople(users);
    await startCamera();
    users.filter((user) => user.id !== clientId).forEach((user) => callPeer(user.id));
  });
  listen("room:users", renderPeople);
  listen("peer:joined", (peer) => addSystemMessage(`${peer.username} joined the room.`));
  listen("peer:left", removePeer);
  listen("signal:offer", handleOffer);
  listen("signal:answer", handleAnswer);
  listen("signal:ice", handleIce);
  listen("chat:message", renderEncryptedMessage);
  listen("file:share", renderFileShare);
  listen("whiteboard:draw", drawRemoteStroke);
  listen("whiteboard:clear", clearCanvas);
}

async function broadcast(type, payload = {}) {
  await requestJson("/api/broadcast", { roomId, type, payload, exceptId: clientId }, true);
}

async function signal(to, type, payload = {}) {
  await requestJson("/api/signal", { to, from: clientId, type, ...payload }, true);
}

async function startCamera() {
  if (localStream) return localStream;
  localStream = await navigator.mediaDevices.getUserMedia({ video: true, audio: true });
  localVideo.srcObject = localStream;
  return localStream;
}

function createPeer(peerId) {
  const peer = new RTCPeerConnection(rtcConfig);
  peers.set(peerId, peer);
  localStream?.getTracks().forEach((track) => peer.addTrack(track, localStream));
  peer.onicecandidate = (event) => {
    if (event.candidate) signal(peerId, "signal:ice", { candidate: event.candidate });
  };
  peer.ontrack = (event) => {
    let video = document.querySelector(`[data-peer="${peerId}"]`);
    if (!video) {
      video = document.createElement("video");
      video.autoplay = true;
      video.playsInline = true;
      video.dataset.peer = peerId;
      remoteVideos.append(video);
    }
    video.srcObject = event.streams[0];
  };
  return peer;
}

async function callPeer(peerId) {
  await startCamera();
  const peer = createPeer(peerId);
  const offer = await peer.createOffer();
  await peer.setLocalDescription(offer);
  signal(peerId, "signal:offer", { description: peer.localDescription });
}

async function handleOffer({ from, description }) {
  await startCamera();
  const peer = createPeer(from);
  await peer.setRemoteDescription(description);
  const answer = await peer.createAnswer();
  await peer.setLocalDescription(answer);
  signal(from, "signal:answer", { description: peer.localDescription });
}

async function handleAnswer({ from, description }) {
  const peer = peers.get(from);
  if (peer) await peer.setRemoteDescription(description);
}

async function handleIce({ from, candidate }) {
  const peer = peers.get(from);
  if (peer && candidate) await peer.addIceCandidate(candidate);
}

function removePeer(peerId) {
  peers.get(peerId)?.close();
  peers.delete(peerId);
  document.querySelector(`[data-peer="${peerId}"]`)?.remove();
}

async function replaceVideoTrack(track) {
  for (const peer of peers.values()) {
    const sender = peer.getSenders().find((item) => item.track?.kind === "video");
    if (sender) await sender.replaceTrack(track);
  }
}

async function makeEncryptionKey(secret, saltText) {
  const encoder = new TextEncoder();
  const base = await crypto.subtle.importKey("raw", encoder.encode(secret), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", salt: encoder.encode(saltText), iterations: 100000, hash: "SHA-256" },
    base,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  );
}

async function encryptText(text) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, encryptionKey, new TextEncoder().encode(text));
  return {
    iv: btoa(String.fromCharCode(...iv)),
    cipherText: btoa(String.fromCharCode(...new Uint8Array(encrypted)))
  };
}

async function decryptText(payload) {
  const iv = Uint8Array.from(atob(payload.iv), (char) => char.charCodeAt(0));
  const data = Uint8Array.from(atob(payload.cipherText), (char) => char.charCodeAt(0));
  const decrypted = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, encryptionKey, data);
  return new TextDecoder().decode(decrypted);
}

async function renderEncryptedMessage(message) {
  const text = await decryptText(message);
  const item = document.createElement("div");
  item.className = "message";
  item.innerHTML = `<strong></strong><span></span>`;
  item.querySelector("strong").textContent = message.from;
  item.querySelector("span").textContent = text;
  messages.append(item);
  messages.scrollTop = messages.scrollHeight;
}

function addSystemMessage(text) {
  const item = document.createElement("div");
  item.className = "message";
  item.textContent = text;
  messages.append(item);
}

function renderPeople(users) {
  peopleList.innerHTML = "";
  users.forEach((user) => {
    const item = document.createElement("li");
    item.textContent = `${user.username}${user.id === clientId ? " (you)" : ""}`;
    peopleList.append(item);
  });
}

function renderFileShare(file) {
  const item = document.createElement("div");
  item.className = "file-card";
  item.innerHTML = `<strong></strong><p></p>`;
  item.querySelector("strong").textContent = `${file.name} (${Math.round(file.size / 1024)} KB)`;
  item.querySelector("p").textContent = `Shared by ${file.from}`;
  filesList.prepend(item);
}

function clearCanvas() {
  ctx.clearRect(0, 0, canvas.width, canvas.height);
}

function drawLine(stroke) {
  ctx.strokeStyle = stroke.color;
  ctx.lineWidth = stroke.size;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(stroke.from.x, stroke.from.y);
  ctx.lineTo(stroke.to.x, stroke.to.y);
  ctx.stroke();
}

function pointerPosition(event) {
  const rect = canvas.getBoundingClientRect();
  return {
    x: ((event.clientX - rect.left) / rect.width) * canvas.width,
    y: ((event.clientY - rect.top) / rect.height) * canvas.height
  };
}

let drawing = false;
let lastPoint = null;

authForm.addEventListener("submit", (event) => {
  event.preventDefault();
  authenticate("login");
});
registerButton.addEventListener("click", () => authenticate("register"));
roomForm.addEventListener("submit", (event) => {
  event.preventDefault();
  joinRoom(roomIdInput.value);
});
chatForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!chatInput.value.trim()) return;
  const payload = await encryptText(chatInput.value.trim());
  await broadcast("chat:message", payload);
  renderEncryptedMessage({ ...payload, from: username });
  chatInput.value = "";
});
fileInput.addEventListener("change", () => {
  const file = fileInput.files[0];
  if (!file) return;
  const payload = { name: file.name, size: file.size, type: file.type };
  broadcast("file:share", payload);
  renderFileShare({ ...payload, from: username });
  fileInput.value = "";
});
cameraButton.addEventListener("click", () => {
  localStream?.getVideoTracks().forEach((track) => {
    track.enabled = !track.enabled;
    cameraButton.textContent = track.enabled ? "Camera" : "Camera off";
  });
});
micButton.addEventListener("click", () => {
  localStream?.getAudioTracks().forEach((track) => {
    track.enabled = !track.enabled;
    micButton.textContent = track.enabled ? "Mic" : "Muted";
  });
});
screenButton.addEventListener("click", async () => {
  const screenStream = await navigator.mediaDevices.getDisplayMedia({ video: true });
  const screenTrack = screenStream.getVideoTracks()[0];
  await replaceVideoTrack(screenTrack);
  localVideo.srcObject = screenStream;
  screenTrack.onended = async () => {
    const cameraTrack = localStream.getVideoTracks()[0];
    await replaceVideoTrack(cameraTrack);
    localVideo.srcObject = localStream;
  };
});
hangupButton.addEventListener("click", () => {
  peers.forEach((peer) => peer.close());
  peers.clear();
  remoteVideos.innerHTML = "";
  localStream?.getTracks().forEach((track) => track.stop());
  localStream = null;
  localVideo.srcObject = null;
});
canvas.addEventListener("pointerdown", (event) => {
  drawing = true;
  lastPoint = pointerPosition(event);
});
canvas.addEventListener("pointermove", (event) => {
  if (!drawing) return;
  const nextPoint = pointerPosition(event);
  const stroke = { from: lastPoint, to: nextPoint, color: colorPicker.value, size: Number(brushSize.value) };
  drawLine(stroke);
  broadcast("whiteboard:draw", stroke);
  lastPoint = nextPoint;
});
window.addEventListener("pointerup", () => {
  drawing = false;
  lastPoint = null;
});
clearBoard.addEventListener("click", () => {
  clearCanvas();
  broadcast("whiteboard:clear");
});

if (token && username) showWorkspace();
