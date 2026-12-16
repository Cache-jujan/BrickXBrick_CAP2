# Brick x Brick

**Construction Management Information System with Blockchain-Secured Financial Controls**

> A hybrid web and mobile platform for micro-SME construction contractors in the Philippines — combining project management, OCR-powered expense tracking, BIR-compliant receipt validation, multi-layer fraud screening, and a private blockchain audit trail, all designed to work offline on remote construction sites.

**Developed by:** FourLoop() — Carl Rey Tibon · Chelsie Faith Maranga · Judd Jala · Jan Louise Baroro  
**Institution:** Cebu Technological University – Main Campus  
**Pilot Partner:** JJC-R Blueprints and Drafting Services, Consolacion, Northern Cebu

---

## What Problem Does It Solve?

Micro-construction firms (2–20 workers, 2–5 concurrent projects) in the Philippines rely on **paper receipts, Messenger group chats, and spreadsheets** to manage finances and projects. This causes:

- **Lost receipts** — physical documents damaged, altered, or misplaced during audits
- **Duplicate expense submissions** — no automated validation to catch duplicate receipts
- **No budget tracking** — the General Manager can't tell if a project is over budget in real time
- **Untracked work directives** — Site Managers receive instructions via Messenger with no accountability trail
- **No financial audit trail** — contractors can't prove financial integrity to clients or the BIR
- **Field communication failures** — internet outages at remote construction sites stop all work tracking

**Brick x Brick solves all six problems** in one integrated system.

---

## Core Features

### F1. User Management & Role-Based Access Control
- Admin-managed account provisioning (no self-service sign-up)
- Role assignment, login with lockout, and JWT session management
- **General Manager** — oversees budgets, financial reports, approves blockchain verification
- **Project Manager** — manages milestones, tickets, reviews flagged expenses
- **Site Managers** — submit task progress, photo evidence, work updates in the field
- **Purchaser** — submits receipts via OCR, allocates costs across projects, receives material requests
- System Administrator role (handled by the FourLoop team during the pilot)

### F2. Project Initialization
- General Manager creates projects in Draft with budget targets and lifecycle dates
- BOM import and approval, then activation (Draft, Active, Suspended, Completed, Cancelled)

### F3. Milestone and Task Management
- Define milestones and tasks assigned to Site Managers
- Auto-calculate completion percentages and trigger schedule variance alerts

### F4. Project Ticket Management
Replaces Messenger with **two ticket types**:
- **Material Request tickets** → routed to Purchaser for procurement
- **Work Item tickets** → routed to Site Managers for task execution
- Full audit trail on every ticket status change

### F5. Task Progress Updates
- Site Managers submit: completion percentage, photo evidence (JPEG/PNG, max 10 MB), issue reports
- Project Manager acknowledges or flags with a reason
- Offline queue-enabled for field work without connectivity

### F6. Receipt Scanning & Expense Entry (OCR)
- Purchaser captures receipt via camera, gallery, or PDF upload
- Google Gemini automatically extracts fields (vendor, amount, date)
- Manual confirmation before submission prevents extraction errors

### F7. Receipt Validity Check
Automatically verifies three required fields:
- Tax Identification Number (TIN)
- BIR Permit Number
- Official Receipt or Sales Invoice Number (OR/SI)

Classifies receipts as:
- **Formal-Tax-Deductible** — compliant with BIR audit standards
- **Informal** — missing required fields

### F8. Multi-Project Receipt Splitting
- Single bulk receipt split across multiple active projects
- Enforced mathematical reconciliation (no unallocated funds)
- Tracks which cost belongs to which project

### F9. Multi-Layer Expense Screening
Three sequential automated checks before approval:
1. **BIR Receipt Duplicate Check** — same receipt submitted twice?
2. **Vendor List Validation** — vendor on approved list?
3. **Ticket-Receipt Mismatch Detection** — does amount match the material request?

### F10. Offline Operation and Data Synchronization
- Site Managers and Purchaser can submit task updates and expenses **without internet**
- SQLite-backed local queue stores up to **100 entries or 72 continuous hours**
- Automatic sync when connection restored
- Ideal for Northern Cebu construction sites with unreliable connectivity

### F11. Financial Analytics and Reporting
- Budget-vs-actual comparison charts
- Cost variance analysis per project
- BIR tax-deductible expense summary (only Formal-classified receipts)
- Downloadable PDF financial reports
- Real-time dashboard for General Manager

### F12. Blockchain Audit Trail
- Every approved expense generates a **SHA-256 cryptographic hash**
- Hash submitted to **private three-node Geth Proof-of-Authority blockchain**
- General Manager can **verify** expense against on-chain record to prove tamper-proof integrity
- Three validator nodes hosted on separate AWS EC2 instances for decentralization

---

## Architecture Overview

```
┌────────────────────────────────────────────────────────────┐
│                    CLIENT LAYER                            │
├─────────────────────────┬─────────────────────────────────┤
│   Web Dashboard         │   Mobile Application (Android)  │
│   React.js              │   React Native                  │
│   localhost:5173        │   API 8.0+                      │
│   (GM, PM roles)        │   (SM, Purchaser roles)         │
└──────────────┬──────────┴──────────────┬───────────────────┘
               │ HTTP/REST + JWT         │
               └──────────────┬──────────┘
                              │
              ┌───────────────▼────────────────┐
              │    API LAYER                   │
              │  Node.js + Express.js          │
              │  localhost:3000                │
              │                                │
              │  ┌──────────────────────────┐  │
              │  │ Modules:                 │  │
              │  │ • Auth                   │  │
              │  │ • Projects               │  │
              │  │ • Tickets                │  │
              │  │ • Expenses               │  │
              │  │ • Tasks                  │  │
              │  │ • OCR Processing         │  │
              │  │ • BIR Validation         │  │
              │  │ • Blockchain Bridge      │  │
              │  └──────────────────────────┘  │
              └───────────────┬────────────────┘
                              │
              ┌───────────────┴───────────────────────────┐
              │                                           │
    ┌─────────▼────────┐                    ┌────────────▼──────┐
    │  PostgreSQL DB   │                    │  Geth Blockchain  │
    │  (Neon)          │                    │  3-node PoA       │
    │                  │                    │  Network          │
    │  Users           │                    │                   │
    │  Projects        │                    │  Expense Hashes   │
    │  Expenses        │                    │  Audit Trail      │
    │  Tasks           │                    └───────────────────┘
    │  Audit Logs      │
    └──────────────────┘
```

---

## Tech Stack

| Component | Technology |
|-----------|-----------|
| **Backend Runtime** | Node.js 20 LTS |
| **Backend Framework** | Express.js |
| **Web Frontend** | React.js + Vite |
| **Mobile Frontend** | React Native (Android, API 8.0+) |
| **Database** | PostgreSQL (Neon — serverless) |
| **ORM** | Prisma |
| **Authentication** | JWT tokens + bcrypt password hashing |
| **File Upload** | Multer (local storage) |
| **OCR** | Google Gemini API |
| **Blockchain** | Geth (Proof-of-Authority, 3 validators) |
| **Containerization** | Docker + Docker Compose |
| **Cloud Hosting** | AWS EC2 t2 instances (VPS) |

---

## Quick Start (Local Development)

### Prerequisites
- Node.js 20 LTS
- PostgreSQL 16
- Git
- Docker (optional, for blockchain nodes)

### Installation (5 minutes)

```bash
# 1. Clone repo
git clone https://github.com/YOUR_ORG/brick-x-brick.git
cd brick-x-brick

# 2. Set up database
psql -U postgres -c "CREATE DATABASE brickxbrick;"

# 3. Install dependencies
npm run setup

# 4. Configure environment
cp backend/.env.example backend/.env
# Edit backend/.env with your database password

# 5. Run migrations
cd backend
npx prisma migrate dev --name init
npx prisma db seed  # optional: populate test data
```

### Run Locally

Open three terminals:

```bash
# Terminal 1: Backend API
cd backend && npm run dev
# Runs on http://localhost:3000

# Terminal 2: Web Dashboard
cd frontend && npm run dev
# Runs on http://localhost:5173

# Terminal 3: Mobile App
cd mobile && npx expo start
# Scan QR with Expo Go on phone
```

---

## API Reference

**Base URL:** the web dashboard is deployed at <https://brick-x-brick-cap-2.vercel.app/> and reads the API address from `VITE_API_URL` (set in the Vercel project settings). For local development the API is `http://localhost:3000`.

**Authentication:** Include `Authorization: Bearer <token>` header on all protected routes.

> Invite and password-reset emails link to `FRONTEND_URL/set-password`. Every address you use (for example `http://127.0.0.1:5173/**` and `https://brick-x-brick-cap-2.vercel.app/**`) must also be in Supabase → Authentication → URL Configuration → Redirect URLs, or those links stop working.

This is the main set of routes, not every route. The source of truth is `backend/src/routes/*.js` and the mounts in `backend/src/server.js`.

### Auth
There is no self-service sign-up. Accounts are created by a System Administrator (`POST /api/admin/users`), and the person receives a Supabase invite email to set their password.

| Method | Endpoint | Body / Notes |
|--------|----------|--------------|
| POST | `/api/auth/login` | `{ email, password }` |
| POST | `/api/auth/refresh` | `{ refreshToken }` |
| GET | `/api/me` | The signed-in user |

### Projects
| Method | Endpoint | Role |
|--------|----------|------|
| GET | `/api/projects` | General Manager, Project Manager, Site Manager, Purchaser (scoped to their projects) |
| POST | `/api/projects` | General Manager |
| GET | `/api/projects/:id` | General Manager, Project Manager |
| GET | `/api/projects/:id/overview` | General Manager, Project Manager (project, milestones and tasks) |
| PATCH | `/api/projects/:id` | General Manager |
| PATCH | `/api/projects/:id/activate`, `/cancel`, `/suspend`, `/resume`, `/complete` | General Manager |
| PATCH | `/api/projects/:id/site-manager` | General Manager, Project Manager |

### Project Tickets
Material requests, work items and reports are all one resource, told apart by their `ticketType`.

| Method | Endpoint | Role |
|--------|----------|------|
| POST | `/api/tickets` | Site Manager, Project Manager |
| POST | `/api/tickets/batch` | Site Manager, Project Manager |
| GET | `/api/tickets/submitted` | Own tickets |
| GET | `/api/tickets/assigned` | Purchaser |
| GET | `/api/tickets/pending`, `/api/tickets/managed?status=` | Project Manager |
| PATCH | `/api/tickets/:id` | Project Manager (edit) |
| PATCH | `/api/tickets/:id/acknowledge` | Project Manager |
| PATCH | `/api/tickets/:id/resolve` | Purchaser, Project Manager, Site Manager |
| PATCH | `/api/tickets/:id/reject` | Project Manager, Purchaser, Site Manager |

### Expenses (with OCR & BIR Validation)
The receipt is scanned first (`/api/receipts/scan`), then the expense is saved as JSON with the receipt it returned.

| Method | Endpoint | Role |
|--------|----------|------|
| POST | `/api/receipts/scan` | Purchaser, Site Manager, General Manager, Project Manager (multipart/form-data) |
| POST | `/api/expenses` | Purchaser, Site Manager, General Manager, Project Manager |
| GET | `/api/expenses/mine` | Purchaser, Site Manager |
| GET | `/api/expenses`, `/api/expenses/flagged` | General Manager, Project Manager |
| GET | `/api/expenses/:id` | Owner, or the reviewing PM / GM |
| PATCH | `/api/expenses/:id/approve`, `/reject` | Project Manager, General Manager |
| PATCH | `/api/expenses/:id/resubmit` | Purchaser |
| POST | `/api/allocations/preview`, `/api/allocations` | Purchaser, Site Manager, Project Manager, General Manager (split one receipt across requests) |

### Blockchain Audit
| Method | Endpoint | Role |
|--------|----------|------|
| GET | `/api/blockchain/verify/:expenseId` | General Manager |
| GET | `/api/blockchain/summary` | General Manager |
| GET | `/api/blockchain/project/:projectId` | General Manager, Project Manager |
| GET | `/api/blockchain/alerts` | General Manager, System Administrator |
| PATCH | `/api/blockchain/alerts/:id/resolve` | General Manager, System Administrator |

---

## Project Structure

```
backend/                  Node.js + Express API
├── src/
│   ├── server.js         Entry point and route mounts
│   ├── routes/           REST routes (projects, tickets, expenses, allocations, blockchain, ...)
│   ├── lib/              Business logic (OCR, fraud screening, progress, R2 storage, ...)
│   └── middleware/       auth.js, requireRole.js, r2Urls.js
├── scripts/              Migration runner and one-off tools
├── test/                 Backend tests
└── Dockerfile

frontend/                 React + Vite web dashboard (GM, PM, System Administrator)
├── src/
│   ├── api/              API clients
│   ├── auth/  context/  routes/  i18n/  styles/  utils/
│   ├── components/       Shared and per-feature components
│   └── pages/            Admin, Blockchain, Dashboard, Expenses, Milestones, Projects, Reports, Tasks, Tickets, ...
├── public/
└── vercel.json

mobile/                   React Native (Expo) Android app (Site Manager, Purchaser)
├── app/                  Screens and routes (expo-router)
├── components/
├── hooks/  constants/
└── lib/                  API client, offline sync queue, helpers

blockchain/               Geth Proof-of-Authority nodes, cluster and AWS setup, verify scripts
infra/db/                 Database migrations, seeds, checks and templates
shared/                   Shared files (i18n, input limits, purchase-order)
docs/                     Project notes, defense and test evidence
docker-compose.yml        Local PostgreSQL container
```

---

## Deployment

### Cloud Setup
1. Create PostgreSQL on Neon, Supabase, or RDS
2. Deploy backend to AWS, Railway, or Render
3. Deploy web to Vercel
4. Set up 3-node Geth blockchain on separate AWS EC2 instances
5. Update API URLs in mobile app

**No code changes needed** — only `.env` variables and database URLs change.

---

## Evaluation & Research

This system was developed and evaluated using:
- **Design-Science Research** methodology
- **ISO/IEC 25010** quality dimensions (Functional Suitability, Usability, Reliability, Performance Efficiency, Security)
- **One-group pretest-posttest** evaluation with pilot partner JJC-R Blueprints and Drafting Services
- **Wilcoxon Signed-Rank test** for statistical significance at p < 0.05

See CHAPTER_I.md for full capstone documentation.

---

## Troubleshooting

**Backend won't start**
```bash
# Check PostgreSQL is running
psql -U postgres -c "SELECT 1;"
# Or change PORT=3001 in .env
```

**OCR not working**
```bash
# Verify Google Gemini API credentials in .env
# GOOGLE_GEMINI_API_KEY=your-key-here
```

**Mobile can't reach backend**
```bash
# Update IP in mobile/services/api.js
baseURL: 'http://YOUR_MACHINE_IP:3000'
# Phone and laptop must be on same Wi-Fi
```

**Offline queue not syncing**
```bash
# Clear local SQLite cache and reconnect
# Or restart Expo app after regaining connection
```

---

## License

Capstone project for Cebu Technological University – Main Campus. All rights reserved by FourLoop().

---

*Built with PostgreSQL · Prisma · Express · React · React Native · Geth Blockchain*  
*FourLoop() — CTU-Main BSIS Capstone 2024–2025*
