# Real-Time Communication App

A runnable video conferencing and collaboration tool based on the task screenshot.

## Features

- Multi-user video calling with WebRTC
- Screen sharing
- Realtime chat and room presence with native Server-Sent Events
- File sharing announcements
- Collaborative whiteboard drawing
- JWT-based user authentication
- AES-GCM encryption for chat payloads in the browser

## Run

```bash
npm install
npm start
```

There are no external npm dependencies, so `npm install` is optional.

Open:

```text
http://localhost:3000
```

Create two users in two browser tabs, join the same room, and allow camera/microphone permissions to test the call.

## Notes

This is a demo implementation. For production, replace the in-memory user store with a database, set a strong `JWT_SECRET`, add HTTPS, persist files to object storage, and use a TURN server for reliable WebRTC connections across restrictive networks.
