# Furnishka Order Routing API

![Node.js](https://img.shields.io/badge/Node.js-18+-339933?logo=node.js&logoColor=white)
![Express](https://img.shields.io/badge/Express-4.x-000000?logo=express&logoColor=white)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-15+-4169E1?logo=postgresql&logoColor=white)
![Tests](https://img.shields.io/badge/tests-Jest-C21325?logo=jest&logoColor=white)

A production-minded order routing service that validates delivery requests, matches them to an available driver and truck, and persists assignments in PostgreSQL.

The service handles routing constraints, express-order priority, batch requests, duplicate retries, concurrent reservations, and assignment lifecycle operations.

## Features

- **Deterministic routing** across distance, capacity, specialist equipment, driver rating, and order priority
- **Transactional reservations** that prevent a driver or truck from receiving two open assignments
- **Idempotent retries** for repeated order IDs
- **Batch routing** with express-first processing and independent per-order outcomes
- **Assignment lifecycle** for open, completed, and cancelled deliveries
- **CSV loading** with validation, duplicate detection, and clear rejected-row reports
- **Isolated integration testing** against a dedicated PostgreSQL database

## Tech Stack

| Area | Technology |
| --- | --- |
| Runtime | Node.js |
| Web framework | Express |
| Database | PostgreSQL |
| Database driver | `pg` |
| Validation | Zod |
| Unit and API testing | Jest, Supertest |

## Project Structure

```text
src/
  controllers/       HTTP request handlers
  repositories/      PostgreSQL queries and transactions
  services/          Routing and order orchestration
  validators/        Request validation
  utils/             Haversine and trip calculations
database/
  schema.sql         Tables and assignment constraints
data/
  *.csv              Initial fleet and order data
scripts/
  init-db.js         Initialize the database schema
  seed.js            Validate and load CSV data
  route-samples.js   Route sample orders through the running API
tests/
  unit/              Routing, validation, and controller tests
  integration/       Database-backed API tests
```

## Getting Started

### Prerequisites

- Node.js 18 or newer
- PostgreSQL 15 or newer
- `npm`

### 1. Install dependencies

```bash
npm install
```

### 2. Configure the environment

```bash
cp .env.example .env
```

Update `.env` for your PostgreSQL installation:

| Variable | Default | Purpose |
| --- | --- | --- |
| `DB_HOST` | `/tmp` | PostgreSQL host or Unix socket directory |
| `DB_PORT` | `5432` | PostgreSQL port |
| `DB_NAME` | `order_routing_db` | Application database |
| `DB_USER` | System user | PostgreSQL role |
| `DB_PASSWORD` | Empty | PostgreSQL password |
| `DB_POOL_MAX` | `20` | Maximum pool connections |
| `PORT` | `3000` | API port |
| `NODE_ENV` | `development` | Runtime environment |

On macOS installations with PostgreSQL listening over TCP, set `DB_HOST=localhost`.

### 3. Create and initialize the database

Create the application database if it does not already exist:

```bash
createdb order_routing_db
```

Create the schema:

```bash
npm run init-db
```

Load the supplied CSV data:

```bash
npm run seed
```

> [!WARNING]
> Seeding truncates the assignment, order, truck, and driver tables in `DB_NAME`. It is intended for disposable development databases only.

### 4. Start the API

```bash
npm start
```

For automatic restarts during development:

```bash
npm run dev
```

Verify the service:

```bash
curl http://localhost:3000/health
```

```json
{
  "status": "ok",
  "timestamp": "2026-12-17T14:10:57.453Z"
}
```

## API Overview

All request and response bodies use JSON.

| Method | Endpoint | Description |
| --- | --- | --- |
| `GET` | `/health` | Health check |
| `GET` | `/drivers` | List drivers; add `?available=true` |
| `GET` | `/trucks` | List trucks; add `?available=true` |
| `POST` | `/orders/route` | Route one order |
| `POST` | `/orders/route-batch` | Route a batch of orders |
| `GET` | `/assignments` | List assignments; optionally filter by `status` |
| `GET` | `/assignments/:order_id` | Get an assignment |
| `DELETE` | `/assignments/:order_id` | Cancel an open assignment |
| `POST` | `/assignments/:order_id/complete` | Complete an open assignment |

### Route a single order

```bash
curl -X POST http://localhost:3000/orders/route \
  -H "Content-Type: application/json" \
  -d '{
    "order_id": "WEB-1001",
    "customer": "Northwind",
    "pickup_lat": 28.6139,
    "pickup_lon": 77.2090,
    "drop_lat": 28.7000,
    "drop_lon": 77.3000,
    "weight_kg": 100,
    "volume_m3": 1,
    "temp_controlled": false,
    "hazmat": false,
    "priority": "express"
  }'
```

A successful response contains the persisted order, selected driver and truck, depot, distance, estimated trip hours, assignment status, and routing explanation.

| Status | Meaning |
| --- | --- |
| `200` | Order routed or an identical retry returned |
| `400` | Missing or invalid request data |
| `409` | Order ID reused with different details |
| `422` | Valid order could not satisfy routing rules |
| `500` | Unexpected database or server failure |

Repeating the exact same order returns the existing assignment with `idempotent: true`.

### Route a batch

```bash
curl -X POST http://localhost:3000/orders/route-batch \
  -H "Content-Type: application/json" \
  -d '[
    {
      "order_id": "BATCH-1",
      "customer": "Northwind",
      "pickup_lat": 28.6139,
      "pickup_lon": 77.2090,
      "drop_lat": 28.7000,
      "drop_lon": 77.3000,
      "weight_kg": 100,
      "volume_m3": 1,
      "temp_controlled": false,
      "hazmat": false,
      "priority": "express"
    }
  ]'
```

The batch response uses `207 Multi-Status` and includes a result for every order. Express orders are processed first, while original order is preserved within each priority level. One unroutable order does not stop the rest of the batch.

### Manage assignments

```bash
# List open assignments
curl "http://localhost:3000/assignments?status=open"

# Retrieve one assignment
curl http://localhost:3000/assignments/WEB-1001

# Cancel an open assignment
curl -X DELETE http://localhost:3000/assignments/WEB-1001

# Complete an open assignment
curl -X POST http://localhost:3000/assignments/WEB-1001/complete
```

Supported assignment statuses are `open`, `completed`, and `cancelled`.

- Cancelling releases the driver and truck.
- Completing adds the estimated trip hours to the driver's daily total and releases the resources.
- Invalid lifecycle transitions return `409 Conflict`.

## Use the API with Postman

The repository includes an importable Postman collection: [`Furnishka-Order-Routing-API.postman_collection.json`](./Furnishka-Order-Routing-API.postman_collection.json).

1. Start the API with `npm start` and make sure PostgreSQL is running and seeded.
2. In Postman, choose **Import** and select the collection JSON file above.
3. Run **Health → Health check** to confirm the API is reachable.
4. Try requests under **Fleet** to inspect drivers and trucks.
5. Send **Orders → Route one order** to create an assignment, then use **Assignments → Get demo assignment** to inspect it.
6. To finish the demo, send either **Cancel demo assignment** or **Complete demo assignment**.

The collection has two variables: `baseUrl` defaults to `http://localhost:3000`, and `orderId` defaults to `POSTMAN-DEMO-1`. The route request uses `orderId`; the get, cancel, and complete requests use the same value.

> [!NOTE]
> An assignment can be cancelled or completed only while it is open. Each action can be performed only once. To repeat the demo, change `orderId` in the collection variables to a new unique value, send **Route one order** first, and then perform one lifecycle action. Retrying an order with the same ID returns its existing assignment; it does not reopen a cancelled or completed assignment.

## Routing Rules

An order can be assigned only when every hard constraint passes:

1. The truck is available and is not already assigned.
2. The driver is on duty and is not already assigned.
3. Cargo weight and volume fit the truck.
4. Refrigerated cargo has a reefer truck.
5. Hazmat cargo requires hazmat approval for both resources.
6. GVW above 7,500 kg requires an HMV licence.
7. The driver and truck share the same depot.
8. The estimated trip stays within nine daily driving hours.
9. The pickup is within 100 km of the assigned depot.

Distances use the haversine formula with a 6,371 km Earth radius:

- **Trip distance:** depot to pickup + pickup to drop
- **Estimated hours:** trip distance / 40 km/h + 0.5 handling hour

### Candidate scoring

Lower scores are preferred. The final score is rounded to three decimals, with deterministic tie-breaking by ascending driver ID and then truck ID.

```text
depot-to-pickup km
+ 0.001 × unused truck kg capacity
+ 1 × unused truck m³ capacity
+ 100 if a reefer is unnecessary
+ 50 if hazmat capability is unnecessary
+ 0.5 × (5 - driver rating)
+ express: additional 0.1 × (5 - driver rating)
```

This favors nearby assignments, suitably sized equipment, specialist equipment only when needed, and better-rated drivers.

## Concurrency and Persistence

The service uses PostgreSQL as the source of truth for fleet and assignment state.

- Advisory order locks serialize retries for the same order ID.
- Selected resource rows are locked in a consistent order.
- Availability is rechecked inside the assignment transaction.
- Partial unique indexes prevent duplicate open assignments.
- Failed races retry against the latest availability.
- Lifecycle changes and driver-hour updates run in transactions.

## Input and Seed Behavior

The API rejects malformed or incomplete JSON, missing fields, wrong types, whitespace-only strings, out-of-range coordinates, non-positive cargo values, and unsupported priorities.

The seed script validates all three CSV files before inserting valid rows:

- Repeated IDs are rejected after the first valid occurrence.
- Invalid and duplicate rows are reported to the terminal.
- Source CSV files are never modified.
- Valid records that cannot be routed may remain in the database as realistic edge cases.

## Testing

Create the isolated QA database once:

```bash
createdb furnishka_qa_audit
npm test
```

The test setup refuses to run if `DB_NAME` is `furnishka_qa_audit`, preventing tests from clearing the application database. Integration tests use a one-connection pool to detect transactions that accidentally request a second connection.

To route the supplied sample orders through a running, seeded API:

```bash
npm run route-samples
```

## Production Considerations

Before deploying, add authentication and authorization, structured logging and metrics, database migrations, configurable routing weights, daily driver-hour rollover, rate limiting, and managed PostgreSQL backups and monitoring.
