# HireTrack — Backend

REST API for HireTrack, an AI-powered job application management system. Node.js + TypeScript.

## Tech Stack
- **Node.js 22**, **TypeScript**, **Express 5**
- **Prisma 7** ORM with the MariaDB/MySQL driver adapter, on **MySQL 8.0**
- **Zod** for request and environment validation
- **JWT** (`jsonwebtoken`) + **BCrypt** (`bcryptjs`), `USER` / `ADMIN` roles
- **helmet**, **CORS**, **express-rate-limit**
- **Groq API** for the AI career assistant (SSE streaming)
- **OpenAPI 3.1** generated from the Zod schemas, served with Swagger UI
- **Vitest + supertest** integration tests
- **Docker** multi-stage image, **Docker Compose** with MySQL

## Documentation
Architecture and API docs live in `../docs/`:
- `../docs/API.md` — REST API contract (the frontend/backend boundary)
- `../docs/ARCHITECTURE.md` — layers, data flow, AI assistant flow
- `../docs/SECURITY.md` — security baseline and data isolation rules
- `../docs/DECISIONS.md` — ADR-019 covers the move from Spring Boot to TypeScript

---

## Configuration & Environment Variables

Copy `.env.example` to `.env` in `backend/`. The variable names are the same as the previous backend, so an existing `.env` keeps working.

| Variable | Required | Description | Example / Default |
|---|---|---|---|
| `DB_HOST` | Yes* | MySQL hostname | `localhost` |
| `DB_PORT` | Yes* | MySQL port | `3307` (Docker host) / `3306` |
| `DB_NAME` | Yes* | Database name | `hiretrack` |
| `DB_URL` | No | Alternative to the three above: `jdbc:mysql://host:port/db?sslMode=REQUIRED` or `mysql://host:port/db` | — |
| `DB_SSL_MODE` | No | `DISABLED` / `REQUIRED` (encrypt, no CA check) / `VERIFY_CA` / `VERIFY_IDENTITY` | `DISABLED` |
| `DB_USERNAME` | Yes | Database user | `hiretrack_app` |
| `DB_PASSWORD` | Yes | Database password | — |
| `MYSQL_ROOT_PASSWORD` | Docker | Root password for the Compose MySQL container | — |
| `JWT_SECRET` | Yes | HMAC secret, at least 32 characters. Keep the existing value to keep users logged in. | — |
| `JWT_EXPIRATION_MS` | No | Token lifetime | `86400000` (24 h) |
| `FRONTEND_URL` | Prod | Allowed CORS origin besides `http://localhost:5173` | `https://hiretrack.vercel.app` |
| `ADMIN_EMAIL` | No | Comma-separated admin emails, created/promoted on startup | — |
| `ADMIN_PASSWORD` | No | Password for newly created admins (provisioning runs only if both are set) | — |
| `GROQ_API_KEY` | For AI | Groq API key | `gsk_...` |
| `GROQ_MODEL` | For AI | Chat model | `openai/gpt-oss-120b` |
| `GROQ_VISION_MODEL` | No | Model for image attachments (images rejected when unset) | — |
| `GROQ_TEMPERATURE` | No | Sampling temperature | `0.4` |
| `PORT` | No | HTTP port | `8080` |
| `DB_AUTO_UPGRADE` | No | Add missing nullable columns on startup (see below); `false` to manage manually | `true` |

\* or `DB_URL`. The server validates its environment on startup and exits with a clear message if something required is missing.

---

## Running with Docker Compose

```bash
docker compose up --build
```

- API: `http://localhost:8080` — health: `GET /api/health`, DB health: `GET /actuator/health`
- MySQL is exposed on host port `3307` (see ADR-010) and keeps its data in the `mysql_data` volume.

```bash
docker compose ps
docker compose down          # stop (data is kept)
```

## Local Development (without Docker)

Prerequisites: Node.js 20.19+ (22 recommended) and a reachable MySQL 8 database with the HireTrack schema.

```bash
npm install            # also generates the Prisma client
npm run dev            # http://localhost:8080, restarts on change
npm run typecheck
npm run build && npm start   # production build (dist/)
```

### Database schema

The tables already exist (created by the original backend). `prisma/schema.prisma` maps onto them; **no Prisma migrations are run** against existing databases.

Columns added since then (career-assistant skills, education, projects, opening skills, message guidance) are created by `src/db/schemaUpgrade.ts`. It runs on startup unless `DB_AUTO_UPGRADE=false`, and only executes `ALTER TABLE … ADD COLUMN … NULL` for columns that `information_schema` reports missing — it never alters, drops or rewrites existing columns or data. The database user needs `ALTER` permission (the previous backend's `ddl-auto: update` required the same).

```bash
npm run db:check       # read-only: prints SQL that would differ between schema.prisma and the live DB (empty = in sync)
npm run db:upgrade     # apply the additive column upgrade once, then exit
```

For a brand-new, empty database you can create the tables with `npx prisma db push`. Do not run `db push` against a database holding real data without reviewing `npm run db:check` first.

### Tests

Integration tests run the real HTTP app against a **disposable** MySQL database. The test setup refuses any database whose name does not end in `_test` or that is not on localhost.

```bash
# one-off test database (in-memory, removed with the container)
docker run -d --name hiretrack-test-mysql -e MYSQL_ROOT_PASSWORD=test_only_root \
  -e MYSQL_DATABASE=hiretrack_test -p 3310:3306 --tmpfs /var/lib/mysql mysql:8.0

npm test
```

Override the connection with `TEST_DB_HOST`, `TEST_DB_PORT`, `TEST_DB_NAME`, `TEST_DB_USERNAME`, `TEST_DB_PASSWORD`. The Groq API is mocked in tests.

---

## API Documentation

- Swagger UI: `http://localhost:8080/swagger-ui`
- OpenAPI JSON: `http://localhost:8080/v3/api-docs`

Request schemas are generated from the same Zod schemas the routes validate with. Full response shapes are in `../docs/API.md`.

---

## Project Structure

```
src/
├── server.ts            — startup: DB connection, admin provisioning, HTTP server, graceful shutdown
├── app.ts               — Express app: security middleware, route mounting, error handling
├── config/              — environment validation, database connection settings
├── db/prisma.ts         — Prisma Client
├── lib/                 — errors, wall-clock date handling, validation helpers, logger
├── middleware/          — authenticate / requireAdmin, rate limits, error handler
├── docs/openapi.ts      — OpenAPI document
└── modules/
    ├── auth/            — register, login, JWT, admin provisioning
    ├── applications/    — application CRUD with ownership checks
    ├── interviews/      — per-application and global interview routes
    ├── tags/            — tags and application-tag links
    ├── dashboard/       — status counts, upcoming interviews, follow-ups
    ├── openings/        — student browsing/tracking and admin management
    ├── profile/         — profile and resume
    └── assistant/       — career assistant: chat (SSE + JSON), conversations, context and prompt builders,
                           intent/reference resolution, structured-output validation, Groq client
        └── matching/    — deterministic eligibility, skill matching and readiness (no AI)
prisma/schema.prisma     — models mapped to the existing MySQL tables
tests/                   — Vitest + supertest integration tests
```
