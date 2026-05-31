# TCP Bridge

Linux-safe TCP bridge for the attendance device. It does not depend on FKBridge or FK623Attend.dll.

## What it does

- Connects and disconnects from the attendance device
- Pushes students/users to the device, one record at a time through the backend
- Pulls device users/students
- Pulls attendance logs
- Exposes health and compatibility endpoints for the existing backend and frontend

## Local run

```bash
npm install
npm start
```

Default port: `5001`

## Docker run

```bash
docker compose up -d --build
```

The service exposes `http://localhost:5001/api/health`.

## Linux VPS deployment

1. Install Docker and Docker Compose on the VPS.
2. Copy the `tcp-bridge` folder to the server.
3. Create a `.env` file from `.env.example`.
4. Set the device IP/port in the backend when connecting.
5. Start the bridge with `docker compose up -d --build`.

If the backend runs in another container or host, point `TCP_BRIDGE_URL` to the bridge URL, for example `http://your-vps-ip:5001`.

## Testing with a real device

1. Check bridge health: `GET /api/health`
2. Connect the device through the backend `POST /api/devices/connect`
3. Pull users: `POST /api/device/pull-users`
4. Push students: `POST /api/device/push-students`
5. Pull logs: `POST /api/attendance/pull`

If connect works but push or pull fails, enable `DEBUG_TCP=true` and collect the command/response traces. Those traces are what I need to extend the protocol layer safely.

## Compatibility notes

- `/api/devices/*` compatibility routes are available for the existing frontend/backend.
- `reboot` is intentionally not implemented in the Linux bridge.
- The exact proprietary device protocol still needs packet samples for deeper support such as new commands or alternate record formats.