# Switchboard — Shared Team Inbox (MERN Stack)

A real-time, multi-tenant customer support inbox built with **React 19 (Vite) + Tailwind CSS**, **Node.js + Express**, **MongoDB**, and **Redis**.

Customers contact a business via Pigeon (simulated messaging provider). Support agents log in via OpenID Connect (PKCE), view conversations and message streams in real time via WebSockets, reply to customers, claim conversations, and leave internal encrypted notes.

---

## Architecture

- **Frontend**: React 19, Vite 8, Tailwind CSS v4, Lucide Icons
- **Backend**: Express, TypeScript, Node.js 22+
- **Database**: MongoDB (Conversations, Messages, Notes, Audit Logs, Sessions)
- **Cache & Pub/Sub**: Redis (Rate limiting, outbox locking, WebSocket broadcast across server instances)
- **Messaging Provider**: Pigeon simulator (:4010)
- **Identity Provider**: OpenID Connect with PKCE (:4020)

---

## Getting Started

### 1. Install Dependencies
```bash
npm run scaffold:install
```

### 2. Start Simulators and Data Stores
With Docker:
```bash
npm run up
```
Without Docker (starts MongoDB, Redis RESP, Pigeon, IdP, and Paybox in Node):
```bash
npm run mocks
```

### 3. Start Development Servers
In separate terminal windows:
```bash
npm run scaffold:server    # Backend API on http://localhost:4000
npm run scaffold:web       # Vite React App on http://localhost:5173
```
Open **[http://localhost:5173](http://localhost:5173)** in your browser to use the app.

---

## Test Users (Mock IdP)

| Name | User ID (`sub`) | Email | Workspace & Role |
| :--- | :--- | :--- | :--- |
| **Asha Rao** | `u_asha` | `asha@acme.test` | `ws_acme` (admin) |
| **Ben Ortiz** | `u_ben` | `ben@acme.test` | `ws_acme` (agent) |
| **Chloe Martin** | `u_chloe` | `chloe@globex.test` | `ws_globex` (admin) |
| **Dev Patel** | `u_dev` | `dev@globex.test` | `ws_globex` (agent) |
| **Eli Novak** | `u_eli` | `eli@contractor.test` | `ws_acme` (agent), `ws_globex` (agent) |

---

## Verification & Automated Checks

To run the automated grader tests:
```bash
# Level 1 check (stop your dev server first)
npm run check

# Full check (Levels 1, 2, 3, 5)
npm run check:full
```
